import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, mergeConfig } from '../src/engine/config.js';
import { nearTaipei, rectangleNearTaipei } from './helpers.js';
import { averageWidthMeters, narrowestWidthMeters } from '../src/engine/geo.js';
import type { LatLng } from '../src/types/protocol.js';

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
    ['more selectedGhostIds than a room holds', { selectedGhostIds: Array.from({ length: 31 }, (_, i) => `p${i}`) }],
    ['patch is not an object', null],
  ])('rejects %s with INVALID_CONFIG', (_name, patch) => expect(err(patch)).toBe('INVALID_CONFIG'));
  it('accepts one selectedGhostId per seat in a full room', () => {
    expect(err({ selectedGhostIds: Array.from({ length: 30 }, (_, i) => `p${i}`) })).toBe('ok');
  });
  it('accepts a valid circle fence',() => expect(err({ geofence: circle })).toBe('ok'));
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

  it.each([
    ['hidingDurationSec', 30, 900],
    ['gameDurationSec', 300, 7200],
    ['radarIntervalSec', 60, 900],
    ['oobGraceSec', 5, 60],
    ['maxSpeedKmh', 10, 60],
    ['initialGhostCount', 1, 29],
  ])('%s accepts both range ends and rejects just outside', (field, min, max) => {
    expect(err({ [field]: min })).toBe('ok');
    expect(err({ [field]: max })).toBe('ok');
    expect(err({ [field]: min - 1 })).toBe('INVALID_CONFIG');
    expect(err({ [field]: max + 1 })).toBe('INVALID_CONFIG');
  });
  it('radarRevealSec accepts 5 and 60 and rejects 4 and 61', () => {
    const withReveal = (radarRevealSec: number) => ({ radarIntervalSec: 120, radarRevealSec });
    expect(err(withReveal(5))).toBe('ok');
    expect(err(withReveal(60))).toBe('ok');
    expect(err(withReveal(4))).toBe('INVALID_CONFIG');
    expect(err(withReveal(61))).toBe('INVALID_CONFIG');
  });
  it('rejects Infinity', () => expect(err({ gameDurationSec: Number.POSITIVE_INFINITY })).toBe('INVALID_CONFIG'));
  it('rejects unknown oobPenalty', () => expect(err({ oobPenalty: 'BAN' })).toBe('INVALID_CONFIG'));
  it('rejects non-boolean flag', () => expect(err({ allowManualGhostPick: 'yes' })).toBe('INVALID_CONFIG'));

  it.each([
    ['radius', 100, 2000, 'radiusMeters'],
    ['buffer', 0, 50, 'bufferMeters'],
  ])('circle %s accepts both range ends and rejects just outside', (_name, min, max, key) => {
    const fence = (value: number) => ({ geofence: { ...circle, [key]: value } });
    expect(err(fence(min))).toBe('ok');
    expect(err(fence(max))).toBe('ok');
    expect(err(fence(min - 1))).toBe('INVALID_GEOFENCE');
    expect(err(fence(max + 1))).toBe('INVALID_GEOFENCE');
  });
  it('polygon accepts 3 and 20 vertices and rejects 21', () => {
    const ring = (count: number) => ({
      geofence: {
        type: 'POLYGON', bufferMeters: 15,
        vertices: Array.from({ length: count }, (_, i) => {
          const angle = (2 * Math.PI * i) / count;
          return { lat: Math.sin(angle), lng: Math.cos(angle) };
        }),
      },
    });
    expect(err(ring(3))).toBe('ok');
    expect(err(ring(20))).toBe('ok');
    expect(err(ring(21))).toBe('INVALID_GEOFENCE');
  });
  it('rejects a zero-area polygon of collinear points', () => {
    const vertices = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 0, lng: 2 }];
    const line = { type: 'POLYGON', bufferMeters: 15, vertices };
    expect(err({ geofence: line })).toBe('INVALID_GEOFENCE');
  });
  const polygon = (vertices: readonly LatLng[]) => ({ type: 'POLYGON', bufferMeters: 15, vertices });
  const rejection = (message: string) => ({ ok: false, errorCode: 'INVALID_GEOFENCE', message });
  it('rejects a 1 km x 1.1 m strip because it averages under 20 m wide', () => {
    expect(mergeConfig(DEFAULT_CONFIG, { geofence: polygon(rectangleNearTaipei(1000, 1.1)) }))
      .toEqual(rejection('polygon must average at least 20 m wide'));
  });
  it('rejects an hourglass that averages wide enough but has a 10 m neck', () => {
    const hourglass = [
      nearTaipei(0, 0), nearTaipei(200, 0), nearTaipei(105, 100), nearTaipei(200, 200), nearTaipei(0, 200), nearTaipei(95, 100),
    ];
    expect(averageWidthMeters(hourglass)).toBeGreaterThan(20);
    expect(mergeConfig(DEFAULT_CONFIG, { geofence: polygon(hourglass) }))
      .toEqual(rejection('polygon must be at least 20 m wide at its narrowest'));
  });
  it('accepts a square whose spike comes exactly 20 m from the far side', () => {
    const twentyMetersOfLatitude = ((20 / 6_371_000) * 180) / Math.PI;
    const vertices = [
      { lat: 0, lng: 0 }, { lat: 0, lng: 0.009 }, { lat: 0.009, lng: 0.009 }, { lat: twentyMetersOfLatitude, lng: 0.0045 }, { lat: 0.009, lng: 0 },
    ];
    expect(narrowestWidthMeters(vertices)).toBe(20);
    expect(err({ geofence: polygon(vertices) })).toBe('ok');
  });
  it('accepts a long 25 m-wide strip', () => expect(err({ geofence: polygon(rectangleNearTaipei(1000, 25)) })).toBe('ok'));

  describe('wide fences traced with closely spaced vertices', () => {
    const cornerRadius = 12.8;
    const quarterArc = (centerEast: number, centerNorth: number, fromDegrees: number, toDegrees: number) =>
      Array.from({ length: 5 }, (_, i) => {
        const radians = ((fromDegrees + ((toDegrees - fromDegrees) * i) / 4) * Math.PI) / 180;
        return nearTaipei(centerEast + cornerRadius * Math.cos(radians), centerNorth + cornerRadius * Math.sin(radians));
      });
    const tracedFences = [
      ['a 300 m square with extra vertices along its sides', [
        nearTaipei(0, 0), nearTaipei(150, 0), nearTaipei(300, 0), nearTaipei(300, 100), nearTaipei(300, 108),
        nearTaipei(300, 300), nearTaipei(0, 300),
      ]],
      ['a 300 m square with an extra vertex 10 m from a corner', [
        nearTaipei(0, 0), nearTaipei(300, 0), nearTaipei(300, 10), nearTaipei(300, 300), nearTaipei(0, 300),
      ]],
      ['a hand-traced 300 m quadrilateral with a vertex 10 m from its 91° corner', [
        nearTaipei(0, 0), nearTaipei(300, 0), nearTaipei(300.2, 10), nearTaipei(305, 300), nearTaipei(0, 300),
      ]],
      ['a 300 m square with a small V-shaped dent in one side', [
        nearTaipei(0, 0), nearTaipei(140, 0), nearTaipei(145, 8), nearTaipei(150, 0), nearTaipei(300, 0),
        nearTaipei(300, 300), nearTaipei(0, 300),
      ]],
      ['a 300 m square with one corner rounded by vertices 5 m apart', [
        nearTaipei(0, 0), nearTaipei(300, 0), ...quarterArc(300 - cornerRadius, 300 - cornerRadius, 0, 90), nearTaipei(0, 300),
      ]],
      ['an L-shape with 100 m arms and its inner corner rounded by vertices 5 m apart', [
        nearTaipei(0, 0), nearTaipei(300, 0), nearTaipei(300, 100),
        ...quarterArc(100 + cornerRadius, 100 + cornerRadius, 270, 180), nearTaipei(100, 300), nearTaipei(0, 300),
      ]],
    ] as const;
    const fence = (vertices: readonly LatLng[]) => ({ geofence: polygon(vertices) });
    it.each(tracedFences)('accepts %s', (_name, vertices) => expect(err(fence(vertices))).toBe('ok'));
    it.each(tracedFences)('accepts %s wound the other way', (_name, vertices) => {
      expect(err(fence([...vertices].reverse()))).toBe('ok');
    });
  });

  describe('geofence sanitising', () => {
    const storedFence = (geofence: unknown) => {
      const r = mergeConfig(DEFAULT_CONFIG, { geofence });
      return r.ok ? r.config.geofence : r;
    };
    it('keeps only circle fields', () => {
      const dirty = { ...circle, center: { lat: 25, lng: 121, x: 'junk' }, vertices: 'nope', evil: 'x' };
      expect(storedFence(dirty)).toEqual(circle);
    });
    it('keeps only polygon fields', () => {
      const dirty = {
        type: 'POLYGON', bufferMeters: 15, evil: 'x', center: 'nope', radiusMeters: 'nope',
        vertices: [{ lat: 0, lng: 0, z: 1 }, { lat: 0, lng: 1, z: 1 }, { lat: 1, lng: 0, z: 1 }],
      };
      expect(storedFence(dirty)).toEqual({
        type: 'POLYGON', bufferMeters: 15, vertices: [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }],
      });
    });
  });
});
