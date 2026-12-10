import { describe, expect, it } from 'vitest';
import { RECONNECT_GRACE_MS } from '../src/engine/Room.js';
import { PIN_TTL_MS } from '../src/security/captureCodes.js';
import { emitted, HUNT, huntingRoom, move, startedRoom, T0 } from './helpers.js';

const act = (room: ReturnType<typeof huntingRoom>, by: string, action: string, extra: object = {}, now = HUNT + 1000) =>
  room.refereeAction(by, { action, ...extra } as never, now);

describe('Referee & host permissions', () => {
  it('a normal player cannot use any referee action', () => {
    expect(act(huntingRoom(), 'p1', 'BROADCAST', { message: 'hi' })).toMatchObject({ ok: false, errorCode: 'UNAUTHORIZED' });
  });
  it('host-as-player may BROADCAST/PAUSE but not FORCE_GHOST/FORCE_HUMAN', () => {
    const room = huntingRoom({ ghosts: ['p1'] });
    expect(act(room, 'p0', 'BROADCAST', { message: 'hi' })).toEqual({ ok: true });
    expect(act(room, 'p0', 'FORCE_GHOST', { targetPlayerId: 'p2' })).toMatchObject({ errorCode: 'UNAUTHORIZED' });
    expect(act(room, 'p0', 'FORCE_HUMAN', { targetPlayerId: 'p1' })).toMatchObject({ errorCode: 'UNAUTHORIZED' });
    expect(act(room, 'p0', 'PAUSE')).toEqual({ ok: true });
  });
  it('BROADCAST reaches everyone; empty message is INVALID_ACTION', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'BROADCAST', { message: '  集合！ ' });
    expect(emitted(room.drainEffects(), 'referee:broadcast')[0]).toMatchObject({ to: 'ALL', payload: { senderName: 'R0', message: '集合！' } });
    expect(act(room, 'r0', 'BROADCAST', { message: '   ' })).toMatchObject({ errorCode: 'INVALID_ACTION' });
  });
  it('KICK removes the player and asks the transport to disconnect them', () => {
    const room = huntingRoom({ referees: 1, players: 3 });
    expect(act(room, 'r0', 'KICK', { targetPlayerId: 'p2' })).toEqual({ ok: true });
    expect(room.players.has('p2')).toBe(false);
    expect(room.drainEffects()).toContainEqual({ type: 'kick', playerId: 'p2' });
  });
  it('KICK of an unknown target is INVALID_ACTION', () => {
    expect(act(huntingRoom({ referees: 1 }), 'r0', 'KICK', { targetPlayerId: 'ghosty' })).toMatchObject({ errorCode: 'INVALID_ACTION' });
  });
  it('FORCE_GHOST converts with reason REFEREE; FORCE_HUMAN restores and issues a code', () => {
    const room = huntingRoom({ referees: 1, players: 3 });
    act(room, 'r0', 'FORCE_GHOST', { targetPlayerId: 'p1' });
    expect(room.players.get('p1')?.role).toBe('GHOST');
    expect(emitted(room.drainEffects(), 'player:captured')[0].payload).toMatchObject({ reason: 'REFEREE' });
    act(room, 'r0', 'FORCE_HUMAN', { targetPlayerId: 'p1' });
    expect(room.players.get('p1')).toMatchObject({ role: 'HUMAN', status: 'ALIVE' });
    expect(emitted(room.drainEffects(), 'player:capture_code')[0].to).toEqual(['p1']);
  });
  it('END_GAME ends with REFEREE_ENDED, humans win while any is alive', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'END_GAME');
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'HUMAN', reason: 'REFEREE_ENDED' });
  });

  it('BROADCAST truncates to 200 characters and stamps sentAtMs', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'BROADCAST', { message: 'x'.repeat(250) }, HUNT + 4321);
    expect(emitted(room.drainEffects(), 'referee:broadcast')[0].payload).toEqual({
      senderName: 'R0', message: 'x'.repeat(200), sentAtMs: HUNT + 4321,
    });
  });
  it('BROADCAST truncates by code points, never splitting an emoji', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'BROADCAST', { message: `${'x'.repeat(199)}😀😀` });
    expect(emitted(room.drainEffects(), 'referee:broadcast')[0].payload).toMatchObject({ message: `${'x'.repeat(199)}😀` });
  });
  it('a host who is a player cannot KICK a referee', () => {
    const room = huntingRoom({ referees: 1 });
    expect(act(room, 'p0', 'KICK', { targetPlayerId: 'r0' })).toMatchObject({ errorCode: 'UNAUTHORIZED' });
    expect(room.players.has('r0')).toBe(true);
  });
  it('a referee may KICK another referee', () => {
    const room = huntingRoom({ referees: 2 });
    expect(act(room, 'r0', 'KICK', { targetPlayerId: 'r1' })).toEqual({ ok: true });
  });
  it('KICK settles survival before the win check ends the game', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'KICK', { targetPlayerId: 'p0' }, HUNT + 1900);
    expect(room.players.get('p1')?.survivalMs).toBe(181_900);
  });
  it('FORCE_GHOST settles the victim’s survival up to the action', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'FORCE_GHOST', { targetPlayerId: 'p1' }, HUNT + 1900);
    expect(room.players.get('p1')?.survivalMs).toBe(181_900);
  });
  it('FORCE_HUMAN does not credit survival for the time spent as a ghost', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'FORCE_GHOST', { targetPlayerId: 'p1' }, HUNT + 1000);
    act(room, 'r0', 'FORCE_HUMAN', { targetPlayerId: 'p1' }, HUNT + 50_000);
    room.tick(HUNT + 51_000);
    expect(room.players.get('p1')?.survivalMs).toBe(182_000);
  });
  it('END_GAME settles survival up to the action', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'END_GAME', {}, HUNT + 1900);
    expect(room.players.get('p1')?.survivalMs).toBe(181_900);
  });
  it('FORCE_HUMAN of an out-of-bounds ghost lifts the out-of-bounds state', () => {
    const room = huntingRoom({ referees: 1, players: 4, ghosts: ['p0', 'p1'] });
    move(room, 'p0', 220, HUNT + 500);
    room.drainEffects();
    act(room, 'r0', 'FORCE_HUMAN', { targetPlayerId: 'p0' });
    expect(room.players.get('p0')).toMatchObject({ isOutOfBounds: false, oobDeadlineMs: null });
    expect(emitted(room.drainEffects(), 'player:oob_warning')[0]).toMatchObject({ to: ['p0'], payload: { isOutOfBounds: false } });
  });
  it('an unknown action is INVALID_ACTION', () => {
    expect(act(huntingRoom({ referees: 1 }), 'r0', 'DANCE')).toMatchObject({ errorCode: 'INVALID_ACTION' });
  });
  it('KICK of oneself is INVALID_ACTION', () => {
    expect(act(huntingRoom({ referees: 1 }), 'r0', 'KICK', { targetPlayerId: 'r0' })).toMatchObject({ errorCode: 'INVALID_ACTION' });
  });
  it('KICK of the host hands the host role to the next connected member', () => {
    const room = huntingRoom({ referees: 1, ghosts: ['p1'] });
    act(room, 'r0', 'KICK', { targetPlayerId: 'p0' });
    expect(room.players.get('r0')?.isHost).toBe(true);
  });
  it('KICK revokes the kicked human’s capture code', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'KICK', { targetPlayerId: 'p1' });
    expect(room.captureCodeFor('p1')).toBeNull();
  });
  it('KICK of the last ghost ends the game NO_GHOSTS_LEFT', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'KICK', { targetPlayerId: 'p0' });
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'HUMAN', reason: 'NO_GHOSTS_LEFT' });
  });
  it('KICK works in the lobby too', () => {
    const room = startedRoom({ referees: 1 });
    act(room, 'r0', 'END_GAME', {}, T0 + 1);
    room.restart('p0', T0 + 2);
    expect(act(room, 'r0', 'KICK', { targetPlayerId: 'p2' }, T0 + 3)).toEqual({ ok: true });
    expect(room.players.has('p2')).toBe(false);
  });
  it('FORCE_GHOST of the last living human ends the game ALL_HUMANS_CAUGHT', () => {
    const room = huntingRoom({ referees: 1, players: 2 });
    act(room, 'r0', 'FORCE_GHOST', { targetPlayerId: 'p1' });
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'GHOST', reason: 'ALL_HUMANS_CAUGHT' });
  });
  it('FORCE_GHOST of a ghost is INVALID_ACTION', () => {
    expect(act(huntingRoom({ referees: 1 }), 'r0', 'FORCE_GHOST', { targetPlayerId: 'p0' })).toMatchObject({ errorCode: 'INVALID_ACTION' });
  });
  it('FORCE_HUMAN of a living human is INVALID_ACTION', () => {
    expect(act(huntingRoom({ referees: 1 }), 'r0', 'FORCE_HUMAN', { targetPlayerId: 'p1' })).toMatchObject({ errorCode: 'INVALID_ACTION' });
  });
  it('FORCE_GHOST outside an active game is INVALID_ACTION', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'END_GAME');
    expect(act(room, 'r0', 'FORCE_GHOST', { targetPlayerId: 'p1' })).toMatchObject({ errorCode: 'INVALID_ACTION' });
  });
  it('FORCE_HUMAN revives a CAPTURED human in ELIMINATION mode, keeping initialRole', () => {
    const room = huntingRoom({ referees: 1, config: { captureMode: 'ELIMINATION' } });
    move(room, 'p0', 0, HUNT + 500);
    move(room, 'p1', 5, HUNT + 500);
    room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, HUNT + 500);
    expect(room.players.get('p1')?.status).toBe('CAPTURED');
    room.drainEffects();
    expect(act(room, 'r0', 'FORCE_HUMAN', { targetPlayerId: 'p1' })).toEqual({ ok: true });
    expect(room.players.get('p1')).toMatchObject({ role: 'HUMAN', initialRole: 'HUMAN', status: 'ALIVE' });
    expect(room.captureCodeFor('p1')?.expiresAtMs).toBe(HUNT + 1000 + PIN_TTL_MS);
  });
  it('FORCE_HUMAN of the last ghost ends the game NO_GHOSTS_LEFT', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'FORCE_HUMAN', { targetPlayerId: 'p0' });
    expect(room.players.get('p0')).toMatchObject({ role: 'HUMAN', initialRole: 'GHOST' });
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ reason: 'NO_GHOSTS_LEFT' });
  });
});

describe('Pause / resume', () => {
  it('PAUSE freezes the clock; RESUME shifts every deadline by the paused time', () => {
    const room = huntingRoom({ referees: 1 });
    move(room, 'p1', 220, HUNT + 500);
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    expect(room.phase).toBe('PAUSED');
    expect(emitted(room.drainEffects(), 'game:paused')[0]).toMatchObject({ to: 'ALL', payload: { paused: true, byName: 'R0' } });
    room.tick(HUNT + 10_000_000);
    expect(room.phase).toBe('PAUSED');
    act(room, 'r0', 'RESUME', {}, HUNT + 61_000);
    expect(room.phase).toBe('HUNTING');
    expect(room.phaseEndsAtMs).toBe(HUNT + 1_800_000 + 60_000);
    expect(room.nextRadarAtMs).toBe(HUNT + 180_000 + 60_000);
    expect(room.players.get('p1')?.oobDeadlineMs).toBe(HUNT + 15_500 + 60_000);
    expect(emitted(room.drainEffects(), 'game:paused')[0].payload).toMatchObject({ paused: false });
  });
  it('capture during pause is GAME_PAUSED', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'PAUSE');
    expect(room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, HUNT + 2000)).toMatchObject({ errorCode: 'GAME_PAUSED' });
  });
  it('PAUSE outside HIDING/HUNTING and RESUME when not paused are INVALID_ACTION', () => {
    const room = huntingRoom({ referees: 1 });
    expect(act(room, 'r0', 'RESUME')).toMatchObject({ errorCode: 'INVALID_ACTION' });
    act(room, 'r0', 'END_GAME');
    expect(act(room, 'r0', 'PAUSE')).toMatchObject({ errorCode: 'INVALID_ACTION' });
  });

  it('PAUSE during HIDING resumes back into HIDING', () => {
    const room = startedRoom({ referees: 1 });
    act(room, 'r0', 'PAUSE', {}, T0 + 10_000);
    act(room, 'r0', 'RESUME', {}, T0 + 20_000);
    expect(room.phase).toBe('HIDING');
    expect(room.phaseEndsAtMs).toBe(HUNT + 10_000);
  });
  it('the game:paused payloads carry the actor and the action time', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    act(room, 'r0', 'RESUME', {}, HUNT + 5000);
    expect(emitted(room.drainEffects(), 'game:paused').map((e) => e.payload)).toEqual([
      { paused: true, byName: 'R0', atMs: HUNT + 1000 },
      { paused: false, byName: 'R0', atMs: HUNT + 5000 },
    ]);
  });
  it('survival is not accrued while paused', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    expect(room.players.get('p1')?.survivalMs).toBe(181_000);
    room.tick(HUNT + 30_000);
    act(room, 'r0', 'RESUME', {}, HUNT + 61_000);
    room.tick(HUNT + 62_000);
    expect(room.players.get('p1')?.survivalMs).toBe(182_000);
  });
  it('a disconnect countdown is frozen by the pause', () => {
    const room = huntingRoom({ referees: 1 });
    room.setConnected('p1', false, HUNT);
    act(room, 'r0', 'PAUSE', {}, HUNT + 170_000);
    room.tick(HUNT + 250_000);
    act(room, 'r0', 'RESUME', {}, HUNT + 270_000);
    room.tick(HUNT + 279_999);
    expect(room.players.get('p1')?.status).toBe('ALIVE');
    room.tick(HUNT + 280_000);
    expect(room.players.get('p1')?.status).toBe('ELIMINATED');
  });
  it('PIN rotation is frozen while paused; RESUME shifts expiry and re-sends codes to living humans', () => {
    const room = huntingRoom({ referees: 1 });
    const before = room.captureCodeFor('p1')!;
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    room.tick(HUNT + 500_000);
    expect(room.captureCodeFor('p1')!.pin4).toBe(before.pin4);
    room.drainEffects();
    act(room, 'r0', 'RESUME', {}, HUNT + 61_000);
    expect(room.captureCodeFor('p1')!.expiresAtMs).toBe(before.expiresAtMs + 60_000);
    const resent = emitted(room.drainEffects(), 'player:capture_code');
    expect(resent.map((e) => e.to)).toEqual([['p1'], ['p2']]);
    expect(resent[0].payload).toMatchObject({ pin4: before.pin4, expiresAtMs: before.expiresAtMs + 60_000 });
  });
  it('an active radar reveal window is shifted by the pause', () => {
    const room = huntingRoom({ referees: 1, config: { radarFirstPulseImmediate: true } });
    expect(room.radarActiveUntilMs).toBe(HUNT + 12_000);
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    act(room, 'r0', 'RESUME', {}, HUNT + 61_000);
    expect(room.radarActiveUntilMs).toBe(HUNT + 72_000);
  });
  it('a code issued by FORCE_HUMAN during a pause expires a full TTL after resume', () => {
    const room = huntingRoom({ referees: 1, players: 3 });
    act(room, 'r0', 'FORCE_GHOST', { targetPlayerId: 'p1' }, HUNT + 500);
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    act(room, 'r0', 'FORCE_HUMAN', { targetPlayerId: 'p1' }, HUNT + 31_000);
    act(room, 'r0', 'RESUME', {}, HUNT + 61_000);
    expect(room.captureCodeFor('p1')?.expiresAtMs).toBe(HUNT + 61_000 + PIN_TTL_MS);
  });
  it('END_GAME while paused ends the game with REFEREE_ENDED', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    expect(act(room, 'r0', 'END_GAME', {}, HUNT + 2000)).toEqual({ ok: true });
    expect(room).toMatchObject({ phase: 'ENDED', pausedPhase: null });
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ reason: 'REFEREE_ENDED' });
  });
  it('a disconnect during the pause has used no grace at resume: eliminated 180 s after resume', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    room.setConnected('p1', false, HUNT + 101_000);
    act(room, 'r0', 'RESUME', {}, HUNT + 201_000);
    room.tick(HUNT + 201_000 + RECONNECT_GRACE_MS - 1);
    expect(room.players.get('p1')?.status).toBe('ALIVE');
    room.tick(HUNT + 201_000 + RECONNECT_GRACE_MS);
    expect(room.players.get('p1')?.status).toBe('ELIMINATED');
  });
  it('a host disconnecting during the pause is replaced 60 s after resume', () => {
    const room = huntingRoom({ referees: 1 });
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    room.setConnected('p0', false, HUNT + 2000);
    act(room, 'r0', 'RESUME', {}, HUNT + 31_000);
    room.tick(HUNT + 31_000 + 59_999);
    expect(room.players.get('p0')?.isHost).toBe(true);
    room.tick(HUNT + 31_000 + 60_000);
    expect(room.players.get('r0')?.isHost).toBe(true);
  });
  it('a code issued by FORCE_HUMAN after a resume runs from the action time', () => {
    const room = huntingRoom({ referees: 1, players: 3 });
    act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
    act(room, 'r0', 'RESUME', {}, HUNT + 2000);
    act(room, 'r0', 'FORCE_GHOST', { targetPlayerId: 'p1' }, HUNT + 3000);
    act(room, 'r0', 'FORCE_HUMAN', { targetPlayerId: 'p1' }, HUNT + 9000);
    expect(room.captureCodeFor('p1')?.expiresAtMs).toBe(HUNT + 9000 + PIN_TTL_MS);
  });
  it('END_GAME in the lobby is INVALID_ACTION', () => {
    const room = startedRoom({ referees: 1 });
    act(room, 'r0', 'END_GAME', {}, T0 + 1);
    room.restart('p0', T0 + 2);
    expect(act(room, 'r0', 'END_GAME', {}, T0 + 3)).toMatchObject({ errorCode: 'INVALID_ACTION' });
  });
});

describe('Disconnects, leaving, win conditions', () => {
  it('a human disconnected for 180 s in-game is eliminated (DISCONNECTED)', () => {
    const room = huntingRoom({ players: 3 });
    room.setConnected('p1', false, HUNT);
    room.tick(HUNT + 179_999);
    expect(room.players.get('p1')?.status).toBe('ALIVE');
    room.tick(HUNT + 180_000);
    expect(room.players.get('p1')?.status).toBe('ELIMINATED');
    expect(emitted(room.drainEffects(), 'player:captured').at(-1)?.payload).toMatchObject({ victimId: 'p1', reason: 'DISCONNECTED' });
  });
  it('reconnecting within 180 s keeps the seat and re-sends the capture code', () => {
    const room = huntingRoom();
    room.setConnected('p1', false, HUNT);
    room.setConnected('p1', true, HUNT + 100_000);
    room.tick(HUNT + 200_000);
    expect(room.players.get('p1')?.status).toBe('ALIVE');
    expect(emitted(room.drainEffects(), 'player:capture_code').some((e) => (e.to as string[])[0] === 'p1')).toBe(true);
  });
  it('a ghost disconnected < 180 s still counts as alive', () => {
    const room = huntingRoom();
    room.setConnected('p0', false, HUNT);
    room.tick(HUNT + 100_000);
    expect(room.phase).toBe('HUNTING');
  });

  it('a ghost disconnected for 180 s is eliminated, ending the game NO_GHOSTS_LEFT', () => {
    const room = huntingRoom();
    room.setConnected('p0', false, HUNT);
    room.tick(HUNT + RECONNECT_GRACE_MS);
    expect(room.players.get('p0')?.status).toBe('ELIMINATED');
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ reason: 'NO_GHOSTS_LEFT' });
  });
  it('a CAPTURED player who disconnects is not eliminated or announced again', () => {
    const room = huntingRoom({ config: { captureMode: 'ELIMINATION' } });
    move(room, 'p0', 0, HUNT + 500);
    move(room, 'p1', 5, HUNT + 500);
    room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, HUNT + 500);
    room.setConnected('p1', false, HUNT + 1000);
    room.drainEffects();
    room.tick(HUNT + 1000 + RECONNECT_GRACE_MS);
    expect(room.players.get('p1')?.status).toBe('CAPTURED');
    expect(emitted(room.drainEffects(), 'player:captured')).toEqual([]);
  });
  it('a disconnected referee is never eliminated', () => {
    const room = huntingRoom({ referees: 1 });
    room.setConnected('r0', false, HUNT);
    room.tick(HUNT + RECONNECT_GRACE_MS);
    expect(room.players.get('r0')?.status).toBe('ALIVE');
  });
  it('a disconnect deadline strictly before time-up still applies on a late tick', () => {
    const room = huntingRoom({ players: 3 });
    const gameEndsAtMs = room.phaseEndsAtMs!;
    room.setConnected('p1', false, gameEndsAtMs - RECONNECT_GRACE_MS - 1);
    room.tick(gameEndsAtMs + 5000);
    const ended = emitted(room.drainEffects(), 'game:ended')[0].payload as { reason: string; stats: { playerId: string; finalStatus: string }[] };
    expect(ended.reason).toBe('TIME_UP');
    expect(ended.stats.find((s) => s.playerId === 'p1')?.finalStatus).toBe('ELIMINATED');
  });
  it('a disconnect deadline landing exactly on time-up does not apply', () => {
    const room = huntingRoom({ players: 3 });
    const gameEndsAtMs = room.phaseEndsAtMs!;
    room.setConnected('p1', false, gameEndsAtMs - RECONNECT_GRACE_MS);
    room.tick(gameEndsAtMs + 5000);
    const ended = emitted(room.drainEffects(), 'game:ended')[0].payload as { stats: { playerId: string; finalStatus: string }[] };
    expect(ended.stats.find((s) => s.playerId === 'p1')?.finalStatus).toBe('ALIVE');
  });
});

describe('Restart', () => {
  it('host can restart only from ENDED; everyone becomes HUMAN/ALIVE in LOBBY', () => {
    const room = huntingRoom({ referees: 1 });
    expect(room.restart('p0', HUNT)).toMatchObject({ errorCode: 'INVALID_ACTION' });
    room.refereeAction('r0', { action: 'END_GAME' }, HUNT);
    expect(room.restart('p1', HUNT)).toMatchObject({ errorCode: 'UNAUTHORIZED' });
    expect(room.restart('p0', HUNT)).toEqual({ ok: true });
    expect(room.phase).toBe('LOBBY');
    expect([...room.players.values()].map((p) => [p.id, p.role, p.status])).toEqual([
      ['p0', 'HUMAN', 'ALIVE'], ['p1', 'HUMAN', 'ALIVE'], ['p2', 'HUMAN', 'ALIVE'], ['r0', 'REFEREE', 'ALIVE'],
    ]);
  });
  it('a started room can start again after restart', () => {
    const room = startedRoom();
    room.refereeAction('p0', { action: 'END_GAME' }, T0 + 1);
    room.restart('p0', T0 + 2);
    expect(room.start('p0', T0 + 3)).toEqual({ ok: true });
  });

  it('restart resets per-round stats and initialRole', () => {
    const room = huntingRoom({ referees: 1 });
    room.refereeAction('r0', { action: 'END_GAME' }, HUNT + 1000);
    room.restart('p0', HUNT + 1000);
    expect(room.players.get('p0')).toMatchObject({ initialRole: 'HUMAN', survivalMs: 0, captureCount: 0 });
    expect(room.players.get('p1')?.survivalMs).toBe(0);
  });
  it('restart removes a mid-game leaver, so start neither counts nor assigns them', () => {
    const room = huntingRoom({ players: 2, referees: 1 });
    room.leave('p1', HUNT + 1000);
    expect(room.phase).toBe('ENDED');
    room.restart('p0', HUNT + 2000);
    expect(room.players.has('p1')).toBe(false);
    expect(room.start('p0', HUNT + 3000)).toMatchObject({ errorCode: 'NOT_ENOUGH_PLAYERS' });
  });
  it('restart removes disconnected players but keeps disconnected referees', () => {
    const room = huntingRoom({ players: 4, referees: 1 });
    room.setConnected('p3', false, HUNT + 500);
    room.setConnected('r0', false, HUNT + 500);
    room.refereeAction('p0', { action: 'END_GAME' }, HUNT + 1000);
    room.restart('p0', HUNT + 2000);
    expect([...room.players.keys()]).toEqual(['p0', 'p1', 'p2', 'r0']);
    room.updateConfig('p0', { initialGhostCount: 1, selectedGhostIds: ['p1'] });
    room.start('p0', HUNT + 3000);
    expect([...room.players.values()].filter((p) => p.role !== 'REFEREE').map((p) => p.id)).toEqual(['p0', 'p1', 'p2']);
  });
});
