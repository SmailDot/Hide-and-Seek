import { describe, expect, it } from 'vitest';
import { RoundClock, type RoundTiming } from '../src/engine/RoundClock.js';

const T = 1_000_000;
const timing: RoundTiming = {
  hidingMs: 180_000, huntingMs: 1_800_000, radarIntervalMs: 180_000, radarRevealMs: 12_000, radarFirstPulseImmediate: false,
};
const HUNT = T + timing.hidingMs;

function huntingClock(overrides: Partial<RoundTiming> = {}) {
  const clock = new RoundClock();
  clock.startRound(T, { ...timing, ...overrides });
  clock.enterHuntingIfDue(HUNT);
  return clock;
}

describe('RoundClock', () => {
  it('starts in LOBBY with no deadlines', () => {
    expect(new RoundClock()).toMatchObject({
      phase: 'LOBBY', pausedPhase: null, pausedAtMs: null, phaseEndsAtMs: null, nextRadarAtMs: null, radarActiveUntilMs: null,
    });
  });
  it('startRound enters HIDING ending after the hiding time', () => {
    const clock = new RoundClock();
    clock.startRound(T, timing);
    expect(clock).toMatchObject({ phase: 'HIDING', phaseEndsAtMs: HUNT, nextRadarAtMs: null });
    expect(clock.gameEndsAtMs()).toBe(HUNT + timing.huntingMs);
  });
  it('enterHuntingIfDue switches to HUNTING exactly at the hiding deadline and schedules the radar', () => {
    const clock = new RoundClock();
    clock.startRound(T, timing);
    expect(clock.enterHuntingIfDue(HUNT - 1)).toBe(false);
    expect(clock.enterHuntingIfDue(HUNT)).toBe(true);
    expect(clock).toMatchObject({ phase: 'HUNTING', phaseEndsAtMs: HUNT + timing.huntingMs, nextRadarAtMs: HUNT + timing.radarIntervalMs });
    expect(clock.gameEndsAtMs()).toBe(HUNT + timing.huntingMs);
  });
  it('an immediate first pulse is scheduled at the hunt start', () => {
    expect(huntingClock({ radarFirstPulseImmediate: true }).nextRadarAtMs).toBe(HUNT);
  });
  it('isPhaseOver is true from the deadline on', () => {
    const clock = huntingClock();
    expect(clock.isPhaseOver(HUNT + timing.huntingMs - 1)).toBe(false);
    expect(clock.isPhaseOver(HUNT + timing.huntingMs)).toBe(true);
  });
  it('advanceRadar reveals at the due slot and ends the reveal afterwards', () => {
    const clock = huntingClock({ radarFirstPulseImmediate: true });
    expect(clock.advanceRadar(HUNT)).toEqual({ changed: true, revealedUntilMs: HUNT + 12_000 });
    expect(clock.advanceRadar(HUNT + 1000)).toEqual({ changed: false, revealedUntilMs: null });
    expect(clock.advanceRadar(HUNT + 12_000)).toEqual({ changed: true, revealedUntilMs: null });
    expect(clock).toMatchObject({ radarActiveUntilMs: null, nextRadarAtMs: HUNT + 180_000 });
  });
  it('advanceRadar skips missed slots and does not reveal a window already over', () => {
    const clock = huntingClock();
    expect(clock.advanceRadar(HUNT + 380_000)).toEqual({ changed: true, revealedUntilMs: null });
    expect(clock.nextRadarAtMs).toBe(HUNT + 540_000);
  });
  it('advanceSurvival returns the time since the round start once and caps it at the hunt end', () => {
    const clock = huntingClock();
    expect(clock.advanceSurvival(HUNT)).toBe(timing.hidingMs);
    expect(clock.advanceSurvival(HUNT + 1000)).toBe(1000);
    expect(clock.advanceSurvival(HUNT + 1000)).toBe(0);
    expect(clock.advanceSurvival(HUNT + timing.huntingMs + 50_000)).toBe(timing.huntingMs - 1000);
  });
  it('pause remembers the running phase; resume restores it and returns the paused duration', () => {
    const clock = huntingClock();
    clock.pause(HUNT + 1000);
    expect(clock).toMatchObject({ phase: 'PAUSED', pausedPhase: 'HUNTING', pausedAtMs: HUNT + 1000 });
    expect(clock.isActive()).toBe(true);
    expect(clock.isRunning()).toBe(false);
    expect(clock.resume(HUNT + 61_000)).toBe(60_000);
    expect(clock).toMatchObject({ phase: 'HUNTING', pausedPhase: null, pausedAtMs: null });
  });
  it('resume shifts every round deadline and the survival baseline by the paused duration', () => {
    const clock = huntingClock({ radarFirstPulseImmediate: true });
    clock.advanceRadar(HUNT);
    clock.advanceSurvival(HUNT + 1000);
    clock.pause(HUNT + 1000);
    clock.resume(HUNT + 61_000);
    expect(clock).toMatchObject({
      phaseEndsAtMs: HUNT + timing.huntingMs + 60_000, nextRadarAtMs: HUNT + 180_000 + 60_000, radarActiveUntilMs: HUNT + 72_000,
    });
    expect(clock.advanceSurvival(HUNT + 62_000)).toBe(1000);
  });
  it('gameTimeAt stands still at the pause moment while paused', () => {
    const clock = huntingClock();
    expect(clock.gameTimeAt(HUNT + 5000)).toBe(HUNT + 5000);
    clock.pause(HUNT + 1000);
    expect(clock.gameTimeAt(HUNT + 5000)).toBe(HUNT + 1000);
  });
  it('pause refuses a round that is not running and leaves the phase untouched', () => {
    const clock = new RoundClock();
    expect(() => clock.pause(T)).toThrow('only a running round can be paused');
    expect(clock).toMatchObject({ phase: 'LOBBY', pausedPhase: null, pausedAtMs: null });
  });
  it('end during an active radar reveal clears the reveal window', () => {
    const clock = huntingClock({ radarFirstPulseImmediate: true });
    clock.advanceRadar(HUNT);
    expect(clock.radarActiveUntilMs).toBe(HUNT + 12_000);
    clock.end();
    expect(clock.radarActiveUntilMs).toBeNull();
  });
  it('end clears every deadline; returnToLobby goes back to LOBBY', () => {
    const clock = huntingClock();
    clock.pause(HUNT + 1000);
    clock.end();
    expect(clock).toMatchObject({
      phase: 'ENDED', pausedPhase: null, pausedAtMs: null, phaseEndsAtMs: null, nextRadarAtMs: null, radarActiveUntilMs: null,
    });
    clock.returnToLobby();
    expect(clock.phase).toBe('LOBBY');
  });
});
