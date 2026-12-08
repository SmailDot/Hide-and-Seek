import { describe, expect, it } from 'vitest';
import { SpeedTracker } from '../src/security/antiCheat.js';

const M = 1 / 111_195;
const p = (m: number) => ({ lat: 25 + m * M, lng: 121 });

describe('SpeedTracker', () => {
  it('first fix has no speed', () => {
    expect(new SpeedTracker().feed(p(0), 10, 0, 35)).toEqual({ speedKmh: null, exceeded: false });
  });
  it('computes km/h from accurate fixes ≥ 1.5 s apart', () => {
    const s = new SpeedTracker();
    s.feed(p(0), 10, 0, 35);
    expect(s.feed(p(10), 10, 2000, 35).speedKmh).toBeCloseTo(18, 0);
  });
  it('one fast segment is not enough; two consecutive are', () => {
    const s = new SpeedTracker();
    s.feed(p(0), 10, 0, 35);
    expect(s.feed(p(100), 10, 2000, 35).exceeded).toBe(false);
    expect(s.feed(p(200), 10, 4000, 35).exceeded).toBe(true);
  });
  it('a normal segment in between resets the strike count', () => {
    const s = new SpeedTracker();
    s.feed(p(0), 10, 0, 35);
    s.feed(p(100), 10, 2000, 35);
    s.feed(p(105), 10, 4000, 35);
    expect(s.feed(p(205), 10, 6000, 35).exceeded).toBe(false);
  });
  it('ignores fixes with accuracy > 30 m', () => {
    const s = new SpeedTracker();
    s.feed(p(0), 10, 0, 35);
    expect(s.feed(p(500), 31, 2000, 35)).toEqual({ speedKmh: null, exceeded: false });
    expect(s.feed(p(10), 10, 4000, 35).speedKmh).toBeCloseTo(9, 0);
  });
  it('ignores fixes less than 1.5 s after the last one', () => {
    const s = new SpeedTracker();
    s.feed(p(0), 10, 0, 35);
    expect(s.feed(p(100), 10, 1499, 35)).toEqual({ speedKmh: null, exceeded: false });
  });
  it('accepts a fix with accuracy exactly 30 m and exactly 1.5 s after the last', () => {
    const s = new SpeedTracker();
    s.feed(p(0), 30, 0, 35);
    expect(s.feed(p(15), 30, 1500, 35).speedKmh).toBeCloseTo(36, 0);
  });
});
