import { SpeedTracker } from '../security/antiCheat.js';
import type {
  AckResponse, AntiCheatFlag, ErrorCode, GamePhase, Platform, PlayerLocation, PlayerRole, PlayerStatus,
  RoomConfig, ServerEventName,
} from '../types/protocol.js';
import { MAX_ROOM_PLAYERS, mergeConfig } from './config.js';

export const RECONNECT_GRACE_MS = 180_000;
export const HOST_TRANSFER_MS = 60_000;

export type Effect =
  | { type: 'emit'; to: string[] | 'ALL'; event: ServerEventName; payload: unknown }
  | { type: 'kick'; playerId: string };

export interface JoinAuth {
  deviceId: string;
  nickname: string;
  platform: Platform;
}

export interface Player {
  id: string;
  nickname: string;
  platform: Platform;
  role: PlayerRole;
  initialRole: PlayerRole;
  status: PlayerStatus;
  isConnected: boolean;
  disconnectedAtMs: number | null;
  joinOrder: number;
  isHost: boolean;
  location: PlayerLocation | null;
  lastLocationAtMs: number;
  isOutOfBounds: boolean;
  oobDeadlineMs: number | null;
  antiCheatFlag: AntiCheatFlag;
  captureCount: number;
  survivalMs: number;
  distanceMeters: number;
  speed: SpeedTracker;
}

const OK: AckResponse = Object.freeze({ ok: true });
const fail = (errorCode: ErrorCode, message: string): AckResponse => ({ ok: false, errorCode, message });

const isReferee = (player: Player) => player.role === 'REFEREE';
const disconnectedFor = (player: Player, now: number) =>
  player.disconnectedAtMs === null ? 0 : now - player.disconnectedAtMs;

export class Room {
  phase: GamePhase = 'LOBBY';
  pausedPhase: 'HIDING' | 'HUNTING' | null = null;
  pausedAtMs: number | null = null;
  phaseEndsAtMs: number | null = null;
  nextRadarAtMs: number | null = null;
  radarActiveUntilMs: number | null = null;
  readonly players = new Map<string, Player>();
  dirty = false;

  private effects: Effect[] = [];
  private nextJoinOrder = 0;

  constructor(readonly code: string, public config: RoomConfig, private readonly rng: () => number = Math.random) {}

  drainEffects(): Effect[] {
    const drained = this.effects;
    this.effects = [];
    return drained;
  }

  isActive(): boolean {
    return this.phase === 'HIDING' || this.phase === 'HUNTING' || this.phase === 'PAUSED';
  }

  join(auth: JoinAuth, asReferee: boolean, now: number): AckResponse {
    const known = this.players.get(auth.deviceId);
    if (known) {
      known.nickname = auth.nickname;
      this.setConnected(known.id, true, now);
      return OK;
    }
    if (this.players.size >= MAX_ROOM_PLAYERS) return fail('ROOM_FULL', `room holds at most ${MAX_ROOM_PLAYERS}`);
    this.players.set(auth.deviceId, this.newPlayer(auth, asReferee ? 'REFEREE' : 'HUMAN'));
    this.dirty = true;
    return OK;
  }

  setConnected(id: string, connected: boolean, now: number): void {
    const player = this.players.get(id);
    if (!player) return;
    player.isConnected = connected;
    player.disconnectedAtMs = connected ? null : now;
    this.dirty = true;
  }

  leave(id: string, _now: number): void {
    const player = this.players.get(id);
    if (!player) return;
    this.players.delete(id);
    if (player.isHost) this.transferHost();
    this.dirty = true;
  }

  updateConfig(id: string, patch: unknown): AckResponse {
    if (!this.isHost(id)) return fail('UNAUTHORIZED', 'only the host can change config');
    const result = mergeConfig(this.config, patch);
    if (!result.ok) return fail(result.errorCode, result.message);
    this.config = result.config;
    this.dirty = true;
    return OK;
  }

  tick(now: number): void {
    if (this.phase === 'LOBBY') this.removeAbandonedSeats(now);
    if (this.hostNeedsReplacing(now)) this.transferHost();
  }

  private newPlayer(auth: JoinAuth, role: PlayerRole): Player {
    return {
      id: auth.deviceId, nickname: auth.nickname, platform: auth.platform,
      role, initialRole: role, status: 'ALIVE',
      isConnected: true, disconnectedAtMs: null,
      joinOrder: this.nextJoinOrder++, isHost: !this.currentHost(),
      location: null, lastLocationAtMs: 0, isOutOfBounds: false, oobDeadlineMs: null,
      antiCheatFlag: 'NONE', captureCount: 0, survivalMs: 0, distanceMeters: 0, speed: new SpeedTracker(),
    };
  }

  private isHost(id: string): boolean {
    return this.players.get(id)?.isHost === true;
  }

  private currentHost(): Player | undefined {
    return [...this.players.values()].find((player) => player.isHost);
  }

  private hostNeedsReplacing(now: number): boolean {
    const host = this.currentHost();
    return !host || disconnectedFor(host, now) >= HOST_TRANSFER_MS;
  }

  private transferHost(): void {
    const successor = this.pickHostSuccessor();
    if (!successor) return;
    for (const player of this.players.values()) player.isHost = player === successor;
    this.dirty = true;
  }

  private pickHostSuccessor(): Player | undefined {
    const candidates = [...this.players.values()]
      .filter((player) => player.isConnected)
      .sort((a, b) => a.joinOrder - b.joinOrder);
    return candidates.find(isReferee) ?? candidates[0];
  }

  private removeAbandonedSeats(now: number): void {
    for (const player of [...this.players.values()]) {
      if (disconnectedFor(player, now) >= RECONNECT_GRACE_MS) this.leave(player.id, now);
    }
  }
}
