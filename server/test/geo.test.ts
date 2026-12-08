import { describe, expect, it } from 'vitest';
import { haversineMeters, isOutsideFence, polygonSelfIntersects } from '../src/engine/geo.js';
import type { GeofenceConfig } from '../src/types/protocol.js';

const M = 1 / 111_195;
const north = (m: number) => ({ lat: 25 + m * M, lng: 121 });
const circle: GeofenceConfig = { type: 'CIRCLE', center: { lat: 25, lng: 121 }, radiusMeters: 100, bufferMeters: 15 };
const square: GeofenceConfig = {
  type: 'POLYGON', bufferMeters: 15,
  vertices: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }, { lat: 0.01, lng: 0.01 }, { lat: 0.01, lng: 0 }],
};

describe('haversineMeters', () => {
  it('one degree of latitude is ~111,195 m', () => {
    expect(haversineMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111_195, -1);
  });
  it('same point is 0 m', () => {
    expect(haversineMeters(north(0), north(0))).toBe(0);
  });
});

describe('isOutsideFence – circle (r=100, buffer=15)', () => {
  it('inside the radius is not outside', () => expect(isOutsideFence(circle, north(50))).toBe(false));
  it('inside the buffer band (110 m) is not outside', () => expect(isOutsideFence(circle, north(110))).toBe(false));
  it('beyond radius+buffer (120 m) is outside', () => expect(isOutsideFence(circle, north(120))).toBe(true));
});

describe('isOutsideFence – polygon square (buffer=15)', () => {
  it('centre is not outside', () => expect(isOutsideFence(square, { lat: 0.005, lng: 0.005 })).toBe(false));
  it('11 m south of the edge is within buffer', () => expect(isOutsideFence(square, { lat: -0.0001, lng: 0.005 })).toBe(false));
  it('22 m south of the edge is outside', () => expect(isOutsideFence(square, { lat: -0.0002, lng: 0.005 })).toBe(true));
});

describe('polygonSelfIntersects', () => {
  it('square does not self-intersect', () => expect(polygonSelfIntersects(square.vertices!)).toBe(false));
  it('bow-tie self-intersects', () => {
    expect(polygonSelfIntersects([{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }, { lat: 1, lng: 1 }])).toBe(true);
  });
  it('triangle never self-intersects', () => {
    expect(polygonSelfIntersects([{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }])).toBe(false);
  });
});
