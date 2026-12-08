import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, mergeConfig } from '../src/engine/config.js';

const circle = { type: 'CIRCLE', center: { lat: 25, lng: 121 }, radiusMeters: 300, bufferMeters: 15 };
const err = (patch: unknown) => {
  const r = mergeConfig(DEFAULT_CONFIG, patch);
  return r.ok ? 'ok' : r.errorCode;
};

describe('mergeConfig', () => {
  it('defaults match ARCHITECTURE.md §4.2', () => {
    expect(DEFAULT_CONFIG).toEqual({
      geofence: null, hidingDurationSec: 180, gameDurationSec: 1800, radarIntervalSec: 180, radarRevealSec: 12,
      radarFirstPulseImmediate: false, oobGraceSec: 15, oobPenalty: 'CONVERT_TO_GHOST', captureMode: 'INFECTION',
      initialGhostCount: 1, maxSpeedKmh: 35, allowManualGhostPick: false,
    });
  });
  it('empty patch keeps defaults', () => expect(mergeConfig(DEFAULT_CONFIG, {})).toEqual({ ok: true, config: DEFAULT_CONFIG }));
  it('partial patch only changes given fields', () => {
    const r = mergeConfig(DEFAULT_CONFIG, { hidingDurationSec: 60 });
    expect(r.ok && r.config).toEqual({ ...DEFAULT_CONFIG, hidingDurationSec: 60 });
  });
  it.each([
    ['hidingDurationSec below 30', { hidingDurationSec: 29 }],
    ['gameDurationSec above 7200', { gameDurationSec: 7201 }],
    ['radarRevealSec >= radarIntervalSec', { radarIntervalSec: 60, radarRevealSec: 60 }],
    ['NaN', { oobGraceSec: Number.NaN }],
    ['non-integer', { maxSpeedKmh: 35.5 }],
    ['string number', { hidingDurationSec: '60' }],
    ['unknown field', { foo: 1 }],
    ['bad enum', { captureMode: 'ZOMBIE' }],
    ['non-array selectedGhostIds', { selectedGhostIds: 'p1' }],
    ['patch is not an object', null],
  ])('rejects %s with INVALID_CONFIG', (_name, patch) => expect(err(patch)).toBe('INVALID_CONFIG'));
  it('accepts a valid circle fence', () => expect(err({ geofence: circle })).toBe('ok'));
  it.each([
    ['radius 99', { ...circle, radiusMeters: 99 }],
    ['radius 2001', { ...circle, radiusMeters: 2001 }],
    ['buffer 51', { ...circle, bufferMeters: 51 }],
    ['missing center', { ...circle, center: undefined }],
    ['lat 91', { ...circle, center: { lat: 91, lng: 0 } }],
    ['polygon with 2 vertices', { type: 'POLYGON', bufferMeters: 15, vertices: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }] }],
    ['bow-tie polygon', { type: 'POLYGON', bufferMeters: 15, vertices: [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }, { lat: 1, lng: 1 }] }],
    ['unknown type', { ...circle, type: 'SQUARE' }],
  ])('rejects fence with %s as INVALID_GEOFENCE', (_name, geofence) => expect(err({ geofence })).toBe('INVALID_GEOFENCE'));
  it('allows clearing the fence back to null', () => expect(err({ geofence: null })).toBe('ok'));
});
