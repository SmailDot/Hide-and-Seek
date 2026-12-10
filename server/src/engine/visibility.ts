import type { PlayerPublicState, RoomStatePayload } from '../types/protocol.js';
import { isLivingHuman, isReferee, type Player, type Room } from './Room.js';

const isSelf = (viewer: Player, target: Player) => viewer === target;
const isSameRole = (viewer: Player, target: Player) => viewer.role === target.role;
const isAlive = (player: Player) => player.status === 'ALIVE';
const isActiveTeammate = (viewer: Player, target: Player) => isAlive(viewer) && isSameRole(viewer, target);

const isRadarRevealing = (room: Room, now: number) =>
  room.phase === 'HUNTING' && room.radarActiveUntilMs !== null && now < room.radarActiveUntilMs;

const canSeeBoundaryStatus = (viewer: Player, target: Player) =>
  isSelf(viewer, target) || isReferee(viewer) || isActiveTeammate(viewer, target);

const canSeeAntiCheatFlag = (viewer: Player, target: Player) =>
  isSelf(viewer, target) || isReferee(viewer) || viewer.isHost;

const isRevealedByRadar = (viewer: Player, target: Player, radarOn: boolean) =>
  radarOn && viewer.role === 'GHOST' && isLivingHuman(target);

const canSeeLocation = (viewer: Player, target: Player, radarOn: boolean) =>
  isSelf(viewer, target) || isReferee(viewer)
  || (isActiveTeammate(viewer, target) && isAlive(target))
  || isRevealedByRadar(viewer, target, radarOn);

function publicStateOf(viewer: Player, target: Player, radarOn: boolean): PlayerPublicState {
  const showBoundaryStatus = canSeeBoundaryStatus(viewer, target);
  return {
    playerId: target.id,
    nickname: target.nickname,
    platform: target.platform,
    role: target.role,
    status: target.status,
    isConnected: target.isConnected,
    isHost: target.isHost,
    captureCount: target.captureCount,
    isOutOfBounds: showBoundaryStatus && target.isOutOfBounds,
    oobDeadlineMs: showBoundaryStatus ? target.oobDeadlineMs : null,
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
  const isPaused = room.phase === 'PAUSED';
  return {
    roomCode: room.code,
    phase: room.phase,
    pausedPhase: room.pausedPhase,
    config: room.config,
    serverTimeMs: now,
    phaseEndsAtMs: isPaused ? null : room.phaseEndsAtMs,
    phaseRemainingMs: remainingPausedMs(room),
    nextRadarAtMs: isPaused ? null : room.nextRadarAtMs,
    radarActiveUntilMs: radarOn ? room.radarActiveUntilMs : null,
    selfPlayerId: viewerId,
    players: [...room.players.values()].map((target) => publicStateOf(viewer, target, radarOn)),
  };
}
