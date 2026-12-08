import type { Server, Socket } from 'socket.io';
import type { Effect, Room } from './engine/Room.js';
import type { RoomManager } from './engine/RoomManager.js';
import { buildRoomState } from './engine/visibility.js';
import { isRecord, parseAuth, parseLocation, parseRefereeAction } from './security/validate.js';
import type { AckResponse, ClientAuth, ClientEventName, ServerEventName } from './types/protocol.js';

export const TICK_INTERVAL_MS = 500;
export const FULL_STATE_INTERVAL_MS = 2_000;
const TICKS_PER_FULL_STATE = FULL_STATE_INTERVAL_MS / TICK_INTERVAL_MS;
const MAX_CAPTURE_CODE_LENGTH = 200;
const INVALID_AUTH = 'INVALID_AUTH';

const ROOM_STATE: ServerEventName = 'room:state';
const LOCATION_UPDATE: ClientEventName = 'location:update';

const OK: AckResponse = { ok: true };
const NOT_IN_ROOM: AckResponse = { ok: false, errorCode: 'ROOM_NOT_FOUND', message: 'not in a room' };
const MALFORMED_PAYLOAD: AckResponse = { ok: false, errorCode: 'INVALID_ACTION', message: 'malformed payload' };
const SERVER_FAULT: AckResponse = { ok: false, errorCode: 'INVALID_ACTION', message: 'the server could not complete this action' };

type Payload = Record<string, unknown>;
type Ack = (response: AckResponse<unknown>) => void;
type AcknowledgedEvent = Exclude<ClientEventName, typeof LOCATION_UPDATE>;
type ActionHandler = (payload: Payload, now: number) => AckResponse<unknown>;
type RoomActionHandler = (room: Room, payload: Payload, now: number) => AckResponse<unknown>;

const isAck = (value: unknown): value is Ack => typeof value === 'function';
const isCaptureCode = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_CAPTURE_CODE_LENGTH;

function splitPayloadAndAck(args: unknown[]): { payload: Payload; ack: Ack | undefined } {
  const last = args.at(-1);
  const ack = isAck(last) ? last : undefined;
  const first = args[0];
  return { payload: isRecord(first) ? first : {}, ack };
}

function logFailure(context: string, error: unknown): void {
  console.error(`[socket] ${context} failed`, error);
}

function resultOrFallback<T>(context: string, work: () => T, fallback: T): T {
  try {
    return work();
  } catch (error) {
    logFailure(context, error);
    return fallback;
  }
}

function runIsolated(context: string, work: () => void): void {
  try {
    work();
  } catch (error) {
    logFailure(context, error);
  }
}

export interface SocketTiming {
  clock: () => number;
  tickIntervalMs: number;
}

const DEFAULT_TIMING: SocketTiming = { clock: Date.now, tickIntervalMs: TICK_INTERVAL_MS };

export function attachSocketHandlers(io: Server, manager: RoomManager, timing: SocketTiming = DEFAULT_TIMING): () => void {
  const { clock, tickIntervalMs } = timing;
  const isSeatedIn = (room: Room, deviceId: string) => manager.roomOf(deviceId) === room;
  const isSeatedAnywhere = (deviceId: string) => manager.roomOf(deviceId) !== undefined;
  const seatedMemberIds = (room: Room) => [...room.players.keys()].filter((deviceId) => isSeatedIn(room, deviceId));
  const hasOpenSocket = (deviceId: string) => (io.sockets.adapter.rooms.get(deviceId)?.size ?? 0) > 0;

  function sendState(room: Room): void {
    const now = clock();
    for (const deviceId of seatedMemberIds(room)) io.to(deviceId).emit(ROOM_STATE, buildRoomState(room, deviceId, now));
  }

  function deliver(room: Room, effect: Effect): void {
    if (effect.type === 'kick') {
      if (!isSeatedAnywhere(effect.playerId)) io.in(effect.playerId).disconnectSockets(true);
      return;
    }
    const addressees = effect.to === 'ALL' ? [...room.players.keys()] : effect.to;
    const recipients = addressees.filter((deviceId) => isSeatedIn(room, deviceId));
    if (recipients.length > 0) io.to(recipients).emit(effect.event, effect.payload);
  }

  function flush(room: Room | undefined, withFullState = false): void {
    if (!room) return;
    for (const effect of room.drainEffects()) deliver(room, effect);
    if (room.dirty || withFullState) {
      room.dirty = false;
      sendState(room);
    }
  }

  function actionsFor(auth: ClientAuth): Record<AcknowledgedEvent, ActionHandler> {
    const { deviceId } = auth;
    const inRoom = (handle: RoomActionHandler): ActionHandler => (payload, now) => {
      const room = manager.roomOf(deviceId);
      return room ? handle(room, payload, now) : NOT_IN_ROOM;
    };
    return {
      'room:create': (payload, now) =>
        manager.create(auth, { config: payload.config, joinAsReferee: payload.joinAsReferee === true }, now),
      'room:join': (payload, now) => manager.join(auth, payload, now),
      'room:leave': (_payload, now) => {
        manager.leave(deviceId, now);
        return OK;
      },
      'room:update_config': inRoom((room, payload) => room.updateConfig(deviceId, payload.config)),
      'room:start': inRoom((room, _payload, now) => room.start(deviceId, now)),
      'room:restart': inRoom((room, _payload, now) => room.restart(deviceId, now)),
      'capture:attempt': inRoom((room, payload, now) =>
        isCaptureCode(payload.code) ? room.attemptCapture(deviceId, payload.code, now) : MALFORMED_PAYLOAD),
      'referee:action': inRoom((room, payload, now) => {
        const request = parseRefereeAction(payload);
        return request ? room.refereeAction(deviceId, request, now) : MALFORMED_PAYLOAD;
      }),
    };
  }

  function runAction(deviceId: string, event: string, action: ActionHandler, args: unknown[]): void {
    const { payload, ack } = splitPayloadAndAck(args);
    const roomBefore = manager.roomOf(deviceId);
    const response = resultOrFallback(event, () => action(payload, clock()), SERVER_FAULT);
    const roomAfter = manager.roomOf(deviceId);
    runIsolated(`${event} flush`, () => {
      flush(roomBefore);
      if (roomAfter !== roomBefore) flush(roomAfter);
    });
    ack?.(response);
  }

  function applyLocation(deviceId: string, raw: unknown): void {
    const update = parseLocation(raw);
    const room = manager.roomOf(deviceId);
    if (!update || !room) return;
    room.updateLocation(deviceId, update, clock());
    flush(room);
  }

  function releaseDevice(deviceId: string): void {
    if (hasOpenSocket(deviceId)) return;
    const room = manager.roomOf(deviceId);
    manager.disconnect(deviceId, clock());
    flush(room);
  }

  function onConnection(socket: Socket): void {
    const auth = socket.data.auth as ClientAuth;
    const { deviceId } = auth;
    socket.join(deviceId);
    runIsolated('reconnect', () => flush(manager.reconnect(deviceId, clock())));

    for (const [event, action] of Object.entries(actionsFor(auth))) {
      socket.on(event, (...args: unknown[]) => runAction(deviceId, event, action, args));
    }
    socket.on(LOCATION_UPDATE, (raw: unknown) => runIsolated(LOCATION_UPDATE, () => applyLocation(deviceId, raw)));
    socket.on('disconnect', () => runIsolated('disconnect', () => releaseDevice(deviceId)));
  }

  function tick(tickNumber: number): void {
    manager.tick(clock());
    const withFullState = tickNumber % TICKS_PER_FULL_STATE === 0;
    for (const room of manager.rooms.values()) runIsolated(`tick ${room.code}`, () => flush(room, withFullState));
  }

  io.use((socket, next) => {
    const auth = parseAuth(socket.handshake.auth);
    if (!auth) return next(new Error(INVALID_AUTH));
    socket.data.auth = auth;
    next();
  });
  io.on('connection', onConnection);

  let tickCount = 0;
  const timer = setInterval(() => runIsolated('tick', () => tick(++tickCount)), tickIntervalMs);
  return () => clearInterval(timer);
}
