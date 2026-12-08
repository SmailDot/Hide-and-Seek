import type { GeofenceConfig, LatLng } from '../types/protocol.js';

const EARTH_RADIUS_METERS = 6_371_000;
const MIN_FENCE_AREA_SQ_METERS = 1;
const TOUCH_TOLERANCE_METERS = 0.5;

interface PlanarPoint {
  x: number;
  y: number;
}

const clampToUnit = (value: number) => Math.max(0, Math.min(1, value));

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

export function haversineMeters(a: LatLng, b: LatLng): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(h));
}

// Equirectangular projection around `origin`; accurate enough for fences up to ~2 km.
function projectToMeters(point: LatLng, origin: LatLng): PlanarPoint {
  return {
    x: toRadians(point.lng - origin.lng) * EARTH_RADIUS_METERS * Math.cos(toRadians(origin.lat)),
    y: toRadians(point.lat - origin.lat) * EARTH_RADIUS_METERS,
  };
}

function distanceToSegmentMeters(point: LatLng, segmentStart: LatLng, segmentEnd: LatLng): number {
  const start = projectToMeters(segmentStart, point);
  const end = projectToMeters(segmentEnd, point);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const closestFraction = lengthSquared === 0 ? 0 : clampToUnit(-(start.x * dx + start.y * dy) / lengthSquared);
  return Math.hypot(start.x + closestFraction * dx, start.y + closestFraction * dy);
}

function pointInPolygon(point: LatLng, vertices: LatLng[]): boolean {
  let inside = false;
  for (let i = 0, previous = vertices.length - 1; i < vertices.length; previous = i++) {
    const a = vertices[i];
    const b = vertices[previous];
    const straddlesPointLatitude = a.lat > point.lat !== b.lat > point.lat;
    if (!straddlesPointLatitude) continue;
    const lngOfEdgeAtPointLat = ((b.lng - a.lng) * (point.lat - a.lat)) / (b.lat - a.lat) + a.lng;
    if (point.lng < lngOfEdgeAtPointLat) inside = !inside;
  }
  return inside;
}

function distanceToPolygonEdgesMeters(point: LatLng, vertices: LatLng[]): number {
  let nearest = Infinity;
  for (let i = 0; i < vertices.length; i++) {
    nearest = Math.min(nearest, distanceToSegmentMeters(point, vertices[i], vertices[(i + 1) % vertices.length]));
  }
  return nearest;
}

export function isOutsideFence(fence: GeofenceConfig, point: LatLng): boolean {
  if (fence.type === 'CIRCLE') {
    return haversineMeters(fence.center!, point) > fence.radiusMeters! + fence.bufferMeters;
  }
  const vertices = fence.vertices!;
  if (pointInPolygon(point, vertices)) return false;
  return distanceToPolygonEdgesMeters(point, vertices) > fence.bufferMeters;
}

const orientation = (a: LatLng, b: LatLng, c: LatLng) =>
  Math.sign((b.lng - a.lng) * (c.lat - a.lat) - (b.lat - a.lat) * (c.lng - a.lng));

const liesOnSegment = (point: LatLng, start: LatLng, end: LatLng) =>
  distanceToSegmentMeters(point, start, end) <= TOUCH_TOLERANCE_METERS;

const segmentsProperlyCross = (a: LatLng, b: LatLng, c: LatLng, d: LatLng) =>
  orientation(a, b, c) * orientation(a, b, d) < 0 && orientation(c, d, a) * orientation(c, d, b) < 0;

const segmentsIntersect = (a: LatLng, b: LatLng, c: LatLng, d: LatLng) =>
  segmentsProperlyCross(a, b, c, d)
  || liesOnSegment(c, a, b) || liesOnSegment(d, a, b)
  || liesOnSegment(a, c, d) || liesOnSegment(b, c, d);

const projectPolygon = (vertices: LatLng[]) => vertices.map((vertex) => projectToMeters(vertex, vertices[0]));

const doubledSignedArea = (planar: PlanarPoint[]) =>
  planar.reduce((sum, a, i) => {
    const b = planar[(i + 1) % planar.length];
    return sum + (a.x * b.y - b.x * a.y);
  }, 0);

export function hasNegligibleArea(vertices: LatLng[]): boolean {
  return Math.abs(doubledSignedArea(projectPolygon(vertices))) / 2 < MIN_FENCE_AREA_SQ_METERS;
}

const cross = (origin: PlanarPoint, a: PlanarPoint, b: PlanarPoint) =>
  (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);

const fractionAlongEdge = (point: PlanarPoint, start: PlanarPoint, end: PlanarPoint) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  return ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy);
};

const pointAlongEdge = (start: PlanarPoint, end: PlanarPoint, fraction: number): PlanarPoint =>
  ({ x: start.x + fraction * (end.x - start.x), y: start.y + fraction * (end.y - start.y) });

const planarDistance = (a: PlanarPoint, b: PlanarPoint) => Math.hypot(a.x - b.x, a.y - b.y);

const runOpposite = (aStart: PlanarPoint, aEnd: PlanarPoint, bStart: PlanarPoint, bEnd: PlanarPoint) => {
  const dot = (aEnd.x - aStart.x) * (bEnd.x - bStart.x) + (aEnd.y - aStart.y) * (bEnd.y - bStart.y);
  return dot / (planarDistance(aStart, aEnd) * planarDistance(bStart, bEnd)) < -Math.SQRT1_2;
};

export function averageWidthMeters(vertices: LatLng[]): number {
  const ring = projectPolygon(vertices);
  const perimeter = ring.reduce((sum, point, i) => sum + planarDistance(point, ring[(i + 1) % ring.length]), 0);
  return Math.abs(doubledSignedArea(ring)) / perimeter;
}

export function narrowestWidthMeters(vertices: LatLng[]): number {
  const ring = projectPolygon(vertices);
  const count = ring.length;
  const vertexAt = (index: number) => ring[(index + count) % count];
  const orientation = Math.sign(doubledSignedArea(ring));

  const facesAcrossInterior = (point: PlanarPoint, start: PlanarPoint, end: PlanarPoint) =>
    (orientation * cross(start, end, point)) / planarDistance(start, end) > TOUCH_TOLERANCE_METERS;
  const isReflex = (index: number) => facesAcrossInterior(vertexAt(index), vertexAt(index - 1), vertexAt(index + 1));
  const hasEdgeRunningOpposite = (v: number, start: PlanarPoint, end: PlanarPoint) =>
    runOpposite(vertexAt(v - 1), ring[v], start, end) || runOpposite(ring[v], vertexAt(v + 1), start, end);

  const widthAcross = (v: number, e: number) => {
    const [point, start, end] = [ring[v], vertexAt(e), vertexAt(e + 1)];
    if (!facesAcrossInterior(point, start, end)) return Infinity;
    const fraction = fractionAlongEdge(point, start, end);
    const footFallsOnEdge = fraction >= 0 && fraction <= 1;
    const nearestEndpoint = fraction < 0 ? e : e + 1;
    const leavesVertexAcross = isReflex(v) || hasEdgeRunningOpposite(v, start, end);
    const reachesAcross = footFallsOnEdge ? leavesVertexAcross : isReflex(nearestEndpoint);
    if (!reachesAcross) return Infinity;
    return planarDistance(point, pointAlongEdge(start, end, clampToUnit(fraction)));
  };

  let narrowest = Infinity;
  for (let v = 0; v < count; v++) {
    for (let e = 0; e < count; e++) {
      const edgeTouchesVertex = e === v || (e + 1) % count === v;
      if (!edgeTouchesVertex) narrowest = Math.min(narrowest, widthAcross(v, e));
    }
  }
  return narrowest;
}

export function polygonSelfIntersects(vertices: LatLng[]): boolean {
  const count = vertices.length;
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      const sharesVertex = j === i + 1 || (i === 0 && j === count - 1);
      if (sharesVertex) continue;
      const [a, b] = [vertices[i], vertices[(i + 1) % count]];
      const [c, d] = [vertices[j], vertices[(j + 1) % count]];
      if (segmentsIntersect(a, b, c, d)) return true;
    }
  }
  return false;
}
