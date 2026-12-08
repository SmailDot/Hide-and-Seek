import { SpeedTracker } from '../security/antiCheat.js';
import { CaptureCodes } from '../security/captureCodes.js';
import { FailureLimiter } from '../security/rateLimit.js';
import type {
  AckResponse, AntiCheatAlertPayload, AntiCheatFlag, CaptureCodePayload, CaptureReason, ErrorCode, GameEndReason, GameEndedPayload,
  GamePausedPayload, GamePhase, LocationUpdatePayload, OobWarningPayload, Platform, PlayerCapturedPayload, PlayerEndStat, PlayerLocation,
  PlayerRole, PlayerStatus, RefereeAction, RefereeActionPayload, RefereeBroadcastPayload, RoomConfig, ServerEventName,
} from '../types/protocol.js';
import { type CaptureCode, parseCaptureCode } from './captureCode.js';
import { MAX_ROOM_PLAYERS, mergeConfig } from './config.js';
import { haversineMeters, isOutsideFence } from './geo.js';

export const RECONNECT_GRACE_MS = 180_000;
export const HOST_TRANSFER_MS = 60_000;
export const CAPTURE_MAX_DISTANCE_M = 60;
export const LOCATION_FRESH_MS = 30_000;
export const GOOD_ACCURACY_M = 50;

const MIN_CONTESTANTS = 2;
const MS_PER_SECOND = 1000;
const MIN_LOCATION_INTERVAL_MS = 500;
const MAX_BROADCAST_LENGTH = 200;
const HOST_PLAYER_ACTIONS: ReadonlySet<RefereeAction> = new Set(['KICK', 'BROADCAST', 'PAUSE', 'RESUME', 'END_GAME']);

type RefereeActionHandler = (actor: Player, request: RefereeActionPayload, now: number) => AckResponse;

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

const isRunningPhase = (phase: GamePhase): phase is 'HIDING' | 'HUNTING' => phase === 'HIDING' || phase === 'HUNTING';
const isReferee = (player: Player) => player.role === 'REFEREE';
const mayUseRefereeAction = (actor: Player, action: RefereeAction) =>
  isReferee(actor) || (actor.isHost && HOST_PLAYER_ACTIONS.has(action));
const isContestant = (player: Player) => !isReferee(player);
const isLivingHuman = (player: Player) => player.role === 'HUMAN' && player.status === 'ALIVE';
const isLivingGhost = (player: Player) => player.role === 'GHOST' && player.status === 'ALIVE';
const disconnectedFor = (player: Player, now: number) =>
  player.disconnectedAtMs === null ? 0 : now - player.disconnectedAtMs;
const hasDuplicates = (ids: string[]) => new Set(ids).size !== ids.length;
const isPreciseFix = (accuracy: number) => accuracy <= GOOD_ACCURACY_M;
const isMockFlagged = (player: Player) => player.antiCheatFlag === 'MOCK_LOCATION';
const isThrottled = (player: Player, now: number) => now - player.lastLocationAtMs < MIN_LOCATION_INTERVAL_MS;
const trustworthyFix = (player: Player, now: number): PlayerLocation | null => {
  const fix = player.location;
  return fix && now - fix.updatedAtMs <= LOCATION_FRESH_MS && isPreciseFix(fix.accuracy) ? fix : null;
};
const expiredBeforeGameEnd = (deadlineMs: number | null, now: number, gameEndsAtMs: number) =>
  deadlineMs !== null && deadlineMs <= now && deadlineMs < gameEndsAtMs;
const reconnectDeadline = (player: Player) =>
  player.disconnectedAtMs === null ? null : player.disconnectedAtMs + RECONNECT_GRACE_MS;
const shiftedBy = (timeMs: number | null, deltaMs: number) => (timeMs === null ? null : timeMs + deltaMs);
const disconnectClockAfterPause = (player: Player, pausedMs: number, resumedAtMs: number) =>
  player.disconnectedAtMs === null ? null : Math.min(player.disconnectedAtMs + pausedMs, resumedAtMs);

function shuffled<T>(items: T[], rng: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function endStat(player: Player): PlayerEndStat {
  return {
    playerId: player.id, nickname: player.nickname,
    finalRole: player.role, initialRole: player.initialRole, finalStatus: player.status,
    captureCount: player.captureCount,
    survivalSec: Math.round(player.survivalMs / MS_PER_SECOND),
    distanceMeters: Math.round(player.distanceMeters),
  };
}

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
  private lastTickMs = 0;
  private readonly captureCodes: CaptureCodes;
  private readonly captureFailures = new FailureLimiter();
  private readonly refereeActionHandlers = new Map<RefereeAction, RefereeActionHandler>([
    ['KICK', (actor, request, now) => this.kick(actor, request.targetPlayerId, now)],
    ['FORCE_GHOST', (_actor, request, now) => this.forceGhost(request.targetPlayerId, now)],
    ['FORCE_HUMAN', (_actor, request, now) => this.forceHuman(request.targetPlayerId, now)],
    ['BROADCAST', (actor, request, now) => this.broadcast(actor, request.message, now)],
    ['PAUSE', (actor, _request, now) => this.pause(actor, now)],
    ['RESUME', (actor, _request, now) => this.resume(actor, now)],
    ['END_GAME', (_actor, _request, now) => this.endGameByReferee(now)],
  ]);

  constructor(readonly code: string, public config: RoomConfig, private readonly rng: () => number = Math.random) {
    this.captureCodes = new CaptureCodes(rng);
  }

  drainEffects(): Effect[] {
    const drained = this.effects;
    this.effects = [];
    return drained;
  }

  isActive(): boolean {
    return this.isRunning() || this.phase === 'PAUSED';
  }

  join(auth: JoinAuth, asReferee: boolean, now: number): AckResponse {
    const known = this.players.get(auth.deviceId);
    if (known) {
      known.nickname = auth.nickname;
      this.setConnected(known.id, true, now);
      return OK;
    }
    if (this.isActive() && !asReferee) return fail('GAME_ALREADY_STARTED', 'only referees may join a running game');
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
    if (connected) this.sendCaptureCode(id);
    this.dirty = true;
  }

  leave(id: string, now: number): void {
    const player = this.players.get(id);
    if (!player) return;
    const wasHost = player.isHost;
    player.isHost = false;
    if (this.isActive() && isContestant(player)) this.retireFromGame(player, now);
    else this.players.delete(id);
    if (wasHost) this.transferHost();
    this.endGameIfDecided();
    this.dirty = true;
  }

  updateConfig(id: string, patch: unknown): AckResponse {
    if (!this.isHost(id)) return fail('UNAUTHORIZED', 'only the host can change config');
    if (this.phase !== 'LOBBY') return fail('GAME_ALREADY_STARTED', 'config is locked once the game starts');
    const result = mergeConfig(this.config, patch);
    if (!result.ok) return fail(result.errorCode, result.message);
    this.config = result.config;
    this.dirty = true;
    return OK;
  }

  start(id: string, now: number): AckResponse {
    if (!this.isHost(id)) return fail('UNAUTHORIZED', 'only the host can start');
    if (this.phase !== 'LOBBY') return fail('GAME_ALREADY_STARTED', 'game already started');
    const contestants = this.contestants();
    if (contestants.length < MIN_CONTESTANTS) {
      return fail('NOT_ENOUGH_PLAYERS', `need at least ${MIN_CONTESTANTS} non-referee players`);
    }
    if (!this.config.geofence) return fail('INVALID_GEOFENCE', 'set a geofence before starting');
    if (this.config.initialGhostCount >= contestants.length) {
      return fail('INVALID_CONFIG', 'initialGhostCount must be less than the number of players');
    }
    const ghostIds = this.config.allowManualGhostPick
      ? this.validatedManualGhostPick(contestants)
      : this.randomGhostPick(contestants);
    if (!ghostIds) {
      return fail('INVALID_CONFIG', `selectedGhostIds must name ${this.config.initialGhostCount} distinct players`);
    }

    for (const player of contestants) this.prepareForRound(player, ghostIds.has(player.id) ? 'GHOST' : 'HUMAN');
    this.captureFailures.clear();
    this.enterHiding(now);
    for (const human of contestants.filter(isLivingHuman)) this.issueCaptureCode(human.id, now);
    return OK;
  }

  tick(now: number): void {
    if (this.phase === 'LOBBY') this.removeAbandonedSeats(now);
    if (this.hostNeedsReplacing(now)) this.transferHost();
    if (this.isRunning()) this.advanceGame(now);
  }

  updateLocation(id: string, update: LocationUpdatePayload, now: number): void {
    const player = this.players.get(id);
    if (!player || isMockFlagged(player) || isThrottled(player, now)) return;
    if (update.isMock) {
      this.flagMockLocation(player);
      return;
    }
    const previous = player.location;
    const fix = { lat: update.lat, lng: update.lng };
    const reading = player.speed.feed(fix, update.accuracy, now, this.config.maxSpeedKmh);
    const current: PlayerLocation = {
      ...fix, accuracy: update.accuracy, speedKmh: reading.speedKmh ?? previous?.speedKmh ?? 0, updatedAtMs: now,
    };
    player.location = current;
    player.lastLocationAtMs = now;
    if (reading.exceeded && this.isActive() && isContestant(player)) this.flagSpeeding(player);
    if (this.isRunning()) {
      this.addDistance(player, previous, current);
      this.applyGeofence(player, current, now);
    }
  }

  captureCodeFor(id: string): CaptureCodePayload | null {
    const entry = this.captureCodes.get(id);
    if (!entry) return null;
    return { qrPayload: `CTAG:${this.code}:${id}:${entry.pin}`, pin4: entry.pin, expiresAtMs: entry.expiresAtMs };
  }

  attemptCapture(id: string, rawCode: string, now: number): AckResponse {
    const ghost = this.players.get(id);
    if (!ghost || !isLivingGhost(ghost)) return fail('UNAUTHORIZED', 'only a living ghost can capture');
    const refusal = this.captureRefusalFor(ghost, now);
    if (refusal) return refusal;

    const target = this.resolveCaptureTarget(rawCode, now);
    if (!target) {
      this.captureFailures.recordFailure(id, now);
      return fail('INVALID_CAPTURE_CODE', 'code does not match a living human');
    }
    const distanceMeters = this.verifiedDistanceMeters(ghost, target.victim, now);
    if (distanceMeters === null && target.kind === 'PIN') return fail('QR_REQUIRED', 'distance unverifiable, scan the QR code');
    if (distanceMeters !== null && distanceMeters > CAPTURE_MAX_DISTANCE_M) {
      return fail('DISTANCE_TOO_FAR', `target is more than ${CAPTURE_MAX_DISTANCE_M} m away`);
    }
    this.tag(target.victim, ghost, now);
    return OK;
  }

  refereeAction(id: string, request: RefereeActionPayload, now: number): AckResponse {
    const actor = this.players.get(id);
    if (!actor || !mayUseRefereeAction(actor, request.action)) return fail('UNAUTHORIZED', 'not allowed to use this action');
    const handle = this.refereeActionHandlers.get(request.action);
    if (!handle) return fail('INVALID_ACTION', `unknown action ${request.action}`);
    return handle(actor, request, now);
  }

  restart(id: string, _now: number): AckResponse {
    if (!this.isHost(id)) return fail('UNAUTHORIZED', 'only the host can restart');
    if (this.phase !== 'ENDED') return fail('INVALID_ACTION', 'restart is only possible after the game ends');
    for (const absentee of this.contestants().filter((player) => !player.isConnected)) this.players.delete(absentee.id);
    for (const player of this.contestants()) this.prepareForRound(player, 'HUMAN');
    this.phase = 'LOBBY';
    this.dirty = true;
    return OK;
  }

  private member(id: string | undefined): Player | undefined {
    return id === undefined ? undefined : this.players.get(id);
  }

  private kick(actor: Player, targetId: string | undefined, now: number): AckResponse {
    const target = this.member(targetId);
    if (!target || target === actor) return fail('INVALID_ACTION', 'kick needs another member of the room');
    if (isReferee(target) && !isReferee(actor)) return fail('UNAUTHORIZED', 'only a referee can kick a referee');
    this.settleSurvival(now);
    this.players.delete(target.id);
    this.captureCodes.revoke(target.id);
    this.effects.push({ type: 'kick', playerId: target.id });
    if (target.isHost) this.transferHost();
    this.endGameIfDecided();
    this.dirty = true;
    return OK;
  }

  private forceGhost(targetId: string | undefined, now: number): AckResponse {
    const target = this.member(targetId);
    if (!this.isActive() || !target || !isLivingHuman(target)) {
      return fail('INVALID_ACTION', 'FORCE_GHOST needs a living human during the game');
    }
    this.settleSurvival(now);
    this.convertToGhost(target, 'REFEREE');
    this.endGameIfDecided();
    this.dirty = true;
    return OK;
  }

  private forceHuman(targetId: string | undefined, now: number): AckResponse {
    const target = this.member(targetId);
    if (!this.isActive() || !target || isReferee(target) || isLivingHuman(target)) {
      return fail('INVALID_ACTION', 'FORCE_HUMAN needs a ghost or knocked-out human during the game');
    }
    this.settleSurvival(now);
    if (target.isOutOfBounds) this.liftOutOfBounds(target);
    target.role = 'HUMAN';
    target.status = 'ALIVE';
    this.issueCaptureCode(target.id, this.gameClock(now));
    this.endGameIfDecided();
    this.dirty = true;
    return OK;
  }

  private broadcast(actor: Player, message: unknown, now: number): AckResponse {
    const text = typeof message === 'string' ? Array.from(message.trim()).slice(0, MAX_BROADCAST_LENGTH).join('') : '';
    if (!text) return fail('INVALID_ACTION', 'broadcast message is empty');
    const broadcast: RefereeBroadcastPayload = { senderName: actor.nickname, message: text, sentAtMs: now };
    this.emit('ALL', 'referee:broadcast', broadcast);
    return OK;
  }

  private pause(actor: Player, now: number): AckResponse {
    const phase = this.phase;
    if (!isRunningPhase(phase)) return fail('INVALID_ACTION', 'only a running game can be paused');
    this.accrueSurvival(now);
    this.pausedPhase = phase;
    this.pausedAtMs = now;
    this.phase = 'PAUSED';
    this.announcePause(actor, true, now);
    this.dirty = true;
    return OK;
  }

  private resume(actor: Player, now: number): AckResponse {
    if (this.phase !== 'PAUSED') return fail('INVALID_ACTION', 'the game is not paused');
    this.shiftClocks(now - this.pausedAtMs!, now);
    this.phase = this.pausedPhase!;
    this.pausedPhase = null;
    this.pausedAtMs = null;
    for (const human of this.contestants().filter(isLivingHuman)) this.sendCaptureCode(human.id);
    this.announcePause(actor, false, now);
    this.dirty = true;
    return OK;
  }

  private shiftClocks(deltaMs: number, now: number): void {
    this.phaseEndsAtMs = shiftedBy(this.phaseEndsAtMs, deltaMs);
    this.nextRadarAtMs = shiftedBy(this.nextRadarAtMs, deltaMs);
    this.radarActiveUntilMs = shiftedBy(this.radarActiveUntilMs, deltaMs);
    this.lastTickMs += deltaMs;
    for (const player of this.players.values()) {
      player.oobDeadlineMs = shiftedBy(player.oobDeadlineMs, deltaMs);
      player.disconnectedAtMs = disconnectClockAfterPause(player, deltaMs, now);
    }
    this.captureCodes.shift(deltaMs);
  }

  private announcePause(actor: Player, paused: boolean, now: number): void {
    const announcement: GamePausedPayload = { paused, byName: actor.nickname, atMs: now };
    this.emit('ALL', 'game:paused', announcement);
  }

  private endGameByReferee(now: number): AckResponse {
    if (!this.isActive()) return fail('INVALID_ACTION', 'no game is in progress');
    this.settleSurvival(now);
    this.endGame('REFEREE_ENDED');
    return OK;
  }

  private gameClock(now: number): number {
    return this.pausedAtMs ?? now;
  }

  private settleSurvival(now: number): void {
    if (this.isRunning()) this.accrueSurvival(now);
  }

  private isRunning(): boolean {
    return isRunningPhase(this.phase);
  }

  private emit(to: string[] | 'ALL', event: ServerEventName, payload: unknown): void {
    this.effects.push({ type: 'emit', to, event, payload });
  }

  private contestants(): Player[] {
    return [...this.players.values()].filter(isContestant);
  }

  private validatedManualGhostPick(contestants: Player[]): Set<string> | null {
    const selected = this.config.selectedGhostIds ?? [];
    const contestantIds = new Set(contestants.map((player) => player.id));
    const isValid = selected.length === this.config.initialGhostCount
      && !hasDuplicates(selected)
      && selected.every((id) => contestantIds.has(id));
    return isValid ? new Set(selected) : null;
  }

  private randomGhostPick(contestants: Player[]): Set<string> {
    const ids = shuffled(contestants.map((player) => player.id), this.rng);
    return new Set(ids.slice(0, this.config.initialGhostCount));
  }

  private prepareForRound(player: Player, role: PlayerRole): void {
    Object.assign(player, {
      role, initialRole: role, status: 'ALIVE',
      location: null, isOutOfBounds: false, oobDeadlineMs: null,
      antiCheatFlag: isMockFlagged(player) ? 'MOCK_LOCATION' : 'NONE',
      captureCount: 0, survivalMs: 0, distanceMeters: 0, speed: new SpeedTracker(),
    } satisfies Partial<Player>);
  }

  private enterHiding(now: number): void {
    this.phase = 'HIDING';
    this.phaseEndsAtMs = now + this.config.hidingDurationSec * MS_PER_SECOND;
    this.nextRadarAtMs = null;
    this.radarActiveUntilMs = null;
    this.lastTickMs = now;
    this.dirty = true;
  }

  private advanceGame(now: number): void {
    this.accrueSurvival(now);
    this.penaliseGraceOverstays(now);
    this.eliminateAbandonedSeats(now);
    if (this.endGameIfDecided()) return;
    if (this.phase === 'HIDING' && this.isPhaseOver(now)) this.enterHunting();
    if (this.phase === 'HUNTING' && this.isPhaseOver(now)) {
      this.endGame('TIME_UP');
      return;
    }
    this.rotateDueCaptureCodes(now);
    if (this.phase === 'HUNTING') this.runRadar(now);
  }

  private accrueSurvival(now: number): void {
    const accruedUntilMs = this.phase === 'HUNTING' ? Math.min(now, this.phaseEndsAtMs ?? now) : now;
    const elapsedMs = accruedUntilMs - this.lastTickMs;
    for (const human of this.contestants().filter(isLivingHuman)) human.survivalMs += elapsedMs;
    this.lastTickMs = accruedUntilMs;
  }

  private isPhaseOver(now: number): boolean {
    return this.phaseEndsAtMs !== null && now >= this.phaseEndsAtMs;
  }

  private enterHunting(): void {
    const huntStartMs = this.phaseEndsAtMs!;
    this.phase = 'HUNTING';
    this.phaseEndsAtMs = huntStartMs + this.config.gameDurationSec * MS_PER_SECOND;
    this.nextRadarAtMs = this.config.radarFirstPulseImmediate ? huntStartMs : huntStartMs + this.radarIntervalMs();
    this.dirty = true;
  }

  private radarIntervalMs(): number {
    return this.config.radarIntervalSec * MS_PER_SECOND;
  }

  private runRadar(now: number): void {
    if (this.radarActiveUntilMs !== null && now >= this.radarActiveUntilMs) this.endRadarReveal();
    if (this.nextRadarAtMs !== null && now >= this.nextRadarAtMs) this.pulseRadar(this.latestDueRadarSlot(now), now);
  }

  private latestDueRadarSlot(now: number): number {
    const scheduledAtMs = this.nextRadarAtMs!;
    const missedSlots = Math.floor((now - scheduledAtMs) / this.radarIntervalMs());
    return scheduledAtMs + missedSlots * this.radarIntervalMs();
  }

  private endRadarReveal(): void {
    this.radarActiveUntilMs = null;
    this.dirty = true;
  }

  private pulseRadar(slotAtMs: number, now: number): void {
    const activeUntilMs = slotAtMs + this.config.radarRevealSec * MS_PER_SECOND;
    this.nextRadarAtMs = slotAtMs + this.radarIntervalMs();
    this.dirty = true;
    if (activeUntilMs <= now) return;
    this.radarActiveUntilMs = activeUntilMs;
    this.emit('ALL', 'radar:pulse', { activeUntilMs });
  }

  private issueCaptureCode(id: string, now: number): void {
    this.captureCodes.issue(id, now);
    this.sendCaptureCode(id);
  }

  private rotateDueCaptureCodes(now: number): void {
    for (const id of this.captureCodes.rotateDue(now)) this.sendCaptureCode(id);
  }

  private sendCaptureCode(id: string): void {
    const payload = this.captureCodeFor(id);
    if (payload) this.emit([id], 'player:capture_code', payload);
  }

  private captureRefusalFor(ghost: Player, now: number): AckResponse | null {
    if (this.phase === 'HIDING') return fail('CAPTURE_LOCKED_IN_HIDING', 'capture opens when the hunt begins');
    if (this.phase === 'PAUSED') return fail('GAME_PAUSED', 'game is paused');
    if (this.phase !== 'HUNTING' || this.isPhaseOver(now)) return fail('UNAUTHORIZED', 'capture is only possible while hunting');
    if (isMockFlagged(ghost)) return fail('MOCK_LOCATION_DETECTED', 'mock-location players cannot capture');
    if (ghost.isOutOfBounds) return fail('OUT_OF_BOUNDS', 'return to the play area to capture');
    if (this.captureFailures.isLocked(ghost.id, now)) return fail('RATE_LIMITED', 'too many wrong codes, wait 30 s');
    return null;
  }

  private resolveCaptureTarget(rawCode: string, now: number): { victim: Player; kind: CaptureCode['kind'] } | null {
    const code = parseCaptureCode(rawCode, this.code);
    if (!code) return null;
    const ownerId = this.captureCodes.findByPin(code.pin, now);
    if (!ownerId || (code.kind === 'QR' && code.victimId !== ownerId)) return null;
    const victim = this.players.get(ownerId);
    return victim && isLivingHuman(victim) ? { victim, kind: code.kind } : null;
  }

  private verifiedDistanceMeters(ghost: Player, victim: Player, now: number): number | null {
    const ghostFix = trustworthyFix(ghost, now);
    const victimFix = trustworthyFix(victim, now);
    return ghostFix && victimFix ? haversineMeters(ghostFix, victimFix) : null;
  }

  private tag(victim: Player, captor: Player, now: number): void {
    this.accrueSurvival(now);
    captor.captureCount++;
    if (this.config.captureMode === 'INFECTION') this.convertToGhost(victim, 'TAGGED', captor);
    else this.markCaptured(victim, captor);
    this.endGameIfDecided();
    this.dirty = true;
  }

  private retireFromGame(player: Player, now: number): void {
    this.settleSurvival(now);
    if (player.status === 'ALIVE') this.eliminate(player, 'LEFT');
    player.isConnected = false;
    player.disconnectedAtMs = now;
  }

  private eliminate(player: Player, reason: CaptureReason): void {
    player.status = 'ELIMINATED';
    this.knockOut(player, reason);
  }

  private markCaptured(player: Player, captor: Player): void {
    player.status = 'CAPTURED';
    this.knockOut(player, 'TAGGED', captor);
  }

  private convertToGhost(player: Player, reason: CaptureReason, captor: Player | null = null): void {
    player.role = 'GHOST';
    this.knockOut(player, reason, captor);
  }

  private knockOut(player: Player, reason: CaptureReason, captor: Player | null = null): void {
    this.captureCodes.revoke(player.id);
    if (player.isOutOfBounds) this.liftOutOfBounds(player);
    this.announceCapture(player, reason, captor);
  }

  private announceCapture(player: Player, reason: CaptureReason, captor: Player | null): void {
    const captured: PlayerCapturedPayload = {
      victimId: player.id, victimName: player.nickname,
      captorId: captor?.id ?? null, captorName: captor?.nickname ?? null, reason,
    };
    this.emit('ALL', 'player:captured', captured);
  }

  private addDistance(player: Player, previous: PlayerLocation | null, current: PlayerLocation): void {
    if (previous && isPreciseFix(previous.accuracy) && isPreciseFix(current.accuracy)) {
      player.distanceMeters += haversineMeters(previous, current);
    }
  }

  private flagMockLocation(player: Player): void {
    player.antiCheatFlag = 'MOCK_LOCATION';
    this.raiseAlert(player, 'MOCK_LOCATION', 'device reported a mock location', [...this.staffIds(), player.id]);
  }

  private flagSpeeding(player: Player): void {
    if (player.antiCheatFlag !== 'NONE') return;
    player.antiCheatFlag = 'SPEED_EXCEEDED';
    this.raiseAlert(player, 'SPEED_EXCEEDED', `moved faster than ${this.config.maxSpeedKmh} km/h twice in a row`);
  }

  private raiseAlert(
    suspect: Player, flag: AntiCheatAlertPayload['flag'], detail: string, recipients = this.staffIds(),
  ): void {
    const alert: AntiCheatAlertPayload = { suspectId: suspect.id, nickname: suspect.nickname, flag, detail };
    this.emit([...new Set(recipients)], 'anticheat:alert', alert);
    this.dirty = true;
  }

  private staffIds(): string[] {
    return [...this.players.values()].filter((player) => isReferee(player) || player.isHost).map((player) => player.id);
  }

  private applyGeofence(player: Player, fix: PlayerLocation, now: number): void {
    const fence = this.config.geofence;
    if (!fence || isReferee(player) || player.status !== 'ALIVE' || !isPreciseFix(fix.accuracy)) return;
    const isOutside = isOutsideFence(fence, fix);
    if (isOutside && !player.isOutOfBounds) this.enterOutOfBounds(player, now);
    else if (!isOutside && player.isOutOfBounds) this.liftOutOfBounds(player);
  }

  private enterOutOfBounds(player: Player, now: number): void {
    const isGhost = player.role === 'GHOST';
    player.isOutOfBounds = true;
    player.oobDeadlineMs = isGhost ? null : now + this.config.oobGraceSec * MS_PER_SECOND;
    this.sendOobWarning(player);
    if (isGhost) this.raiseAlert(player, 'GHOST_OUT_OF_BOUNDS', 'ghost left the play area');
    this.dirty = true;
  }

  private liftOutOfBounds(player: Player): void {
    player.isOutOfBounds = false;
    player.oobDeadlineMs = null;
    this.sendOobWarning(player);
    this.dirty = true;
  }

  private sendOobWarning(player: Player): void {
    const warning: OobWarningPayload = { isOutOfBounds: player.isOutOfBounds, deadlineMs: player.oobDeadlineMs };
    this.emit([player.id], 'player:oob_warning', warning);
  }

  private penaliseGraceOverstays(now: number): void {
    const gameEndsAtMs = this.gameEndsAtMs();
    for (const human of this.contestants().filter(isLivingHuman)) {
      if (expiredBeforeGameEnd(human.oobDeadlineMs, now, gameEndsAtMs)) this.applyOobPenalty(human);
    }
  }

  private eliminateAbandonedSeats(now: number): void {
    const gameEndsAtMs = this.gameEndsAtMs();
    for (const player of this.contestants().filter((contestant) => contestant.status === 'ALIVE')) {
      if (expiredBeforeGameEnd(reconnectDeadline(player), now, gameEndsAtMs)) {
        this.eliminate(player, 'DISCONNECTED');
        this.dirty = true;
      }
    }
  }

  private gameEndsAtMs(): number {
    const huntingMs = this.config.gameDurationSec * MS_PER_SECOND;
    return this.phase === 'HIDING' ? this.phaseEndsAtMs! + huntingMs : this.phaseEndsAtMs!;
  }

  private applyOobPenalty(human: Player): void {
    if (this.config.oobPenalty === 'ELIMINATE') this.eliminate(human, 'OOB_TIMEOUT');
    else this.convertToGhost(human, 'OOB_TIMEOUT');
    this.dirty = true;
  }

  private endGameIfDecided(): boolean {
    if (!this.isActive()) return false;
    const contestants = this.contestants();
    if (!contestants.some(isLivingHuman)) this.endGame('ALL_HUMANS_CAUGHT');
    else if (!contestants.some(isLivingGhost)) this.endGame('NO_GHOSTS_LEFT');
    return this.phase === 'ENDED';
  }

  private endGame(reason: GameEndReason): void {
    const contestants = this.contestants();
    const ended: GameEndedPayload = {
      winner: contestants.some(isLivingHuman) ? 'HUMAN' : 'GHOST',
      reason,
      stats: contestants.map(endStat),
    };
    this.phase = 'ENDED';
    this.pausedPhase = null;
    this.pausedAtMs = null;
    this.phaseEndsAtMs = null;
    this.nextRadarAtMs = null;
    this.radarActiveUntilMs = null;
    this.captureCodes.clear();
    this.emit('ALL', 'game:ended', ended);
    this.dirty = true;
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
