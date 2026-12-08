import { describe, expect, it } from 'vitest';
import { emitted, HUNT, huntingRoom, move, startedRoom, T0 } from './helpers.js';

const T = HUNT + 1000;
function ready(o: Parameters<typeof huntingRoom>[0] = {}) {
  const room = huntingRoom({ players: 3, ...o });
  move(room, 'p0', 0, T);
  move(room, 'p1', 10, T);
  move(room, 'p2', 100, T);
  room.drainEffects();
  return room;
}
const pin = (room: ReturnType<typeof ready>, id: string) => room.captureCodeFor(id)!.pin4;
const qr = (room: ReturnType<typeof ready>, id: string) => room.captureCodeFor(id)!.qrPayload;

describe('Room capture', () => {
  it('PIN within 60 m infects the human (INFECTION)', () => {
    const room = ready();
    expect(room.attemptCapture('p0', pin(room, 'p1'), T)).toEqual({ ok: true });
    expect(room.players.get('p1')).toMatchObject({ role: 'GHOST', status: 'ALIVE' });
    expect(room.players.get('p0')?.captureCount).toBe(1);
    expect(emitted(room.drainEffects(), 'player:captured')[0].payload).toEqual({
      victimId: 'p1', victimName: 'P1', captorId: 'p0', captorName: 'P0', reason: 'TAGGED',
    });
  });
  it('ELIMINATION mode marks the human CAPTURED', () => {
    const room = ready({ config: { captureMode: 'ELIMINATION' } });
    room.attemptCapture('p0', pin(room, 'p1'), T);
    expect(room.players.get('p1')).toMatchObject({ role: 'HUMAN', status: 'CAPTURED' });
  });
  it('a captured human’s PIN no longer works', () => {
    const room = ready();
    const p1 = pin(room, 'p1');
    room.attemptCapture('p0', p1, T);
    expect(room.attemptCapture('p1', p1, T)).toMatchObject({ ok: false, errorCode: 'INVALID_CAPTURE_CODE' });
  });
  it('full QR string works too', () => {
    const room = ready();
    expect(room.attemptCapture('p0', qr(room, 'p1'), T)).toEqual({ ok: true });
  });
  it('QR for another room is invalid', () => {
    const room = ready();
    expect(room.attemptCapture('p0', qr(room, 'p1').replace('ABCDEF', 'ZZZZZZ'), T)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
  });
  it('beyond 60 m is DISTANCE_TOO_FAR for both PIN and QR', () => {
    const room = ready();
    expect(room.attemptCapture('p0', pin(room, 'p2'), T)).toMatchObject({ ok: false, errorCode: 'DISTANCE_TOO_FAR' });
    expect(room.attemptCapture('p0', qr(room, 'p2'), T)).toMatchObject({ ok: false, errorCode: 'DISTANCE_TOO_FAR' });
  });
  it('stale location (> 30 s) forbids PIN but allows QR', () => {
    const room = ready();
    const later = T + 30_001;
    expect(room.attemptCapture('p0', pin(room, 'p1'), later)).toMatchObject({ ok: false, errorCode: 'QR_REQUIRED' });
    expect(room.attemptCapture('p0', qr(room, 'p1'), later)).toEqual({ ok: true });
  });
  it('inaccurate location (> 50 m) forbids PIN', () => {
    const room = ready();
    move(room, 'p1', 10, T + 1000, 80);
    expect(room.attemptCapture('p0', pin(room, 'p1'), T + 1000)).toMatchObject({ errorCode: 'QR_REQUIRED' });
  });
  it('humans cannot capture', () => {
    const room = ready();
    expect(room.attemptCapture('p1', pin(room, 'p2'), T)).toMatchObject({ errorCode: 'UNAUTHORIZED' });
  });
  it('capture is locked during HIDING', () => {
    const room = startedRoom();
    expect(room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, T0 + 1000)).toMatchObject({ errorCode: 'CAPTURE_LOCKED_IN_HIDING' });
  });
  it('a ghost out of bounds cannot capture', () => {
    const room = ready();
    move(room, 'p0', 220, T + 1000);
    expect(room.attemptCapture('p0', qr(room, 'p1'), T + 1000)).toMatchObject({ errorCode: 'OUT_OF_BOUNDS' });
  });
  it('a mock-flagged ghost cannot capture', () => {
    const room = ready();
    move(room, 'p0', 0, T + 1000, 10, true);
    expect(room.attemptCapture('p0', qr(room, 'p1'), T + 1000)).toMatchObject({ errorCode: 'MOCK_LOCATION_DETECTED' });
  });
  it('5 wrong codes lock the ghost: 6th attempt (even correct) is RATE_LIMITED', () => {
    const room = ready();
    const wrong = 'XXXX';
    for (let i = 0; i < 5; i++) expect(room.attemptCapture('p0', wrong, T)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
    expect(room.attemptCapture('p0', pin(room, 'p1'), T)).toMatchObject({ errorCode: 'RATE_LIMITED' });
  });
  it('garbage input is INVALID_CAPTURE_CODE', () => {
    const room = ready();
    for (const code of ['', '12345', 'abcd', 'CTAG:ABCDEF:p1']) {
      expect(room.attemptCapture('p0', code, T)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
    }
  });
  it('catching the last human ends the game for ghosts', () => {
    const room = huntingRoom({ players: 2 });
    move(room, 'p0', 0, T);
    move(room, 'p1', 5, T);
    room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, T);
    expect(room.phase).toBe('ENDED');
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'GHOST', reason: 'ALL_HUMANS_CAUGHT' });
  });

  it('a paused game refuses capture with GAME_PAUSED (phase forced until pause exists)', () => {
    const room = ready();
    room.phase = 'PAUSED';
    expect(room.attemptCapture('p0', qr(room, 'p1'), T)).toMatchObject({ errorCode: 'GAME_PAUSED' });
  });
  it('an unknown requester is UNAUTHORIZED', () => {
    const room = ready();
    expect(room.attemptCapture('nobody', qr(room, 'p1'), T)).toMatchObject({ errorCode: 'UNAUTHORIZED' });
  });
  it('a rotated-out PIN still captures within the 5 s grace window', () => {
    const room = ready();
    const oldPin = pin(room, 'p1');
    const rotation = HUNT + 120_000;
    move(room, 'p0', 0, rotation);
    move(room, 'p1', 10, rotation);
    room.tick(rotation);
    expect(pin(room, 'p1')).not.toBe(oldPin);
    expect(room.attemptCapture('p0', oldPin, rotation + 5000)).toEqual({ ok: true });
  });
  it('a rotated-out PIN is invalid once the grace window has passed', () => {
    const room = ready();
    const oldPin = pin(room, 'p1');
    const rotation = HUNT + 120_000;
    move(room, 'p0', 0, rotation);
    move(room, 'p1', 10, rotation);
    room.tick(rotation);
    expect(room.attemptCapture('p0', oldPin, rotation + 5001)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
  });
  it('a QR naming a different victim than the PIN owner is invalid', () => {
    const room = ready();
    expect(room.attemptCapture('p0', `CTAG:ABCDEF:p2:${pin(room, 'p1')}`, T)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
  });
  it('surrounding whitespace around the code is ignored', () => {
    const room = ready();
    expect(room.attemptCapture('p0', `  ${pin(room, 'p1')}\n`, T)).toEqual({ ok: true });
  });
  it('the converted victim’s survival stops exactly at the capture moment', () => {
    const room = ready();
    room.attemptCapture('p0', pin(room, 'p1'), T);
    room.tick(T + 10_000);
    expect(room.players.get('p1')?.survivalMs).toBe(T - T0);
  });
  it('exactly 60 m away is close enough for a PIN', () => {
    const room = ready();
    move(room, 'p1', 60, T + 1000);
    expect(room.attemptCapture('p0', pin(room, 'p1'), T + 1000)).toEqual({ ok: true });
  });
  it('an unverifiable distance blocks a PIN when the ghost has never reported a location', () => {
    const room = huntingRoom({ players: 3 });
    move(room, 'p1', 10, T);
    expect(room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, T)).toMatchObject({ errorCode: 'QR_REQUIRED' });
  });
  it('ELIMINATION captures do not create a ghost and credit the captor', () => {
    const room = ready({ config: { captureMode: 'ELIMINATION' } });
    room.attemptCapture('p0', pin(room, 'p1'), T);
    const ghosts = [...room.players.values()].filter((player) => player.role === 'GHOST');
    expect(ghosts.map((ghost) => ghost.id)).toEqual(['p0']);
    expect(room.players.get('p0')?.captureCount).toBe(1);
    expect(emitted(room.drainEffects(), 'player:captured')[0].payload).toMatchObject({ victimId: 'p1', captorId: 'p0', reason: 'TAGGED' });
  });
  it('a CAPTURED human cannot be captured again', () => {
    const room = ready({ config: { captureMode: 'ELIMINATION' } });
    const p1Qr = qr(room, 'p1');
    room.attemptCapture('p0', p1Qr, T);
    expect(room.attemptCapture('p0', p1Qr, T)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
    expect(room.players.get('p0')?.captureCount).toBe(1);
  });
  it('refusals other than INVALID_CAPTURE_CODE do not count toward the rate limit', () => {
    const room = ready();
    for (let i = 0; i < 5; i++) expect(room.attemptCapture('p0', pin(room, 'p2'), T)).toMatchObject({ errorCode: 'DISTANCE_TOO_FAR' });
    expect(room.attemptCapture('p0', pin(room, 'p1'), T)).toEqual({ ok: true });
  });
  it('a capture after the hunt deadline but before the next tick is refused and the game ends TIME_UP for humans', () => {
    const room = ready();
    const deadline = room.phaseEndsAtMs!;
    expect(room.attemptCapture('p0', qr(room, 'p1'), deadline + 900)).toMatchObject({ ok: false, errorCode: 'UNAUTHORIZED' });
    const afterAttempt = room.drainEffects();
    expect(emitted(afterAttempt, 'game:ended')).toEqual([]);
    expect(emitted(afterAttempt, 'player:captured')).toEqual([]);
    expect(room.players.get('p1')).toMatchObject({ role: 'HUMAN', status: 'ALIVE' });
    room.tick(deadline + 900);
    expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'HUMAN', reason: 'TIME_UP' });
  });
  it('the slower of two ghosts racing for one human gets INVALID_CAPTURE_CODE and a rate-limit strike', () => {
    const room = huntingRoom({ players: 4, ghosts: ['p0', 'p1'] });
    move(room, 'p0', 0, T);
    move(room, 'p1', 5, T);
    move(room, 'p2', 10, T);
    move(room, 'p3', 100, T);
    const p2Pin = room.captureCodeFor('p2')!.pin4;
    expect(room.attemptCapture('p0', p2Pin, T)).toEqual({ ok: true });
    expect(room.attemptCapture('p1', p2Pin, T)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
    for (let i = 0; i < 4; i++) room.attemptCapture('p1', 'XXXX', T);
    expect(room.attemptCapture('p1', room.captureCodeFor('p3')!.qrPayload, T)).toMatchObject({ errorCode: 'RATE_LIMITED' });
  });
  it('capturing an out-of-bounds victim clears their OOB warning before announcing the capture', () => {
    const room = ready();
    move(room, 'p0', 199, T + 1000);
    move(room, 'p1', 220, T + 1000);
    room.drainEffects();
    room.attemptCapture('p0', qr(room, 'p1'), T + 1000);
    const effects = room.drainEffects();
    expect(effects.map((effect) => effect.type === 'emit' && effect.event)).toEqual(['player:oob_warning', 'player:captured']);
    expect(effects[0]).toMatchObject({ to: ['p1'], payload: { isOutOfBounds: false, deadlineMs: null } });
  });
  it('catching the last human announces the capture before ending the game', () => {
    const room = huntingRoom({ players: 2 });
    move(room, 'p0', 0, T);
    move(room, 'p1', 5, T);
    room.drainEffects();
    room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, T);
    expect(room.drainEffects().map((effect) => effect.type === 'emit' && effect.event)).toEqual(['player:captured', 'game:ended']);
  });
  it('a failed capture does not credit the ghost', () => {
    const room = ready();
    room.attemptCapture('p0', pin(room, 'p2'), T);
    expect(room.players.get('p0')?.captureCount).toBe(0);
    expect(room.players.get('p2')).toMatchObject({ role: 'HUMAN', status: 'ALIVE' });
  });
});
