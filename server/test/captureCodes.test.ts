import { describe, expect, it } from 'vitest';
import { CaptureCodes, PIN_TTL_MS } from '../src/security/captureCodes.js';

const rngSequence = (values: number[]) => { let i = 0; return () => values[i++ % values.length]; };

describe('CaptureCodes', () => {
  it('issues a 4-digit PIN expiring after 120 s', () => {
    const codes = new CaptureCodes(rngSequence([0.0421]));
    expect(codes.issue('p1', 0)).toMatchObject({ pin: '0421', expiresAtMs: 120_000 });
    expect(PIN_TTL_MS).toBe(120_000);
  });
  it('never hands out a PIN already in use', () => {
    const codes = new CaptureCodes(rngSequence([0.1234, 0.1234, 0.5678]));
    codes.issue('p1', 0);
    expect(codes.issue('p2', 0).pin).toBe('5678');
  });
  it('findByPin resolves the current PIN to its owner', () => {
    const codes = new CaptureCodes(rngSequence([0.1111]));
    codes.issue('p1', 0);
    expect(codes.findByPin('1111', 1)).toBe('p1');
    expect(codes.findByPin('9999', 1)).toBeNull();
  });
  it('rotateDue rotates expired PINs and keeps the old one valid for 5 s', () => {
    const codes = new CaptureCodes(rngSequence([0.1111, 0.2222]));
    codes.issue('p1', 0);
    expect(codes.rotateDue(119_999)).toEqual([]);
    expect(codes.rotateDue(120_000)).toEqual(['p1']);
    expect(codes.get('p1')?.pin).toBe('2222');
    expect(codes.findByPin('1111', 125_000)).toBe('p1');
    expect(codes.findByPin('1111', 125_001)).toBeNull();
  });
  it('revoke makes the PIN unusable', () => {
    const codes = new CaptureCodes(rngSequence([0.1111]));
    codes.issue('p1', 0);
    codes.revoke('p1');
    expect(codes.findByPin('1111', 1)).toBeNull();
  });
  it('shift moves expiry and grace deadlines', () => {
    const codes = new CaptureCodes(rngSequence([0.1111, 0.2222]));
    codes.issue('p1', 0);
    codes.rotateDue(120_000);
    codes.shift(60_000);
    expect(codes.get('p1')?.expiresAtMs).toBe(300_000);
    expect(codes.findByPin('1111', 185_000)).toBe('p1');
  });
  it('a PIN still inside its grace window is not reissued', () => {
    const codes = new CaptureCodes(rngSequence([0.1111, 0.2222, 0.1111, 0.3333]));
    codes.issue('p1', 0);
    codes.rotateDue(120_000);
    expect(codes.issue('p2', 124_000).pin).toBe('3333');
  });
  it('a PIN whose grace window has passed can be reissued', () => {
    const codes = new CaptureCodes(rngSequence([0.1111, 0.2222, 0.1111]));
    codes.issue('p1', 0);
    codes.rotateDue(120_000);
    expect(codes.issue('p2', 125_001).pin).toBe('1111');
  });
  it('rotation never reissues the same PIN to its own owner', () => {
    const codes = new CaptureCodes(rngSequence([0.1111, 0.1111, 0.2222]));
    codes.issue('p1', 0);
    codes.rotateDue(120_000);
    expect(codes.get('p1')?.pin).toBe('2222');
  });
  it('clear empties all codes', () => {
    const codes = new CaptureCodes(rngSequence([0.1111, 0.2222]));
    codes.issue('p1', 0);
    codes.issue('p2', 0);
    codes.clear();
    expect(codes.get('p1')).toBeUndefined();
    expect(codes.findByPin('1111', 1)).toBeNull();
    expect(codes.findByPin('2222', 1)).toBeNull();
  });
});
