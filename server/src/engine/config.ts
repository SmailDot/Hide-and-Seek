import type { GeofenceConfig, LatLng, RoomConfig } from '../types/protocol.js';
import { polygonSelfIntersects } from './geo.js';

export const DEFAULT_CONFIG: RoomConfig = {
  geofence: null, hidingDurationSec: 180, gameDurationSec: 1800, radarIntervalSec: 180, radarRevealSec: 12,
  radarFirstPulseImmediate: false, oobGraceSec: 15, oobPenalty: 'CONVERT_TO_GHOST', captureMode: 'INFECTION',
  initialGhostCount: 1, maxSpeedKmh: 35, allowManualGhostPick: false,
};

const INTEGER_FIELD_RANGES: Record<string, [min: number, max: number]> = {
  hidingDurationSec: [30, 900], gameDurationSec: [300, 7200], radarIntervalSec: [60, 900], radarRevealSec: [5, 60],
  oobGraceSec: [5, 60], initialGhostCount: [1, 29], maxSpeedKmh: [10, 60],
};
const PATCHABLE_FIELDS = new Set([...Object.keys(DEFAULT_CONFIG), 'selectedGhostIds']);

const CIRCLE_RADIUS_RANGE_METERS = [100, 2000] as const;
const FENCE_BUFFER_RANGE_METERS = [0, 50] as const;
const POLYGON_VERTEX_COUNT_RANGE = [3, 20] as const;

export type ConfigResult =
  | { ok: true; config: RoomConfig }
  | { ok: false; errorCode: 'INVALID_CONFIG' | 'INVALID_GEOFENCE'; message: string };

const invalidConfig = (message: string): ConfigResult => ({ ok: false, errorCode: 'INVALID_CONFIG', message });
const invalidGeofence = (message: string): ConfigResult => ({ ok: false, errorCode: 'INVALID_GEOFENCE', message });

const isLatLng = (value: unknown): value is LatLng => {
  const point = value as LatLng | null;
  return typeof point === 'object' && point !== null
    && Number.isFinite(point.lat) && Number.isFinite(point.lng)
    && Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180;
};

const isNumberInRange = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && value >= min && value <= max;

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

export function validateGeofence(geofence: unknown): string | null {
  if (typeof geofence !== 'object' || geofence === null) return 'geofence must be an object';
  const fence = geofence as GeofenceConfig;
  if (!isNumberInRange(fence.bufferMeters, ...FENCE_BUFFER_RANGE_METERS)) return 'bufferMeters must be in [0, 50]';
  if (fence.type === 'CIRCLE') return validateCircle(fence);
  if (fence.type === 'POLYGON') return validatePolygon(fence);
  return 'type must be CIRCLE or POLYGON';
}

function validateCircle(fence: GeofenceConfig): string | null {
  if (!isLatLng(fence.center)) return 'circle needs a valid center';
  return isNumberInRange(fence.radiusMeters, ...CIRCLE_RADIUS_RANGE_METERS) ? null : 'radiusMeters must be in [100, 2000]';
}

function validatePolygon(fence: GeofenceConfig): string | null {
  const [minVertices, maxVertices] = POLYGON_VERTEX_COUNT_RANGE;
  const { vertices } = fence;
  const hasValidVertices = Array.isArray(vertices)
    && vertices.length >= minVertices && vertices.length <= maxVertices
    && vertices.every(isLatLng);
  if (!hasValidVertices) return 'polygon needs 3-20 valid vertices';
  return polygonSelfIntersects(vertices) ? 'polygon must not self-intersect' : null;
}

function findIntegerFieldError(config: RoomConfig): string | null {
  const fields = config as unknown as Record<string, unknown>;
  for (const [field, [min, max]] of Object.entries(INTEGER_FIELD_RANGES)) {
    if (!Number.isInteger(fields[field]) || !isNumberInRange(fields[field], min, max)) {
      return `${field} must be an integer in [${min}, ${max}]`;
    }
  }
  return null;
}

function findScalarFieldError(config: RoomConfig): string | null {
  if (config.radarRevealSec >= config.radarIntervalSec) return 'radarRevealSec must be < radarIntervalSec';
  if (typeof config.radarFirstPulseImmediate !== 'boolean' || typeof config.allowManualGhostPick !== 'boolean') return 'flags must be boolean';
  if (config.oobPenalty !== 'CONVERT_TO_GHOST' && config.oobPenalty !== 'ELIMINATE') return 'invalid oobPenalty';
  if (config.captureMode !== 'INFECTION' && config.captureMode !== 'ELIMINATION') return 'invalid captureMode';
  if (config.selectedGhostIds !== undefined && !isStringArray(config.selectedGhostIds)) return 'selectedGhostIds must be string[]';
  return null;
}

export function mergeConfig(base: RoomConfig, patch: unknown): ConfigResult {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return invalidConfig('config must be an object');
  const unknownField = Object.keys(patch).find((key) => !PATCHABLE_FIELDS.has(key));
  if (unknownField) return invalidConfig(`unknown field ${unknownField}`);

  const merged: RoomConfig = { ...base, ...(patch as Partial<RoomConfig>) };
  const fieldError = findIntegerFieldError(merged) ?? findScalarFieldError(merged);
  if (fieldError) return invalidConfig(fieldError);

  if (merged.geofence !== null) {
    const geofenceError = validateGeofence(merged.geofence);
    if (geofenceError) return invalidGeofence(geofenceError);
  }
  return { ok: true, config: merged };
}
