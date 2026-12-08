import { describe, expect, it } from 'vitest';
import { buildRoomState } from '../src/engine/visibility.js';
import { HUNT, huntingRoom, move } from './helpers.js';

const T = HUNT + 1000;
function scene() {
  const room = huntingRoom({ players: 4, referees: 1, config: { captureMode: 'ELIMINATION' } });
  for (const [id, m] of [['p0', 0], ['p1', 10], ['p2', 20], ['p3', 30], ['r0', 0]] as const) move(room, id, m, T);
  room.attemptCapture('p0', room.captureCodeFor('p3')!.pin4, T);
  move(room, 'p0', 220, T + 1000);
  return room;
}
const view = (room: ReturnType<typeof scene>, viewer: string, now = T + 1000) =>
  Object.fromEntries(buildRoomState(room, viewer, now).players.map((p) => [p.playerId, p]));

const RADAR_AT = HUNT + 180_000;
const RADAR_ENDS = RADAR_AT + 12_000;

describe('buildRoomState visibility', () => {
  it('humans see living human teammates but never ghost positions or ghost OOB', () => {
    const v = view(scene(), 'p1');
    expect(v.p2.location).not.toBeNull();
    expect(v.p3.location).toBeNull();
    expect(v.p0.location).toBeNull();
    expect(v.p0).toMatchObject({ role: 'GHOST', isOutOfBounds: false, oobDeadlineMs: null });
  });
  it('ghosts see no human positions outside radar', () => {
    expect(view(scene(), 'p0').p1.location).toBeNull();
  });
  it('ghosts see living human positions during radar', () => {
    const room = scene();
    room.tick(HUNT + 180_000);
    const v = view(room, 'p0', HUNT + 180_001);
    expect(v.p1.location).not.toBeNull();
    expect(v.p3.location).toBeNull();
  });
  it('referees see everyone including OOB and flags', () => {
    const v = view(scene(), 'r0');
    expect(Object.values(v).every((p) => p.location !== null)).toBe(true);
    expect(v.p0.isOutOfBounds).toBe(true);
  });
  it('anti-cheat flags are shown only to referees, host and the suspect', () => {
    const room = scene();
    move(room, 'p2', 20, T + 5000, 10, true);
    expect(view(room, 'p1', T + 5000).p2.antiCheatFlag).toBe('NONE');
    expect(view(room, 'p0', T + 5000).p2.antiCheatFlag).toBe('MOCK_LOCATION');
    expect(view(room, 'p2', T + 5000).p2.antiCheatFlag).toBe('MOCK_LOCATION');
  });
  it('carries timing fields and selfPlayerId; PAUSED exposes remaining time instead of an end time', () => {
    const room = scene();
    expect(buildRoomState(room, 'p1', T)).toMatchObject({ roomCode: 'ABCDEF', phase: 'HUNTING', serverTimeMs: T, selfPlayerId: 'p1', phaseRemainingMs: null });
    room.refereeAction('r0', { action: 'PAUSE' }, T + 2000);
    expect(buildRoomState(room, 'p1', T + 3000)).toMatchObject({
      phase: 'PAUSED', pausedPhase: 'HUNTING', phaseEndsAtMs: null, phaseRemainingMs: HUNT + 1_800_000 - (T + 2000),
    });
  });

  it('a host who is a player gets no god view of the other team', () => {
    const room = huntingRoom({ players: 3, ghosts: ['p1'] });
    move(room, 'p0', 0, T);
    move(room, 'p1', 220, T);
    const v = view(room, 'p0', T);
    expect(v.p0).toMatchObject({ isHost: true, role: 'HUMAN' });
    expect(v.p1).toMatchObject({ location: null, isOutOfBounds: false, oobDeadlineMs: null });
  });
  it('humans see an out-of-bounds teammate and their deadline', () => {
    const room = scene();
    move(room, 'p2', 220, T + 2000);
    expect(view(room, 'p1', T + 2000).p2).toMatchObject({ isOutOfBounds: true, oobDeadlineMs: T + 2000 + 15_000 });
  });
  it('exposes exactly the PlayerPublicState fields and no engine internals', () => {
    const [player] = buildRoomState(scene(), 'r0', T + 1000).players;
    expect(Object.keys(player).sort()).toEqual([
      'antiCheatFlag', 'captureCount', 'isConnected', 'isHost', 'isOutOfBounds', 'location', 'nickname',
      'oobDeadlineMs', 'platform', 'playerId', 'role', 'status',
    ]);
  });
  it('ghosts still see the last location of a disconnected living human during radar', () => {
    const room = scene();
    room.setConnected('p1', false, T + 2000);
    room.tick(RADAR_AT);
    expect(view(room, 'p0', RADAR_AT + 1).p1).toMatchObject({ isConnected: false, location: expect.objectContaining({ accuracy: 10 }) });
  });
  it('reports the radar end only while the reveal is active', () => {
    const room = scene();
    expect(buildRoomState(room, 'p0', T + 1000).radarActiveUntilMs).toBeNull();
    room.tick(RADAR_AT);
    expect(buildRoomState(room, 'p0', RADAR_AT + 1).radarActiveUntilMs).toBe(RADAR_ENDS);
    expect(buildRoomState(room, 'p0', RADAR_ENDS).radarActiveUntilMs).toBeNull();
  });
  it('hides human positions from ghosts once the reveal has expired, even before the next tick', () => {
    const room = scene();
    room.tick(RADAR_AT);
    expect(view(room, 'p0', RADAR_ENDS).p1.location).toBeNull();
  });
  it('referees see anti-cheat flags', () => {
    const room = scene();
    move(room, 'p2', 20, T + 5000, 10, true);
    expect(view(room, 'r0', T + 5000).p2.antiCheatFlag).toBe('MOCK_LOCATION');
  });
  it('neither humans nor ghosts see a referee location', () => {
    const room = scene();
    expect(view(room, 'p1').r0.location).toBeNull();
    expect(view(room, 'p0').r0.location).toBeNull();
  });
  it('ghosts never see a human out-of-bounds status or deadline', () => {
    const room = scene();
    move(room, 'p2', 220, T + 2000);
    expect(view(room, 'p0', T + 2000).p2).toMatchObject({ isOutOfBounds: false, oobDeadlineMs: null });
  });
  it('pausing during a radar reveal hides humans from ghosts and reports no active radar', () => {
    const room = scene();
    room.tick(RADAR_AT);
    room.refereeAction('r0', { action: 'PAUSE' }, RADAR_AT + 1);
    const state = buildRoomState(room, 'p0', RADAR_AT + 2);
    expect(state.radarActiveUntilMs).toBeNull();
    expect(state.players.find((p) => p.playerId === 'p1')?.location).toBeNull();
  });
  it('a captured human still sees their own location', () => {
    expect(view(scene(), 'p3').p3.location).not.toBeNull();
  });
  it('a captured human sees no living teammate location or boundary status', () => {
    const room = scene();
    move(room, 'p2', 220, T + 2000);
    const v = view(room, 'p3', T + 2000);
    expect(v.p3.status).toBe('CAPTURED');
    expect(v.p1.location).toBeNull();
    expect(v.p2).toMatchObject({ location: null, isOutOfBounds: false, oobDeadlineMs: null });
  });
  it('a human eliminated for staying out of bounds sees no teammate location but still sees their own', () => {
    const room = huntingRoom({ players: 4, config: { oobPenalty: 'ELIMINATE' } });
    for (const [id, north] of [['p1', 10], ['p2', 20], ['p3', 220]] as const) move(room, id, north, T);
    room.tick(T + 15_000);
    const v = view(room, 'p3', T + 15_000);
    expect(v.p3.status).toBe('ELIMINATED');
    expect(v.p3.location).not.toBeNull();
    expect(v.p1.location).toBeNull();
  });
  it('reports no next radar pulse while PAUSED', () => {
    const room = scene();
    room.refereeAction('r0', { action: 'PAUSE' }, T + 2000);
    expect(buildRoomState(room, 'p1', T + 3000).nextRadarAtMs).toBeNull();
  });
  it('an ENDED room reports no phase deadline, pause or radar timing', () => {
    const room = scene();
    room.refereeAction('r0', { action: 'END_GAME' }, T + 2000);
    expect(buildRoomState(room, 'p1', T + 3000)).toMatchObject({
      phase: 'ENDED', pausedPhase: null, phaseEndsAtMs: null, phaseRemainingMs: null, nextRadarAtMs: null, radarActiveUntilMs: null,
    });
  });
});
