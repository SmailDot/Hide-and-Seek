import { describe, expect, it } from 'vitest';
import { at, emitted, HUNT, huntingRoom, makeRoom, move, startedRoom, T0 } from './helpers.js';

describe('Room location + geofence (r=200, buffer=15)', () => {
  it('stores the latest location', () => {
    const room = startedRoom();
    move(room, 'p1', 50, T0 + 1000);
    expect(room.players.get('p1')?.location).toMatchObject({ accuracy: 10, updatedAtMs: T0 + 1000 });
  });
  it('drops updates arriving < 500 ms after the last accepted one', () => {
    const room = startedRoom();
    move(room, 'p1', 50, T0 + 1000);
    move(room, 'p1', 60, T0 + 1499);
    expect(room.players.get('p1')?.location?.updatedAtMs).toBe(T0 + 1000);
  });
  it('a human beyond radius+buffer goes out of bounds with a grace deadline', () => {
    const room = startedRoom();
    move(room, 'p1', 220, T0 + 1000);
    expect(room.players.get('p1')).toMatchObject({ isOutOfBounds: true, oobDeadlineMs: T0 + 16_000 });
    expect(emitted(room.drainEffects(), 'player:oob_warning')).toEqual([
      { type: 'emit', to: ['p1'], event: 'player:oob_warning', payload: { isOutOfBounds: true, deadlineMs: T0 + 16_000 } },
    ]);
  });
  it('inside the buffer band is not out of bounds', () => {
    const room = startedRoom();
    move(room, 'p1', 210, T0 + 1000);
    expect(room.players.get('p1')?.isOutOfBounds).toBe(false);
  });
  it('inaccurate fixes (> 50 m) never trigger OOB', () => {
    const room = startedRoom();
    move(room, 'p1', 500, T0 + 1000, 60);
    expect(room.players.get('p1')?.isOutOfBounds).toBe(false);
  });
  it('an accurate fix back inside clears OOB', () => {
    const room = startedRoom();
    move(room, 'p1', 220, T0 + 1000);
    move(room, 'p1', 100, T0 + 3000);
    expect(room.players.get('p1')).toMatchObject({ isOutOfBounds: false, oobDeadlineMs: null });
  });
  it('an inaccurate fix back inside does NOT clear OOB', () => {
    const room = startedRoom();
    move(room, 'p1', 220, T0 + 1000);
    move(room, 'p1', 100, T0 + 3000, 60);
    expect(room.players.get('p1')?.isOutOfBounds).toBe(true);
  });
  it('grace expiry converts the human to a ghost (CONVERT_TO_GHOST)', () => {
    const room = startedRoom({ players: 3 });
    move(room, 'p1', 220, T0 + 1000);
    room.drainEffects();
    room.tick(T0 + 16_000);
    expect(room.players.get('p1')).toMatchObject({ role: 'GHOST', status: 'ALIVE', isOutOfBounds: false });
    expect(emitted(room.drainEffects(), 'player:captured')[0].payload).toMatchObject({ victimId: 'p1', reason: 'OOB_TIMEOUT', captorId: null });
  });
  it('grace expiry eliminates the human (ELIMINATE)', () => {
    const room = startedRoom({ players: 3, config: { oobPenalty: 'ELIMINATE' } });
    move(room, 'p1', 220, T0 + 1000);
    room.tick(T0 + 16_000);
    expect(room.players.get('p1')).toMatchObject({ role: 'HUMAN', status: 'ELIMINATED' });
  });
  it('a ghost out of bounds is warned without deadline, referees alerted, never penalised', () => {
    const room = startedRoom({ referees: 1 });
    move(room, 'p0', 220, T0 + 1000);
    const fx = room.drainEffects();
    expect(room.players.get('p0')).toMatchObject({ isOutOfBounds: true, oobDeadlineMs: null });
    expect(emitted(fx, 'anticheat:alert')[0]).toMatchObject({ to: expect.arrayContaining(['r0']), payload: { flag: 'GHOST_OUT_OF_BOUNDS' } });
    room.tick(T0 + 60_000);
    expect(room.players.get('p0')).toMatchObject({ role: 'GHOST', status: 'ALIVE' });
  });
  it('no OOB checks in the lobby', () => {
    const room = makeRoom();
    move(room, 'p1', 500, T0 + 1000);
    expect(room.players.get('p1')?.isOutOfBounds).toBe(false);
  });
  it('isMock flags MOCK_LOCATION, alerts referee+host+suspect, then ignores further fixes', () => {
    const room = startedRoom({ referees: 1 });
    move(room, 'p1', 10, T0 + 1000, 10, true);
    const [alert] = emitted(room.drainEffects(), 'anticheat:alert');
    expect(alert.to).toEqual(expect.arrayContaining(['r0', 'p0', 'p1']));
    expect(alert.payload).toMatchObject({ suspectId: 'p1', flag: 'MOCK_LOCATION' });
    move(room, 'p1', 900, T0 + 5000);
    expect(room.players.get('p1')).toMatchObject({ antiCheatFlag: 'MOCK_LOCATION', isOutOfBounds: false });
  });
  it('two consecutive over-speed segments flag SPEED_EXCEEDED once', () => {
    const room = huntingRoom({ referees: 1 });
    move(room, 'p1', 0, HUNT + 1000);
    move(room, 'p1', 100, HUNT + 3000);
    move(room, 'p1', 200, HUNT + 5000);
    move(room, 'p1', 300, HUNT + 7000, 60);
    const alerts = emitted(room.drainEffects(), 'anticheat:alert').filter((a) => (a.payload as { flag: string }).flag === 'SPEED_EXCEEDED');
    expect(alerts).toHaveLength(1);
    expect(room.players.get('p1')?.antiCheatFlag).toBe('SPEED_EXCEEDED');
  });
  it('accumulates distance from accurate fixes during the game', () => {
    const room = startedRoom();
    move(room, 'p1', 0, T0 + 1000);
    move(room, 'p1', 30, T0 + 20_000);
    move(room, 'p1', 60, T0 + 40_000, 80);
    expect(room.players.get('p1')?.distanceMeters).toBeCloseTo(30, 0);
  });
});

describe('Room location: additional guarantees', () => {
  const GAME_END = HUNT + 1_800_000;
  const eventsOf = (room: ReturnType<typeof makeRoom>) =>
    room.drainEffects().map((e) => (e.type === 'emit' ? e.event : e.type));

  it('ignores updates from unknown players', () => {
    const room = startedRoom();
    move(room, 'ghost-of-nobody', 500, T0 + 1000);
    expect(room.players.has('ghost-of-nobody')).toBe(false);
    expect(room.drainEffects()).toEqual([]);
  });
  it('rate-limits by server time, not the client timestamp', () => {
    const room = startedRoom();
    move(room, 'p1', 50, T0 + 1000);
    room.updateLocation('p1', { ...at(60), accuracy: 10, isMock: false, timestampMs: T0 + 99_000 }, T0 + 1200);
    expect(room.players.get('p1')?.location?.updatedAtMs).toBe(T0 + 1000);
  });
  it('an accurate fix back inside sends a cleared warning to that player only', () => {
    const room = startedRoom();
    move(room, 'p1', 220, T0 + 1000);
    room.drainEffects();
    move(room, 'p1', 100, T0 + 3000);
    expect(emitted(room.drainEffects(), 'player:oob_warning')).toEqual([
      { type: 'emit', to: ['p1'], event: 'player:oob_warning', payload: { isOutOfBounds: false, deadlineMs: null } },
    ]);
  });
  it('referees are exempt from the fence', () => {
    const room = startedRoom({ referees: 1 });
    move(room, 'r0', 500, T0 + 1000);
    expect(room.players.get('r0')?.isOutOfBounds).toBe(false);
    expect(room.drainEffects()).toEqual([]);
  });
  it('an eliminated player is no longer fenced', () => {
    const room = startedRoom({ players: 3, config: { oobPenalty: 'ELIMINATE' } });
    move(room, 'p1', 220, T0 + 1000);
    room.tick(T0 + 16_000);
    room.drainEffects();
    move(room, 'p1', 100, T0 + 17_000);
    move(room, 'p1', 400, T0 + 18_000);
    expect(room.players.get('p1')?.isOutOfBounds).toBe(false);
    expect(emitted(room.drainEffects(), 'player:oob_warning')).toEqual([]);
  });
  it('grace expiry revokes the converted player\'s capture code', () => {
    const room = startedRoom({ players: 3 });
    move(room, 'p1', 220, T0 + 1000);
    room.tick(T0 + 16_000);
    expect(room.captureCodeFor('p1')).toBeNull();
  });
  it('converting the last human by OOB ends the game ALL_HUMANS_CAUGHT', () => {
    const room = startedRoom({ players: 2 });
    move(room, 'p1', 220, T0 + 1000);
    room.drainEffects();
    room.tick(T0 + 16_000);
    const fx = room.drainEffects();
    expect(fx.map((e) => (e.type === 'emit' ? e.event : e.type))).toEqual(['player:oob_warning', 'player:captured', 'game:ended']);
    expect(emitted(fx, 'game:ended')[0].payload).toMatchObject({ winner: 'GHOST', reason: 'ALL_HUMANS_CAUGHT' });
  });
  it('an OOB deadline landing on the time-up tick lets time-up win and emits only game:ended', () => {
    const room = huntingRoom({ players: 2 });
    room.tick(GAME_END - 20_000);
    move(room, 'p1', 220, GAME_END - 15_000);
    room.drainEffects();
    room.tick(GAME_END);
    expect(eventsOf(room)).toEqual(['game:ended']);
    expect(room.players.get('p1')).toMatchObject({ role: 'HUMAN', status: 'ALIVE' });
  });
  it('a mock alert from the host reaches each recipient once', () => {
    const room = startedRoom({ referees: 1 });
    move(room, 'p0', 10, T0 + 1000, 10, true);
    const [alert] = emitted(room.drainEffects(), 'anticheat:alert');
    expect([...(alert.to as string[])].sort()).toEqual(['p0', 'r0']);
    expect(room.dirty).toBe(true);
  });
  it('a speed alert goes to referees and host but not the suspect', () => {
    const room = huntingRoom({ referees: 1 });
    move(room, 'p1', 0, HUNT + 1000);
    move(room, 'p1', 100, HUNT + 3000);
    move(room, 'p1', 200, HUNT + 5000);
    const [alert] = emitted(room.drainEffects(), 'anticheat:alert');
    expect([...(alert.to as string[])].sort()).toEqual(['p0', 'r0']);
  });
  it('does not flag speed in the lobby', () => {
    const room = makeRoom({ referees: 1 });
    move(room, 'p1', 0, T0 + 1000);
    move(room, 'p1', 100, T0 + 3000);
    move(room, 'p1', 200, T0 + 5000);
    expect(room.players.get('p1')?.antiCheatFlag).toBe('NONE');
    expect(room.drainEffects()).toEqual([]);
  });
  it('does not accumulate distance in the lobby', () => {
    const room = makeRoom();
    move(room, 'p1', 0, T0 + 1000);
    move(room, 'p1', 30, T0 + 20_000);
    expect(room.players.get('p1')?.distanceMeters).toBe(0);
  });
  it('keeps the previous speed when the tracker gives no reading', () => {
    const room = huntingRoom();
    move(room, 'p1', 0, HUNT + 1000);
    move(room, 'p1', 10, HUNT + 3000);
    move(room, 'p1', 20, HUNT + 5000, 40);
    expect(room.players.get('p1')?.location?.speedKmh).toBeCloseTo(18, 0);
  });
});

describe('Room location: review fixes', () => {
  const GAME_END = HUNT + 1_800_000;
  const pickP0AsGhost = { allowManualGhostPick: true, selectedGhostIds: ['p0'], initialGhostCount: 1 };
  const clearedWarningTo = (id: string) =>
    ({ type: 'emit', to: [id], event: 'player:oob_warning', payload: { isOutOfBounds: false, deadlineMs: null } });

  it('a mock flag raised in the lobby survives the game start', () => {
    const room = makeRoom({ config: pickP0AsGhost });
    move(room, 'p1', 10, T0 + 1000, 10, true);
    room.start('p0', T0 + 2000);
    move(room, 'p1', 50, T0 + 3000);
    expect(room.players.get('p1')).toMatchObject({ antiCheatFlag: 'MOCK_LOCATION', location: null });
  });
  it('a late tick still applies an OOB deadline that fell before the game end', () => {
    const room = huntingRoom({ players: 2 });
    move(room, 'p1', 220, GAME_END - 25_000);
    room.drainEffects();
    room.tick(GAME_END + 1000);
    expect(room.players.get('p1')).toMatchObject({ role: 'GHOST', status: 'ALIVE' });
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'GHOST', reason: 'ALL_HUMANS_CAUGHT' });
  });
  it('the CONVERT_TO_GHOST penalty tells the player the OOB warning is over', () => {
    const room = startedRoom({ players: 3 });
    move(room, 'p1', 220, T0 + 1000);
    room.drainEffects();
    room.tick(T0 + 16_000);
    expect(emitted(room.drainEffects(), 'player:oob_warning')).toEqual([clearedWarningTo('p1')]);
  });
  it('the ELIMINATE penalty clears OOB and tells the player the warning is over', () => {
    const room = startedRoom({ players: 3, config: { oobPenalty: 'ELIMINATE' } });
    move(room, 'p1', 220, T0 + 1000);
    room.drainEffects();
    room.tick(T0 + 16_000);
    expect(room.players.get('p1')).toMatchObject({ isOutOfBounds: false, oobDeadlineMs: null });
    expect(emitted(room.drainEffects(), 'player:oob_warning')).toEqual([clearedWarningTo('p1')]);
  });
  it('leaving while out of bounds clears OOB and tells the player the warning is over', () => {
    const room = startedRoom({ players: 3 });
    move(room, 'p1', 220, T0 + 1000);
    room.drainEffects();
    room.leave('p1', T0 + 2000);
    expect(room.players.get('p1')).toMatchObject({ status: 'ELIMINATED', isOutOfBounds: false, oobDeadlineMs: null });
    expect(emitted(room.drainEffects(), 'player:oob_warning')).toEqual([clearedWarningTo('p1')]);
  });
  it('leaving while in bounds sends no OOB warning', () => {
    const room = startedRoom({ players: 3 });
    room.leave('p1', T0 + 2000);
    expect(emitted(room.drainEffects(), 'player:oob_warning')).toEqual([]);
  });
  it('referees are never speed-flagged', () => {
    const room = huntingRoom({ referees: 1 });
    move(room, 'r0', 0, HUNT + 1000);
    move(room, 'r0', 100, HUNT + 3000);
    move(room, 'r0', 200, HUNT + 5000);
    expect(room.players.get('r0')?.antiCheatFlag).toBe('NONE');
    expect(emitted(room.drainEffects(), 'anticheat:alert')).toEqual([]);
  });
  it('the first in-game fix does not add distance from a lobby fix', () => {
    const room = makeRoom({ config: pickP0AsGhost });
    move(room, 'p1', 0, T0 + 1000);
    room.start('p0', T0 + 2000);
    move(room, 'p1', 30, T0 + 20_000);
    expect(room.players.get('p1')?.distanceMeters).toBe(0);
  });
  it('does not accumulate distance while paused', () => {
    const room = huntingRoom();
    move(room, 'p1', 0, HUNT + 1000);
    room.refereeAction('p0', { action: 'PAUSE' }, HUNT + 1000);
    move(room, 'p1', 30, HUNT + 20_000);
    expect(room.players.get('p1')?.distanceMeters).toBe(0);
  });
  it('a further speed breach after SPEED_EXCEEDED raises no new alert', () => {
    const room = huntingRoom({ referees: 1 });
    [0, 100, 200, 300, 400].forEach((north, i) => move(room, 'p1', north, HUNT + 1000 + i * 2000));
    expect(emitted(room.drainEffects(), 'anticheat:alert')).toHaveLength(1);
  });
  it('a precise fix after an imprecise one adds no distance', () => {
    const room = startedRoom();
    move(room, 'p1', 0, T0 + 1000);
    move(room, 'p1', 30, T0 + 20_000, 80);
    move(room, 'p1', 60, T0 + 40_000);
    expect(room.players.get('p1')?.distanceMeters).toBe(0);
  });
  it('accepts a fix exactly 500 ms after the last accepted one', () => {
    const room = startedRoom();
    move(room, 'p1', 50, T0 + 1000);
    move(room, 'p1', 60, T0 + 1500);
    expect(room.players.get('p1')?.location?.updatedAtMs).toBe(T0 + 1500);
  });
});

describe('Room location: OOB across the HIDING → HUNTING boundary', () => {
  it('an OOB deadline past the hiding end still applies on one stalled tick beyond the game end', () => {
    const room = startedRoom({ players: 2 });
    move(room, 'p1', 220, HUNT - 5000);
    room.drainEffects();
    room.tick(HUNT + 1_800_000 + 5000);
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'GHOST', reason: 'ALL_HUMANS_CAUGHT' });
  });
});
