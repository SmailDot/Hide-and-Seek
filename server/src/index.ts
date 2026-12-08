import type { EventEmitter } from 'node:events';
import { createServer,type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { Server } from 'socket.io';
import { RoomManager } from './engine/RoomManager.js';
import { attachSocketHandlers, TICK_INTERVAL_MS } from './socket.js';

type CorsOrigin = string | RegExp;

export interface RunningServer {
  port: number;
  close(): Promise<void>;
}

interface ServerOptions {
  manager?: RoomManager;
  tickIntervalMs?: number;
}

export const MAX_PAYLOAD_BYTES = 16 * 1024;
const HEALTH_PATH = '/health';
const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;
const PING_INTERVAL_MS = 25_000;
const PING_TIMEOUT_MS = 20_000;
const DEFAULT_PORT = 3000;
const PRODUCTION_ORIGIN = 'https://play.aidot.me';
const LOCALHOST_ORIGIN = /^http:\/\/localhost(:\d+)?$/;

function serveHttp(request: IncomingMessage, response: ServerResponse): void {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  if (path === HEALTH_PATH) response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
  else response.writeHead(404).end();
}

export function listen(http: HttpServer, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, () => {
      http.off('error', reject);
      http.on('error', logServerError);
      resolve();
    });
  });
}

function logServerError(error: Error): void {
  console.error('hide-and-seek http server error', error);
}

export async function startServer(port: number, corsOrigins: CorsOrigin[], options: ServerOptions = {}): Promise<RunningServer> {
  const { manager = new RoomManager(), tickIntervalMs = TICK_INTERVAL_MS } = options;
  const http = createServer(serveHttp);
  await listen(http, port);
  const io = new Server(http, {
    pingInterval: PING_INTERVAL_MS, pingTimeout: PING_TIMEOUT_MS, maxHttpBufferSize: MAX_PAYLOAD_BYTES, cors: { origin: corsOrigins },
  });
  const stopTicking = attachSocketHandlers(io, manager, { clock: Date.now, tickIntervalMs });
  return {
    port: (http.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve, reject) => {
      stopTicking();
      io.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

export function corsOriginsFrom(configured: string | undefined): CorsOrigin[] {
  const listed = (configured ?? PRODUCTION_ORIGIN).split(',').map((origin) => origin.trim()).filter(Boolean);
  return [...listed, LOCALHOST_ORIGIN];
}

type SignalSource = Pick<EventEmitter, 'once'>;

export function closeOnShutdownSignals(
  server: RunningServer,
  signals: SignalSource = process,
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  const shutDown = () => {
    server.close().then(
      () => exit(0),
      (error) => {
        console.error('hide-and-seek server failed to close cleanly', error);
        exit(1);
      },
    );
  };
  for (const signal of SHUTDOWN_SIGNALS) signals.once(signal, shutDown);
}

const isRunDirectly = () => process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isRunDirectly()) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  startServer(port, corsOriginsFrom(process.env.CORS_ORIGINS))
    .then((server) => {
      closeOnShutdownSignals(server);
      console.log(`hide-and-seek server listening on :${server.port}`);
    })
    .catch((error) => {
      console.error('hide-and-seek server failed to start', error);
      process.exitCode = 1;
    });
}
