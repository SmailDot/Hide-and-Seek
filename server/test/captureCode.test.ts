import { describe, expect, it } from 'vitest';
import { parseCaptureCode } from '../src/engine/captureCode.js';

const ROOM = 'ABCDEF';

describe('parseCaptureCode', () => {
  it('reads a bare 4-digit PIN', () => {
    expect(parseCaptureCode('0421', ROOM)).toEqual({ kind: 'PIN', pin: '0421' });
  });
  it('trims surrounding whitespace', () => {
    expect(parseCaptureCode(' \t0421\n', ROOM)).toEqual({ kind: 'PIN', pin: '0421' });
  });
  it('reads a QR payload for this room', () => {
    expect(parseCaptureCode('CTAG:ABCDEF:p1:0421', ROOM)).toEqual({ kind: 'QR', victimId: 'p1', pin: '0421' });
  });
  it('keeps colons inside the victim id', () => {
    expect(parseCaptureCode('CTAG:ABCDEF:dev:42:x:0421', ROOM)).toEqual({ kind: 'QR', victimId: 'dev:42:x', pin: '0421' });
  });
  it('rejects a QR payload for another room', () => {
    expect(parseCaptureCode('CTAG:ZZZZZZ:p1:0421', ROOM)).toBeNull();
  });
  it.each([
    '', '   ', '123', '12345', 'abcd', '１２３４', '12 34',
    'CTAG:ABCDEF:p1', 'CTAG:ABCDEF::0421', 'CTAG:ABCDEF:p1:12345', 'CTAG:ABCDEF:p1:abcd', 'ctag:ABCDEF:p1:0421',
  ])('rejects malformed input %j', (raw) => {
    expect(parseCaptureCode(raw, ROOM)).toBeNull();
  });
});
