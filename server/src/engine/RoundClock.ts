import type { GamePhase, RoomConfig } from '../types/protocol.js';
import { MS_PER_SECOND, shiftedBy } from './time.js';

export type RunningPhase = 'HIDING' | 'HUNTING';

export interface RoundTiming {
  hidingMs: number;
  huntingMs: number;
  radarIntervalMs: number;
  radarRevealMs: number;
  radarFirstPulseImmediate: boolean;
}

export interface RadarUpdate {
  changed: boolean;
  revealedUntilMs: number | null;
}

export const isRunningPhase = (phase: GamePhase): phase is RunningPhase => phase === 'HIDING' || phase === 'HUNTING';

export const roundTimingOf = (config: RoomConfig): RoundTiming => ({
  hidingMs: config.hidingDurationSec * MS_PER_SECOND,
  huntingMs: config.gameDurationSec * MS_PER_SECOND,
  radarIntervalMs: config.radarIntervalSec * MS_PER_SECOND,
  radarRevealMs: config.radarRevealSec * MS_PER_SECOND,
  radarFirstPulseImmediate: config.radarFirstPulseImmediate,
});

export class RoundClock {
  private currentPhase: GamePhase = 'LOBBY';
  private phaseBeforePause: RunningPhase | null = null;
  private pauseStartedAtMs: number | null = null;
  private phaseDeadlineMs: number | null = null;
  private nextRadarSlotMs: number | null = null;
  private radarRevealEndsAtMs: number | null = null;
  private survivalAccruedUntilMs = 0;
  private timing: RoundTiming | null = null;

  get phase(): GamePhase { return this.currentPhase; }
  get pausedPhase(): RunningPhase | null { return this.phaseBeforePause; }
  get pausedAtMs(): number | null { return this.pauseStartedAtMs; }
  get phaseEndsAtMs(): number | null { return this.phaseDeadlineMs; }
  get nextRadarAtMs(): number | null { return this.nextRadarSlotMs; }
  get radarActiveUntilMs(): number | null { return this.radarRevealEndsAtMs; }

  isRunning(): boolean {
    return isRunningPhase(this.currentPhase);
  }

  isActive(): boolean {
    return this.isRunning() || this.currentPhase === 'PAUSED';
  }

  isPhaseOver(now: number): boolean {
    return this.phaseDeadlineMs !== null && now >= this.phaseDeadlineMs;
  }

  gameEndsAtMs(): number {
    return this.currentPhase === 'HIDING' ? this.phaseDeadlineMs! + this.roundTiming().huntingMs : this.phaseDeadlineMs!;
  }

  gameTimeAt(now: number): number {
    return this.pauseStartedAtMs ?? now;
  }

  startRound(now: number, timing: RoundTiming): void {
    this.timing = timing;
    this.currentPhase = 'HIDING';
    this.phaseDeadlineMs = now + timing.hidingMs;
    this.nextRadarSlotMs = null;
    this.radarRevealEndsAtMs = null;
    this.survivalAccruedUntilMs = now;
  }

  enterHuntingIfDue(now: number): boolean {
    if (this.currentPhase !== 'HIDING' || !this.isPhaseOver(now)) return false;
    const { huntingMs, radarIntervalMs, radarFirstPulseImmediate } = this.roundTiming();
    const huntStartMs = this.phaseDeadlineMs!;
    this.currentPhase = 'HUNTING';
    this.phaseDeadlineMs = huntStartMs + huntingMs;
    this.nextRadarSlotMs = radarFirstPulseImmediate ? huntStartMs : huntStartMs + radarIntervalMs;
    return true;
  }

  advanceRadar(now: number): RadarUpdate {
    let changed = false;
    if (this.radarRevealEndsAtMs !== null && now >= this.radarRevealEndsAtMs) {
      this.radarRevealEndsAtMs = null;
      changed = true;
    }
    if (this.nextRadarSlotMs === null || now < this.nextRadarSlotMs) return { changed, revealedUntilMs: null };
    return { changed: true, revealedUntilMs: this.pulseRadar(this.latestDueRadarSlot(now), now) };
  }

  advanceSurvival(now: number): number {
    const accruedUntilMs = this.currentPhase === 'HUNTING' ? Math.min(now, this.phaseDeadlineMs ?? now) : now;
    const elapsedMs = accruedUntilMs - this.survivalAccruedUntilMs;
    this.survivalAccruedUntilMs = accruedUntilMs;
    return elapsedMs;
  }

  pause(now: number): void {
    const runningPhase = this.currentPhase;
    if (!isRunningPhase(runningPhase)) throw new Error('only a running round can be paused');
    this.phaseBeforePause = runningPhase;
    this.pauseStartedAtMs = now;
    this.currentPhase = 'PAUSED';
  }

  resume(now: number): number {
    const pausedMs = now - this.pauseStartedAtMs!;
    this.phaseDeadlineMs = shiftedBy(this.phaseDeadlineMs, pausedMs);
    this.nextRadarSlotMs = shiftedBy(this.nextRadarSlotMs, pausedMs);
    this.radarRevealEndsAtMs = shiftedBy(this.radarRevealEndsAtMs, pausedMs);
    this.survivalAccruedUntilMs += pausedMs;
    this.currentPhase = this.phaseBeforePause!;
    this.phaseBeforePause = null;
    this.pauseStartedAtMs = null;
    return pausedMs;
  }

  end(): void {
    this.currentPhase = 'ENDED';
    this.phaseBeforePause = null;
    this.pauseStartedAtMs = null;
    this.phaseDeadlineMs = null;
    this.nextRadarSlotMs = null;
    this.radarRevealEndsAtMs = null;
  }

  returnToLobby(): void {
    this.currentPhase = 'LOBBY';
  }

  private roundTiming(): RoundTiming {
    if (!this.timing) throw new Error('round has not started');
    return this.timing;
  }

  private latestDueRadarSlot(now: number): number {
    const { radarIntervalMs } = this.roundTiming();
    const scheduledAtMs = this.nextRadarSlotMs!;
    const missedSlots = Math.floor((now - scheduledAtMs) / radarIntervalMs);
    return scheduledAtMs + missedSlots * radarIntervalMs;
  }

  private pulseRadar(slotAtMs: number, now: number): number | null {
    const { radarIntervalMs, radarRevealMs } = this.roundTiming();
    const revealEndsAtMs = slotAtMs + radarRevealMs;
    this.nextRadarSlotMs = slotAtMs + radarIntervalMs;
    if (revealEndsAtMs <= now) return null;
    this.radarRevealEndsAtMs = revealEndsAtMs;
    return revealEndsAtMs;
  }
}
