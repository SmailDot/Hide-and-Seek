import { describe, expect, it, vi } from 'vitest';
import {
  MAX_ROOMS, ROOM_CREATION_WINDOW_MS, ROOM_CREATIONS_PER_WINDOW, RoomManager, ROOM_IDLE_TTL_MS,
} from '../src/engine/RoomManager.js';
import { emitted, fence, HUNT, mulberry32, T0 } from './helpers.js';

const auth = (id: string) => ({ deviceId: id, nickname: id, platform: 'web' as const });

describe('RoomManager', () => {
  it('create returns a room code and makes the creator host', () => {
    const m = new RoomManager(mulberry32(1));
    const r = m.create(auth('a'), { config: { geofence: fence } }, T0);
    expect(r).toMatchObject({ ok: true, data: { roomCode: expect.stringMatching(/^[A-HJ-NP-Z2-9]{6}$/) } });
    expect(m.roomOf('a')?.players.get('a')?.isHost).toBe(true);
  });
  it('create with joinAsReferee makes the creator a referee', () => {
    const m = new RoomManager();
    m.create(auth('a'), { joinAsReferee: true }, T0);
    expect(m.roomOf('a')?.players.get('a')?.role).toBe('REFEREE');
  });
  it('create rejects invalid config', () => {
    expect(new RoomManager().create(auth('a'), { config: { hidingDurationSec: 1 } }, T0)).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
  });
  it('join is case-insensitive and unknown codes are ROOM_NOT_FOUND', () => {
    const m = new RoomManager();
    const code = (m.create(auth('a'), {}, T0) as { data: { roomCode: string } }).data.roomCode;
    expect(m.join(auth('b'), { roomCode: code.toLowerCase() }, T0)).toEqual({ ok: true });
    expect(m.join(auth('c'), { roomCode: 'ZZZZZZ' }, T0)).toMatchObject({ ok: false, errorCode: 'ROOM_NOT_FOUND' });
  });
  it('joining a second room leaves the first', () => {
    const m = new RoomManager();
    const c1 = (m.create(auth('a'), {}, T0) as { data: { roomCode: string } }).data.roomCode;
    m.join(auth('b'), { roomCode: c1 }, T0);
    m.create(auth('b'), {}, T0);
    expect(m.rooms.get(c1)?.players.has('b')).toBe(false);
    expect(m.roomOf('b')?.code).not.toBe(c1);
  });
  it('destroys a room after 15 min with nobody online, not before', () => {
    const m = new RoomManager();
    const code = (m.create(auth('a'), {}, T0) as { data: { roomCode: string } }).data.roomCode;
    m.disconnect('a', T0);
    m.tick(T0 + 1);
    m.tick(T0 + ROOM_IDLE_TTL_MS);
    expect(m.rooms.has(code)).toBe(true);
    m.tick(T0 + 1 + ROOM_IDLE_TTL_MS);
    expect(m.rooms.has(code)).toBe(false);
    expect(m.roomOf('a')).toBeUndefined();
  });
  it('reconnect restores the seat and returns the room', () => {
    const m = new RoomManager();
    m.create(auth('a'), {}, T0);
    m.disconnect('a', T0);
    expect(m.reconnect('a', T0 + 10)?.players.get('a')?.isConnected).toBe(true);
  });
});

const codeOf = (result: { data?: { roomCode: string } }) => result.data!.roomCode;

describe('RoomManager edge cases', () => {
  it('measures idle time from the first tick that sees the room empty, so destruction is at most one tick late', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), {}, T0));
    m.disconnect('a', T0);
    m.tick(T0 + 60_000);
    m.tick(T0 + 60_000 + ROOM_IDLE_TTL_MS - 1);
    expect(m.rooms.has(code)).toBe(true);
    m.tick(T0 + 60_000 + ROOM_IDLE_TTL_MS);
    expect(m.rooms.has(code)).toBe(false);
    expect(m.seatedDeviceCount).toBe(0);
  });
  it('a player coming back online restarts the idle clock', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), { joinAsReferee: true }, T0));
    m.disconnect('a', T0);
    m.tick(T0 + 1);
    const back = T0 + 60_000;
    m.reconnect('a', back);
    m.tick(back);
    m.disconnect('a', back);
    m.tick(back + 1);
    m.tick(T0 + 1 + ROOM_IDLE_TTL_MS);
    expect(m.rooms.has(code)).toBe(true);
  });
  it('a room emptied by its last player stays joinable until the idle TTL reclaims it', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), {}, T0));
    m.leave('a', T0);
    expect(m.roomOf('a')).toBeUndefined();
    m.tick(T0 + 1);
    expect(m.rooms.get(code)?.players.size).toBe(0);
    m.tick(T0 + 1 + ROOM_IDLE_TTL_MS);
    expect(m.rooms.has(code)).toBe(false);
  });
  it('a failed join keeps the device in its current room', () => {
    const m = new RoomManager();
    const home = codeOf(m.create(auth('c'), {}, T0));
    const running = codeOf(m.create(auth('h'), { config: { geofence: fence } }, T0));
    m.join(auth('p'), { roomCode: running }, T0);
    expect(m.rooms.get(running)!.start('h', T0)).toEqual({ ok: true });
    expect(m.join(auth('c'), { roomCode: running }, T0)).toMatchObject({ ok: false, errorCode: 'GAME_ALREADY_STARTED' });
    expect(m.roomOf('c')?.code).toBe(home);
    expect(m.rooms.get(home)?.players.has('c')).toBe(true);
  });
  it('an invalid create keeps the device in its current room', () => {
    const m = new RoomManager();
    const home = codeOf(m.create(auth('a'), {}, T0));
    m.create(auth('a'), { config: { hidingDurationSec: 1 } }, T0);
    expect(m.roomOf('a')?.code).toBe(home);
    expect(m.rooms.size).toBe(1);
  });
  it('rejoining the room the device already sits in keeps its seat', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), {}, T0));
    expect(m.join(auth('a'), { roomCode: code }, T0)).toEqual({ ok: true });
    expect(m.roomOf('a')?.players.get('a')?.isHost).toBe(true);
  });
  it('rolePreference REFEREE joins as referee', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), {}, T0));
    m.join(auth('r'), { roomCode: code, rolePreference: 'REFEREE' }, T0);
    expect(m.roomOf('r')?.players.get('r')?.role).toBe('REFEREE');
  });
  it('a missing or non-string room code is ROOM_NOT_FOUND', () => {
    const m = new RoomManager();
    expect(m.join(auth('a'), {}, T0)).toMatchObject({ ok: false, errorCode: 'ROOM_NOT_FOUND' });
    expect(m.join(auth('a'), { roomCode: 42 }, T0)).toMatchObject({ ok: false, errorCode: 'ROOM_NOT_FOUND' });
  });
  it('a kicked device is no longer seated anywhere and cannot reconnect', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), {}, T0));
    m.join(auth('b'), { roomCode: code }, T0);
    m.rooms.get(code)!.refereeAction('a', { action: 'KICK', targetPlayerId: 'b' }, T0);
    expect(m.roomOf('b')).toBeUndefined();
    expect(m.reconnect('b', T0 + 1)).toBeUndefined();
    expect(m.rooms.get(code)?.players.has('b')).toBe(false);
  });
  it('a device swept from the lobby after the reconnect grace is no longer seated', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), {}, T0));
    m.join(auth('b'), { roomCode: code }, T0);
    m.disconnect('b', T0);
    m.tick(T0 + 180_000);
    expect(m.roomOf('b')).toBeUndefined();
    expect(m.roomOf('a')?.code).toBe(code);
  });
  it('a device leaving a running game for another room is eliminated there as LEFT and marked offline', () => {
    const m = new RoomManager(mulberry32(3));
    const running = codeOf(m.create(auth('h'), { config: { geofence: fence } }, T0));
    for (const id of ['p', 'q']) m.join(auth(id), { roomCode: running }, T0);
    const room = m.rooms.get(running)!;
    room.start('h', T0);
    room.drainEffects();
    m.create(auth('p'), {}, T0 + 1);
    expect(room.players.get('p')).toMatchObject({ status: 'ELIMINATED', isConnected: false });
    expect(emitted(room.drainEffects(), 'player:captured').map((e) => e.payload))
      .toContainEqual(expect.objectContaining({ victimId: 'p', reason: 'LEFT' }));
  });
  it('tick forgets a device kicked from its room', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), {}, T0));
    m.join(auth('b'), { roomCode: code }, T0);
    m.rooms.get(code)!.refereeAction('a', { action: 'KICK', targetPlayerId: 'b' }, T0);
    m.tick(T0 + 1);
    expect(m.seatedDeviceCount).toBe(1);
  });
  it('tick forgets a device swept from the lobby after the reconnect grace', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), {}, T0));
    m.join(auth('b'), { roomCode: code }, T0);
    m.disconnect('b', T0);
    m.tick(T0 + 180_000);
    expect(m.seatedDeviceCount).toBe(1);
  });
  it('tick forgets an absent device purged by a restart', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('h'), { config: { geofence: fence } }, T0));
    for (const id of ['p', 'q']) m.join(auth(id), { roomCode: code }, T0);
    const room = m.rooms.get(code)!;
    room.start('h', T0);
    m.disconnect('q', T0 + 1);
    room.refereeAction('h', { action: 'END_GAME' }, T0 + 2);
    expect(room.restart('h', T0 + 3)).toEqual({ ok: true });
    m.tick(T0 + 4);
    expect(room.players.has('q')).toBe(false);
    expect(m.seatedDeviceCount).toBe(2);
  });
  it('room codes are trimmed before lookup', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('a'), {}, T0));
    expect(m.join(auth('b'), { roomCode: ` ${code.toLowerCase()} ` }, T0)).toEqual({ ok: true });
  });
  it('reconnecting an unknown device returns undefined', () => {
    expect(new RoomManager().reconnect('ghost', T0)).toBeUndefined();
  });
  it('tick advances every room', () => {
    const m = new RoomManager();
    const code = codeOf(m.create(auth('h'), { config: { geofence: fence } }, T0));
    m.join(auth('p'), { roomCode: code }, T0);
    m.rooms.get(code)!.start('h', T0);
    m.tick(HUNT);
    expect(m.rooms.get(code)?.phase).toBe('HUNTING');
  });
  it('keeps ticking the other rooms when one room throws', () => {
    const m = new RoomManager();
    const broken = m.rooms.get(codeOf(m.create(auth('x'), {}, T0)))!;
    const code = codeOf(m.create(auth('h'), { config: { geofence: fence } }, T0));
    m.join(auth('p'), { roomCode: code }, T0);
    m.rooms.get(code)!.start('h', T0);
    broken.tick = () => { throw new Error('room exploded'); };
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      m.tick(HUNT);
      expect(m.rooms.get(code)?.phase).toBe('HUNTING');
      expect(logError).toHaveBeenCalledWith(expect.stringContaining(broken.code), expect.objectContaining({ message: 'room exploded' }));
    } finally {
      logError.mockRestore();
    }
  });
});

describe('RoomManager creation limits', () => {
  const createdBy = (m: RoomManager, deviceId: string, now: number) => m.create(auth(deviceId), {}, now);

  it(`lets one device create ${ROOM_CREATIONS_PER_WINDOW} rooms per window and refuses the next with RATE_LIMITED`, () => {
    const m = new RoomManager();
    for (let i = 0; i < ROOM_CREATIONS_PER_WINDOW; i++) expect(createdBy(m, 'a', T0 + i)).toMatchObject({ ok: true });
    expect(createdBy(m, 'a', T0 + ROOM_CREATIONS_PER_WINDOW)).toMatchObject({ ok: false, errorCode: 'RATE_LIMITED' });
  });
  it('lets the device create again once its oldest creation leaves the window', () => {
    const m = new RoomManager();
    for (let i = 0; i < ROOM_CREATIONS_PER_WINDOW; i++) createdBy(m, 'a', T0);
    expect(createdBy(m, 'a', T0 + ROOM_CREATION_WINDOW_MS)).toMatchObject({ ok: true });
  });
  it('limits each device independently', () => {
    const m = new RoomManager();
    for (let i = 0; i < ROOM_CREATIONS_PER_WINDOW; i++) createdBy(m, 'a', T0);
    expect(createdBy(m, 'b', T0)).toMatchObject({ ok: true });
  });
  it('does not count creations refused for an invalid config', () => {
    const m = new RoomManager();
    for (let i = 0; i < ROOM_CREATIONS_PER_WINDOW; i++) m.create(auth('a'), { config: 'bad' }, T0);
    expect(createdBy(m, 'a', T0)).toMatchObject({ ok: true });
  });
  it(`refuses new rooms with RATE_LIMITED once the server holds ${MAX_ROOMS}`, () => {
    const m = new RoomManager(mulberry32(7));
    for (let i = 0; i < MAX_ROOMS; i++) createdBy(m, `device-${i}`, T0);
    expect(m.rooms.size).toBe(MAX_ROOMS);
    expect(createdBy(m, 'late', T0)).toMatchObject({ ok: false, errorCode: 'RATE_LIMITED', message: expect.stringMatching(/capacity/) });
  });
  it('forgets a device creation history once it is older than the window', () => {
    const m = new RoomManager();
    createdBy(m, 'a', T0);
    m.tick(T0 + ROOM_CREATION_WINDOW_MS - 1);
    expect(m.trackedCreatorCount).toBe(1);
    m.tick(T0 + ROOM_CREATION_WINDOW_MS);
    expect(m.trackedCreatorCount).toBe(0);
  });
});
