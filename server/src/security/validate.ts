import type { ClientAuth, LocationUpdatePayload, Platform, RefereeAction, RefereeActionPayload } from '../types/protocol.js';

const PLATFORMS: readonly Platform[] = ['android', 'ios_web', 'web'];
const REFEREE_ACTIONS: readonly RefereeAction[] = ['KICK', 'FORCE_GHOST', 'FORCE_HUMAN', 'BROADCAST', 'PAUSE', 'RESUME', 'END_GAME'];
const DEVICE_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const MAX_NICKNAME_CHARS = 16;
const MAX_APP_VERSION_LENGTH = 32;
const MAX_LATITUDE = 90;
const MAX_LONGITUDE = 180;

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isPlatform = (value: unknown): value is Platform => PLATFORMS.includes(value as Platform);
const isRefereeAction = (value: unknown): value is RefereeAction => REFEREE_ACTIONS.includes(value as RefereeAction);
const characterCount = (text: string) => [...text].length;

function validNickname(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const nickname = raw.trim();
  const length = characterCount(nickname);
  return length >= 1 && length <= MAX_NICKNAME_CHARS ? nickname : null;
}

export function parseAuth(raw: unknown): ClientAuth | null {
  if (!isRecord(raw)) return null;
  const { deviceId, platform, appVersion } = raw;
  const nickname = validNickname(raw.nickname);
  if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) return null;
  if (nickname === null || !isPlatform(platform)) return null;
  if (typeof appVersion !== 'string' || appVersion.length > MAX_APP_VERSION_LENGTH) return null;
  return { deviceId, nickname, platform, appVersion };
}

export function parseLocation(raw: unknown): LocationUpdatePayload | null {
  if (!isRecord(raw)) return null;
  const { lat, lng, accuracy, isMock, timestampMs } = raw;
  if (!isFiniteNumber(lat) || !isFiniteNumber(lng) || !isFiniteNumber(accuracy) || !isFiniteNumber(timestampMs)) return null;
  if (typeof isMock !== 'boolean') return null;
  if (Math.abs(lat) > MAX_LATITUDE || Math.abs(lng) > MAX_LONGITUDE || accuracy < 0) return null;
  return { lat, lng, accuracy, isMock, timestampMs };
}

export function parseRefereeAction(raw: unknown): RefereeActionPayload | null {
  if (!isRecord(raw) || !isRefereeAction(raw.action)) return null;
  const request: RefereeActionPayload = { action: raw.action };
  if (typeof raw.targetPlayerId === 'string') request.targetPlayerId = raw.targetPlayerId;
  if (typeof raw.message === 'string') request.message = raw.message;
  return request;
}
