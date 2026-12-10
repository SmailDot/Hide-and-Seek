import type { GeofenceConfig, LatLng, RoomConfig } from '../types/protocol.js';
import { averageWidthMeters, hasNegligibleArea, narrowestWidthMeters, polygonSelfIntersects } from './geo.js';

export const DEFAULT_CONFIG: RoomConfig = {
  geofence: null, hidingDurationSec: 180, gameDurationSec: 1800, radarIntervalSec: 180, radarRevealSec: 12,
  radarFirstPulseImmediate: false, oobGraceSec: 15, oobPenalty: 'CONVERT_TO_GHOST', captureMode: 'INFECTION',
  initialGhostCount: 1, maxSpeedKmh: 35, allowManualGhostPick: false,
};

export const MAX_ROOM_PLAYERS = 30;

type Range = readonly [min: number, max: number];

const INTEGER_FIELD_RANGES: Record<string, Range> = {
  hidingDurationSec: [30, 900], gameDurationSec: [300, 7200], radarIntervalSec: [60, 900], radarRevealSec: [5, 60],
  oobGraceSec: [5, 60], initialGhostCount: [1, MAX_ROOM_PLAYERS - 1], maxSpeedKmh: [10, 60],
};
const PATCHABLE_FIELDS = new Set([...Object.keys(DEFAULT_CONFIG), 'selectedGhostIds']);

const CIRCLE_RADIUS_RANGE_METERS: Range = [100, 2000];
const FENCE_BUFFER_RANGE_METERS: Range = [0, 50];
const POLYGON_VERTEX_COUNT_RANGE: Range = [3, 20];
const MIN_FENCE_WIDTH_METERS = 20;

export type ConfigResult =
  | { ok: true; config: RoomConfig }
  | { ok: false; errorCode: 'INVALID_CONFIG' | 'INVALID_GEOFENCE'; message: string };

export type GeofenceParseResult =
  | { ok: true; geofence: GeofenceConfig }
  | { ok: false; message: string };

const invalidConfig = (message: string): ConfigResult => ({ ok: false, errorCode: 'INVALID_CONFIG', message });
const invalidGeofence = (message: string): GeofenceParseResult => ({ ok: false, message });

const describeRange = ([min, max]: Range) => `[${min}, ${max}]`;

const isLatLng = (value: unknown): value is LatLng => {
  const point = value as LatLng | null;
  return typeof point === 'object' && point !== null
    && Number.isFinite(point.lat) && Number.isFinite(point.lng)
    && Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180;
};

const isNumberInRange = (value: unknown, [min, max]: Range) =>
  typeof value === 'number' && value >= min && value <= max;

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const pickLatLng = ({ lat, lng }: LatLng): LatLng => ({ lat, lng });

function parseGeofence(input: unknown): GeofenceParseResult {
  if (typeof input !== 'object' || input === null) return invalidGeofence('geofence must be an object');
  const fence = input as GeofenceConfig;
  if (!isNumberInRange(fence.bufferMeters, FENCE_BUFFER_RANGE_METERS)) {
    return invalidGeofence(`bufferMeters must be in ${describeRange(FENCE_BUFFER_RANGE_METERS)}`);
  }
  if (fence.type === 'CIRCLE') return parseCircle(fence);
  if (fence.type === 'POLYGON') return parsePolygon(fence);
  return invalidGeofence('type must be CIRCLE or POLYGON');
}

function parseCircle({ center, radiusMeters, bufferMeters }: GeofenceConfig): GeofenceParseResult {
  if (!isLatLng(center)) return invalidGeofence('circle needs a valid center');
  if (!isNumberInRange(radiusMeters, CIRCLE_RADIUS_RANGE_METERS)) {
    return invalidGeofence(`radiusMeters must be in ${describeRange(CIRCLE_RADIUS_RANGE_METERS)}`);
  }
  return { ok: true, geofence: { type: 'CIRCLE', center: pickLatLng(center), radiusMeters, bufferMeters } };
}

function parsePolygon({ vertices, bufferMeters }: GeofenceConfig): GeofenceParseResult {
  const [minVertices, maxVertices] = POLYGON_VERTEX_COUNT_RANGE;
  const hasValidVertices = Array.isArray(vertices)
    && vertices.length >= minVertices && vertices.length <= maxVertices
    && vertices.every(isLatLng);
  if (!hasValidVertices) return invalidGeofence(`polygon needs ${minVertices}-${maxVertices} valid vertices`);
  if (hasNegligibleArea(vertices)) return invalidGeofence('polygon must enclose an area');
  if (polygonSelfIntersects(vertices)) return invalidGeofence('polygon must not self-intersect');
  if (averageWidthMeters(vertices) < MIN_FENCE_WIDTH_METERS) {
    return invalidGeofence(`polygon must average at least ${MIN_FENCE_WIDTH_METERS} m wide`);
  }
  if (narrowestWidthMeters(vertices) < MIN_FENCE_WIDTH_METERS) {
    return invalidGeofence(`polygon must be at least ${MIN_FENCE_WIDTH_METERS} m wide at its narrowest`);
  }
  return { ok: true, geofence: { type: 'POLYGON', vertices: vertices.map(pickLatLng), bufferMeters } };
}

function findIntegerFieldError(config: RoomConfig): string | null {
  const fields = config as unknown as Record<string, unknown>;
  for (const [field, range] of Object.entries(INTEGER_FIELD_RANGES)) {
    if (!Number.isInteger(fields[field]) || !isNumberInRange(fields[field], range)) {
      return `${field} must be an integer in ${describeRange(range)}`;
    }
  }
  return null;
}

function findTypeError(config: RoomConfig): string | null {
  if (typeof config.radarFirstPulseImmediate !== 'boolean' || typeof config.allowManualGhostPick !== 'boolean') {
    return 'flags must be boolean';
  }
  if (config.oobPenalty !== 'CONVERT_TO_GHOST' && config.oobPenalty !== 'ELIMINATE') return 'invalid oobPenalty';
  if (config.captureMode !== 'INFECTION' && config.captureMode !== 'ELIMINATION') return 'invalid captureMode';
  if (config.selectedGhostIds !== undefined && !isStringArray(config.selectedGhostIds)) {
    return 'selectedGhostIds must be string[]';
  }
  if ((config.selectedGhostIds?.length ?? 0) > MAX_ROOM_PLAYERS) return `selectedGhostIds holds at most ${MAX_ROOM_PLAYERS} ids`;
  return null;
}

function findCrossFieldError(config: RoomConfig): string | null {
  if (config.radarRevealSec >= config.radarIntervalSec) return 'radarRevealSec must be < radarIntervalSec';
  return null;
}

export function mergeConfig(base: RoomConfig, patch: unknown): ConfigResult {
  const isPlainObject = typeof patch === 'object' && patch !== null && !Array.isArray(patch);
  if (!isPlainObject) return invalidConfig('config must be an object');
  const unknownField = Object.keys(patch).find((key) => !PATCHABLE_FIELDS.has(key));
  if (unknownField) return invalidConfig(`unknown field ${unknownField}`);

  const merged: RoomConfig = { ...base, ...(patch as Partial<RoomConfig>) };
  const fieldError = findIntegerFieldError(merged) ?? findTypeError(merged) ?? findCrossFieldError(merged);
  if (fieldError) return invalidConfig(fieldError);

  if (merged.geofence === null) return { ok: true, config: merged };
  const fence = parseGeofence(merged.geofence);
  if (!fence.ok) return { ok: false, errorCode: 'INVALID_GEOFENCE', message: fence.message };
  return { ok: true, config: { ...merged, geofence: fence.geofence } };
}
