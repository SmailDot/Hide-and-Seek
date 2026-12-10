import { describe, expect, it } from 'vitest';
import { FailureLimiter } from '../src/security/rateLimit.js';

describe('FailureLimiter (5 failures / 30 s → 30 s lock)', () => {
  it('4 failures do not lock', () => {
    const limiter = new FailureLimiter();
    for (let t = 0; t < 4; t++) limiter.recordFailure('g', t * 1000);
    expect(limiter.isLocked('g', 4000)).toBe(false);
  });
  it('the 5th failure inside the window locks for 30 s', () => {
    const limiter = new FailureLimiter();
    for (let t = 0; t < 5; t++) limiter.recordFailure('g', t * 1000);
    expect(limiter.isLocked('g', 4000)).toBe(true);
    expect(limiter.isLocked('g', 33_999)).toBe(true);
    expect(limiter.isLocked('g', 34_000)).toBe(false);
  });
  it('failures older than 30 s do not count', () => {
    const limiter = new FailureLimiter();
    for (let t = 0; t < 4; t++) limiter.recordFailure('g', t * 1000);
    limiter.recordFailure('g', 40_000);
    expect(limiter.isLocked('g', 40_000)).toBe(false);
  });
  it('locks are per ghost', () => {
    const limiter = new FailureLimiter();
    for (let t = 0; t < 5; t++) limiter.recordFailure('g1', t);
    expect(limiter.isLocked('g2', 10)).toBe(false);
  });
  it('a failure exactly 30 s old no longer counts', () => {
    const limiter = new FailureLimiter();
    for (let t = 0; t < 4; t++) limiter.recordFailure('g', t);
    limiter.recordFailure('g', 30_000);
    expect(limiter.isLocked('g', 30_000)).toBe(false);
  });
  it('clear lifts every active lock', () => {
    const limiter = new FailureLimiter();
    for (let t = 0; t < 5; t++) limiter.recordFailure('g', t);
    limiter.clear();
    expect(limiter.isLocked('g', 10)).toBe(false);
  });
  it('clear forgets pending failures', () => {
    const limiter = new FailureLimiter();
    for (let t = 0; t < 4; t++) limiter.recordFailure('g', t);
    limiter.clear();
    limiter.recordFailure('g', 10);
    expect(limiter.isLocked('g', 10)).toBe(false);
  });
  it('after a lock expires the failure count starts fresh', () => {
    const limiter = new FailureLimiter(5, 100_000, 30_000);
    for (let t = 0; t < 5; t++) limiter.recordFailure('g', t * 1000);
    limiter.recordFailure('g', 40_000);
    expect(limiter.isLocked('g', 40_000)).toBe(false);
  });
});
