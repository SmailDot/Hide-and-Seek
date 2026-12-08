import { describe, expect, it } from 'vitest';
import { haversineMeters, isOutsideFence, averageWidthMeters, hasNegligibleArea, narrowestWidthMeters, polygonSelfIntersects } from '../src/engine/geo.js';
import { rectangleNearTaipei, nearTaipei } from './helpers.js';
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

describe('polygonSelfIntersects – degenerate shapes', () => {
  it('vertex touching a non-adjacent edge (T-touch) self-intersects', () => {
    const tTouch = [{ lat: 0, lng: 0 }, { lat: 0, lng: 2 }, { lat: 2, lng: 2 }, { lat: 2, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }];
    expect(polygonSelfIntersects(tTouch)).toBe(true);
  });
  it('duplicate consecutive vertex self-intersects', () => {
    const duplicated = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }, { lat: 1, lng: 0 }];
    expect(polygonSelfIntersects(duplicated)).toBe(true);
  });
  it('overlapping collinear edges self-intersect', () => {
    const folded = [{ lat: 0, lng: 0 }, { lat: 0, lng: 2 }, { lat: 1, lng: 2 }, { lat: 0, lng: 1 }];
    expect(polygonSelfIntersects(folded)).toBe(true);
  });
});

describe('hasNegligibleArea', () => {
  it('three collinear points have negligible area', () => {
    expect(hasNegligibleArea([{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 0, lng: 2 }])).toBe(true);
  });
  it('a real triangle has area', () => {
    expect(hasNegligibleArea([{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }])).toBe(false);
  });
});

describe('degenerate polygons at real-world coordinates', () => {
  const a = { lat: 22.6123, lng: 120.3011 };
  const b = { lat: 22.6211, lng: 120.3187 };
  const between = (fraction: number) => ({ lat: a.lat + fraction * (b.lat - a.lat), lng: a.lng + fraction * (b.lng - a.lng) });
  const fractions = Array.from({ length: 99 }, (_, i) => (i + 1) / 100);

  it('collinear triangle is negligible for every interpolated third point', () => {
    const accepted = fractions.filter((fraction) => !hasNegligibleArea([a, b, between(fraction)]));
    expect(accepted).toEqual([]);
  });
  it('vertex interpolated onto a non-adjacent edge is detected as a touch', () => {
    const notch = (touch: { lat: number; lng: number }) =>
      [a, b, { lat: 22.615, lng: 120.33 }, touch, { lat: 22.606, lng: 120.3011 }];
    const missed = fractions.filter((fraction) => !polygonSelfIntersects(notch(between(fraction))));
    expect(missed).toEqual([]);
  });
  it('a 100 m x 100 m square is not negligible', () => {
    const side = 100 / 111_195;
    expect(hasNegligibleArea([a, { lat: a.lat, lng: a.lng + side }, { lat: a.lat + side, lng: a.lng + side }, { lat: a.lat + side, lng: a.lng }])).toBe(false);
  });
});

describe('narrowestWidthMeters (vertex across the interior to a non-adjacent edge, near Taipei)', () => {
  const widthCases = [
    ['1 km x 1.1 m strip', 1.1, rectangleNearTaipei(1000, 1.1)],
    ['200 m x 19.9 m rectangle', 19.9, rectangleNearTaipei(200, 19.9)],
    ['200 m x 20.1 m rectangle', 20.1, rectangleNearTaipei(200, 20.1)],
    ['500 m square', 500, rectangleNearTaipei(500, 500)],
    ['hourglass with a neck', 10, [
      nearTaipei(0, 0), nearTaipei(200, 0), nearTaipei(105, 100), nearTaipei(200, 200), nearTaipei(0, 200), nearTaipei(95, 100),
    ]],
    ['square with a spike near the far edge', 10, [
      nearTaipei(0, 0), nearTaipei(200, 0), nearTaipei(200, 200), nearTaipei(100, 10), nearTaipei(0, 200),
    ]],
    ['sliver triangle', 5, [nearTaipei(0, 0), nearTaipei(1000, 0), nearTaipei(500, 5)]],
    ['fat 300-400-500 m triangle (shortest altitude)', 240, [nearTaipei(0, 0), nearTaipei(300, 0), nearTaipei(0, 400)]],
  ] as const;
  it.each(widthCases)('%s is %s m wide at its narrowest', (_name, expectedMeters, vertices) => {
    expect(narrowestWidthMeters([...vertices])).toBeCloseTo(expectedMeters, 1);
  });
  it.each(widthCases)('%s is %s m wide when wound the other way', (_name, expectedMeters, vertices) => {
    expect(narrowestWidthMeters([...vertices].reverse())).toBeCloseTo(expectedMeters, 1);
  });
});

describe('narrowestWidthMeters does not depend on how the fence is rotated', () => {
  const rotated = (points: readonly (readonly [number, number])[], degrees: number) => {
    const radians = (degrees * Math.PI) / 180;
    return points.map(([east, north]) =>
      nearTaipei(east * Math.cos(radians) - north * Math.sin(radians), east * Math.sin(radians) + north * Math.cos(radians)));
  };
  const everyDegree = Array.from({ length: 180 }, (_, degrees) => degrees);
  const mismeasuredAngles = (points: readonly (readonly [number, number])[], expectedMeters: number) =>
    everyDegree.filter((degrees) => {
      const vertices = rotated(points, degrees);
      return [vertices, [...vertices].reverse()].some((ring) => Math.abs(narrowestWidthMeters(ring) - expectedMeters) > 0.05);
    });

  it('a 200 m x 19.9 m rectangle measures 19.9 m at every rotation and winding', () => {
    expect(mismeasuredAngles([[0, 0], [200, 0], [200, 19.9], [0, 19.9]], 19.9)).toEqual([]);
  });
  it('a 300 m square traced with collinear extra vertices measures 300 m at every rotation and winding', () => {
    const traced = [[0, 0], [150, 0], [300, 0], [300, 100], [300, 108], [300, 300], [0, 300]] as const;
    expect(mismeasuredAngles(traced, 300)).toEqual([]);
  });
});

describe('averageWidthMeters (2 x area / perimeter, near Taipei)', () => {
  const square = rectangleNearTaipei(300, 300);
  it.each([
    ['300 m square', 150, square],
    ['300 m square wound the other way', 150, [...square].reverse()],
    ['300 m square with extra collinear vertices', 150, [
      nearTaipei(0, 0), nearTaipei(150, 0), nearTaipei(300, 0), nearTaipei(300, 100), nearTaipei(300, 108),
      nearTaipei(300, 300), nearTaipei(0, 300),
    ]],
    ['1 km x 1.1 m strip', (2 * 1000 * 1.1) / 2002.2, rectangleNearTaipei(1000, 1.1)],
    ['1 km x 25 m strip', (2 * 1000 * 25) / 2050, rectangleNearTaipei(1000, 25)],
  ])('%s averages %s m wide', (_name, expectedMeters, vertices) => {
    expect(averageWidthMeters(vertices)).toBeCloseTo(expectedMeters, 1);
  });
});
