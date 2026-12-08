import type { PlayerPublicState, RoomStatePayload } from '../types/protocol.js';
import { isLivingHuman, isReferee, type Player, type Room } from './Room.js';

const isSelf = (viewer: Player, target: Player) => viewer === target;
const isSameRole = (viewer: Player, target: Player) => viewer.role === target.role;

const isRadarRevealing = (room: Room, now: number) =>
  room.phase === 'HUNTING' && room.radarActiveUntilMs !== null && now < room.radarActiveUntilMs;

const canSeeTeamDetails = (viewer: Player, target: Player) =>
  isSelf(viewer, target) || isReferee(viewer) || isSameRole(viewer, target);

const canSeeAntiCheatFlag = (viewer: Player, target: Player) =>
  isSelf(viewer, target) || isReferee(viewer) || viewer.isHost;

const isRevealedByRadar = (viewer: Player, target: Player, radarOn: boolean) =>
  radarOn && viewer.role === 'GHOST' && isLivingHuman(target);

const canSeeLocation = (viewer: Player, target: Player, radarOn: boolean) =>
  isSelf(viewer, target) || isReferee(viewer)
  || (isSameRole(viewer, target) && target.status === 'ALIVE')
  || isRevealedByRadar(viewer, target, radarOn);

function publicStateOf(target: Player, viewer: Player, radarOn: boolean): PlayerPublicState {
  const showTeamDetails = canSeeTeamDetails(viewer, target);
  return {
    playerId: target.id,
    nickname: target.nickname,
    platform: target.platform,
    role: target.role,
    status: target.status,
    isConnected: target.isConnected,
    isHost: target.isHost,
    captureCount: target.captureCount,
    isOutOfBounds: showTeamDetails && target.isOutOfBounds,
    oobDeadlineMs: showTeamDetails ? target.oobDeadlineMs : null,
    antiCheatFlag: canSeeAntiCheatFlag(viewer, target) ? target.antiCheatFlag : 'NONE',
    location: canSeeLocation(viewer, target, radarOn) ? target.location : null,
  };
}

const remainingPausedMs = (room: Room) =>
  room.phase === 'PAUSED' && room.phaseEndsAtMs !== null && room.pausedAtMs !== null
    ? room.phaseEndsAtMs - room.pausedAtMs
    : null;

export function buildRoomState(room: Room, viewerId: string, now: number): RoomStatePayload {
  const viewer = room.players.get(viewerId);
  if (!viewer) throw new Error(`viewer ${viewerId} is not in room ${room.code}`);
  const radarOn = isRadarRevealing(room, now);
  return {
    roomCode: room.code,
    phase: room.phase,
    pausedPhase: room.pausedPhase,
    config: room.config,
    serverTimeMs: now,
    phaseEndsAtMs: room.phase === 'PAUSED' ? null : room.phaseEndsAtMs,
    phaseRemainingMs: remainingPausedMs(room),
    nextRadarAtMs: room.nextRadarAtMs,
    radarActiveUntilMs: radarOn ? room.radarActiveUntilMs : null,
    selfPlayerId: viewerId,
    players: [...room.players.values()].map((target) => publicStateOf(target, viewer, radarOn)),
  };
}
