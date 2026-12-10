export type Platform = 'android' | 'ios_web' | 'web';

export interface ClientAuth {
  deviceId: string;
  nickname: string;
  platform: Platform;
  appVersion: string;
}

export type GamePhase = 'LOBBY' | 'HIDING' | 'HUNTING' | 'PAUSED' | 'ENDED';
export type PlayerRole = 'HUMAN' | 'GHOST' | 'REFEREE';
export type PlayerStatus = 'ALIVE' | 'CAPTURED' | 'ELIMINATED';
export type OobPenalty = 'CONVERT_TO_GHOST' | 'ELIMINATE';
export type CaptureMode = 'INFECTION' | 'ELIMINATION';
export type AntiCheatFlag = 'NONE' | 'MOCK_LOCATION' | 'SPEED_EXCEEDED';
export type GameEndReason = 'ALL_HUMANS_CAUGHT' | 'TIME_UP' | 'NO_GHOSTS_LEFT' | 'REFEREE_ENDED';
export type RefereeAction =
  | 'KICK' | 'FORCE_GHOST' | 'FORCE_HUMAN' | 'BROADCAST' | 'PAUSE' | 'RESUME' | 'END_GAME';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface GeofenceConfig {
  type: 'CIRCLE' | 'POLYGON';
  center?: LatLng;
  radiusMeters?: number;
  vertices?: LatLng[];
  bufferMeters: number;
}

export interface RoomConfig {
  geofence: GeofenceConfig | null;
  hidingDurationSec: number;
  gameDurationSec: number;
  radarIntervalSec: number;
  radarRevealSec: number;
  radarFirstPulseImmediate: boolean;
  oobGraceSec: number;
  oobPenalty: OobPenalty;
  captureMode: CaptureMode;
  initialGhostCount: number;
  maxSpeedKmh: number;
  allowManualGhostPick: boolean;
  selectedGhostIds?: string[];
}

export interface PlayerLocation {
  lat: number;
  lng: number;
  accuracy: number;
  speedKmh: number;
  updatedAtMs: number;
}

export interface PlayerPublicState {
  playerId: string;
  nickname: string;
  platform: Platform;
  role: PlayerRole;
  status: PlayerStatus;
  isConnected: boolean;
  isHost: boolean;
  isOutOfBounds: boolean;
  oobDeadlineMs: number | null;
  antiCheatFlag: AntiCheatFlag;
  captureCount: number;
  location: PlayerLocation | null;
}

export interface RoomStatePayload {
  roomCode: string;
  phase: GamePhase;
  pausedPhase: 'HIDING' | 'HUNTING' | null;
  config: RoomConfig;
  serverTimeMs: number;
  phaseEndsAtMs: number | null;
  phaseRemainingMs: number | null;
  nextRadarAtMs: number | null;
  radarActiveUntilMs: number | null;
  selfPlayerId: string;
  players: PlayerPublicState[];
}

export type ErrorCode =
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'GAME_ALREADY_STARTED'
  | 'NOT_ENOUGH_PLAYERS'
  | 'UNAUTHORIZED'
  | 'INVALID_CONFIG'
  | 'INVALID_GEOFENCE'
  | 'INVALID_CAPTURE_CODE'
  | 'CAPTURE_LOCKED_IN_HIDING'
  | 'DISTANCE_TOO_FAR'
  | 'QR_REQUIRED'
  | 'OUT_OF_BOUNDS'
  | 'GAME_PAUSED'
  | 'INVALID_ACTION'
  | 'MOCK_LOCATION_DETECTED'
  | 'RATE_LIMITED';

export interface AckResponse<T = undefined> {
  ok: boolean;
  data?: T;
  errorCode?: ErrorCode;
  message?: string;
}

export const OK: AckResponse = Object.freeze({ ok: true });

export interface PlayerEndStat {
  playerId: string;
  nickname: string;
  finalRole: PlayerRole;
  initialRole: PlayerRole;
  finalStatus: PlayerStatus;
  captureCount: number;
  survivalSec: number;
  distanceMeters: number;
}

export const CLIENT_EVENTS = [
  'room:create', 'room:join', 'room:leave', 'room:update_config', 'room:start',
  'room:restart', 'location:update', 'capture:attempt', 'referee:action',
] as const;
export const SERVER_EVENTS = [
  'room:state', 'player:capture_code', 'radar:pulse', 'player:oob_warning', 'player:captured',
  'game:paused', 'referee:broadcast', 'anticheat:alert', 'game:ended',
] as const;
export type ClientEventName = (typeof CLIENT_EVENTS)[number];
export type ServerEventName = (typeof SERVER_EVENTS)[number];

export interface LocationUpdatePayload {
  lat: number;
  lng: number;
  accuracy: number;
  isMock: boolean;
  timestampMs: number;
}
export interface RefereeActionPayload {
  action: RefereeAction;
  targetPlayerId?: string;
  message?: string;
}
export interface CaptureCodePayload {
  qrPayload: string;
  pin4: string;
  expiresAtMs: number;
}
export interface OobWarningPayload {
  isOutOfBounds: boolean;
  deadlineMs: number | null;
}
export type CaptureReason = 'TAGGED' | 'OOB_TIMEOUT' | 'DISCONNECTED' | 'LEFT' | 'REFEREE';
export interface PlayerCapturedPayload {
  victimId: string;
  victimName: string;
  captorId: string | null;
  captorName: string | null;
  reason: CaptureReason;
}
export interface GamePausedPayload {
  paused: boolean;
  byName: string;
  atMs: number;
}
export interface RefereeBroadcastPayload {
  senderName: string;
  message: string;
  sentAtMs: number;
}
export interface AntiCheatAlertPayload {
  suspectId: string;
  nickname: string;
  flag: AntiCheatFlag | 'GHOST_OUT_OF_BOUNDS';
  detail: string;
}
export interface GameEndedPayload {
  winner: 'HUMAN' | 'GHOST';
  reason: GameEndReason;
  stats: PlayerEndStat[];
}
