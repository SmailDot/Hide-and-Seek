import { describe, expect, it } from 'vitest';
import { CaptureCodes, PIN_TTL_MS } from '../src/security/captureCodes.js';

const seq = (values: number[]) => { let i = 0; return () => values[i++ % values.length]; };

describe('CaptureCodes', () => {
  it('issues a 4-digit PIN expiring after 120 s', () => {
    const c = new CaptureCodes(seq([0.0421]));
    expect(c.issue('p1', 0)).toMatchObject({ pin: '0421', expiresAtMs: 120_000 });
    expect(PIN_TTL_MS).toBe(120_000);
  });
  it('never hands out a PIN already in use', () => {
    const c = new CaptureCodes(seq([0.1234, 0.1234, 0.5678]));
    c.issue('p1', 0);
    expect(c.issue('p2', 0).pin).toBe('5678');
  });
  it('findByPin resolves the current PIN to its owner', () => {
    const c = new CaptureCodes(seq([0.1111]));
    c.issue('p1', 0);
    expect(c.findByPin('1111', 1)).toBe('p1');
    expect(c.findByPin('9999', 1)).toBeNull();
  });
  it('rotateDue rotates expired PINs and keeps the old one valid for 5 s', () => {
    const c = new CaptureCodes(seq([0.1111, 0.2222]));
    c.issue('p1', 0);
    expect(c.rotateDue(119_999)).toEqual([]);
    expect(c.rotateDue(120_000)).toEqual(['p1']);
    expect(c.get('p1')?.pin).toBe('2222');
    expect(c.findByPin('1111', 125_000)).toBe('p1');
    expect(c.findByPin('1111', 125_001)).toBeNull();
  });
  it('revoke makes the PIN unusable', () => {
    const c = new CaptureCodes(seq([0.1111]));
    c.issue('p1', 0);
    c.revoke('p1');
    expect(c.findByPin('1111', 1)).toBeNull();
  });
  it('shift moves expiry and grace deadlines', () => {
    const c = new CaptureCodes(seq([0.1111, 0.2222]));
    c.issue('p1', 0);
    c.rotateDue(120_000);
    c.shift(60_000);
    expect(c.get('p1')?.expiresAtMs).toBe(300_000);
    expect(c.findByPin('1111', 185_000)).toBe('p1');
  });
  it('a PIN still inside its grace window is not reissued', () => {
    const c = new CaptureCodes(seq([0.1111, 0.2222, 0.1111, 0.3333]));
    c.issue('p1', 0);
    c.rotateDue(120_000);
    expect(c.issue('p2', 124_000).pin).toBe('3333');
  });
  it('a PIN whose grace window has passed can be reissued', () => {
    const c = new CaptureCodes(seq([0.1111, 0.2222, 0.1111]));
    c.issue('p1', 0);
    c.rotateDue(120_000);
    expect(c.issue('p2', 125_001).pin).toBe('1111');
  });
});
