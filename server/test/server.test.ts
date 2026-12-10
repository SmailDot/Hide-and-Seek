import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { RoomManager } from '../src/engine/RoomManager.js';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { closeOnShutdownSignals, corsOriginsFrom, listen, MAX_PAYLOAD_BYTES, startServer } from '../src/index.js';
import { TICK_INTERVAL_MS } from '../src/socket.js';
import type { PlayerPublicState, RoomStatePayload } from '../src/types/protocol.js';
import { fence } from './helpers.js';

const ALICE = 'device-aaaa-0001';
const BOB = 'device-bbbb-0002';
const CAROL = 'device-cccc-0003';
const SLOW_TEST_MS = 10_000;
const ACK_TIMEOUT_MS = 2_000;
const PROMPT_DELIVERY_MS = 1_000;
const PERIODIC_STATE_DISABLED_MS = 3_600_000;
const OVERSIZED_PAYLOAD = 'x'.repeat(MAX_PAYLOAD_BYTES + 1);

let server: Awaited<ReturnType<typeof startServer>>;
const clients: Socket[] = [];
const client = (deviceId: string, nickname: string) => {
  const s = connect(`http://localhost:${server.port}`, {
    auth: { deviceId, nickname, platform: 'web', appVersion: '1.0.0' }, transports: ['websocket'], forceNew: true,
  });
  clients.push(s);
  return s;
};
const waitFor = <T>(s: Socket, event: string, pred: (p: T) => boolean = () => true, withinMs?: number) =>
  new Promise<T>((resolve, reject) => {
    const deadline = withinMs === undefined ? undefined : setTimeout(() => {
      s.off(event, h);
      reject(new Error(`no matching ${event} within ${withinMs} ms`));
    }, withinMs);
    const h = (p: T) => { if (pred(p)) { s.off(event, h); clearTimeout(deadline); resolve(p); } };
    s.on(event, h);
  });
const promptly = <T>(s: Socket, event: string, pred: (p: T) => boolean = () => true) =>
  waitFor<T>(s, event, pred, PROMPT_DELIVERY_MS);
async function restartServer(options: Parameters<typeof startServer>[2]): Promise<void> {
  await server.close();
  server = await startServer(0, [], options);
}
const connected = (s: Socket) => new Promise<void>((r) => s.on('connect', () => r()));
const playerIn = (state: RoomStatePayload, playerId: string): PlayerPublicState | undefined =>
  state.players.find((player) => player.playerId === playerId);
const aliceIsGhost = { geofence: fence, allowManualGhostPick: true, selectedGhostIds: [ALICE], initialGhostCount: 1 };

async function lobbyOf(host: Socket, ...guests: Socket[]): Promise<string> {
  await Promise.all([host, ...guests].map(connected));
  const created = await host.emitWithAck('room:create', { config: aliceIsGhost });
  for (const guest of guests) await guest.emitWithAck('room:join', { roomCode: created.data.roomCode });
  return created.data.roomCode;
}

beforeEach(async () => { server = await startServer(0, []); });
afterEach(async () => { clients.splice(0).forEach((c) => c.close()); await server.close(); });

describe('server integration', () => {
  it('GET /health returns ok', async () => {
    const res = await fetch(`http://localhost:${server.port}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
  it('answers 404 for any other path', async () => {
    const res = await fetch(`http://localhost:${server.port}/admin`);
    expect(res.status).toBe(404);
  });
  it('rejects an invalid handshake', async () => {
    const s = client('bad', '');
    const err = await new Promise<Error>((r) => s.on('connect_error', r));
    expect(err.message).toBe('INVALID_AUTH');
  });
  it('create → join → start delivers filtered state and a capture code', async () => {
    const a = client('device-aaaa-0001', 'Alice');
    const b = client('device-bbbb-0002', 'Bob');
    await Promise.all([connected(a), connected(b)]);
    const created = await a.emitWithAck('room:create', { config: { geofence: fence } });
    expect(created).toMatchObject({ ok: true, data: { roomCode: expect.any(String) } });
    expect(await b.emitWithAck('room:join', { roomCode: created.data.roomCode })).toEqual({ ok: true });

    const hiding = [a, b].map((s) => waitFor<{ phase: string; selfPlayerId: string; players: unknown[] }>(s, 'room:state', (st) => st.phase === 'HIDING'));
    const code = Promise.race([a, b].map((s) => waitFor<{ pin4: string }>(s, 'player:capture_code')));
    expect(await a.emitWithAck('room:start', {})).toEqual({ ok: true });
    const [sa, sb] = await Promise.all(hiding);
    expect(sa.selfPlayerId).toBe('device-aaaa-0001');
    expect(sb.players).toHaveLength(2);
    expect((await code).pin4).toMatch(/^\d{4}$/);
  });
  it('non-host start is rejected through the ack', async () => {
    const a = client('device-aaaa-0001', 'Alice');
    const b = client('device-bbbb-0002', 'Bob');
    await Promise.all([connected(a), connected(b)]);
    const { data } = await a.emitWithAck('room:create', {});
    await b.emitWithAck('room:join', { roomCode: data.roomCode });
    expect(await b.emitWithAck('room:start', {})).toMatchObject({ ok: false, errorCode: 'UNAUTHORIZED' });
  });
  it('actions outside a room answer ROOM_NOT_FOUND', async () => {
    const a = client('device-aaaa-0001', 'Alice');
    await connected(a);
    expect(await a.emitWithAck('capture:attempt', { code: '1234' })).toMatchObject({ ok: false, errorCode: 'ROOM_NOT_FOUND' });
  });
});

describe('startup failures', () => {
  it.each([
    ['an occupied port', () => server.port],
    ['a non-numeric port', () => Number('abc')],
  ])('rejects %s and leaves no tick timer running', async (_name, portToUse) => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    try {
      await expect(startServer(portToUse(), [])).rejects.toThrow();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('transport limits', () => {
  it('disconnects a client whose message exceeds the payload cap', async () => {
    const a = client(ALICE, 'Alice');
    await connected(a);
    const dropped = new Promise<string>((resolve) => a.on('disconnect', resolve));
    a.emit('capture:attempt', { code: OVERSIZED_PAYLOAD });
    expect(await dropped).toMatch(/^transport (close|error)$/);
  });
});

describe('untrusted payloads', () => {
  it('answers INVALID_ACTION to a referee action with a null payload', async () => {
    const a = client(ALICE, 'Alice');
    await lobbyOf(a);
    expect(await a.emitWithAck('referee:action', null)).toMatchObject({ ok: false, errorCode: 'INVALID_ACTION' });
  });
  it('answers INVALID_ACTION to a capture attempt whose code is not a string', async () => {
    const a = client(ALICE, 'Alice');
    await lobbyOf(a);
    expect(await a.emitWithAck('capture:attempt', { code: 1234 })).toMatchObject({ ok: false, errorCode: 'INVALID_ACTION' });
  });
  it('answers INVALID_ACTION to a capture code longer than any real QR payload', async () => {
    const a = client(ALICE, 'Alice');
    await lobbyOf(a);
    expect(await a.emitWithAck('capture:attempt', { code: '9'.repeat(10_000) })).toMatchObject({ ok: false, errorCode: 'INVALID_ACTION' });
  });
  it('answers INVALID_CONFIG to a config update whose config is a string', async () => {
    const a = client(ALICE, 'Alice');
    await lobbyOf(a);
    expect(await a.emitWithAck('room:update_config', { config: 'everything' })).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
  });
  it('survives events sent without an ack callback or with a primitive payload', async () => {
    const a = client(ALICE, 'Alice');
    await lobbyOf(a);
    a.emit('room:start');
    a.emit('room:update_config', 42);
    a.emit('capture:attempt', 'not-an-object');
    expect(await a.emitWithAck('room:start', {})).toMatchObject({ ok: false, errorCode: 'NOT_ENOUGH_PLAYERS' });
  });
  it('answers a thrown engine error through the ack and logs it', async () => {
    await server.close();
    class ExplodingRoomManager extends RoomManager {
      override create(): never { throw new Error('engine exploded'); }
    }
    server = await startServer(0, [], { manager: new ExplodingRoomManager() });
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const a = client(ALICE, 'Alice');
      await connected(a);
      expect(await a.emitWithAck('room:create', {})).toMatchObject({ ok: false, errorCode: 'INVALID_ACTION' });
      expect(logError).toHaveBeenCalledWith(expect.stringContaining('room:create'), expect.objectContaining({ message: 'engine exploded' }));
    } finally {
      logError.mockRestore();
    }
  });
});

describe('seats and connections, delivered without waiting for the periodic state', () => {
  beforeEach(() => restartServer({ tickIntervalMs: PERIODIC_STATE_DISABLED_MS }));

  it('sends the creator its new room state at once', async () => {
    const a = client(ALICE, 'Alice');
    await connected(a);
    const firstState = promptly<RoomStatePayload>(a, 'room:state');
    const { data } = await a.emitWithAck('room:create', {});
    expect(await firstState).toMatchObject({ roomCode: data.roomCode, selfPlayerId: ALICE });
  });
  it('seats a creator who asks to referee as REFEREE', async () => {
    const a = client(ALICE, 'Alice');
    await connected(a);
    const firstState = promptly<RoomStatePayload>(a, 'room:state');
    await a.emitWithAck('room:create', { joinAsReferee: true });
    expect(playerIn(await firstState, ALICE)?.role).toBe('REFEREE');
  });
  it('a reconnecting device regains its seat with fresh state and its capture code', async () => {
    const a = client(ALICE, 'Alice');
    const b = client(BOB, 'Bob');
    await lobbyOf(a, b);
    const bobHiding = promptly<RoomStatePayload>(b, 'room:state', (st) => st.phase === 'HIDING');
    await a.emitWithAck('room:start', {});
    await bobHiding;

    const aliceSeesBobGone = promptly<RoomStatePayload>(a, 'room:state', (st) => playerIn(st, BOB)?.isConnected === false);
    b.close();
    await aliceSeesBobGone;

    const aliceSeesBobBack = promptly<RoomStatePayload>(a, 'room:state', (st) => playerIn(st, BOB)?.isConnected === true);
    const bobAgain = client(BOB, 'Bob');
    const [state, code] = await Promise.all([
      promptly<RoomStatePayload>(bobAgain, 'room:state'),
      promptly<{ pin4: string }>(bobAgain, 'player:capture_code'),
    ]);
    expect(state).toMatchObject({ phase: 'HIDING', selfPlayerId: BOB });
    expect(code.pin4).toMatch(/^\d{4}$/);
    await aliceSeesBobBack;
  });
  it('announces a departure to the old room when its member creates another room', async () => {
    const a = client(ALICE, 'Alice');
    const b = client(BOB, 'Bob');
    await lobbyOf(a, b);
    const aliceAlone = promptly<RoomStatePayload>(a, 'room:state', (st) => st.players.length === 1);
    expect(await b.emitWithAck('room:create', {})).toMatchObject({ ok: true });
    expect(playerIn(await aliceAlone, BOB)).toBeUndefined();
  });
  it('stops sending the old room state to a device that moved on mid-game', async () => {
    const a = client(ALICE, 'Alice');
    const b = client(BOB, 'Bob');
    const c = client(CAROL, 'Carol');
    await lobbyOf(a, b, c);
    await a.emitWithAck('room:start', {});
    const { data } = await b.emitWithAck('room:create', {});
    const roomsSeenByBob: string[] = [];
    b.on('room:state', (st: RoomStatePayload) => roomsSeenByBob.push(st.roomCode));

    const carolSeesPause = promptly<RoomStatePayload>(c, 'room:state', (st) => st.phase === 'PAUSED');
    await a.emitWithAck('referee:action', { action: 'PAUSE' });
    await carolSeesPause;
    await b.emitWithAck('room:update_config', { config: { gameDurationSec: 900 } });
    expect(roomsSeenByBob).toEqual([data.roomCode]);
  });
  it('stops broadcasting the old room to a device that moved on mid-game', async () => {
    const a = client(ALICE, 'Alice');
    const b = client(BOB, 'Bob');
    const c = client(CAROL, 'Carol');
    await lobbyOf(a, b, c);
    await a.emitWithAck('room:start', {});
    await b.emitWithAck('room:create', {});
    const pausesSeenByBob: unknown[] = [];
    b.on('game:paused', (payload: unknown) => pausesSeenByBob.push(payload));

    const carolSeesPause = waitFor(c, 'game:paused');
    expect(await a.emitWithAck('referee:action', { action: 'PAUSE' })).toEqual({ ok: true });
    await carolSeesPause;
    await b.emitWithAck('room:update_config', { config: { gameDurationSec: 900 } });
    expect(pausesSeenByBob).toEqual([]);
  });
});

describe('multiple sockets per device', () => {
  it('keeps a device connected while another of its sockets is still open', async () => {
    const a = client(ALICE, 'Alice');
    const firstTab = client(BOB, 'Bob');
    await lobbyOf(a, firstTab);
    const secondTab = client(BOB, 'Bob');
    await waitFor(secondTab, 'room:state');

    const closedAt = Date.now();
    firstTab.close();
    const stateAfterClose = await waitFor<RoomStatePayload>(a, 'room:state', (st) => st.serverTimeMs >= closedAt + TICK_INTERVAL_MS);
    expect(playerIn(stateAfterClose, BOB)?.isConnected).toBe(true);
  }, SLOW_TEST_MS);
});

describe('referee kick', () => {
  it('disconnects the kicked client', async () => {
    const a = client(ALICE, 'Alice');
    const b = client(BOB, 'Bob');
    await lobbyOf(a, b);
    const kicked = new Promise<string>((r) => b.on('disconnect', r));
    expect(await a.emitWithAck('referee:action', { action: 'KICK', targetPlayerId: BOB })).toEqual({ ok: true });
    expect(await kicked).toBe('io server disconnect');
  });
  it('does not reseat a kicked device that reconnects', async () => {
    const a = client(ALICE, 'Alice');
    const b = client(BOB, 'Bob');
    await lobbyOf(a, b);
    const kicked = new Promise((r) => b.on('disconnect', r));
    await a.emitWithAck('referee:action', { action: 'KICK', targetPlayerId: BOB });
    await kicked;

    const bobAgain = client(BOB, 'Bob');
    await connected(bobAgain);
    expect(await bobAgain.emitWithAck('room:start', {})).toMatchObject({ ok: false, errorCode: 'ROOM_NOT_FOUND' });
    const state = await waitFor<RoomStatePayload>(a, 'room:state', () => true);
    expect(playerIn(state, BOB)).toBeUndefined();
  }, SLOW_TEST_MS);
  it('leaves alone a kicked seat whose device already sits in another room', async () => {
    const a = client(ALICE, 'Alice');
    const b = client(BOB, 'Bob');
    const c = client(CAROL, 'Carol');
    await lobbyOf(a, b, c);
    await a.emitWithAck('room:start', {});
    await b.emitWithAck('room:create', {});

    expect(await a.emitWithAck('referee:action', { action: 'KICK', targetPlayerId: BOB })).toEqual({ ok: true });
    const bobStillAnswered = await b.timeout(ACK_TIMEOUT_MS).emitWithAck('room:update_config', { config: { gameDurationSec: 900 } });
    expect(bobStillAnswered).toEqual({ ok: true });
    expect(b.connected).toBe(true);
  });
});

describe('location updates', () => {
  const fix = (lat: number) => ({ lat, lng: 121, accuracy: 8, isMock: false, timestampMs: 1 });

  it('applies the first of two updates sent within the rate window and drops the second', async () => {
    const a = client(ALICE, 'Alice');
    await lobbyOf(a);
    a.emit('location:update', fix(25.001));
    a.emit('location:update', fix(25.002));
    const state = await waitFor<RoomStatePayload>(a, 'room:state', (st) => playerIn(st, ALICE)?.location !== null);
    expect(playerIn(state, ALICE)?.location?.lat).toBe(25.001);
  }, SLOW_TEST_MS);
  it('drops malformed updates silently', async () => {
    const a = client(ALICE, 'Alice');
    await lobbyOf(a);
    a.emit('location:update', null);
    a.emit('location:update', { ...fix(25.001), lat: 'north' });
    a.emit('location:update', fix(25.003));
    const state = await waitFor<RoomStatePayload>(a, 'room:state', (st) => playerIn(st, ALICE)?.location !== null);
    expect(playerIn(state, ALICE)?.location?.lat).toBe(25.003);
  }, SLOW_TEST_MS);
});

describe('periodic state', () => {
  it('sends members a full room state without any activity', async () => {
    const a = client(ALICE, 'Alice');
    await lobbyOf(a);
    const createdAt = Date.now();
    const periodic = await waitFor<RoomStatePayload>(a, 'room:state', (st) => st.serverTimeMs > createdAt);
    expect(periodic.selfPlayerId).toBe(ALICE);
  }, SLOW_TEST_MS);
  it('keeps sending a healthy room its state when flushing another room throws', async () => {
    const manager = new RoomManager();
    await restartServer({ manager });
    const a = client(ALICE, 'Alice');
    const b = client(BOB, 'Bob');
    await Promise.all([connected(a), connected(b)]);
    const { data: broken } = await a.emitWithAck('room:create', {});
    await b.emitWithAck('room:create', {});
    manager.rooms.get(broken.roomCode)!.drainEffects = () => { throw new Error('flush exploded'); };
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const brokeAt = Date.now();
      const healthy = await waitFor<RoomStatePayload>(b, 'room:state', (st) => st.serverTimeMs > brokeAt);
      expect(healthy.selfPlayerId).toBe(BOB);
    } finally {
      logError.mockRestore();
    }
  }, SLOW_TEST_MS);
});

describe('graceful shutdown', () => {
  it.each(['SIGTERM', 'SIGINT'])('closes the server and exits with 0 on %s', async (signal) => {
    const stoppable = await startServer(0, []);
    const signals = new EventEmitter();
    const exitCode = new Promise<number>((resolve) => closeOnShutdownSignals(stoppable, signals, resolve));
    signals.emit(signal);
    expect(await exitCode).toBe(0);
    await expect(fetch(`http://localhost:${stoppable.port}/health`)).rejects.toThrow();
  });
});

describe('corsOriginsFrom', () => {
  const allows = (origins: (string | RegExp)[], origin: string) =>
    origins.some((allowed) => (typeof allowed === 'string' ? allowed === origin : allowed.test(origin)));

  it('defaults to the production origin plus localhost', () => {
    const origins = corsOriginsFrom(undefined);
    expect(allows(origins, 'https://play.aidot.me')).toBe(true);
    expect(allows(origins, 'http://localhost:5173')).toBe(true);
    expect(allows(origins, 'http://localhost')).toBe(true);
  });
  it('trims a comma list and drops blank entries', () => {
    expect(corsOriginsFrom(' https://a.example , ,https://b.example ').filter((o) => typeof o === 'string'))
      .toEqual(['https://a.example', 'https://b.example']);
  });
  it.each(['https://evil.example', 'http://localhost.evil.example', 'https://localhost:5173'])('rejects %s', (origin) => {
    expect(allows(corsOriginsFrom('https://a.example'), origin)).toBe(false);
  });
});

describe('listen', () => {
  it('logs server errors raised after it started listening', async () => {
    const http = createServer();
    await listen(http, 0);
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      http.emit('error', new Error('late failure'));
      expect(logError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: 'late failure' }));
    } finally {
      logError.mockRestore();
      await new Promise((resolve) => http.close(resolve));
    }
  });
});
