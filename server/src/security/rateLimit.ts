const DEFAULT_MAX_FAILURES = 5;
const DEFAULT_WINDOW_MS = 30_000;
const DEFAULT_LOCK_MS = 30_000;

export class FailureLimiter {
  private failureTimes = new Map<string, number[]>();
  private lockedUntilMs = new Map<string, number>();

  constructor(
    private maxFailures = DEFAULT_MAX_FAILURES,
    private windowMs = DEFAULT_WINDOW_MS,
    private lockMs = DEFAULT_LOCK_MS,
  ) {}

  isLocked(id: string, now: number): boolean {
    return now < (this.lockedUntilMs.get(id) ?? 0);
  }

  recordFailure(id: string, now: number): void {
    const recent = (this.failureTimes.get(id) ?? []).filter((time) => now - time < this.windowMs);
    recent.push(now);
    if (recent.length >= this.maxFailures) this.lock(id, now);
    else this.failureTimes.set(id, recent);
  }

  clear(): void {
    this.failureTimes.clear();
    this.lockedUntilMs.clear();
  }

  private lock(id: string, now: number): void {
    this.lockedUntilMs.set(id, now + this.lockMs);
    this.failureTimes.delete(id);
  }
}
