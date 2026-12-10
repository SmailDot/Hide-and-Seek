import type { AckResponse } from '../types/protocol.js';
import { DEFAULT_CONFIG, mergeConfig } from './config.js';
import { type JoinAuth, Room } from './Room.js';
import { generateRoomCode } from './roomCode.js';

export const ROOM_IDLE_TTL_MS = 15 * 60_000;
export const MAX_ROOMS = 500;
export const ROOM_CREATIONS_PER_WINDOW = 5;
export const ROOM_CREATION_WINDOW_MS = 60_000;

const ROOM_NOT_FOUND: AckResponse = Object.freeze({ ok: false, errorCode: 'ROOM_NOT_FOUND', message: 'no room with that code' });
const AT_CAPACITY: AckResponse<never> = Object.freeze({ ok: false, errorCode: 'RATE_LIMITED', message: 'server is at room capacity, try again later' });
const CREATING_TOO_OFTEN: AckResponse<never> = Object.freeze({
  ok: false, errorCode: 'RATE_LIMITED', message: `at most ${ROOM_CREATIONS_PER_WINDOW} new rooms per minute`,
});

const normalisedRoomCode = (code: unknown) => (typeof code === 'string' ? code.trim().toUpperCase() : '');
const hasConnectedPlayer = (room: Room) => [...room.players.values()].some((player) => player.isConnected);

function tickIsolated(room: Room, now: number): void {
  try {
    room.tick(now);
  } catch (error) {
    console.error(`[rooms] tick of room ${room.code} failed`, error);
  }
}

export class RoomManager {
  readonly rooms = new Map<string, Room>();
  private readonly roomCodeByDevice = new Map<string, string>();
  private readonly emptySinceMs = new Map<string, number>();
  private readonly recentCreationsByDevice = new Map<string, number[]>();

  constructor(private readonly rng: () => number = Math.random) {}

  get seatedDeviceCount(): number {
    return this.roomCodeByDevice.size;
  }

  get trackedCreatorCount(): number {
    return this.recentCreationsByDevice.size;
  }

  roomOf(deviceId: string): Room | undefined {
    const room = this.rooms.get(this.roomCodeByDevice.get(deviceId) ?? '');
    return room?.players.has(deviceId) ? room : undefined;
  }

  create(auth: JoinAuth, payload: { config?: unknown; joinAsReferee?: boolean }, now: number): AckResponse<{ roomCode: string }> {
    if (this.rooms.size >= MAX_ROOMS) return AT_CAPACITY;
    const recentCreations = this.creationsWithinWindow(auth.deviceId, now);
    if (recentCreations.length >= ROOM_CREATIONS_PER_WINDOW) return CREATING_TOO_OFTEN;
    const result = mergeConfig(DEFAULT_CONFIG, payload.config ?? {});
    if (!result.ok) return { ok: false, errorCode: result.errorCode, message: result.message };
    const code = generateRoomCode(this.rng, (candidate) => this.rooms.has(candidate));
    const room = new Room(code, result.config, this.rng);
    this.rooms.set(code, room);
    this.seat(auth, room, payload.joinAsReferee === true, now);
    this.recentCreationsByDevice.set(auth.deviceId, [...recentCreations, now]);
    return { ok: true, data: { roomCode: code } };
  }

  join(auth: JoinAuth, payload: { roomCode?: unknown; rolePreference?: unknown }, now: number): AckResponse {
    const room = this.rooms.get(normalisedRoomCode(payload.roomCode));
    if (!room) return ROOM_NOT_FOUND;
    return this.seat(auth, room, payload.rolePreference === 'REFEREE', now);
  }

  leave(deviceId: string, now: number): void {
    this.roomOf(deviceId)?.leave(deviceId, now);
    this.roomCodeByDevice.delete(deviceId);
  }

  disconnect(deviceId: string, now: number): void {
    this.roomOf(deviceId)?.setConnected(deviceId, false, now);
  }

  reconnect(deviceId: string, now: number): Room | undefined {
    const room = this.roomOf(deviceId);
    if (!room) {
      this.roomCodeByDevice.delete(deviceId);
      return undefined;
    }
    room.setConnected(deviceId, true, now);
    return room;
  }

  tick(now: number): void {
    for (const room of [...this.rooms.values()]) {
      tickIsolated(room, now);
      this.recordEmptiness(room, now);
      if (this.idleMs(room.code, now) >= ROOM_IDLE_TTL_MS) this.destroy(room.code);
    }
    this.forgetUnseatedDevices();
    this.forgetExpiredCreations(now);
  }

  private creationsWithinWindow(deviceId: string, now: number): number[] {
    return (this.recentCreationsByDevice.get(deviceId) ?? []).filter((createdAtMs) => now - createdAtMs < ROOM_CREATION_WINDOW_MS);
  }

  private forgetExpiredCreations(now: number): void {
    for (const deviceId of this.recentCreationsByDevice.keys()) {
      if (this.creationsWithinWindow(deviceId, now).length === 0) this.recentCreationsByDevice.delete(deviceId);
    }
  }

  private seat(auth: JoinAuth, room: Room, asReferee: boolean, now: number): AckResponse {
    const previous = this.roomOf(auth.deviceId);
    const result = room.join(auth, asReferee, now);
    if (!result.ok) return result;
    if (previous && previous !== room) previous.leave(auth.deviceId, now);
    this.roomCodeByDevice.set(auth.deviceId, room.code);
    return result;
  }

  private recordEmptiness(room: Room, now: number): void {
    if (hasConnectedPlayer(room)) this.emptySinceMs.delete(room.code);
    else if (!this.emptySinceMs.has(room.code)) this.emptySinceMs.set(room.code, now);
  }

  private idleMs(code: string, now: number): number {
    const emptySinceMs = this.emptySinceMs.get(code);
    return emptySinceMs === undefined ? 0 : now - emptySinceMs;
  }

  private destroy(code: string): void {
    this.rooms.delete(code);
    this.emptySinceMs.delete(code);
  }

  private forgetUnseatedDevices(): void {
    for (const deviceId of this.roomCodeByDevice.keys()) {
      if (!this.roomOf(deviceId)) this.roomCodeByDevice.delete(deviceId);
    }
  }
}
