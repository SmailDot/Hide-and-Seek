import { describe, expect, it } from 'vitest';
import { makeRoom, startedRoom, T0 } from './helpers.js';

const join = (room: ReturnType<typeof makeRoom>, id: string, asReferee = false, now = T0) =>
  room.join({ deviceId: id, nickname: id.toUpperCase(), platform: 'android' }, asReferee, now);

describe('Room lobby', () => {
  it('first joiner becomes host, later joiners do not', () => {
    const room = makeRoom({ players: 2 });
    expect(room.players.get('p0')?.isHost).toBe(true);
    expect(room.players.get('p1')?.isHost).toBe(false);
  });
  it('players join as HUMAN/ALIVE, referees as REFEREE', () => {
    const room = makeRoom({ players: 1, referees: 1 });
    expect(room.players.get('p0')).toMatchObject({ role: 'HUMAN', status: 'ALIVE', isConnected: true });
    expect(room.players.get('r0')?.role).toBe('REFEREE');
  });
  it('rejects the 31st member with ROOM_FULL', () => {
    const room = makeRoom({ players: 30 });
    expect(join(room, 'late')).toMatchObject({ ok: false, errorCode: 'ROOM_FULL' });
  });
  it('rejects new players once the game started but admits referees', () => {
    const room = startedRoom();
    expect(join(room, 'late')).toMatchObject({ ok: false, errorCode: 'GAME_ALREADY_STARTED' });
    expect(join(room, 'ref', true)).toEqual({ ok: true });
  });
  it('re-joining with a known deviceId reconnects instead of adding a seat', () => {
    const room = makeRoom({ players: 2 });
    room.setConnected('p1', false, T0);
    expect(join(room, 'p1')).toEqual({ ok: true });
    expect(room.players.size).toBe(2);
    expect(room.players.get('p1')?.isConnected).toBe(true);
  });
  it('re-joining updates the nickname', () => {
    const room = makeRoom({ players: 2 });
    room.join({ deviceId: 'p1', nickname: 'Renamed', platform: 'web' }, false, T0);
    expect(room.players.get('p1')?.nickname).toBe('Renamed');
  });
  it('leaving in the lobby removes the seat', () => {
    const room = makeRoom({ players: 2 });
    room.leave('p1', T0);
    expect(room.players.has('p1')).toBe(false);
  });
  it('host leaving hands host to the earliest connected referee before players', () => {
    const room = makeRoom({ players: 3, referees: 1 });
    room.leave('p0', T0);
    expect(room.players.get('r0')?.isHost).toBe(true);
  });
  it('host leaving with no referee hands host to the earliest joined player', () => {
    const room = makeRoom({ players: 3 });
    room.leave('p0', T0);
    expect(room.players.get('p1')?.isHost).toBe(true);
    expect(room.players.get('p2')?.isHost).toBe(false);
  });
  it('host transfer skips disconnected candidates', () => {
    const room = makeRoom({ players: 3 });
    room.setConnected('p1', false, T0);
    room.leave('p0', T0);
    expect(room.players.get('p1')?.isHost).toBe(false);
    expect(room.players.get('p2')?.isHost).toBe(true);
  });
  it('a joiner becomes host when the room has no host', () => {
    const room = makeRoom({ players: 1 });
    room.leave('p0', T0);
    join(room, 'fresh');
    expect(room.players.get('fresh')?.isHost).toBe(true);
  });
  it('updateConfig: only the host may change config', () => {
    const room = makeRoom({ players: 2 });
    expect(room.updateConfig('p1', { hidingDurationSec: 60 })).toMatchObject({ ok: false, errorCode: 'UNAUTHORIZED' });
    expect(room.updateConfig('p0', { hidingDurationSec: 60 })).toEqual({ ok: true });
    expect(room.config.hidingDurationSec).toBe(60);
  });
  it('updateConfig: invalid values are rejected and config is unchanged', () => {
    const room = makeRoom({ players: 2 });
    expect(room.updateConfig('p0', { hidingDurationSec: 1 })).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
    expect(room.config.hidingDurationSec).toBe(180);
  });
  it('updateConfig: not allowed after start', () => {
    const room = startedRoom();
    expect(room.updateConfig('p0', { hidingDurationSec: 60 })).toMatchObject({ ok: false, errorCode: 'GAME_ALREADY_STARTED' });
  });
  it('a lobby player disconnected for 180 s is removed', () => {
    const room = makeRoom({ players: 2 });
    room.setConnected('p1', false, T0);
    room.tick(T0 + 179_999);
    expect(room.players.has('p1')).toBe(true);
    room.tick(T0 + 180_000);
    expect(room.players.has('p1')).toBe(false);
  });
  it('host disconnected for 60 s loses host to a connected player', () => {
    const room = makeRoom({ players: 2 });
    room.setConnected('p0', false, T0);
    room.tick(T0 + 59_999);
    expect(room.players.get('p0')?.isHost).toBe(true);
    room.tick(T0 + 60_000);
    expect(room.players.get('p1')?.isHost).toBe(true);
    expect(room.players.get('p0')?.isHost).toBe(false);
  });
  it('reconnecting before the deadline cancels the lobby removal', () => {
    const room = makeRoom({ players: 2 });
    room.setConnected('p1', false, T0);
    room.setConnected('p1', true, T0 + 100_000);
    room.tick(T0 + 180_000);
    expect(room.players.get('p1')).toMatchObject({ isConnected: true, disconnectedAtMs: null });
  });
  it('state changes mark the room dirty', () => {
    const room = makeRoom({ players: 2 });
    room.dirty = false;
    room.setConnected('p1', false, T0);
    expect(room.dirty).toBe(true);
  });
});
