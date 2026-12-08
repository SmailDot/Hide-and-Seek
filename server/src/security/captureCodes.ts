export const PIN_TTL_MS = 120_000;
export const PIN_GRACE_MS = 5_000;
const PIN_SPACE = 10_000;
const PIN_LENGTH = 4;

export interface CodeEntry {
  pin: string;
  expiresAtMs: number;
  prev?: { pin: string; validUntilMs: number };
}

const isGraceActive = (entry: CodeEntry, pin: string, now: number) =>
  entry.prev?.pin === pin && now <= entry.prev.validUntilMs;

export class CaptureCodes {
  private entries = new Map<string, CodeEntry>();

  constructor(private rng: () => number) {}

  issue(id: string, now: number): CodeEntry {
    const pin = this.generateUnusedPin(now);
    const previous = this.entries.get(id);
    const entry: CodeEntry = {
      pin,
      expiresAtMs: now + PIN_TTL_MS,
      prev: previous && { pin: previous.pin, validUntilMs: now + PIN_GRACE_MS },
    };
    this.entries.set(id, entry);
    return entry;
  }

  rotateDue(now: number): string[] {
    const dueIds = [...this.entries].filter(([, entry]) => entry.expiresAtMs <= now).map(([id]) => id);
    for (const id of dueIds) this.issue(id, now);
    return dueIds;
  }

  findByPin(pin: string, now: number): string | null {
    for (const [id, entry] of this.entries) {
      if (entry.pin === pin || isGraceActive(entry, pin, now)) return id;
    }
    return null;
  }

  get(id: string): CodeEntry | undefined {
    return this.entries.get(id);
  }

  revoke(id: string): void {
    this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
  }

  shift(deltaMs: number): void {
    for (const entry of this.entries.values()) {
      entry.expiresAtMs += deltaMs;
      if (entry.prev) entry.prev.validUntilMs += deltaMs;
    }
  }

  private generateUnusedPin(now: number): string {
    let pin: string;
    do pin = String(Math.floor(this.rng() * PIN_SPACE)).padStart(PIN_LENGTH, '0');
    while (this.findByPin(pin, now) !== null);
    return pin;
  }
}
