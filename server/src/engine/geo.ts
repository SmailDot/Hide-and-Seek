import type { GeofenceConfig, LatLng } from '../types/protocol.js';

const EARTH_RADIUS_METERS = 6_371_000;

interface PlanarPoint {
  x: number;
  y: number;
}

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
  const closestFraction = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(start.x * dx + start.y * dy) / lengthSquared));
  return Math.hypot(start.x + closestFraction * dx, start.y + closestFraction * dy);
}

export function pointInPolygon(point: LatLng, vertices: LatLng[]): boolean {
  let inside = false;
  for (let i = 0, previous = vertices.length - 1; i < vertices.length; previous = i++) {
    const a = vertices[i];
    const b = vertices[previous];
    const straddlesPointLatitude = a.lat > point.lat !== b.lat > point.lat;
    const lngOfEdgeAtPointLat = ((b.lng - a.lng) * (point.lat - a.lat)) / (b.lat - a.lat) + a.lng;
    if (straddlesPointLatitude && point.lng < lngOfEdgeAtPointLat) inside = !inside;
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

const segmentsCross = (a: LatLng, b: LatLng, c: LatLng, d: LatLng) =>
  orientation(a, b, c) * orientation(a, b, d) < 0 && orientation(c, d, a) * orientation(c, d, b) < 0;

export function polygonSelfIntersects(vertices: LatLng[]): boolean {
  const count = vertices.length;
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      const sharesVertex = j === i + 1 || (i === 0 && j === count - 1);
      if (sharesVertex) continue;
      if (segmentsCross(vertices[i], vertices[(i + 1) % count], vertices[j], vertices[(j + 1) % count])) return true;
    }
  }
  return false;
}
