import { describe, expect, it } from 'vitest';
import { emitted, HUNT, huntingRoom, makeRoom, startedRoom, T0 } from './helpers.js';

describe('Room start', () => {
  it('only the host can start', () => {
    expect(makeRoom().start('p1', T0)).toMatchObject({ ok: false, errorCode: 'UNAUTHORIZED' });
  });
  it('needs at least 2 non-referee players', () => {
    expect(makeRoom({ players: 1, referees: 3 }).start('p0', T0)).toMatchObject({ ok: false, errorCode: 'NOT_ENOUGH_PLAYERS' });
  });
  it('needs a geofence', () => {
    const room = makeRoom({ config: { geofence: null } });
    expect(room.start('p0', T0)).toMatchObject({ ok: false, errorCode: 'INVALID_GEOFENCE' });
  });
  it('needs fewer ghosts than players', () => {
    const room = makeRoom({ players: 2, config: { initialGhostCount: 2 } });
    expect(room.start('p0', T0)).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
  });
  it('manual pick must name exactly initialGhostCount valid players', () => {
    const room = makeRoom({ config: { allowManualGhostPick: true, selectedGhostIds: ['nobody'] } });
    expect(room.start('p0', T0)).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
  });
  it('manual pick rejects duplicate ids', () => {
    const room = makeRoom({ players: 4, config: { allowManualGhostPick: true, initialGhostCount: 2, selectedGhostIds: ['p1', 'p1'] } });
    expect(room.start('p0', T0)).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
  });
  it('manual pick rejects a referee id', () => {
    const room = makeRoom({ referees: 1, config: { allowManualGhostPick: true, selectedGhostIds: ['r0'] } });
    expect(room.start('p0', T0)).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
  });
  it('manual pick rejects a missing selection', () => {
    const room = makeRoom({ config: { allowManualGhostPick: true } });
    expect(room.start('p0', T0)).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
  });
  it('a rejected start leaves the room in LOBBY', () => {
    const room = makeRoom({ config: { geofence: null } });
    room.start('p0', T0);
    expect(room.phase).toBe('LOBBY');
  });
  it('random assignment produces exactly initialGhostCount ghosts and leaves referees alone', () => {
    const room = makeRoom({ players: 5, referees: 1, config: { initialGhostCount: 2 } });
    expect(room.start('p0', T0)).toEqual({ ok: true });
    const roles = [...room.players.values()].map((p) => p.role);
    expect(roles.filter((r) => r === 'GHOST')).toHaveLength(2);
    expect(roles.filter((r) => r === 'HUMAN')).toHaveLength(3);
    expect(room.players.get('r0')?.role).toBe('REFEREE');
  });
  it('manual pick assigns exactly the selected ghosts and records initialRole', () => {
    const room = startedRoom({ players: 4, ghosts: ['p2', 'p3'] });
    expect(room.players.get('p2')).toMatchObject({ role: 'GHOST', initialRole: 'GHOST' });
    expect(room.players.get('p3')).toMatchObject({ role: 'GHOST', initialRole: 'GHOST' });
    expect(room.players.get('p0')).toMatchObject({ role: 'HUMAN', initialRole: 'HUMAN' });
  });
  it('resets per-round stats on start', () => {
    const room = makeRoom({ config: { allowManualGhostPick: true, selectedGhostIds: ['p0'] } });
    Object.assign(room.players.get('p1')!, {
      status: 'ELIMINATED', isOutOfBounds: true, oobDeadlineMs: 5, antiCheatFlag: 'SPEED_EXCEEDED',
      captureCount: 3, survivalMs: 9, distanceMeters: 7,
    });
    room.start('p0', T0);
    expect(room.players.get('p1')).toMatchObject({
      status: 'ALIVE', isOutOfBounds: false, oobDeadlineMs: null, antiCheatFlag: 'NONE',
      captureCount: 0, survivalMs: 0, distanceMeters: 0,
    });
  });
  it('enters HIDING with the hiding deadline and sends each human a capture code', () => {
    const room = makeRoom({ config: { allowManualGhostPick: true, selectedGhostIds: ['p0'] } });
    room.start('p0', T0);
    expect(room.phase).toBe('HIDING');
    expect(room.phaseEndsAtMs).toBe(T0 + 180_000);
    const codes = emitted(room.drainEffects(), 'player:capture_code');
    expect(codes.map((e) => e.to).sort()).toEqual([['p1'], ['p2']]);
    expect(codes[0].payload).toMatchObject({ pin4: expect.stringMatching(/^\d{4}$/), expiresAtMs: T0 + 120_000 });
  });
  it('capture code QR payload names the room, the player and the PIN', () => {
    const room = startedRoom();
    const code = room.captureCodeFor('p1');
    expect(code?.qrPayload).toBe(`CTAG:ABCDEF:p1:${code?.pin4}`);
  });
  it('ghosts have no capture code', () => {
    expect(startedRoom().captureCodeFor('p0')).toBeNull();
  });
});

describe('Room phase timers', () => {
  it('HIDING → HUNTING exactly at the hiding deadline', () => {
    const room = startedRoom();
    room.tick(HUNT - 1);
    expect(room.phase).toBe('HIDING');
    room.tick(HUNT);
    expect(room.phase).toBe('HUNTING');
    expect(room.phaseEndsAtMs).toBe(HUNT + 1_800_000);
    expect(room.nextRadarAtMs).toBe(HUNT + 180_000);
  });
  it('radarFirstPulseImmediate fires a pulse on the HUNTING transition', () => {
    const room = startedRoom({ config: { radarFirstPulseImmediate: true } });
    room.tick(HUNT);
    expect(emitted(room.drainEffects(), 'radar:pulse')).toEqual([
      { type: 'emit', to: 'ALL', event: 'radar:pulse', payload: { activeUntilMs: HUNT + 12_000 } },
    ]);
  });
  it('radar pulses every interval and switches off after reveal time', () => {
    const room = huntingRoom();
    room.tick(HUNT + 180_000);
    expect(emitted(room.drainEffects(), 'radar:pulse')).toHaveLength(1);
    expect(room.radarActiveUntilMs).toBe(HUNT + 192_000);
    expect(room.nextRadarAtMs).toBe(HUNT + 360_000);
    room.tick(HUNT + 192_000);
    expect(room.radarActiveUntilMs).toBeNull();
  });
  it('no radar pulse during HIDING', () => {
    const room = startedRoom({ config: { radarFirstPulseImmediate: true } });
    room.tick(HUNT - 1);
    expect(emitted(room.drainEffects(), 'radar:pulse')).toHaveLength(0);
  });
  it('rotates human PINs every 120 s', () => {
    const room = startedRoom();
    room.tick(T0 + 120_000);
    expect(emitted(room.drainEffects(), 'player:capture_code').map((e) => e.to).sort()).toEqual([['p1'], ['p2']]);
  });
  it('time running out with humans alive ends the game TIME_UP for humans, with stats', () => {
    const room = huntingRoom();
    room.tick(HUNT + 1_800_000);
    expect(room.phase).toBe('ENDED');
    const [ended] = emitted(room.drainEffects(), 'game:ended');
    expect(ended.payload).toMatchObject({ winner: 'HUMAN', reason: 'TIME_UP' });
    const stats = (ended.payload as { stats: { playerId: string; survivalSec: number; initialRole: string }[] }).stats;
    expect(stats.find((s) => s.playerId === 'p1')).toMatchObject({ survivalSec: 1980, initialRole: 'HUMAN' });
    expect(stats.find((s) => s.playerId === 'p0')).toMatchObject({ survivalSec: 0, initialRole: 'GHOST' });
  });
  it('ending the game clears timers and capture codes and excludes referees from stats', () => {
    const room = huntingRoom({ referees: 1 });
    room.tick(HUNT + 1_800_000);
    const [ended] = emitted(room.drainEffects(), 'game:ended');
    const stats = (ended.payload as { stats: { playerId: string }[] }).stats;
    expect(stats.map((s) => s.playerId).sort()).toEqual(['p0', 'p1', 'p2']);
    expect(room).toMatchObject({ phaseEndsAtMs: null, nextRadarAtMs: null, radarActiveUntilMs: null });
    expect(room.captureCodeFor('p1')).toBeNull();
  });
  it('ticks after the game ended emit nothing', () => {
    const room = huntingRoom();
    room.tick(HUNT + 1_800_000);
    room.drainEffects();
    room.tick(HUNT + 3_600_000);
    expect(room.drainEffects()).toEqual([]);
  });
});

describe('Room leaving and reconnecting mid-game', () => {
  it('a human leaving is eliminated with reason LEFT and keeps the seat for stats', () => {
    const room = huntingRoom();
    room.leave('p1', HUNT + 1);
    expect(emitted(room.drainEffects(), 'player:captured')).toEqual([{
      type: 'emit', to: 'ALL', event: 'player:captured',
      payload: { victimId: 'p1', victimName: 'P1', captorId: null, captorName: null, reason: 'LEFT' },
    }]);
    expect(room.players.get('p1')).toMatchObject({ status: 'ELIMINATED', isConnected: false });
    expect(room.phase).toBe('HUNTING');
  });
  it('a referee leaving mid-game gives up the seat', () => {
    const room = huntingRoom({ referees: 1 });
    room.leave('r0', HUNT + 1);
    expect(room.players.has('r0')).toBe(false);
  });
  it('the host leaving mid-game hands host over', () => {
    const room = huntingRoom({ ghosts: ['p2'] });
    room.leave('p0', HUNT + 1);
    expect(room.players.get('p0')?.isHost).toBe(false);
    expect(room.players.get('p1')?.isHost).toBe(true);
  });
  it('the only ghost leaving ends the game NO_GHOSTS_LEFT for humans', () => {
    const room = huntingRoom();
    room.leave('p0', HUNT + 1);
    expect(room.phase).toBe('ENDED');
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'HUMAN', reason: 'NO_GHOSTS_LEFT' });
  });
  it('the last human leaving ends the game ALL_HUMANS_CAUGHT for ghosts', () => {
    const room = huntingRoom({ players: 2 });
    room.leave('p1', HUNT + 1);
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'GHOST', reason: 'ALL_HUMANS_CAUGHT' });
  });
  it('a disconnected ghost still counts as living', () => {
    const room = huntingRoom();
    room.setConnected('p0', false, HUNT + 1);
    room.tick(HUNT + 2);
    expect(room.phase).toBe('HUNTING');
  });
  it('a reconnecting living human gets their capture code re-sent', () => {
    const room = startedRoom();
    room.setConnected('p1', false, T0 + 1);
    room.setConnected('p1', true, T0 + 2);
    const codes = emitted(room.drainEffects(), 'player:capture_code');
    expect(codes).toEqual([{ type: 'emit', to: ['p1'], event: 'player:capture_code', payload: room.captureCodeFor('p1') }]);
  });
  it('leaving after the game ended removes the seat', () => {
    const room = huntingRoom();
    room.tick(HUNT + 1_800_000);
    room.leave('p1', HUNT + 1_800_001);
    expect(room.players.has('p1')).toBe(false);
  });
  it('a mid-game leaver is stamped disconnected at the leave moment', () => {
    const room = huntingRoom();
    room.leave('p1', HUNT + 7);
    expect(room.players.get('p1')?.disconnectedAtMs).toBe(HUNT + 7);
  });
  it('a leaver loses their capture code and gets no rotated PIN', () => {
    const room = startedRoom();
    room.leave('p1', T0 + 1);
    room.drainEffects();
    room.tick(T0 + 120_000);
    expect(room.captureCodeFor('p1')).toBeNull();
    expect(emitted(room.drainEffects(), 'player:capture_code').map((e) => e.to)).toEqual([['p2']]);
  });
  it('a leaver is credited survival up to the exact leave moment', () => {
    const room = huntingRoom();
    room.leave('p1', HUNT + 500);
    expect(room.players.get('p1')?.survivalMs).toBe(180_500);
  });
  it('an eliminated human stops accruing survival', () => {
    const room = huntingRoom();
    room.leave('p1', HUNT);
    room.tick(HUNT + 10_000);
    expect(room.players.get('p1')?.survivalMs).toBe(180_000);
  });
});

describe('Room end-of-game ordering and timer drift', () => {
  it('the tick that ends the game emits only game:ended', () => {
    const room = huntingRoom();
    room.tick(HUNT + 1_620_000);
    room.drainEffects();
    room.tick(HUNT + 1_800_000);
    expect(room.drainEffects().map((e) => (e.type === 'emit' ? e.event : e.type))).toEqual(['game:ended']);
  });
  it('a late HIDING tick still starts HUNTING on the hiding deadline', () => {
    const room = startedRoom();
    room.tick(HUNT + 900);
    expect(room.phaseEndsAtMs).toBe(HUNT + 1_800_000);
    expect(room.nextRadarAtMs).toBe(HUNT + 180_000);
  });
  it('a late radar tick keeps the pulse cadence', () => {
    const room = huntingRoom();
    room.tick(HUNT + 180_500);
    expect(room.radarActiveUntilMs).toBe(HUNT + 192_000);
    expect(room.nextRadarAtMs).toBe(HUNT + 360_000);
    expect(emitted(room.drainEffects(), 'radar:pulse')[0].payload).toEqual({ activeUntilMs: HUNT + 192_000 });
  });
});

describe('Room after a tick stall', () => {
  const pulsesOverTicks = (room: ReturnType<typeof huntingRoom>, ticks: number[]) =>
    ticks.flatMap((now) => {
      room.tick(now);
      return emitted(room.drainEffects(), 'radar:pulse').map((e) => ({ now, ...(e.payload as { activeUntilMs: number }) }));
    });
  const everySecondFrom = (start: number, count: number) => Array.from({ length: count }, (_, i) => start + i * 1000);

  it('skips missed radar slots whose reveal already passed, without a stale pulse', () => {
    const room = huntingRoom();
    room.tick(HUNT + 180_000);
    room.drainEffects();
    expect(pulsesOverTicks(room, everySecondFrom(HUNT + 780_000, 15))).toEqual([]);
    expect(room.nextRadarAtMs).toBe(HUNT + 900_000);
    expect(room.radarActiveUntilMs).toBeNull();
  });
  it('after a stall fires one pulse for the latest slot if its reveal is still running', () => {
    const room = huntingRoom();
    room.tick(HUNT + 180_000);
    room.drainEffects();
    expect(pulsesOverTicks(room, everySecondFrom(HUNT + 725_000, 15))).toEqual([
      { now: HUNT + 725_000, activeUntilMs: HUNT + 732_000 },
    ]);
    expect(room.nextRadarAtMs).toBe(HUNT + 900_000);
  });
  it('a late final tick credits survival only up to the game deadline', () => {
    const room = huntingRoom();
    room.tick(HUNT + 1_805_000);
    expect(room.players.get('p1')?.survivalMs).toBe(1_980_000);
  });
  it('a late tick across HIDING → HUNTING loses no survival time', () => {
    const room = startedRoom();
    room.tick(HUNT + 900);
    expect(room.players.get('p1')?.survivalMs).toBe(180_900);
    room.tick(HUNT + 10_000);
    expect(room.players.get('p1')?.survivalMs).toBe(190_000);
  });
});
