import { describe, expect, it } from 'vitest';
import { FailureLimiter } from '../src/security/rateLimit.js';

describe('FailureLimiter (5 failures / 30 s → 30 s lock)', () => {
  it('4 failures do not lock', () => {
    const l = new FailureLimiter();
    for (let t = 0; t < 4; t++) l.recordFailure('g', t * 1000);
    expect(l.isLocked('g', 4000)).toBe(false);
  });
  it('the 5th failure inside the window locks for 30 s', () => {
    const l = new FailureLimiter();
    for (let t = 0; t < 5; t++) l.recordFailure('g', t * 1000);
    expect(l.isLocked('g', 4000)).toBe(true);
    expect(l.isLocked('g', 33_999)).toBe(true);
    expect(l.isLocked('g', 34_000)).toBe(false);
  });
  it('failures older than 30 s do not count', () => {
    const l = new FailureLimiter();
    for (let t = 0; t < 4; t++) l.recordFailure('g', t * 1000);
    l.recordFailure('g', 40_000);
    expect(l.isLocked('g', 40_000)).toBe(false);
  });
  it('locks are per ghost', () => {
    const l = new FailureLimiter();
    for (let t = 0; t < 5; t++) l.recordFailure('g1', t);
    expect(l.isLocked('g2', 10)).toBe(false);
  });
  it('a failure exactly 30 s old no longer counts', () => {
    const l = new FailureLimiter();
    for (let t = 0; t < 4; t++) l.recordFailure('g', t);
    l.recordFailure('g', 30_000);
    expect(l.isLocked('g', 30_000)).toBe(false);
  });
});
