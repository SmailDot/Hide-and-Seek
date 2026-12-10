import { describe, expect, it } from 'vitest';
import { parseAuth, parseLocation, parseRefereeAction } from '../src/security/validate.js';

const good = { deviceId: '3f2b9c1e-aaaa-4bbb-8ccc-123456789abc', nickname: ' 小明 ', platform: 'ios_web', appVersion: '1.0.0' };

describe('parseAuth', () => {
  it('accepts a valid handshake and trims the nickname', () => {
    expect(parseAuth(good)).toEqual({ ...good, nickname: '小明' });
  });
  it('counts emoji as one character each (16 max)', () => {
    expect(parseAuth({ ...good, nickname: '😀'.repeat(16) })).not.toBeNull();
    expect(parseAuth({ ...good, nickname: '😀'.repeat(17) })).toBeNull();
  });
  it('drops unknown handshake fields', () => {
    expect(parseAuth({ ...good, isAdmin: true })).toEqual({ ...good, nickname: '小明' });
  });
  it.each([
    ['empty nickname', { ...good, nickname: '   ' }],
    ['bad platform', { ...good, platform: 'ios' }],
    ['short deviceId', { ...good, deviceId: 'abc' }],
    ['deviceId with spaces', { ...good, deviceId: 'abc def ghi jkl' }],
    ['overlong deviceId', { ...good, deviceId: 'a'.repeat(65) }],
    ['missing appVersion', { ...good, appVersion: undefined }],
    ['overlong appVersion', { ...good, appVersion: '1'.repeat(33) }],
    ['not an object', 'hello'],
    ['null', null],
  ])('rejects %s', (_n, raw) => expect(parseAuth(raw)).toBeNull());
});

describe('parseLocation', () => {
  const loc = { lat: 25, lng: 121, accuracy: 8, isMock: false, timestampMs: 1 };
  it('accepts a valid update', () => expect(parseLocation(loc)).toEqual(loc));
  it('accepts the exact coordinate bounds', () => {
    expect(parseLocation({ ...loc, lat: -90, lng: 180 })).not.toBeNull();
  });
  it.each([
    ['NaN lat', { ...loc, lat: Number.NaN }],
    ['Infinity lng', { ...loc, lng: Number.POSITIVE_INFINITY }],
    ['string lat', { ...loc, lat: '25' }],
    ['lat 91', { ...loc, lat: 91 }],
    ['lng -181', { ...loc, lng: -181 }],
    ['negative accuracy', { ...loc, accuracy: -1 }],
    ['missing isMock', { ...loc, isMock: undefined }],
    ['missing timestampMs', { ...loc, timestampMs: undefined }],
    ['null', null],
  ])('rejects %s', (_n, raw) => expect(parseLocation(raw)).toBeNull());
});

describe('parseRefereeAction', () => {
  it('accepts known actions', () => expect(parseRefereeAction({ action: 'KICK', targetPlayerId: 'x' })).toEqual({ action: 'KICK', targetPlayerId: 'x' }));
  it('keeps a string message and drops non-string optional fields', () => {
    expect(parseRefereeAction({ action: 'BROADCAST', message: 'hi', targetPlayerId: 7 })).toEqual({ action: 'BROADCAST', message: 'hi' });
  });
  it('rejects unknown actions', () => expect(parseRefereeAction({ action: 'NUKE' })).toBeNull());
  it.each([['null', null], ['a string', 'KICK'], ['no action', {}]])('rejects %s', (_n, raw) => expect(parseRefereeAction(raw)).toBeNull());
});
