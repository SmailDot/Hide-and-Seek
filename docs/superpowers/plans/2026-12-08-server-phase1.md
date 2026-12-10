# /server Phase 1 Implementation Plan

> **For agentic workers:** Use SKILL 8 (subagent-driven-development) or execute tasks inline. Steps use checkbox syntax for tracking.

**Goal:** Implement the authoritative Socket.IO game server described in `ARCHITECTURE.md` v1.1 (rules engine, anti-cheat, visibility filtering, deployment files).
**Architecture:** Pure, clock-injected domain core (`Room`, `RoomManager`) that never touches timers or sockets: every method takes `now: number`, mutates state and queues `Effect`s. A thin `socket.ts` adapter validates input, calls the core, flushes effects to Socket.IO, and drives `manager.tick(now)` every 500 ms. Pause = shift all absolute deadlines on resume.
**Tech Stack:** Node 22+, TypeScript 5 (ESM, NodeNext), socket.io 4.8, Vitest 3, node:http (no Express — only `/health` is needed).

---

## Conventions (apply to every task)

- Work in `D:\GoastGame\Hide-and-Seek`, branch `feat/server-phase1` (created in Task 0).
- All commands run from `server/`. Single test file: `npx vitest run test/<file>.test.ts`. Whole suite: `npm test`.
- TDD: write the test, run it, **see it fail for the expected reason**, run the SKILL 1 self-review, then implement.
- Imports use `.js` suffix (NodeNext). Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Time constants live next to the code that uses them; never call `Date.now()` outside `src/index.ts`.

## File map

| File | Responsibility |
|---|---|
| `server/src/types/protocol.ts` | Protocol types + event-name constants (single source of truth, copied to `/web`) |
| `server/src/engine/geo.ts` | Haversine, point-in-polygon, fence-with-buffer check, polygon self-intersection |
| `server/src/engine/config.ts` | `DEFAULT_CONFIG`, `mergeConfig`, `validateGeofence` |
| `server/src/engine/roomCode.ts` | 6-char room code generator |
| `server/src/engine/Room.ts` | Per-room state machine (lobby, phases, radar, OOB, capture, referee, pause, win) |
| `server/src/engine/visibility.ts` | `buildRoomState(room, viewerId, now)` — per-viewer filtering |
| `server/src/engine/RoomManager.ts` | Room registry, device→room map, idle destruction |
| `server/src/security/captureCodes.ts` | PIN issue/rotation/grace/lookup |
| `server/src/security/rateLimit.ts` | Capture failure limiter |
| `server/src/security/antiCheat.ts` | `SpeedTracker` |
| `server/src/security/validate.ts` | Trust-boundary parsing of handshake auth and location payloads |
| `server/src/socket.ts` | Socket.IO adapter + tick loop |
| `server/src/index.ts` | `startServer()` + `/health` + process entry |
| `server/test/*.test.ts` | One test file per module; `test/helpers.ts` shared fixtures |

---

### Task 0: Scaffold

**Files:** Create `server/package.json`, `server/tsconfig.json`, `server/tsconfig.build.json`, `server/vitest.config.ts`, `server/.gitignore`, `.gitattributes`

- [ ] **Step 1: Branch**
  `git checkout -b feat/server-phase1`
- [ ] **Step 2: `.gitattributes` (repo root)** — `* text=auto eol=lf`
- [ ] **Step 3: `server/package.json`**
  ```json
  {
    "name": "hide-and-seek-server",
    "version": "1.0.0",
    "private": true,
    "type": "module",
    "scripts": {
      "build": "tsc -p tsconfig.build.json",
      "start": "node dist/index.js",
      "dev": "tsx watch src/index.ts",
      "test": "vitest run",
      "typecheck": "tsc --noEmit"
    }
  }
  ```
  Then: `npm i socket.io@^4.8` and `npm i -D typescript@^5 vitest@^3 tsx@^4 @types/node@^22 socket.io-client@^4.8`
- [ ] **Step 4: `server/tsconfig.json`**
  ```json
  {
    "compilerOptions": {
      "target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext",
      "strict": true, "noUncheckedIndexedAccess": false, "esModuleInterop": true,
      "skipLibCheck": true, "outDir": "dist", "rootDir": "."
    },
    "include": ["src", "test", "vitest.config.ts"]
  }
  ```
  `server/tsconfig.build.json`:
  ```json
  { "extends": "./tsconfig.json", "compilerOptions": { "rootDir": "src" }, "include": ["src"] }
  ```
- [ ] **Step 5: `server/vitest.config.ts`**
  ```ts
  import { defineConfig } from 'vitest/config';
  export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
  ```
  `server/.gitignore`: `node_modules/` and `dist/`
- [ ] **Step 6: Verify** `npm test` → "No test files found" (exit 1 is expected here); `npx tsc --version` prints 5.x.
- [ ] **Step 7: Commit** `chore(server): scaffold TypeScript + Vitest project`

---

### Task 1: Protocol types + contract test

**Files:** Modify `ARCHITECTURE.md` (add `INVALID_ACTION`), Create `server/src/types/protocol.ts`, Test `server/test/contract.test.ts`

Protocol rule: doc first. Referee actions in the wrong phase / bad targets / empty broadcast need an error code; none fits.

- [ ] **Step 1: Update `ARCHITECTURE.md` §4.2 ErrorCode** — add `| 'INVALID_ACTION'   // 動作在目前階段不可用、目標無效或訊息為空` after `'GAME_PAUSED'`. Commit `docs: add INVALID_ACTION error code`.
- [ ] **Step 2: Write the failing test** `test/contract.test.ts`
  ```ts
  import { readFileSync } from 'node:fs';
  import { describe, expect, it } from 'vitest';
  import { CLIENT_EVENTS, SERVER_EVENTS } from '../src/types/protocol.js';

  const doc = readFileSync(new URL('../../ARCHITECTURE.md', import.meta.url), 'utf8');
  const section = (from: string, to: string) => doc.slice(doc.indexOf(from), doc.indexOf(to));
  const eventsIn = (text: string) => [...text.matchAll(/^\| `([a-z]+:[a-z_]+)` \|/gm)].map((m) => m[1]).sort();

  describe('protocol contract with ARCHITECTURE.md', () => {
    it('client→server event names match §4.3 exactly', () => {
      expect([...CLIENT_EVENTS].sort()).toEqual(eventsIn(section('### 4.3', '### 4.4')));
    });
    it('server→client event names match §4.4 exactly', () => {
      expect([...SERVER_EVENTS].sort()).toEqual(eventsIn(section('### 4.4', '## 5.')));
    });
  });
  ```
- [ ] **Step 3: Run** `npx vitest run test/contract.test.ts` → FAIL: cannot resolve `../src/types/protocol.js`.
- [ ] **Step 4: Implement `src/types/protocol.ts`** — copy every type from ARCHITECTURE.md §4.1/§4.2/§4.4 verbatim (`ClientAuth`, `GamePhase` … `ErrorCode` incl. `INVALID_ACTION`, `PlayerEndStat`), then add:
  ```ts
  export type Platform = 'android' | 'ios_web' | 'web';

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

  export interface LocationUpdatePayload { lat: number; lng: number; accuracy: number; isMock: boolean; timestampMs: number }
  export interface RefereeActionPayload { action: RefereeAction; targetPlayerId?: string; message?: string }
  export interface CaptureCodePayload { qrPayload: string; pin4: string; expiresAtMs: number }
  export type CaptureReason = 'TAGGED' | 'OOB_TIMEOUT' | 'DISCONNECTED' | 'LEFT' | 'REFEREE';
  export interface PlayerCapturedPayload {
    victimId: string; victimName: string; captorId: string | null; captorName: string | null; reason: CaptureReason;
  }
  export interface AntiCheatAlertPayload {
    suspectId: string; nickname: string; flag: AntiCheatFlag | 'GHOST_OUT_OF_BOUNDS'; detail: string;
  }
  export interface GameEndedPayload { winner: 'HUMAN' | 'GHOST'; reason: GameEndReason; stats: PlayerEndStat[] }
  ```
  Use `Platform` inside `ClientAuth` / `PlayerPublicState`.
- [ ] **Step 5: Run** → PASS (2 tests). `npm run typecheck` → no errors.
- [ ] **Step 6: Commit** `feat(server): protocol types and doc contract test`

---

### Task 2: Geo math

**Files:** Create `src/engine/geo.ts`, Test `test/geo.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { haversineMeters, isOutsideFence, polygonSelfIntersects } from '../src/engine/geo.js';
  import type { GeofenceConfig } from '../src/types/protocol.js';

  const M = 1 / 111_195; // degrees of latitude per metre
  const north = (m: number) => ({ lat: 25 + m * M, lng: 121 });
  const circle: GeofenceConfig = { type: 'CIRCLE', center: { lat: 25, lng: 121 }, radiusMeters: 100, bufferMeters: 15 };
  const square: GeofenceConfig = {
    type: 'POLYGON', bufferMeters: 15,
    vertices: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }, { lat: 0.01, lng: 0.01 }, { lat: 0.01, lng: 0 }],
  };

  describe('haversineMeters', () => {
    it('one degree of latitude is ~111,195 m', () => {
      expect(haversineMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111_195, -1);
    });
    it('same point is 0 m', () => {
      expect(haversineMeters(north(0), north(0))).toBe(0);
    });
  });

  describe('isOutsideFence – circle (r=100, buffer=15)', () => {
    it('inside the radius is not outside', () => expect(isOutsideFence(circle, north(50))).toBe(false));
    it('inside the buffer band (110 m) is not outside', () => expect(isOutsideFence(circle, north(110))).toBe(false));
    it('beyond radius+buffer (120 m) is outside', () => expect(isOutsideFence(circle, north(120))).toBe(true));
  });

  describe('isOutsideFence – polygon square (buffer=15)', () => {
    it('centre is not outside', () => expect(isOutsideFence(square, { lat: 0.005, lng: 0.005 })).toBe(false));
    it('11 m south of the edge is within buffer', () => expect(isOutsideFence(square, { lat: -0.0001, lng: 0.005 })).toBe(false));
    it('22 m south of the edge is outside', () => expect(isOutsideFence(square, { lat: -0.0002, lng: 0.005 })).toBe(true));
  });

  describe('polygonSelfIntersects', () => {
    it('square does not self-intersect', () => expect(polygonSelfIntersects(square.vertices!)).toBe(false));
    it('bow-tie self-intersects', () => {
      expect(polygonSelfIntersects([{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }, { lat: 1, lng: 1 }])).toBe(true);
    });
    it('triangle never self-intersects', () => {
      expect(polygonSelfIntersects([{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }])).toBe(false);
    });
  });
  ```
- [ ] **Step 2: Run** `npx vitest run test/geo.test.ts` → FAIL: module not found.
- [ ] **Step 3: Implement `src/engine/geo.ts`**
  ```ts
  import type { GeofenceConfig, LatLng } from '../types/protocol.js';

  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;

  export function haversineMeters(a: LatLng, b: LatLng): number {
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // ponytail: equirectangular projection around the player; fine for fences ≤ 2 km, swap for a geodesic lib if fences grow to city scale
  function project(p: LatLng, origin: LatLng) {
    return { x: rad(p.lng - origin.lng) * R * Math.cos(rad(origin.lat)), y: rad(p.lat - origin.lat) * R };
  }

  function distanceToSegment(p: LatLng, a: LatLng, b: LatLng): number {
    const A = project(a, p), B = project(b, p);
    const dx = B.x - A.x, dy = B.y - A.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(A.x * dx + A.y * dy) / len2));
    return Math.hypot(A.x + t * dx, A.y + t * dy);
  }

  export function pointInPolygon(p: LatLng, vs: LatLng[]): boolean {
    let inside = false;
    for (let i = 0, j = vs.length - 1; i < vs.length; j = i++) {
      const a = vs[i], b = vs[j];
      if (a.lat > p.lat !== b.lat > p.lat && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
    }
    return inside;
  }

  export function isOutsideFence(f: GeofenceConfig, p: LatLng): boolean {
    if (f.type === 'CIRCLE') return haversineMeters(f.center!, p) > f.radiusMeters! + f.bufferMeters;
    const vs = f.vertices!;
    if (pointInPolygon(p, vs)) return false;
    let min = Infinity;
    for (let i = 0; i < vs.length; i++) min = Math.min(min, distanceToSegment(p, vs[i], vs[(i + 1) % vs.length]));
    return min > f.bufferMeters;
  }

  const orient = (a: LatLng, b: LatLng, c: LatLng) =>
    Math.sign((b.lng - a.lng) * (c.lat - a.lat) - (b.lat - a.lat) * (c.lng - a.lng));

  export function polygonSelfIntersects(vs: LatLng[]): boolean {
    const n = vs.length;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (j === i + 1 || (i === 0 && j === n - 1)) continue; // adjacent edges share a vertex
        const a = vs[i], b = vs[(i + 1) % n], c = vs[j], d = vs[(j + 1) % n];
        if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return true;
      }
    }
    return false;
  }
  ```
- [ ] **Step 4: Run** → PASS (10 tests).
- [ ] **Step 5: Commit** `feat(server): geo math for fences`

---

### Task 3: Config defaults and validation

**Files:** Create `src/engine/config.ts`, Test `test/config.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { DEFAULT_CONFIG, mergeConfig } from '../src/engine/config.js';

  const circle = { type: 'CIRCLE', center: { lat: 25, lng: 121 }, radiusMeters: 300, bufferMeters: 15 };
  const err = (patch: unknown) => {
    const r = mergeConfig(DEFAULT_CONFIG, patch);
    return r.ok ? 'ok' : r.errorCode;
  };

  describe('mergeConfig', () => {
    it('defaults match ARCHITECTURE.md §4.2', () => {
      expect(DEFAULT_CONFIG).toEqual({
        geofence: null, hidingDurationSec: 180, gameDurationSec: 1800, radarIntervalSec: 180, radarRevealSec: 12,
        radarFirstPulseImmediate: false, oobGraceSec: 15, oobPenalty: 'CONVERT_TO_GHOST', captureMode: 'INFECTION',
        initialGhostCount: 1, maxSpeedKmh: 35, allowManualGhostPick: false,
      });
    });
    it('empty patch keeps defaults', () => expect(mergeConfig(DEFAULT_CONFIG, {})).toEqual({ ok: true, config: DEFAULT_CONFIG }));
    it('partial patch only changes given fields', () => {
      const r = mergeConfig(DEFAULT_CONFIG, { hidingDurationSec: 60 });
      expect(r.ok && r.config).toEqual({ ...DEFAULT_CONFIG, hidingDurationSec: 60 });
    });
    it.each([
      ['hidingDurationSec below 30', { hidingDurationSec: 29 }],
      ['gameDurationSec above 7200', { gameDurationSec: 7201 }],
      ['radarRevealSec >= radarIntervalSec', { radarIntervalSec: 60, radarRevealSec: 60 }],
      ['NaN', { oobGraceSec: Number.NaN }],
      ['non-integer', { maxSpeedKmh: 35.5 }],
      ['string number', { hidingDurationSec: '60' }],
      ['unknown field', { foo: 1 }],
      ['bad enum', { captureMode: 'ZOMBIE' }],
      ['non-array selectedGhostIds', { selectedGhostIds: 'p1' }],
      ['patch is not an object', null],
    ])('rejects %s with INVALID_CONFIG', (_name, patch) => expect(err(patch)).toBe('INVALID_CONFIG'));
    it('accepts a valid circle fence', () => expect(err({ geofence: circle })).toBe('ok'));
    it.each([
      ['radius 99', { ...circle, radiusMeters: 99 }],
      ['radius 2001', { ...circle, radiusMeters: 2001 }],
      ['buffer 51', { ...circle, bufferMeters: 51 }],
      ['missing center', { ...circle, center: undefined }],
      ['lat 91', { ...circle, center: { lat: 91, lng: 0 } }],
      ['polygon with 2 vertices', { type: 'POLYGON', bufferMeters: 15, vertices: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }] }],
      ['bow-tie polygon', { type: 'POLYGON', bufferMeters: 15, vertices: [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }, { lat: 1, lng: 1 }] }],
      ['unknown type', { ...circle, type: 'SQUARE' }],
    ])('rejects fence with %s as INVALID_GEOFENCE', (_name, geofence) => expect(err({ geofence })).toBe('INVALID_GEOFENCE'));
    it('allows clearing the fence back to null', () => expect(err({ geofence: null })).toBe('ok'));
  });
  ```
- [ ] **Step 2: Run** → FAIL: module not found.
- [ ] **Step 3: Implement `src/engine/config.ts`**
  ```ts
  import type { GeofenceConfig, LatLng, RoomConfig } from '../types/protocol.js';
  import { polygonSelfIntersects } from './geo.js';

  export const DEFAULT_CONFIG: RoomConfig = {
    geofence: null, hidingDurationSec: 180, gameDurationSec: 1800, radarIntervalSec: 180, radarRevealSec: 12,
    radarFirstPulseImmediate: false, oobGraceSec: 15, oobPenalty: 'CONVERT_TO_GHOST', captureMode: 'INFECTION',
    initialGhostCount: 1, maxSpeedKmh: 35, allowManualGhostPick: false,
  };

  const INT_RANGES: Record<string, [number, number]> = {
    hidingDurationSec: [30, 900], gameDurationSec: [300, 7200], radarIntervalSec: [60, 900], radarRevealSec: [5, 60],
    oobGraceSec: [5, 60], initialGhostCount: [1, 29], maxSpeedKmh: [10, 60],
  };
  const KEYS = new Set([...Object.keys(DEFAULT_CONFIG), 'selectedGhostIds']);

  export type ConfigResult =
    | { ok: true; config: RoomConfig }
    | { ok: false; errorCode: 'INVALID_CONFIG' | 'INVALID_GEOFENCE'; message: string };
  const bad = (message: string): ConfigResult => ({ ok: false, errorCode: 'INVALID_CONFIG', message });

  const isLatLng = (p: unknown): p is LatLng => {
    const q = p as LatLng | null;
    return typeof q === 'object' && q !== null && Number.isFinite(q.lat) && Number.isFinite(q.lng)
      && Math.abs(q.lat) <= 90 && Math.abs(q.lng) <= 180;
  };
  const inRange = (v: unknown, min: number, max: number) => typeof v === 'number' && v >= min && v <= max;

  export function validateGeofence(g: unknown): string | null {
    if (typeof g !== 'object' || g === null) return 'geofence must be an object';
    const f = g as GeofenceConfig;
    if (!inRange(f.bufferMeters, 0, 50)) return 'bufferMeters must be in [0, 50]';
    if (f.type === 'CIRCLE') {
      if (!isLatLng(f.center)) return 'circle needs a valid center';
      return inRange(f.radiusMeters, 100, 2000) ? null : 'radiusMeters must be in [100, 2000]';
    }
    if (f.type === 'POLYGON') {
      if (!Array.isArray(f.vertices) || f.vertices.length < 3 || f.vertices.length > 20 || !f.vertices.every(isLatLng)) {
        return 'polygon needs 3-20 valid vertices';
      }
      return polygonSelfIntersects(f.vertices) ? 'polygon must not self-intersect' : null;
    }
    return 'type must be CIRCLE or POLYGON';
  }

  export function mergeConfig(base: RoomConfig, patch: unknown): ConfigResult {
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return bad('config must be an object');
    for (const k of Object.keys(patch)) if (!KEYS.has(k)) return bad(`unknown field ${k}`);
    const c: RoomConfig = { ...base, ...(patch as Partial<RoomConfig>) };
    const rec = c as unknown as Record<string, unknown>;
    for (const [k, [min, max]] of Object.entries(INT_RANGES)) {
      if (!Number.isInteger(rec[k]) || !inRange(rec[k], min, max)) return bad(`${k} must be an integer in [${min}, ${max}]`);
    }
    if (c.radarRevealSec >= c.radarIntervalSec) return bad('radarRevealSec must be < radarIntervalSec');
    if (typeof c.radarFirstPulseImmediate !== 'boolean' || typeof c.allowManualGhostPick !== 'boolean') return bad('flags must be boolean');
    if (c.oobPenalty !== 'CONVERT_TO_GHOST' && c.oobPenalty !== 'ELIMINATE') return bad('invalid oobPenalty');
    if (c.captureMode !== 'INFECTION' && c.captureMode !== 'ELIMINATION') return bad('invalid captureMode');
    if (c.selectedGhostIds !== undefined && (!Array.isArray(c.selectedGhostIds) || !c.selectedGhostIds.every((s) => typeof s === 'string'))) {
      return bad('selectedGhostIds must be string[]');
    }
    if (c.geofence !== null) {
      const e = validateGeofence(c.geofence);
      if (e) return { ok: false, errorCode: 'INVALID_GEOFENCE', message: e };
    }
    return { ok: true, config: c };
  }
  ```
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): room config defaults and validation`

---

### Task 4: Room code generator

**Files:** Create `src/engine/roomCode.ts`, Test `test/roomCode.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { generateRoomCode } from '../src/engine/roomCode.js';

  describe('generateRoomCode', () => {
    it('is 6 chars without O, 0, I, 1', () => {
      for (let i = 0; i < 200; i++) expect(generateRoomCode(Math.random, () => false)).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    });
    it('retries when the code already exists', () => {
      const values = [0, 0, 0, 0, 0, 0, 0.99, 0.99, 0.99, 0.99, 0.99, 0.99];
      let i = 0;
      const code = generateRoomCode(() => values[i++], (c) => c === 'AAAAAA');
      expect(code).toBe('999999');
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL: module not found.
- [ ] **Step 3: Implement**
  ```ts
  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no O, 0, I, 1

  export function generateRoomCode(rng: () => number, exists: (code: string) => boolean): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < 6; i++) code += ALPHABET[Math.floor(rng() * ALPHABET.length)];
      if (!exists(code)) return code;
    }
  }
  ```
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): room code generator`

---

### Task 5: Capture codes (PIN rotation + grace)

**Files:** Create `src/security/captureCodes.ts`, Test `test/captureCodes.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { CaptureCodes, PIN_TTL_MS } from '../src/security/captureCodes.js';

  const seq = (values: number[]) => { let i = 0; return () => values[i++ % values.length]; };

  describe('CaptureCodes', () => {
    it('issues a 4-digit PIN expiring after 120 s', () => {
      const c = new CaptureCodes(seq([0.0421]));
      expect(c.issue('p1', 0)).toMatchObject({ pin: '0421', expiresAtMs: 120_000 });
      expect(PIN_TTL_MS).toBe(120_000);
    });
    it('never hands out a PIN already in use', () => {
      const c = new CaptureCodes(seq([0.1234, 0.1234, 0.5678]));
      c.issue('p1', 0);
      expect(c.issue('p2', 0).pin).toBe('5678');
    });
    it('findByPin resolves the current PIN to its owner', () => {
      const c = new CaptureCodes(seq([0.1111]));
      c.issue('p1', 0);
      expect(c.findByPin('1111', 1)).toBe('p1');
      expect(c.findByPin('9999', 1)).toBeNull();
    });
    it('rotateDue rotates expired PINs and keeps the old one valid for 5 s', () => {
      const c = new CaptureCodes(seq([0.1111, 0.2222]));
      c.issue('p1', 0);
      expect(c.rotateDue(119_999)).toEqual([]);
      expect(c.rotateDue(120_000)).toEqual(['p1']);
      expect(c.get('p1')?.pin).toBe('2222');
      expect(c.findByPin('1111', 125_000)).toBe('p1');
      expect(c.findByPin('1111', 125_001)).toBeNull();
    });
    it('revoke makes the PIN unusable', () => {
      const c = new CaptureCodes(seq([0.1111]));
      c.issue('p1', 0);
      c.revoke('p1');
      expect(c.findByPin('1111', 1)).toBeNull();
    });
    it('shift moves expiry and grace deadlines', () => {
      const c = new CaptureCodes(seq([0.1111, 0.2222]));
      c.issue('p1', 0);
      c.rotateDue(120_000);
      c.shift(60_000);
      expect(c.get('p1')?.expiresAtMs).toBe(300_000);
      expect(c.findByPin('1111', 185_000)).toBe('p1');
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL: module not found.
- [ ] **Step 3: Implement**
  ```ts
  export const PIN_TTL_MS = 120_000;
  export const PIN_GRACE_MS = 5_000;

  export interface CodeEntry { pin: string; expiresAtMs: number; prev?: { pin: string; validUntilMs: number } }

  export class CaptureCodes {
    private entries = new Map<string, CodeEntry>();
    constructor(private rng: () => number) {}

    private inUse(pin: string): boolean {
      for (const e of this.entries.values()) if (e.pin === pin || e.prev?.pin === pin) return true;
      return false;
    }

    issue(id: string, now: number): CodeEntry {
      let pin: string;
      do pin = String(Math.floor(this.rng() * 10_000)).padStart(4, '0');
      while (this.inUse(pin));
      const old = this.entries.get(id);
      const entry: CodeEntry = { pin, expiresAtMs: now + PIN_TTL_MS, prev: old && { pin: old.pin, validUntilMs: now + PIN_GRACE_MS } };
      this.entries.set(id, entry);
      return entry;
    }

    rotateDue(now: number): string[] {
      const due = [...this.entries].filter(([, e]) => e.expiresAtMs <= now).map(([id]) => id);
      for (const id of due) this.issue(id, now);
      return due;
    }

    findByPin(pin: string, now: number): string | null {
      for (const [id, e] of this.entries) {
        if (e.pin === pin || (e.prev?.pin === pin && now <= e.prev.validUntilMs)) return id;
      }
      return null;
    }

    get(id: string) { return this.entries.get(id); }
    revoke(id: string) { this.entries.delete(id); }
    clear() { this.entries.clear(); }
    shift(deltaMs: number) {
      for (const e of this.entries.values()) {
        e.expiresAtMs += deltaMs;
        if (e.prev) e.prev.validUntilMs += deltaMs;
      }
    }
  }
  ```
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): rotating capture PINs with grace window`

---

### Task 6: Capture failure limiter

**Files:** Create `src/security/rateLimit.ts`, Test `test/rateLimit.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { FailureLimiter } from '../src/security/rateLimit.js';

  describe('FailureLimiter (5 failures / 30 s → 30 s lock)', () => {
    it('4 failures do not lock', () => {
      const l = new FailureLimiter();
      for (let t = 0; t < 4; t++) l.recordFailure('g', t * 1000);
      expect(l.isLocked('g', 4000)).toBe(false);
    });
    it('the 5th failure inside the window locks for 30 s', () => {
      const l = new FailureLimiter();
      for (let t = 0; t < 5; t++) l.recordFailure('g', t * 1000);
      expect(l.isLocked('g', 4000)).toBe(true);
      expect(l.isLocked('g', 33_999)).toBe(true);
      expect(l.isLocked('g', 34_000)).toBe(false);
    });
    it('failures older than 30 s do not count', () => {
      const l = new FailureLimiter();
      for (let t = 0; t < 4; t++) l.recordFailure('g', t * 1000);
      l.recordFailure('g', 40_000);
      expect(l.isLocked('g', 40_000)).toBe(false);
    });
    it('locks are per ghost', () => {
      const l = new FailureLimiter();
      for (let t = 0; t < 5; t++) l.recordFailure('g1', t);
      expect(l.isLocked('g2', 10)).toBe(false);
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement**
  ```ts
  export class FailureLimiter {
    private fails = new Map<string, number[]>();
    private lockedUntil = new Map<string, number>();
    constructor(private max = 5, private windowMs = 30_000, private lockMs = 30_000) {}

    isLocked(id: string, now: number): boolean {
      return now < (this.lockedUntil.get(id) ?? 0);
    }

    recordFailure(id: string, now: number): void {
      const recent = (this.fails.get(id) ?? []).filter((t) => now - t < this.windowMs);
      recent.push(now);
      if (recent.length >= this.max) {
        this.lockedUntil.set(id, now + this.lockMs);
        this.fails.delete(id);
      } else this.fails.set(id, recent);
    }
  }
  ```
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): capture attempt rate limiter`

---

### Task 7: Speed tracker

**Files:** Create `src/security/antiCheat.ts`, Test `test/antiCheat.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { SpeedTracker } from '../src/security/antiCheat.js';

  const M = 1 / 111_195;
  const p = (m: number) => ({ lat: 25 + m * M, lng: 121 });

  describe('SpeedTracker', () => {
    it('first fix has no speed', () => {
      expect(new SpeedTracker().feed(p(0), 10, 0, 35)).toEqual({ speedKmh: null, exceeded: false });
    });
    it('computes km/h from accurate fixes ≥ 1.5 s apart', () => {
      const s = new SpeedTracker();
      s.feed(p(0), 10, 0, 35);
      expect(s.feed(p(10), 10, 2000, 35).speedKmh).toBeCloseTo(18, 0);
    });
    it('one fast segment is not enough; two consecutive are', () => {
      const s = new SpeedTracker();
      s.feed(p(0), 10, 0, 35);
      expect(s.feed(p(100), 10, 2000, 35).exceeded).toBe(false); // 180 km/h
      expect(s.feed(p(200), 10, 4000, 35).exceeded).toBe(true);
    });
    it('a normal segment in between resets the strike count', () => {
      const s = new SpeedTracker();
      s.feed(p(0), 10, 0, 35);
      s.feed(p(100), 10, 2000, 35);
      s.feed(p(105), 10, 4000, 35);
      expect(s.feed(p(205), 10, 6000, 35).exceeded).toBe(false);
    });
    it('ignores fixes with accuracy > 30 m', () => {
      const s = new SpeedTracker();
      s.feed(p(0), 10, 0, 35);
      expect(s.feed(p(500), 31, 2000, 35)).toEqual({ speedKmh: null, exceeded: false });
      expect(s.feed(p(10), 10, 4000, 35).speedKmh).toBeCloseTo(9, 0);
    });
    it('ignores fixes less than 1.5 s after the last one', () => {
      const s = new SpeedTracker();
      s.feed(p(0), 10, 0, 35);
      expect(s.feed(p(100), 10, 1499, 35)).toEqual({ speedKmh: null, exceeded: false });
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement**
  ```ts
  import type { LatLng } from '../types/protocol.js';
  import { haversineMeters } from '../engine/geo.js';

  export class SpeedTracker {
    private last: { p: LatLng; t: number } | null = null;
    private strikes = 0;

    feed(p: LatLng, accuracy: number, t: number, maxKmh: number): { speedKmh: number | null; exceeded: boolean } {
      if (accuracy > 30) return { speedKmh: null, exceeded: false };
      if (!this.last) {
        this.last = { p, t };
        return { speedKmh: null, exceeded: false };
      }
      const dt = (t - this.last.t) / 1000;
      if (dt < 1.5) return { speedKmh: null, exceeded: false };
      const speedKmh = (haversineMeters(this.last.p, p) / dt) * 3.6;
      this.last = { p, t };
      this.strikes = speedKmh > maxKmh ? this.strikes + 1 : 0;
      return { speedKmh, exceeded: this.strikes >= 2 };
    }
  }
  ```
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): speed anti-cheat tracker`

---

### Task 8: Room — lobby (join / leave / host / config)

**Files:** Create `src/engine/Room.ts`, `test/helpers.ts`, Test `test/room.lobby.test.ts`

- [ ] **Step 1: Write `test/helpers.ts`** (fixtures, no assertions)
  ```ts
  import { DEFAULT_CONFIG, mergeConfig } from '../src/engine/config.js';
  import { Room, type Effect } from '../src/engine/Room.js';
  import type { GeofenceConfig, RoomConfig, ServerEventName } from '../src/types/protocol.js';

  export const T0 = 1_000_000;
  export const HUNT = T0 + 180_000; // default hiding ends
  export const fence: GeofenceConfig = { type: 'CIRCLE', center: { lat: 25, lng: 121 }, radiusMeters: 200, bufferMeters: 15 };
  const M = 1 / 111_195;
  export const at = (northMeters: number) => ({ lat: 25 + northMeters * M, lng: 121 });

  export function mulberry32(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  export function makeRoom(o: { players?: number; referees?: number; config?: Partial<RoomConfig> } = {}) {
    const r = mergeConfig(DEFAULT_CONFIG, { geofence: fence, ...o.config });
    if (!r.ok) throw new Error(r.message);
    const room = new Room('ABCDEF', r.config, mulberry32(42));
    for (let i = 0; i < (o.players ?? 3); i++) room.join({ deviceId: `p${i}`, nickname: `P${i}`, platform: 'web' }, false, T0);
    for (let i = 0; i < (o.referees ?? 0); i++) room.join({ deviceId: `r${i}`, nickname: `R${i}`, platform: 'web' }, true, T0);
    room.drainEffects();
    return room;
  }

  /** Started room; ghosts picked deterministically (default p0). */
  export function startedRoom(o: { players?: number; referees?: number; ghosts?: string[]; config?: Partial<RoomConfig> } = {}) {
    const ghosts = o.ghosts ?? ['p0'];
    const room = makeRoom({ ...o, config: { allowManualGhostPick: true, selectedGhostIds: ghosts, initialGhostCount: ghosts.length, ...o.config } });
    const res = room.start('p0', T0);
    if (!res.ok) throw new Error(res.message);
    room.drainEffects();
    return room;
  }

  export function huntingRoom(o: Parameters<typeof startedRoom>[0] = {}) {
    const room = startedRoom(o);
    room.tick(HUNT);
    room.drainEffects();
    return room;
  }

  export function move(room: Room, id: string, north: number, now: number, accuracy = 10, isMock = false) {
    room.updateLocation(id, { ...at(north), accuracy, isMock, timestampMs: now }, now);
  }

  export const emitted = (effects: Effect[], event: ServerEventName) =>
    effects.filter((e): e is Extract<Effect, { type: 'emit' }> => e.type === 'emit' && e.event === event);
  ```
- [ ] **Step 2: Write the failing test `test/room.lobby.test.ts`**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { makeRoom, startedRoom, T0 } from './helpers.js';

  const join = (room: ReturnType<typeof makeRoom>, id: string, asReferee = false, now = T0) =>
    room.join({ deviceId: id, nickname: id.toUpperCase(), platform: 'android' }, asReferee, now);

  describe('Room lobby', () => {
    it('first joiner becomes host, later joiners do not', () => {
      const room = makeRoom({ players: 2 });
      expect(room.players.get('p0')?.isHost).toBe(true);
      expect(room.players.get('p1')?.isHost).toBe(false);
    });
    it('players join as HUMAN/ALIVE, referees as REFEREE', () => {
      const room = makeRoom({ players: 1, referees: 1 });
      expect(room.players.get('p0')).toMatchObject({ role: 'HUMAN', status: 'ALIVE', isConnected: true });
      expect(room.players.get('r0')?.role).toBe('REFEREE');
    });
    it('rejects the 31st member with ROOM_FULL', () => {
      const room = makeRoom({ players: 30 });
      expect(join(room, 'late')).toMatchObject({ ok: false, errorCode: 'ROOM_FULL' });
    });
    it('rejects new players once the game started but admits referees', () => {
      const room = startedRoom();
      expect(join(room, 'late')).toMatchObject({ ok: false, errorCode: 'GAME_ALREADY_STARTED' });
      expect(join(room, 'ref', true)).toEqual({ ok: true });
    });
    it('re-joining with a known deviceId reconnects instead of adding a seat', () => {
      const room = makeRoom({ players: 2 });
      room.setConnected('p1', false, T0);
      expect(join(room, 'p1')).toEqual({ ok: true });
      expect(room.players.size).toBe(2);
      expect(room.players.get('p1')?.isConnected).toBe(true);
    });
    it('leaving in the lobby removes the seat', () => {
      const room = makeRoom({ players: 2 });
      room.leave('p1', T0);
      expect(room.players.has('p1')).toBe(false);
    });
    it('host leaving hands host to the earliest connected referee before players', () => {
      const room = makeRoom({ players: 3, referees: 1 });
      room.leave('p0', T0);
      expect(room.players.get('r0')?.isHost).toBe(true);
    });
    it('host leaving with no referee hands host to the earliest joined player', () => {
      const room = makeRoom({ players: 3 });
      room.leave('p0', T0);
      expect(room.players.get('p1')?.isHost).toBe(true);
      expect(room.players.get('p2')?.isHost).toBe(false);
    });
    it('updateConfig: only the host may change config', () => {
      const room = makeRoom({ players: 2 });
      expect(room.updateConfig('p1', { hidingDurationSec: 60 })).toMatchObject({ ok: false, errorCode: 'UNAUTHORIZED' });
      expect(room.updateConfig('p0', { hidingDurationSec: 60 })).toEqual({ ok: true });
      expect(room.config.hidingDurationSec).toBe(60);
    });
    it('updateConfig: invalid values are rejected and config is unchanged', () => {
      const room = makeRoom({ players: 2 });
      expect(room.updateConfig('p0', { hidingDurationSec: 1 })).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
      expect(room.config.hidingDurationSec).toBe(180);
    });
    it('updateConfig: not allowed after start', () => {
      const room = startedRoom();
      expect(room.updateConfig('p0', { hidingDurationSec: 60 })).toMatchObject({ ok: false, errorCode: 'GAME_ALREADY_STARTED' });
    });
    it('a lobby player disconnected for 180 s is removed', () => {
      const room = makeRoom({ players: 2 });
      room.setConnected('p1', false, T0);
      room.tick(T0 + 179_999);
      expect(room.players.has('p1')).toBe(true);
      room.tick(T0 + 180_000);
      expect(room.players.has('p1')).toBe(false);
    });
    it('host disconnected for 60 s loses host to a connected player', () => {
      const room = makeRoom({ players: 2 });
      room.setConnected('p0', false, T0);
      room.tick(T0 + 59_999);
      expect(room.players.get('p0')?.isHost).toBe(true);
      room.tick(T0 + 60_000);
      expect(room.players.get('p1')?.isHost).toBe(true);
      expect(room.players.get('p0')?.isHost).toBe(false);
    });
  });
  ```
  > `startedRoom` needs `start()` (Task 9). Mark the three tests using it `it.todo` in this task, un-todo them in Task 9.
- [ ] **Step 3: Run** `npx vitest run test/room.lobby.test.ts` → FAIL: module `Room.js` not found.
- [ ] **Step 4: Implement `src/engine/Room.ts` (skeleton + lobby)**
  ```ts
  import type {
    AckResponse, AntiCheatAlertPayload, AntiCheatFlag, CaptureCodePayload, CaptureReason, ErrorCode, GameEndReason,
    GamePhase, LocationUpdatePayload, Platform, PlayerLocation, PlayerRole, PlayerStatus, RefereeActionPayload,
    RoomConfig, ServerEventName,
  } from '../types/protocol.js';
  import { CaptureCodes } from '../security/captureCodes.js';
  import { FailureLimiter } from '../security/rateLimit.js';
  import { SpeedTracker } from '../security/antiCheat.js';
  import { mergeConfig } from './config.js';
  import { haversineMeters, isOutsideFence } from './geo.js';

  export const MAX_PLAYERS = 30;
  export const RECONNECT_GRACE_MS = 180_000;
  export const HOST_TRANSFER_MS = 60_000;
  export const CAPTURE_MAX_DISTANCE_M = 60;
  export const LOCATION_FRESH_MS = 30_000;
  export const GOOD_ACCURACY_M = 50;
  const MIN_LOCATION_GAP_MS = 500; // ≤ 2 updates/s

  export type Effect =
    | { type: 'emit'; to: string[] | 'ALL'; event: ServerEventName; payload: unknown }
    | { type: 'kick'; playerId: string };

  export interface Player {
    id: string; nickname: string; platform: Platform;
    role: PlayerRole; initialRole: PlayerRole; status: PlayerStatus;
    isConnected: boolean; disconnectedAtMs: number | null; joinOrder: number; isHost: boolean;
    location: PlayerLocation | null; lastLocationAtMs: number;
    isOutOfBounds: boolean; oobDeadlineMs: number | null;
    antiCheatFlag: AntiCheatFlag; captureCount: number; survivalMs: number; distanceMeters: number;
    speed: SpeedTracker;
  }

  export interface JoinAuth { deviceId: string; nickname: string; platform: Platform }

  const fail = (errorCode: ErrorCode, message: string) => ({ ok: false, errorCode, message }) as const;
  const OK = { ok: true } as const;

  export class Room {
    phase: GamePhase = 'LOBBY';
    pausedPhase: 'HIDING' | 'HUNTING' | null = null;
    pausedAtMs: number | null = null;
    phaseEndsAtMs: number | null = null;
    nextRadarAtMs: number | null = null;
    radarActiveUntilMs: number | null = null;
    readonly players = new Map<string, Player>();
    dirty = false;
    private lastTickMs: number | null = null;
    private joinSeq = 0;
    private effects: Effect[] = [];
    private codes: CaptureCodes;
    private limiter = new FailureLimiter();

    constructor(readonly code: string, public config: RoomConfig, private rng: () => number = Math.random) {
      this.codes = new CaptureCodes(rng);
    }

    drainEffects(): Effect[] { const e = this.effects; this.effects = []; return e; }
    private emit(to: string[] | 'ALL', event: ServerEventName, payload: unknown) { this.effects.push({ type: 'emit', to, event, payload }); }
    isActive() { return this.phase === 'HIDING' || this.phase === 'HUNTING' || this.phase === 'PAUSED'; }
    private all() { return [...this.players.values()]; }

    join(auth: JoinAuth, asReferee: boolean, now: number): AckResponse {
      const existing = this.players.get(auth.deviceId);
      if (existing) {
        existing.nickname = auth.nickname;
        this.setConnected(auth.deviceId, true, now);
        return OK;
      }
      if (this.isActive() && !asReferee) return fail('GAME_ALREADY_STARTED', 'game in progress');
      if (this.players.size >= MAX_PLAYERS) return fail('ROOM_FULL', `room holds ${MAX_PLAYERS}`);
      const role: PlayerRole = asReferee ? 'REFEREE' : 'HUMAN';
      this.players.set(auth.deviceId, {
        id: auth.deviceId, nickname: auth.nickname, platform: auth.platform,
        role, initialRole: role, status: 'ALIVE',
        isConnected: true, disconnectedAtMs: null, joinOrder: this.joinSeq++, isHost: !this.all().some((p) => p.isHost),
        location: null, lastLocationAtMs: -Infinity, isOutOfBounds: false, oobDeadlineMs: null,
        antiCheatFlag: 'NONE', captureCount: 0, survivalMs: 0, distanceMeters: 0, speed: new SpeedTracker(),
      });
      this.dirty = true;
      return OK;
    }

    setConnected(id: string, connected: boolean, now: number) {
      const p = this.players.get(id);
      if (!p) return;
      p.isConnected = connected;
      p.disconnectedAtMs = connected ? null : now;
      if (connected && p.role === 'HUMAN' && p.status === 'ALIVE') this.sendCode(id);
      this.dirty = true;
    }

    leave(id: string, now: number) {
      const p = this.players.get(id);
      if (!p) return;
      if (this.isActive() && p.role !== 'REFEREE') {
        if (p.status === 'ALIVE') this.knockOut(p, 'ELIMINATED', 'LEFT', null);
        p.isConnected = false;
        p.disconnectedAtMs = null; // gone for good: no reconnect timer
      } else this.players.delete(id);
      if (p.isHost) this.transferHost();
      this.checkWin(now);
      this.dirty = true;
    }

    updateConfig(id: string, patch: unknown): AckResponse {
      if (!this.players.get(id)?.isHost) return fail('UNAUTHORIZED', 'host only');
      if (this.phase !== 'LOBBY') return fail('GAME_ALREADY_STARTED', 'lobby only');
      const r = mergeConfig(this.config, patch);
      if (!r.ok) return r;
      this.config = r.config;
      this.dirty = true;
      return OK;
    }

    tick(now: number) {
      this.checkHost(now);
      if (this.phase === 'LOBBY') {
        for (const p of this.all()) {
          if (!p.isConnected && p.disconnectedAtMs !== null && now - p.disconnectedAtMs >= RECONNECT_GRACE_MS) {
            this.players.delete(p.id);
            if (p.isHost) this.transferHost();
            this.dirty = true;
          }
        }
      }
      if (this.phase === 'HIDING' || this.phase === 'HUNTING') this.tickGame(now);
      this.lastTickMs = now;
    }

    private checkHost(now: number) {
      const host = this.all().find((p) => p.isHost);
      if (!host || (!host.isConnected && (host.disconnectedAtMs === null || now - host.disconnectedAtMs >= HOST_TRANSFER_MS))) {
        this.transferHost();
      }
    }

    private transferHost() {
      const current = this.all().find((p) => p.isHost);
      const next = this.all()
        .filter((p) => p.isConnected && p !== current)
        .sort((a, b) => Number(a.role !== 'REFEREE') - Number(b.role !== 'REFEREE') || a.joinOrder - b.joinOrder)[0];
      if (!next) return;
      if (current) current.isHost = false;
      next.isHost = true;
      this.dirty = true;
    }

    // --- filled in by later tasks ---
    private tickGame(_now: number) {}
    private checkWin(_now: number): boolean { return false; }
    private sendCode(_id: string) {}
    private knockOut(_p: Player, _status: 'CAPTURED' | 'ELIMINATED', _reason: CaptureReason, _captor: Player | null) {}
  }
  ```
  (Unused imports are fine until later tasks; `tsc` does not flag them under this config.)
- [ ] **Step 5: Run** → PASS (non-todo tests). **Step 6: Commit** `feat(server): room lobby, host transfer, config updates`

---

### Task 9: Room — start, phases, radar, PIN rotation, TIME_UP

**Files:** Modify `src/engine/Room.ts`, Test `test/room.phases.test.ts`; un-todo the 3 lobby tests

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { emitted, HUNT, huntingRoom, makeRoom, startedRoom, T0 } from './helpers.js';

  describe('Room start', () => {
    it('only the host can start', () => {
      expect(makeRoom().start('p1', T0)).toMatchObject({ ok: false, errorCode: 'UNAUTHORIZED' });
    });
    it('needs at least 2 non-referee players', () => {
      expect(makeRoom({ players: 1, referees: 3 }).start('p0', T0)).toMatchObject({ ok: false, errorCode: 'NOT_ENOUGH_PLAYERS' });
    });
    it('needs a geofence', () => {
      const room = makeRoom({ config: { geofence: null } });
      expect(room.start('p0', T0)).toMatchObject({ ok: false, errorCode: 'INVALID_GEOFENCE' });
    });
    it('needs fewer ghosts than players', () => {
      const room = makeRoom({ players: 2, config: { initialGhostCount: 2 } });
      expect(room.start('p0', T0)).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
    });
    it('manual pick must name exactly initialGhostCount valid players', () => {
      const room = makeRoom({ config: { allowManualGhostPick: true, selectedGhostIds: ['nobody'] } });
      expect(room.start('p0', T0)).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
    });
    it('random assignment produces exactly initialGhostCount ghosts and leaves referees alone', () => {
      const room = makeRoom({ players: 5, referees: 1, config: { initialGhostCount: 2 } });
      expect(room.start('p0', T0)).toEqual({ ok: true });
      const roles = [...room.players.values()].map((p) => p.role);
      expect(roles.filter((r) => r === 'GHOST')).toHaveLength(2);
      expect(roles.filter((r) => r === 'HUMAN')).toHaveLength(3);
      expect(room.players.get('r0')?.role).toBe('REFEREE');
    });
    it('enters HIDING with the hiding deadline and sends each human a capture code', () => {
      const room = makeRoom({ config: { allowManualGhostPick: true, selectedGhostIds: ['p0'] } });
      room.start('p0', T0);
      expect(room.phase).toBe('HIDING');
      expect(room.phaseEndsAtMs).toBe(T0 + 180_000);
      const codes = emitted(room.drainEffects(), 'player:capture_code');
      expect(codes.map((e) => e.to).sort()).toEqual([['p1'], ['p2']]);
      expect(codes[0].payload).toMatchObject({ pin4: expect.stringMatching(/^\d{4}$/), expiresAtMs: T0 + 120_000 });
    });
  });

  describe('Room phase timers', () => {
    it('HIDING → HUNTING exactly at the hiding deadline', () => {
      const room = startedRoom();
      room.tick(HUNT - 1);
      expect(room.phase).toBe('HIDING');
      room.tick(HUNT);
      expect(room.phase).toBe('HUNTING');
      expect(room.phaseEndsAtMs).toBe(HUNT + 1_800_000);
      expect(room.nextRadarAtMs).toBe(HUNT + 180_000);
    });
    it('radarFirstPulseImmediate fires a pulse on the HUNTING transition', () => {
      const room = startedRoom({ config: { radarFirstPulseImmediate: true } });
      room.tick(HUNT);
      expect(emitted(room.drainEffects(), 'radar:pulse')).toEqual([
        { type: 'emit', to: 'ALL', event: 'radar:pulse', payload: { activeUntilMs: HUNT + 12_000 } },
      ]);
    });
    it('radar pulses every interval and switches off after reveal time', () => {
      const room = huntingRoom();
      room.tick(HUNT + 180_000);
      expect(emitted(room.drainEffects(), 'radar:pulse')).toHaveLength(1);
      expect(room.radarActiveUntilMs).toBe(HUNT + 192_000);
      expect(room.nextRadarAtMs).toBe(HUNT + 360_000);
      room.tick(HUNT + 192_000);
      expect(room.radarActiveUntilMs).toBeNull();
    });
    it('rotates human PINs every 120 s', () => {
      const room = startedRoom();
      room.tick(T0 + 120_000);
      expect(emitted(room.drainEffects(), 'player:capture_code').map((e) => e.to).sort()).toEqual([['p1'], ['p2']]);
    });
    it('time running out with humans alive ends the game TIME_UP for humans, with stats', () => {
      const room = huntingRoom();
      room.tick(HUNT + 1_800_000);
      expect(room.phase).toBe('ENDED');
      const [ended] = emitted(room.drainEffects(), 'game:ended');
      expect(ended.payload).toMatchObject({ winner: 'HUMAN', reason: 'TIME_UP' });
      const stats = (ended.payload as { stats: { playerId: string; survivalSec: number; initialRole: string }[] }).stats;
      expect(stats.find((s) => s.playerId === 'p1')).toMatchObject({ survivalSec: 1980, initialRole: 'HUMAN' });
      expect(stats.find((s) => s.playerId === 'p0')).toMatchObject({ survivalSec: 0, initialRole: 'GHOST' });
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL: `room.start is not a function`.
- [ ] **Step 3: Implement** — add to `Room`:
  ```ts
  start(id: string, now: number): AckResponse {
    if (!this.players.get(id)?.isHost) return fail('UNAUTHORIZED', 'host only');
    if (this.phase !== 'LOBBY') return fail('GAME_ALREADY_STARTED', 'lobby only');
    const contestants = this.all().filter((p) => p.role !== 'REFEREE');
    if (contestants.length < 2) return fail('NOT_ENOUGH_PLAYERS', 'need 2 non-referee players');
    if (!this.config.geofence) return fail('INVALID_GEOFENCE', 'draw the play area first');
    const n = this.config.initialGhostCount;
    if (n >= contestants.length) return fail('INVALID_CONFIG', 'initialGhostCount must be < player count');
    let ghostIds: string[];
    if (this.config.allowManualGhostPick) {
      const sel = this.config.selectedGhostIds ?? [];
      if (sel.length !== n || new Set(sel).size !== n || !sel.every((g) => contestants.some((c) => c.id === g))) {
        return fail('INVALID_CONFIG', 'selectedGhostIds must list initialGhostCount players');
      }
      ghostIds = sel;
    } else {
      const ids = contestants.map((c) => c.id);
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
      ghostIds = ids.slice(0, n);
    }
    for (const c of contestants) {
      c.role = c.initialRole = ghostIds.includes(c.id) ? 'GHOST' : 'HUMAN';
      this.resetForRound(c);
    }
    this.phase = 'HIDING';
    this.phaseEndsAtMs = now + this.config.hidingDurationSec * 1000;
    this.nextRadarAtMs = this.radarActiveUntilMs = null;
    this.lastTickMs = now;
    for (const c of contestants) if (c.role === 'HUMAN') { this.codes.issue(c.id, now); this.sendCode(c.id); }
    this.dirty = true;
    return OK;
  }

  private resetForRound(p: Player) {
    Object.assign(p, {
      status: 'ALIVE', isOutOfBounds: false, oobDeadlineMs: null, antiCheatFlag: 'NONE',
      captureCount: 0, survivalMs: 0, distanceMeters: 0, speed: new SpeedTracker(),
    });
  }

  captureCodeFor(id: string): CaptureCodePayload | null {
    const e = this.codes.get(id);
    return e ? { qrPayload: `CTAG:${this.code}:${id}:${e.pin}`, pin4: e.pin, expiresAtMs: e.expiresAtMs } : null;
  }
  ```
  Replace the stubs `sendCode`, `tickGame`, `checkWin`, add `endGame`, `alive`:
  ```ts
  private sendCode(id: string) {
    const c = this.captureCodeFor(id);
    if (c) this.emit([id], 'player:capture_code', c);
  }

  private alive(role: PlayerRole) { return this.all().filter((p) => p.role === role && p.status === 'ALIVE'); }

  private tickGame(now: number) {
    const dt = this.lastTickMs === null ? 0 : now - this.lastTickMs;
    for (const p of this.alive('HUMAN')) p.survivalMs += dt;
    for (const id of this.codes.rotateDue(now)) this.sendCode(id);
    if (this.checkWin(now)) return;
    if (this.phase === 'HIDING' && now >= this.phaseEndsAtMs!) {
      this.phase = 'HUNTING';
      this.phaseEndsAtMs = now + this.config.gameDurationSec * 1000;
      this.nextRadarAtMs = this.config.radarFirstPulseImmediate ? now : now + this.config.radarIntervalSec * 1000;
      this.dirty = true;
    }
    if (this.phase !== 'HUNTING') return;
    if (this.radarActiveUntilMs !== null && now >= this.radarActiveUntilMs) { this.radarActiveUntilMs = null; this.dirty = true; }
    if (this.nextRadarAtMs !== null && now >= this.nextRadarAtMs) {
      this.radarActiveUntilMs = now + this.config.radarRevealSec * 1000;
      this.nextRadarAtMs = now + this.config.radarIntervalSec * 1000;
      this.emit('ALL', 'radar:pulse', { activeUntilMs: this.radarActiveUntilMs });
      this.dirty = true;
    }
    if (now >= this.phaseEndsAtMs!) this.endGame('TIME_UP');
  }

  private checkWin(_now: number): boolean {
    if (!this.isActive()) return false;
    if (this.alive('HUMAN').length === 0) { this.endGame('ALL_HUMANS_CAUGHT'); return true; }
    if (this.alive('GHOST').length === 0) { this.endGame('NO_GHOSTS_LEFT'); return true; }
    return false;
  }

  private endGame(reason: GameEndReason) {
    const winner = this.alive('HUMAN').length > 0 ? 'HUMAN' : 'GHOST';
    this.phase = 'ENDED';
    this.pausedPhase = this.pausedAtMs = this.phaseEndsAtMs = this.nextRadarAtMs = this.radarActiveUntilMs = null;
    this.codes.clear();
    const stats = this.all().filter((p) => p.role !== 'REFEREE').map((p) => ({
      playerId: p.id, nickname: p.nickname, finalRole: p.role, initialRole: p.initialRole, finalStatus: p.status,
      captureCount: p.captureCount, survivalSec: Math.round(p.survivalMs / 1000), distanceMeters: Math.round(p.distanceMeters),
    }));
    this.emit('ALL', 'game:ended', { winner, reason, stats });
    this.dirty = true;
  }
  ```
  Note: `winner` for `ALL_HUMANS_CAUGHT` is GHOST (no humans alive), for every other reason it follows alive-human count — matches ARCHITECTURE §3.2.
- [ ] **Step 4: Run** `npx vitest run test/room.phases.test.ts test/room.lobby.test.ts` (with todos un-marked) → PASS.
- [ ] **Step 5: Commit** `feat(server): game start, phase timers, radar, PIN rotation`

---

### Task 10: Room — location, geofence, anti-cheat

**Files:** Modify `src/engine/Room.ts`, Test `test/room.location.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { emitted, HUNT, huntingRoom, makeRoom, move, startedRoom, T0 } from './helpers.js';

  describe('Room location + geofence (r=200, buffer=15)', () => {
    it('stores the latest location', () => {
      const room = startedRoom();
      move(room, 'p1', 50, T0 + 1000);
      expect(room.players.get('p1')?.location).toMatchObject({ accuracy: 10, updatedAtMs: T0 + 1000 });
    });
    it('drops updates arriving < 500 ms after the last accepted one', () => {
      const room = startedRoom();
      move(room, 'p1', 50, T0 + 1000);
      move(room, 'p1', 60, T0 + 1499);
      expect(room.players.get('p1')?.location?.updatedAtMs).toBe(T0 + 1000);
    });
    it('a human beyond radius+buffer goes out of bounds with a grace deadline', () => {
      const room = startedRoom();
      move(room, 'p1', 220, T0 + 1000);
      expect(room.players.get('p1')).toMatchObject({ isOutOfBounds: true, oobDeadlineMs: T0 + 16_000 });
      expect(emitted(room.drainEffects(), 'player:oob_warning')).toEqual([
        { type: 'emit', to: ['p1'], event: 'player:oob_warning', payload: { isOutOfBounds: true, deadlineMs: T0 + 16_000 } },
      ]);
    });
    it('inside the buffer band is not out of bounds', () => {
      const room = startedRoom();
      move(room, 'p1', 210, T0 + 1000);
      expect(room.players.get('p1')?.isOutOfBounds).toBe(false);
    });
    it('inaccurate fixes (> 50 m) never trigger OOB', () => {
      const room = startedRoom();
      move(room, 'p1', 500, T0 + 1000, 60);
      expect(room.players.get('p1')?.isOutOfBounds).toBe(false);
    });
    it('an accurate fix back inside clears OOB', () => {
      const room = startedRoom();
      move(room, 'p1', 220, T0 + 1000);
      move(room, 'p1', 100, T0 + 3000);
      expect(room.players.get('p1')).toMatchObject({ isOutOfBounds: false, oobDeadlineMs: null });
    });
    it('an inaccurate fix back inside does NOT clear OOB', () => {
      const room = startedRoom();
      move(room, 'p1', 220, T0 + 1000);
      move(room, 'p1', 100, T0 + 3000, 60);
      expect(room.players.get('p1')?.isOutOfBounds).toBe(true);
    });
    it('grace expiry converts the human to a ghost (CONVERT_TO_GHOST)', () => {
      const room = startedRoom({ players: 3 });
      move(room, 'p1', 220, T0 + 1000);
      room.drainEffects();
      room.tick(T0 + 16_000);
      expect(room.players.get('p1')).toMatchObject({ role: 'GHOST', status: 'ALIVE', isOutOfBounds: false });
      expect(emitted(room.drainEffects(), 'player:captured')[0].payload).toMatchObject({ victimId: 'p1', reason: 'OOB_TIMEOUT', captorId: null });
    });
    it('grace expiry eliminates the human (ELIMINATE)', () => {
      const room = startedRoom({ players: 3, config: { oobPenalty: 'ELIMINATE' } });
      move(room, 'p1', 220, T0 + 1000);
      room.tick(T0 + 16_000);
      expect(room.players.get('p1')).toMatchObject({ role: 'HUMAN', status: 'ELIMINATED' });
    });
    it('a ghost out of bounds is warned without deadline, referees alerted, never penalised', () => {
      const room = startedRoom({ referees: 1 });
      move(room, 'p0', 220, T0 + 1000);
      const fx = room.drainEffects();
      expect(room.players.get('p0')).toMatchObject({ isOutOfBounds: true, oobDeadlineMs: null });
      expect(emitted(fx, 'anticheat:alert')[0]).toMatchObject({ to: expect.arrayContaining(['r0']), payload: { flag: 'GHOST_OUT_OF_BOUNDS' } });
      room.tick(T0 + 60_000);
      expect(room.players.get('p0')).toMatchObject({ role: 'GHOST', status: 'ALIVE' });
    });
    it('no OOB checks in the lobby', () => {
      const room = makeRoom();
      move(room, 'p1', 500, T0 + 1000);
      expect(room.players.get('p1')?.isOutOfBounds).toBe(false);
    });
    it('isMock flags MOCK_LOCATION, alerts referee+host+suspect, then ignores further fixes', () => {
      const room = startedRoom({ referees: 1 });
      move(room, 'p1', 10, T0 + 1000, 10, true);
      const [alert] = emitted(room.drainEffects(), 'anticheat:alert');
      expect(alert.to).toEqual(expect.arrayContaining(['r0', 'p0', 'p1']));
      expect(alert.payload).toMatchObject({ suspectId: 'p1', flag: 'MOCK_LOCATION' });
      move(room, 'p1', 900, T0 + 5000);
      expect(room.players.get('p1')).toMatchObject({ antiCheatFlag: 'MOCK_LOCATION', isOutOfBounds: false });
    });
    it('two consecutive over-speed segments flag SPEED_EXCEEDED once', () => {
      const room = huntingRoom({ referees: 1 });
      move(room, 'p1', 0, HUNT + 1000);
      move(room, 'p1', 100, HUNT + 3000);
      move(room, 'p1', 200, HUNT + 5000);
      move(room, 'p1', 300, HUNT + 7000, 60); // inaccurate: ignored by speed
      const alerts = emitted(room.drainEffects(), 'anticheat:alert').filter((a) => (a.payload as { flag: string }).flag === 'SPEED_EXCEEDED');
      expect(alerts).toHaveLength(1);
      expect(room.players.get('p1')?.antiCheatFlag).toBe('SPEED_EXCEEDED');
    });
    it('accumulates distance from accurate fixes during the game', () => {
      const room = startedRoom();
      move(room, 'p1', 0, T0 + 1000);
      move(room, 'p1', 30, T0 + 20_000);
      move(room, 'p1', 60, T0 + 40_000, 80); // inaccurate: not counted
      expect(room.players.get('p1')?.distanceMeters).toBeCloseTo(30, 0);
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL: `room.updateLocation is not a function`.
- [ ] **Step 3: Implement** — add to `Room`; replace `knockOut` stub; add OOB expiry to `tickGame` (right after survival accrual):
  ```ts
  updateLocation(id: string, u: LocationUpdatePayload, now: number) {
    const p = this.players.get(id);
    if (!p || p.antiCheatFlag === 'MOCK_LOCATION' || now - p.lastLocationAtMs < MIN_LOCATION_GAP_MS) return;
    p.lastLocationAtMs = now;
    if (u.isMock) {
      p.antiCheatFlag = 'MOCK_LOCATION';
      this.alert(p, 'MOCK_LOCATION', 'device reported a mock location provider', true);
      this.dirty = true;
      return;
    }
    const point = { lat: u.lat, lng: u.lng };
    const sp = p.speed.feed(point, u.accuracy, now, this.config.maxSpeedKmh);
    if (this.isActive() && p.location && u.accuracy <= GOOD_ACCURACY_M && p.location.accuracy <= GOOD_ACCURACY_M) {
      p.distanceMeters += haversineMeters(p.location, point);
    }
    p.location = { ...point, accuracy: u.accuracy, speedKmh: sp.speedKmh ?? p.location?.speedKmh ?? 0, updatedAtMs: now };
    if (sp.exceeded && this.isActive() && p.antiCheatFlag === 'NONE') {
      p.antiCheatFlag = 'SPEED_EXCEEDED';
      this.alert(p, 'SPEED_EXCEEDED', `${Math.round(sp.speedKmh!)} km/h`);
      this.dirty = true;
    }
    if ((this.phase === 'HIDING' || this.phase === 'HUNTING') && p.role !== 'REFEREE' && p.status === 'ALIVE'
      && u.accuracy <= GOOD_ACCURACY_M && this.config.geofence) {
      this.evaluateFence(p, isOutsideFence(this.config.geofence, point), now);
    }
  }

  private evaluateFence(p: Player, outside: boolean, now: number) {
    if (outside === p.isOutOfBounds) return;
    p.isOutOfBounds = outside;
    p.oobDeadlineMs = outside && p.role === 'HUMAN' ? now + this.config.oobGraceSec * 1000 : null;
    this.emit([p.id], 'player:oob_warning', { isOutOfBounds: outside, deadlineMs: p.oobDeadlineMs });
    if (outside && p.role === 'GHOST') this.alert(p, 'GHOST_OUT_OF_BOUNDS', 'ghost left the play area');
    this.dirty = true;
  }

  private alert(p: Player, flag: AntiCheatAlertPayload['flag'], detail: string, includeSuspect = false) {
    const to = new Set(this.all().filter((x) => x.role === 'REFEREE' || x.isHost).map((x) => x.id));
    if (includeSuspect) to.add(p.id);
    const payload: AntiCheatAlertPayload = { suspectId: p.id, nickname: p.nickname, flag, detail };
    if (to.size) this.emit([...to], 'anticheat:alert', payload);
  }

  private clearOob(p: Player) { p.isOutOfBounds = false; p.oobDeadlineMs = null; }

  private knockOut(p: Player, status: 'CAPTURED' | 'ELIMINATED', reason: CaptureReason, captor: Player | null) {
    p.status = status;
    this.clearOob(p);
    this.codes.revoke(p.id);
    this.announceCapture(p, reason, captor);
  }

  private convertToGhost(p: Player, reason: CaptureReason, captor: Player | null) {
    p.role = 'GHOST';
    p.status = 'ALIVE';
    this.clearOob(p);
    this.codes.revoke(p.id);
    this.announceCapture(p, reason, captor);
  }

  private announceCapture(p: Player, reason: CaptureReason, captor: Player | null) {
    this.emit('ALL', 'player:captured', {
      victimId: p.id, victimName: p.nickname, captorId: captor?.id ?? null, captorName: captor?.nickname ?? null, reason,
    });
    this.dirty = true;
  }
  ```
  In `tickGame`, after survival accrual:
  ```ts
  for (const p of this.alive('HUMAN')) {
    if (p.oobDeadlineMs !== null && now >= p.oobDeadlineMs) {
      if (this.config.oobPenalty === 'CONVERT_TO_GHOST') this.convertToGhost(p, 'OOB_TIMEOUT', null);
      else this.knockOut(p, 'ELIMINATED', 'OOB_TIMEOUT', null);
    }
  }
  ```
- [ ] **Step 4: Run** → PASS (this file + earlier room files). **Step 5: Commit** `feat(server): location handling, geofence penalties, anti-cheat flags`

---

### Task 11: Room — capture attempts

**Files:** Modify `src/engine/Room.ts`, Test `test/room.capture.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { emitted, HUNT, huntingRoom, move, startedRoom, T0 } from './helpers.js';

  const T = HUNT + 1000;
  function ready(o: Parameters<typeof huntingRoom>[0] = {}) {
    const room = huntingRoom({ players: 3, ...o });
    move(room, 'p0', 0, T);   // ghost
    move(room, 'p1', 10, T);  // human, 10 m away
    move(room, 'p2', 100, T); // human, 100 m away
    room.drainEffects();
    return room;
  }
  const pin = (room: ReturnType<typeof ready>, id: string) => room.captureCodeFor(id)!.pin4;
  const qr = (room: ReturnType<typeof ready>, id: string) => room.captureCodeFor(id)!.qrPayload;

  describe('Room capture', () => {
    it('PIN within 60 m infects the human (INFECTION)', () => {
      const room = ready();
      expect(room.attemptCapture('p0', pin(room, 'p1'), T)).toEqual({ ok: true });
      expect(room.players.get('p1')).toMatchObject({ role: 'GHOST', status: 'ALIVE' });
      expect(room.players.get('p0')?.captureCount).toBe(1);
      expect(emitted(room.drainEffects(), 'player:captured')[0].payload).toEqual({
        victimId: 'p1', victimName: 'P1', captorId: 'p0', captorName: 'P0', reason: 'TAGGED',
      });
    });
    it('ELIMINATION mode marks the human CAPTURED', () => {
      const room = ready({ config: { captureMode: 'ELIMINATION' } });
      room.attemptCapture('p0', pin(room, 'p1'), T);
      expect(room.players.get('p1')).toMatchObject({ role: 'HUMAN', status: 'CAPTURED' });
    });
    it('a captured human’s PIN no longer works', () => {
      const room = ready();
      const p1 = pin(room, 'p1');
      room.attemptCapture('p0', p1, T);
      expect(room.attemptCapture('p1', p1, T)).toMatchObject({ ok: false, errorCode: 'INVALID_CAPTURE_CODE' });
    });
    it('full QR string works too', () => {
      const room = ready();
      expect(room.attemptCapture('p0', qr(room, 'p1'), T)).toEqual({ ok: true });
    });
    it('QR for another room is invalid', () => {
      const room = ready();
      expect(room.attemptCapture('p0', qr(room, 'p1').replace('ABCDEF', 'ZZZZZZ'), T)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
    });
    it('beyond 60 m is DISTANCE_TOO_FAR for both PIN and QR', () => {
      const room = ready();
      expect(room.attemptCapture('p0', pin(room, 'p2'), T)).toMatchObject({ ok: false, errorCode: 'DISTANCE_TOO_FAR' });
      expect(room.attemptCapture('p0', qr(room, 'p2'), T)).toMatchObject({ ok: false, errorCode: 'DISTANCE_TOO_FAR' });
    });
    it('stale location (> 30 s) forbids PIN but allows QR', () => {
      const room = ready();
      const later = T + 30_001;
      expect(room.attemptCapture('p0', pin(room, 'p1'), later)).toMatchObject({ ok: false, errorCode: 'QR_REQUIRED' });
      expect(room.attemptCapture('p0', qr(room, 'p1'), later)).toEqual({ ok: true });
    });
    it('inaccurate location (> 50 m) forbids PIN', () => {
      const room = ready();
      move(room, 'p1', 10, T + 1000, 80);
      expect(room.attemptCapture('p0', pin(room, 'p1'), T + 1000)).toMatchObject({ errorCode: 'QR_REQUIRED' });
    });
    it('humans cannot capture', () => {
      const room = ready();
      expect(room.attemptCapture('p1', pin(room, 'p2'), T)).toMatchObject({ errorCode: 'UNAUTHORIZED' });
    });
    it('capture is locked during HIDING', () => {
      const room = startedRoom();
      expect(room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, T0 + 1000)).toMatchObject({ errorCode: 'CAPTURE_LOCKED_IN_HIDING' });
    });
    it('a ghost out of bounds cannot capture', () => {
      const room = ready();
      move(room, 'p0', 220, T + 1000);
      expect(room.attemptCapture('p0', qr(room, 'p1'), T + 1000)).toMatchObject({ errorCode: 'OUT_OF_BOUNDS' });
    });
    it('a mock-flagged ghost cannot capture', () => {
      const room = ready();
      move(room, 'p0', 0, T + 1000, 10, true);
      expect(room.attemptCapture('p0', qr(room, 'p1'), T + 1000)).toMatchObject({ errorCode: 'MOCK_LOCATION_DETECTED' });
    });
    it('5 wrong codes lock the ghost: 6th attempt (even correct) is RATE_LIMITED', () => {
      const room = ready();
      const wrong = 'XXXX'; // non-numeric: cannot collide with a live or grace-period PIN
      for (let i = 0; i < 5; i++) expect(room.attemptCapture('p0', wrong, T)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
      expect(room.attemptCapture('p0', pin(room, 'p1'), T)).toMatchObject({ errorCode: 'RATE_LIMITED' });
    });
    it('garbage input is INVALID_CAPTURE_CODE', () => {
      const room = ready();
      for (const code of ['', '12345', 'abcd', 'CTAG:ABCDEF:p1']) {
        expect(room.attemptCapture('p0', code, T)).toMatchObject({ errorCode: 'INVALID_CAPTURE_CODE' });
      }
    });
    it('catching the last human ends the game for ghosts', () => {
      const room = huntingRoom({ players: 2 });
      move(room, 'p0', 0, T);
      move(room, 'p1', 5, T);
      room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, T);
      expect(room.phase).toBe('ENDED');
      expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'GHOST', reason: 'ALL_HUMANS_CAUGHT' });
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL: `room.attemptCapture is not a function`.
- [ ] **Step 3: Implement**
  ```ts
  attemptCapture(id: string, code: string, now: number): AckResponse {
    const g = this.players.get(id);
    if (!g || g.role !== 'GHOST' || g.status !== 'ALIVE') return fail('UNAUTHORIZED', 'ghosts only');
    if (this.phase === 'HIDING') return fail('CAPTURE_LOCKED_IN_HIDING', 'wait for HUNTING');
    if (this.phase === 'PAUSED') return fail('GAME_PAUSED', 'game is paused');
    if (this.phase !== 'HUNTING') return fail('UNAUTHORIZED', 'not hunting');
    if (g.antiCheatFlag === 'MOCK_LOCATION') return fail('MOCK_LOCATION_DETECTED', 'locked by anti-cheat');
    if (g.isOutOfBounds) return fail('OUT_OF_BOUNDS', 'return to the play area first');
    if (this.limiter.isLocked(g.id, now)) return fail('RATE_LIMITED', 'too many wrong codes');
    const parsed = this.parseCode(code, now);
    const victim = parsed && this.players.get(parsed.victimId);
    if (!parsed || !victim || victim.role !== 'HUMAN' || victim.status !== 'ALIVE') {
      this.limiter.recordFailure(g.id, now);
      return fail('INVALID_CAPTURE_CODE', 'code not recognised');
    }
    const dist = this.verifiedDistance(g, victim, now);
    if (dist === null && !parsed.viaQr) return fail('QR_REQUIRED', 'location unverified: scan the QR code');
    if (dist !== null && dist > CAPTURE_MAX_DISTANCE_M) return fail('DISTANCE_TOO_FAR', `${Math.round(dist)} m apart`);
    g.captureCount++;
    if (this.config.captureMode === 'INFECTION') this.convertToGhost(victim, 'TAGGED', g);
    else this.knockOut(victim, 'CAPTURED', 'TAGGED', g);
    this.checkWin(now);
    return OK;
  }

  private parseCode(raw: string, now: number): { victimId: string; viaQr: boolean } | null {
    const code = raw.trim();
    const m = /^CTAG:([A-Z0-9]{6}):(.+):(\d{4})$/.exec(code);
    if (m) {
      if (m[1] !== this.code) return null;
      const owner = this.codes.findByPin(m[3], now);
      return owner === m[2] ? { victimId: owner, viaQr: true } : null;
    }
    if (!/^\d{4}$/.test(code)) return null;
    const owner = this.codes.findByPin(code, now);
    return owner ? { victimId: owner, viaQr: false } : null;
  }

  private verifiedDistance(a: Player, b: Player, now: number): number | null {
    const ok = (l: PlayerLocation | null): l is PlayerLocation =>
      !!l && now - l.updatedAtMs <= LOCATION_FRESH_MS && l.accuracy <= GOOD_ACCURACY_M;
    return ok(a.location) && ok(b.location) ? haversineMeters(a.location, b.location) : null;
  }
  ```
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): capture validation with distance, QR/PIN rules and rate limit`

---

### Task 12: Room — referee actions, pause/resume, disconnects, restart

**Files:** Modify `src/engine/Room.ts`, Test `test/room.referee.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { emitted, HUNT, huntingRoom, move, startedRoom, T0 } from './helpers.js';

  const act = (room: ReturnType<typeof huntingRoom>, by: string, action: string, extra: object = {}, now = HUNT + 1000) =>
    room.refereeAction(by, { action, ...extra } as never, now);

  describe('Referee & host permissions', () => {
    it('a normal player cannot use any referee action', () => {
      expect(act(huntingRoom(), 'p1', 'BROADCAST', { message: 'hi' })).toMatchObject({ ok: false, errorCode: 'UNAUTHORIZED' });
    });
    it('host-as-player may BROADCAST/PAUSE but not FORCE_GHOST/FORCE_HUMAN', () => {
      const room = huntingRoom({ ghosts: ['p1'] }); // p0 is host and human
      expect(act(room, 'p0', 'BROADCAST', { message: 'hi' })).toEqual({ ok: true });
      expect(act(room, 'p0', 'FORCE_GHOST', { targetPlayerId: 'p2' })).toMatchObject({ errorCode: 'UNAUTHORIZED' });
      expect(act(room, 'p0', 'FORCE_HUMAN', { targetPlayerId: 'p1' })).toMatchObject({ errorCode: 'UNAUTHORIZED' });
      expect(act(room, 'p0', 'PAUSE')).toEqual({ ok: true });
    });
    it('BROADCAST reaches everyone; empty message is INVALID_ACTION', () => {
      const room = huntingRoom({ referees: 1 });
      act(room, 'r0', 'BROADCAST', { message: '  集合！ ' });
      expect(emitted(room.drainEffects(), 'referee:broadcast')[0]).toMatchObject({ to: 'ALL', payload: { senderName: 'R0', message: '集合！' } });
      expect(act(room, 'r0', 'BROADCAST', { message: '   ' })).toMatchObject({ errorCode: 'INVALID_ACTION' });
    });
    it('KICK removes the player and asks the transport to disconnect them', () => {
      const room = huntingRoom({ referees: 1, players: 3 });
      expect(act(room, 'r0', 'KICK', { targetPlayerId: 'p2' })).toEqual({ ok: true });
      expect(room.players.has('p2')).toBe(false);
      expect(room.drainEffects()).toContainEqual({ type: 'kick', playerId: 'p2' });
    });
    it('KICK of an unknown target is INVALID_ACTION', () => {
      expect(act(huntingRoom({ referees: 1 }), 'r0', 'KICK', { targetPlayerId: 'ghosty' })).toMatchObject({ errorCode: 'INVALID_ACTION' });
    });
    it('FORCE_GHOST converts with reason REFEREE; FORCE_HUMAN restores and issues a code', () => {
      const room = huntingRoom({ referees: 1, players: 3 });
      act(room, 'r0', 'FORCE_GHOST', { targetPlayerId: 'p1' });
      expect(room.players.get('p1')?.role).toBe('GHOST');
      expect(emitted(room.drainEffects(), 'player:captured')[0].payload).toMatchObject({ reason: 'REFEREE' });
      act(room, 'r0', 'FORCE_HUMAN', { targetPlayerId: 'p1' });
      expect(room.players.get('p1')).toMatchObject({ role: 'HUMAN', status: 'ALIVE' });
      expect(emitted(room.drainEffects(), 'player:capture_code')[0].to).toEqual(['p1']);
    });
    it('END_GAME ends with REFEREE_ENDED, humans win while any is alive', () => {
      const room = huntingRoom({ referees: 1 });
      act(room, 'r0', 'END_GAME');
      expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'HUMAN', reason: 'REFEREE_ENDED' });
    });
  });

  describe('Pause / resume', () => {
    it('PAUSE freezes the clock; RESUME shifts every deadline by the paused time', () => {
      const room = huntingRoom({ referees: 1 });
      move(room, 'p1', 220, HUNT + 500); // OOB deadline HUNT + 15_500
      act(room, 'r0', 'PAUSE', {}, HUNT + 1000);
      expect(room.phase).toBe('PAUSED');
      expect(emitted(room.drainEffects(), 'game:paused')[0]).toMatchObject({ to: 'ALL', payload: { paused: true, byName: 'R0' } });
      room.tick(HUNT + 10_000_000); // nothing happens while paused
      expect(room.phase).toBe('PAUSED');
      act(room, 'r0', 'RESUME', {}, HUNT + 61_000);
      expect(room.phase).toBe('HUNTING');
      expect(room.phaseEndsAtMs).toBe(HUNT + 1_800_000 + 60_000);
      expect(room.nextRadarAtMs).toBe(HUNT + 180_000 + 60_000);
      expect(room.players.get('p1')?.oobDeadlineMs).toBe(HUNT + 15_500 + 60_000);
      expect(emitted(room.drainEffects(), 'game:paused')[0].payload).toMatchObject({ paused: false });
    });
    it('capture during pause is GAME_PAUSED', () => {
      const room = huntingRoom({ referees: 1 });
      act(room, 'r0', 'PAUSE');
      expect(room.attemptCapture('p0', room.captureCodeFor('p1')!.pin4, HUNT + 2000)).toMatchObject({ errorCode: 'GAME_PAUSED' });
    });
    it('PAUSE outside HIDING/HUNTING and RESUME when not paused are INVALID_ACTION', () => {
      const room = huntingRoom({ referees: 1 });
      expect(act(room, 'r0', 'RESUME')).toMatchObject({ errorCode: 'INVALID_ACTION' });
      act(room, 'r0', 'END_GAME');
      expect(act(room, 'r0', 'PAUSE')).toMatchObject({ errorCode: 'INVALID_ACTION' });
    });
  });

  describe('Disconnects, leaving, win conditions', () => {
    it('a human disconnected for 180 s in-game is eliminated (DISCONNECTED)', () => {
      const room = huntingRoom({ players: 3 });
      room.setConnected('p1', false, HUNT);
      room.tick(HUNT + 179_999);
      expect(room.players.get('p1')?.status).toBe('ALIVE');
      room.tick(HUNT + 180_000);
      expect(room.players.get('p1')?.status).toBe('ELIMINATED');
      expect(emitted(room.drainEffects(), 'player:captured').at(-1)?.payload).toMatchObject({ victimId: 'p1', reason: 'DISCONNECTED' });
    });
    it('reconnecting within 180 s keeps the seat and re-sends the capture code', () => {
      const room = huntingRoom();
      room.setConnected('p1', false, HUNT);
      room.setConnected('p1', true, HUNT + 100_000);
      room.tick(HUNT + 200_000);
      expect(room.players.get('p1')?.status).toBe('ALIVE');
      expect(emitted(room.drainEffects(), 'player:capture_code').some((e) => (e.to as string[])[0] === 'p1')).toBe(true);
    });
    it('leaving mid-game eliminates with reason LEFT', () => {
      const room = huntingRoom({ players: 3 });
      room.leave('p2', HUNT);
      expect(room.players.get('p2')).toMatchObject({ status: 'ELIMINATED', isConnected: false });
      expect(emitted(room.drainEffects(), 'player:captured')[0].payload).toMatchObject({ reason: 'LEFT' });
    });
    it('the only ghost leaving ends the game NO_GHOSTS_LEFT for humans', () => {
      const room = huntingRoom({ players: 3 });
      room.leave('p0', HUNT);
      expect(emitted(room.drainEffects(), 'game:ended')[0].payload).toMatchObject({ winner: 'HUMAN', reason: 'NO_GHOSTS_LEFT' });
    });
    it('a ghost disconnected < 180 s still counts as alive', () => {
      const room = huntingRoom();
      room.setConnected('p0', false, HUNT);
      room.tick(HUNT + 100_000);
      expect(room.phase).toBe('HUNTING');
    });
  });

  describe('Restart', () => {
    it('host can restart only from ENDED; everyone becomes HUMAN/ALIVE in LOBBY', () => {
      const room = huntingRoom({ referees: 1 });
      expect(room.restart('p0', HUNT)).toMatchObject({ errorCode: 'INVALID_ACTION' });
      room.refereeAction('r0', { action: 'END_GAME' }, HUNT);
      expect(room.restart('p1', HUNT)).toMatchObject({ errorCode: 'UNAUTHORIZED' });
      expect(room.restart('p0', HUNT)).toEqual({ ok: true });
      expect(room.phase).toBe('LOBBY');
      expect([...room.players.values()].map((p) => [p.id, p.role, p.status])).toEqual([
        ['p0', 'HUMAN', 'ALIVE'], ['p1', 'HUMAN', 'ALIVE'], ['p2', 'HUMAN', 'ALIVE'], ['r0', 'REFEREE', 'ALIVE'],
      ]);
    });
    it('a started room can start again after restart', () => {
      const room = startedRoom();
      room.refereeAction('p0', { action: 'END_GAME' }, T0 + 1);
      room.restart('p0', T0 + 2);
      expect(room.start('p0', T0 + 3)).toEqual({ ok: true });
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL: `room.refereeAction is not a function`.
- [ ] **Step 3: Implement**
  ```ts
  private static HOST_PLAYER_ACTIONS = new Set(['KICK', 'BROADCAST', 'PAUSE', 'RESUME', 'END_GAME']);

  refereeAction(id: string, a: RefereeActionPayload, now: number): AckResponse {
    const actor = this.players.get(id);
    if (!actor || (actor.role !== 'REFEREE' && !(actor.isHost && Room.HOST_PLAYER_ACTIONS.has(a.action)))) {
      return fail('UNAUTHORIZED', 'referee only');
    }
    const target = a.targetPlayerId ? this.players.get(a.targetPlayerId) : undefined;
    const inGame = this.phase === 'HIDING' || this.phase === 'HUNTING';
    switch (a.action) {
      case 'BROADCAST': {
        const message = (a.message ?? '').trim().slice(0, 200);
        if (!message) return fail('INVALID_ACTION', 'empty message');
        this.emit('ALL', 'referee:broadcast', { senderName: actor.nickname, message, sentAtMs: now });
        return OK;
      }
      case 'PAUSE':
        if (!inGame) return fail('INVALID_ACTION', 'nothing to pause');
        this.pausedPhase = this.phase as 'HIDING' | 'HUNTING';
        this.phase = 'PAUSED';
        this.pausedAtMs = now;
        this.emit('ALL', 'game:paused', { paused: true, byName: actor.nickname, atMs: now });
        this.dirty = true;
        return OK;
      case 'RESUME':
        if (this.phase !== 'PAUSED') return fail('INVALID_ACTION', 'not paused');
        this.shiftDeadlines(now - this.pausedAtMs!);
        this.phase = this.pausedPhase!;
        this.pausedPhase = this.pausedAtMs = null;
        this.lastTickMs = now;
        for (const h of this.alive('HUMAN')) this.sendCode(h.id);
        this.emit('ALL', 'game:paused', { paused: false, byName: actor.nickname, atMs: now });
        this.dirty = true;
        return OK;
      case 'END_GAME':
        if (!this.isActive()) return fail('INVALID_ACTION', 'no game running');
        this.endGame('REFEREE_ENDED');
        return OK;
      case 'KICK':
        if (!target || target === actor) return fail('INVALID_ACTION', 'invalid target');
        this.players.delete(target.id);
        this.codes.revoke(target.id);
        this.effects.push({ type: 'kick', playerId: target.id });
        if (target.isHost) this.transferHost();
        this.checkWin(now);
        this.dirty = true;
        return OK;
      case 'FORCE_GHOST':
        if (!this.isActive() || !target || target.role !== 'HUMAN') return fail('INVALID_ACTION', 'target must be a human in game');
        this.convertToGhost(target, 'REFEREE', null);
        this.checkWin(now);
        return OK;
      case 'FORCE_HUMAN':
        if (!this.isActive() || !target || target.role === 'REFEREE' || (target.role === 'HUMAN' && target.status === 'ALIVE')) {
          return fail('INVALID_ACTION', 'target must be a ghost or knocked-out human in game');
        }
        target.role = 'HUMAN';
        target.status = 'ALIVE';
        this.clearOob(target);
        this.codes.issue(target.id, now);
        this.sendCode(target.id);
        this.checkWin(now);
        this.dirty = true;
        return OK;
      default:
        return fail('INVALID_ACTION', 'unknown action');
    }
  }

  private shiftDeadlines(d: number) {
    const s = (v: number | null) => (v === null ? null : v + d);
    this.phaseEndsAtMs = s(this.phaseEndsAtMs);
    this.nextRadarAtMs = s(this.nextRadarAtMs);
    this.radarActiveUntilMs = s(this.radarActiveUntilMs);
    for (const p of this.all()) { p.oobDeadlineMs = s(p.oobDeadlineMs); p.disconnectedAtMs = s(p.disconnectedAtMs); }
    this.codes.shift(d);
  }

  restart(id: string, _now: number): AckResponse {
    if (!this.players.get(id)?.isHost) return fail('UNAUTHORIZED', 'host only');
    if (this.phase !== 'ENDED') return fail('INVALID_ACTION', 'game has not ended');
    this.phase = 'LOBBY';
    for (const p of this.all()) if (p.role !== 'REFEREE') {
      p.role = p.initialRole = 'HUMAN';
      this.resetForRound(p);
    }
    this.dirty = true;
    return OK;
  }
  ```
  In `tickGame`, before the OOB loop, add disconnect expiry:
  ```ts
  for (const p of this.all()) {
    if (p.role !== 'REFEREE' && p.status === 'ALIVE' && !p.isConnected && p.disconnectedAtMs !== null
      && now - p.disconnectedAtMs >= RECONNECT_GRACE_MS) {
      this.knockOut(p, 'ELIMINATED', 'DISCONNECTED', null);
    }
  }
  ```
- [ ] **Step 4: Run** `npx vitest run test/room.*` → all PASS. **Step 5: Commit** `feat(server): referee actions, pause/resume, disconnect expiry, restart`

---

### Task 13: Visibility filter

**Files:** Create `src/engine/visibility.ts`, Test `test/visibility.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { buildRoomState } from '../src/engine/visibility.js';
  import { HUNT, huntingRoom, move } from './helpers.js';

  const T = HUNT + 1000;
  function scene() {
    const room = huntingRoom({ players: 4, referees: 1, config: { captureMode: 'ELIMINATION' } }); // p0 ghost+host; p1,p2,p3 humans
    for (const [id, m] of [['p0', 0], ['p1', 10], ['p2', 20], ['p3', 30], ['r0', 0]] as const) move(room, id, m, T);
    room.attemptCapture('p0', room.captureCodeFor('p3')!.pin4, T); // p3 CAPTURED
    move(room, 'p0', 220, T + 1000); // ghost out of bounds
    return room;
  }
  const view = (room: ReturnType<typeof scene>, viewer: string, now = T + 1000) =>
    Object.fromEntries(buildRoomState(room, viewer, now).players.map((p) => [p.playerId, p]));

  describe('buildRoomState visibility', () => {
    it('humans see living human teammates but never ghost positions or ghost OOB', () => {
      const v = view(scene(), 'p1');
      expect(v.p2.location).not.toBeNull();
      expect(v.p3.location).toBeNull(); // captured teammate
      expect(v.p0.location).toBeNull();
      expect(v.p0).toMatchObject({ role: 'GHOST', isOutOfBounds: false, oobDeadlineMs: null });
    });
    it('ghosts see no human positions outside radar', () => {
      expect(view(scene(), 'p0').p1.location).toBeNull();
    });
    it('ghosts see living human positions during radar', () => {
      const room = scene();
      room.tick(HUNT + 180_000);
      const v = view(room, 'p0', HUNT + 180_001);
      expect(v.p1.location).not.toBeNull();
      expect(v.p3.location).toBeNull();
    });
    it('referees see everyone including OOB and flags', () => {
      const v = view(scene(), 'r0');
      expect(Object.values(v).every((p) => p.location !== null)).toBe(true);
      expect(v.p0.isOutOfBounds).toBe(true);
    });
    it('anti-cheat flags are shown only to referees, host and the suspect', () => {
      const room = scene();
      move(room, 'p2', 20, T + 5000, 10, true);
      expect(view(room, 'p1', T + 5000).p2.antiCheatFlag).toBe('NONE');
      expect(view(room, 'p0', T + 5000).p2.antiCheatFlag).toBe('MOCK_LOCATION'); // host
      expect(view(room, 'p2', T + 5000).p2.antiCheatFlag).toBe('MOCK_LOCATION');
    });
    it('carries timing fields and selfPlayerId; PAUSED exposes remaining time instead of an end time', () => {
      const room = scene();
      expect(buildRoomState(room, 'p1', T)).toMatchObject({ roomCode: 'ABCDEF', phase: 'HUNTING', serverTimeMs: T, selfPlayerId: 'p1', phaseRemainingMs: null });
      room.refereeAction('r0', { action: 'PAUSE' }, T + 2000);
      expect(buildRoomState(room, 'p1', T + 3000)).toMatchObject({
        phase: 'PAUSED', pausedPhase: 'HUNTING', phaseEndsAtMs: null, phaseRemainingMs: HUNT + 1_800_000 - (T + 2000),
      });
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL: module not found.
- [ ] **Step 3: Implement**
  ```ts
  import type { PlayerPublicState, RoomStatePayload } from '../types/protocol.js';
  import type { Room } from './Room.js';

  export function buildRoomState(room: Room, viewerId: string, now: number): RoomStatePayload {
    const viewer = room.players.get(viewerId);
    const isRef = viewer?.role === 'REFEREE';
    const radarOn = room.phase === 'HUNTING' && room.radarActiveUntilMs !== null && now < room.radarActiveUntilMs;
    const players: PlayerPublicState[] = [...room.players.values()].map((p) => {
      const self = p.id === viewerId;
      const sameTeam = !!viewer && viewer.role === p.role;
      const seeLoc = self || isRef || (sameTeam && p.status === 'ALIVE')
        || (radarOn && viewer?.role === 'GHOST' && p.role === 'HUMAN' && p.status === 'ALIVE');
      const seeOob = self || isRef || sameTeam;
      return {
        playerId: p.id, nickname: p.nickname, platform: p.platform, role: p.role, status: p.status,
        isConnected: p.isConnected, isHost: p.isHost, captureCount: p.captureCount,
        isOutOfBounds: seeOob && p.isOutOfBounds,
        oobDeadlineMs: seeOob ? p.oobDeadlineMs : null,
        antiCheatFlag: self || isRef || viewer?.isHost ? p.antiCheatFlag : 'NONE',
        location: seeLoc ? p.location : null,
      };
    });
    const paused = room.phase === 'PAUSED';
    return {
      roomCode: room.code, phase: room.phase, pausedPhase: room.pausedPhase, config: room.config, serverTimeMs: now,
      phaseEndsAtMs: paused ? null : room.phaseEndsAtMs,
      phaseRemainingMs: paused && room.phaseEndsAtMs !== null ? room.phaseEndsAtMs - room.pausedAtMs! : null,
      nextRadarAtMs: room.nextRadarAtMs, radarActiveUntilMs: radarOn ? room.radarActiveUntilMs : null,
      selfPlayerId: viewerId, players,
    };
  }
  ```
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): per-viewer room state filtering`

---

### Task 14: RoomManager

**Files:** Create `src/engine/RoomManager.ts`, Test `test/roomManager.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { RoomManager, ROOM_IDLE_TTL_MS } from '../src/engine/RoomManager.js';
  import { fence, mulberry32, T0 } from './helpers.js';

  const auth = (id: string) => ({ deviceId: id, nickname: id, platform: 'web' as const });

  describe('RoomManager', () => {
    it('create returns a room code and makes the creator host', () => {
      const m = new RoomManager(mulberry32(1));
      const r = m.create(auth('a'), { config: { geofence: fence } }, T0);
      expect(r).toMatchObject({ ok: true, data: { roomCode: expect.stringMatching(/^[A-HJ-NP-Z2-9]{6}$/) } });
      expect(m.roomOf('a')?.players.get('a')?.isHost).toBe(true);
    });
    it('create with joinAsReferee makes the creator a referee', () => {
      const m = new RoomManager();
      m.create(auth('a'), { joinAsReferee: true }, T0);
      expect(m.roomOf('a')?.players.get('a')?.role).toBe('REFEREE');
    });
    it('create rejects invalid config', () => {
      expect(new RoomManager().create(auth('a'), { config: { hidingDurationSec: 1 } }, T0)).toMatchObject({ ok: false, errorCode: 'INVALID_CONFIG' });
    });
    it('join is case-insensitive and unknown codes are ROOM_NOT_FOUND', () => {
      const m = new RoomManager();
      const code = (m.create(auth('a'), {}, T0) as { data: { roomCode: string } }).data.roomCode;
      expect(m.join(auth('b'), { roomCode: code.toLowerCase() }, T0)).toEqual({ ok: true });
      expect(m.join(auth('c'), { roomCode: 'ZZZZZZ' }, T0)).toMatchObject({ ok: false, errorCode: 'ROOM_NOT_FOUND' });
    });
    it('joining a second room leaves the first', () => {
      const m = new RoomManager();
      const c1 = (m.create(auth('a'), {}, T0) as { data: { roomCode: string } }).data.roomCode;
      m.join(auth('b'), { roomCode: c1 }, T0);
      m.create(auth('b'), {}, T0);
      expect(m.rooms.get(c1)?.players.has('b')).toBe(false);
      expect(m.roomOf('b')?.code).not.toBe(c1);
    });
    it('destroys a room after 15 min with nobody online, not before', () => {
      const m = new RoomManager();
      const code = (m.create(auth('a'), {}, T0) as { data: { roomCode: string } }).data.roomCode;
      m.disconnect('a', T0);
      m.tick(T0 + 1);
      m.tick(T0 + ROOM_IDLE_TTL_MS);
      expect(m.rooms.has(code)).toBe(true);
      m.tick(T0 + 1 + ROOM_IDLE_TTL_MS);
      expect(m.rooms.has(code)).toBe(false);
      expect(m.roomOf('a')).toBeUndefined();
    });
    it('reconnect restores the seat and returns the room', () => {
      const m = new RoomManager();
      m.create(auth('a'), {}, T0);
      m.disconnect('a', T0);
      expect(m.reconnect('a', T0 + 10)?.players.get('a')?.isConnected).toBe(true);
    });
  });
  ```
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement**
  ```ts
  import type { AckResponse } from '../types/protocol.js';
  import { DEFAULT_CONFIG, mergeConfig } from './config.js';
  import { generateRoomCode } from './roomCode.js';
  import { Room, type JoinAuth } from './Room.js';

  export const ROOM_IDLE_TTL_MS = 15 * 60_000;

  export class RoomManager {
    readonly rooms = new Map<string, Room>();
    private deviceRoom = new Map<string, string>();
    private idleSince = new Map<string, number>();
    constructor(private rng: () => number = Math.random) {}

    roomOf(deviceId: string): Room | undefined {
      const code = this.deviceRoom.get(deviceId);
      const room = code ? this.rooms.get(code) : undefined;
      return room?.players.has(deviceId) ? room : undefined;
    }

    create(auth: JoinAuth, payload: { config?: unknown; joinAsReferee?: boolean }, now: number): AckResponse<{ roomCode: string }> {
      const merged = mergeConfig(DEFAULT_CONFIG, payload.config ?? {});
      if (!merged.ok) return merged;
      this.leave(auth.deviceId, now);
      const code = generateRoomCode(this.rng, (c) => this.rooms.has(c));
      const room = new Room(code, merged.config, this.rng);
      room.join(auth, payload.joinAsReferee === true, now);
      this.rooms.set(code, room);
      this.deviceRoom.set(auth.deviceId, code);
      return { ok: true, data: { roomCode: code } };
    }

    join(auth: JoinAuth, payload: { roomCode?: unknown; rolePreference?: unknown }, now: number): AckResponse {
      const room = this.rooms.get(String(payload.roomCode ?? '').toUpperCase());
      if (!room) return { ok: false, errorCode: 'ROOM_NOT_FOUND', message: 'no such room' };
      const current = this.roomOf(auth.deviceId);
      if (current && current !== room) this.leave(auth.deviceId, now);
      const r = room.join(auth, payload.rolePreference === 'REFEREE', now);
      if (r.ok) this.deviceRoom.set(auth.deviceId, room.code);
      return r;
    }

    leave(deviceId: string, now: number) {
      this.roomOf(deviceId)?.leave(deviceId, now);
      this.deviceRoom.delete(deviceId);
    }

    disconnect(deviceId: string, now: number) { this.roomOf(deviceId)?.setConnected(deviceId, false, now); }

    reconnect(deviceId: string, now: number): Room | undefined {
      const room = this.roomOf(deviceId);
      if (room) room.setConnected(deviceId, true, now);
      else this.deviceRoom.delete(deviceId);
      return room;
    }

    tick(now: number) {
      for (const [code, room] of this.rooms) {
        room.tick(now);
        if ([...room.players.values()].some((p) => p.isConnected)) { this.idleSince.delete(code); continue; }
        const since = this.idleSince.get(code);
        if (since === undefined) this.idleSince.set(code, now);
        else if (now - since >= ROOM_IDLE_TTL_MS) {
          this.rooms.delete(code);
          this.idleSince.delete(code);
          for (const [d, c] of this.deviceRoom) if (c === code) this.deviceRoom.delete(d);
        }
      }
    }
  }
  ```
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): room manager with idle cleanup`

---

### Task 15: Trust-boundary validation

**Files:** Create `src/security/validate.ts`, Test `test/validate.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { describe, expect, it } from 'vitest';
  import { parseAuth, parseLocation, parseRefereeAction } from '../src/security/validate.js';

  const good = { deviceId: '3f2b9c1e-aaaa-4bbb-8ccc-123456789abc', nickname: ' 小明 ', platform: 'ios_web', appVersion: '1.0.0' };

  describe('parseAuth', () => {
    it('accepts a valid handshake and trims the nickname', () => {
      expect(parseAuth(good)).toEqual({ ...good, nickname: '小明' });
    });
    it('counts emoji as one character each (16 max)', () => {
      expect(parseAuth({ ...good, nickname: '😀'.repeat(16) })).not.toBeNull();
      expect(parseAuth({ ...good, nickname: '😀'.repeat(17) })).toBeNull();
    });
    it.each([
      ['empty nickname', { ...good, nickname: '   ' }],
      ['bad platform', { ...good, platform: 'ios' }],
      ['short deviceId', { ...good, deviceId: 'abc' }],
      ['deviceId with spaces', { ...good, deviceId: 'abc def ghi jkl' }],
      ['missing appVersion', { ...good, appVersion: undefined }],
      ['not an object', 'hello'],
    ])('rejects %s', (_n, raw) => expect(parseAuth(raw)).toBeNull());
  });

  describe('parseLocation', () => {
    const loc = { lat: 25, lng: 121, accuracy: 8, isMock: false, timestampMs: 1 };
    it('accepts a valid update', () => expect(parseLocation(loc)).toEqual(loc));
    it.each([
      ['NaN lat', { ...loc, lat: Number.NaN }],
      ['lat 91', { ...loc, lat: 91 }],
      ['lng -181', { ...loc, lng: -181 }],
      ['negative accuracy', { ...loc, accuracy: -1 }],
      ['missing isMock', { ...loc, isMock: undefined }],
      ['null', null],
    ])('rejects %s', (_n, raw) => expect(parseLocation(raw)).toBeNull());
  });

  describe('parseRefereeAction', () => {
    it('accepts known actions', () => expect(parseRefereeAction({ action: 'KICK', targetPlayerId: 'x' })).toEqual({ action: 'KICK', targetPlayerId: 'x' }));
    it('rejects unknown actions', () => expect(parseRefereeAction({ action: 'NUKE' })).toBeNull());
  });
  ```
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement**
  ```ts
  import type { ClientAuth, LocationUpdatePayload, RefereeAction, RefereeActionPayload } from '../types/protocol.js';

  const PLATFORMS = ['android', 'ios_web', 'web'];
  const ACTIONS: RefereeAction[] = ['KICK', 'FORCE_GHOST', 'FORCE_HUMAN', 'BROADCAST', 'PAUSE', 'RESUME', 'END_GAME'];
  const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

  export function parseAuth(raw: unknown): ClientAuth | null {
    if (!obj(raw)) return null;
    const { deviceId, nickname, platform, appVersion } = raw;
    if (typeof deviceId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(deviceId)) return null;
    if (typeof nickname !== 'string') return null;
    const nick = nickname.trim();
    const len = [...nick].length;
    if (len < 1 || len > 16) return null;
    if (typeof platform !== 'string' || !PLATFORMS.includes(platform)) return null;
    if (typeof appVersion !== 'string' || appVersion.length > 32) return null;
    return { deviceId, nickname: nick, platform: platform as ClientAuth['platform'], appVersion };
  }

  export function parseLocation(raw: unknown): LocationUpdatePayload | null {
    if (!obj(raw)) return null;
    const { lat, lng, accuracy, isMock, timestampMs } = raw;
    const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    if (!num(lat) || !num(lng) || !num(accuracy) || !num(timestampMs) || typeof isMock !== 'boolean') return null;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || accuracy < 0) return null;
    return { lat, lng, accuracy, isMock, timestampMs };
  }

  export function parseRefereeAction(raw: unknown): RefereeActionPayload | null {
    if (!obj(raw) || !ACTIONS.includes(raw.action as RefereeAction)) return null;
    const out: RefereeActionPayload = { action: raw.action as RefereeAction };
    if (typeof raw.targetPlayerId === 'string') out.targetPlayerId = raw.targetPlayerId;
    if (typeof raw.message === 'string') out.message = raw.message;
    return out;
  }
  ```
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(server): validate handshake, location and referee payloads`

---

### Task 16: Socket.IO adapter + entry point (integration)

**Files:** Create `src/socket.ts`, `src/index.ts`, Test `test/server.test.ts`

- [ ] **Step 1: Write the failing test**
  ```ts
  import { afterEach, beforeEach, describe, expect, it } from 'vitest';
  import { io as connect, type Socket } from 'socket.io-client';
  import { startServer } from '../src/index.js';
  import { fence } from './helpers.js';

  let server: Awaited<ReturnType<typeof startServer>>;
  const clients: Socket[] = [];
  const client = (deviceId: string, nickname: string) => {
    const s = connect(`http://localhost:${server.port}`, {
      auth: { deviceId, nickname, platform: 'web', appVersion: '1.0.0' }, transports: ['websocket'], forceNew: true,
    });
    clients.push(s);
    return s;
  };
  const waitFor = <T>(s: Socket, event: string, pred: (p: T) => boolean = () => true) =>
    new Promise<T>((resolve) => { const h = (p: T) => { if (pred(p)) { s.off(event, h); resolve(p); } }; s.on(event, h); });
  const connected = (s: Socket) => new Promise<void>((r) => s.on('connect', () => r()));

  beforeEach(async () => { server = await startServer(0, []); });
  afterEach(async () => { clients.splice(0).forEach((c) => c.close()); await server.close(); });

  describe('server integration', () => {
    it('GET /health returns ok', async () => {
      const res = await fetch(`http://localhost:${server.port}/health`);
      expect(await res.json()).toEqual({ ok: true });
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
  ```
- [ ] **Step 2: Run** → FAIL: cannot resolve `../src/index.js`.
- [ ] **Step 3: Implement `src/socket.ts`**
  ```ts
  import type { Server, Socket } from 'socket.io';
  import type { AckResponse, ClientAuth } from './types/protocol.js';
  import type { Room } from './engine/Room.js';
  import type { RoomManager } from './engine/RoomManager.js';
  import { buildRoomState } from './engine/visibility.js';
  import { parseAuth, parseLocation, parseRefereeAction } from './security/validate.js';

  const TICK_MS = 500;
  const STATE_EVERY_TICKS = 4; // 2 s
  const NOT_IN_ROOM: AckResponse = { ok: false, errorCode: 'ROOM_NOT_FOUND', message: 'not in a room' };
  const BAD_PAYLOAD: AckResponse = { ok: false, errorCode: 'INVALID_ACTION', message: 'malformed payload' };

  export function attachSocketHandlers(io: Server, manager: RoomManager, clock: () => number): () => void {
    const sendState = (room: Room) => {
      const now = clock();
      for (const p of room.players.values()) if (p.isConnected) io.to(p.id).emit('room:state', buildRoomState(room, p.id, now));
    };
    const flush = (room: Room | undefined) => {
      if (!room) return;
      for (const e of room.drainEffects()) {
        if (e.type === 'kick') io.in(e.playerId).disconnectSockets(true);
        else {
          const to = e.to === 'ALL' ? [...room.players.keys()] : e.to;
          if (to.length) io.to(to).emit(e.event, e.payload);
        }
      }
      if (room.dirty) { room.dirty = false; sendState(room); }
    };

    io.use((socket, next) => {
      const auth = parseAuth(socket.handshake.auth);
      if (!auth) return next(new Error('INVALID_AUTH'));
      socket.data.auth = auth;
      next();
    });

    io.on('connection', (socket: Socket) => {
      const auth = socket.data.auth as ClientAuth;
      const id = auth.deviceId;
      socket.join(id);
      flush(manager.reconnect(id, clock()));

      const inRoom = (fn: (room: Room, payload: Record<string, unknown>, now: number) => AckResponse) =>
        (payload: Record<string, unknown>, now: number) => { const r = manager.roomOf(id); return r ? fn(r, payload, now) : NOT_IN_ROOM; };

      const on = (event: string, fn: (payload: Record<string, unknown>, now: number) => AckResponse<unknown>) =>
        socket.on(event, (payload: unknown, ack?: unknown) => {
          const now = clock();
          const before = manager.roomOf(id);
          let res: AckResponse<unknown>;
          try {
            res = fn(typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}, now);
          } catch (err) {
            console.error(event, err);
            res = { ok: false, message: 'internal error' };
          }
          const after = manager.roomOf(id);
          flush(before);
          if (after !== before) flush(after);
          if (typeof ack === 'function') ack(res);
        });

      on('room:create', (p, now) => manager.create(auth, p, now));
      on('room:join', (p, now) => manager.join(auth, p, now));
      on('room:leave', (_p, now) => { manager.leave(id, now); return { ok: true }; });
      on('room:update_config', inRoom((r, p) => r.updateConfig(id, p.config)));
      on('room:start', inRoom((r, _p, now) => r.start(id, now)));
      on('room:restart', inRoom((r, _p, now) => r.restart(id, now)));
      on('capture:attempt', inRoom((r, p, now) =>
        typeof p.code === 'string' && p.code.length <= 200 ? r.attemptCapture(id, p.code, now) : BAD_PAYLOAD));
      on('referee:action', inRoom((r, p, now) => { const a = parseRefereeAction(p); return a ? r.refereeAction(id, a, now) : BAD_PAYLOAD; }));

      socket.on('location:update', (payload: unknown) => {
        const loc = parseLocation(payload);
        const room = manager.roomOf(id);
        if (loc && room) { room.updateLocation(id, loc, clock()); flush(room); }
      });

      socket.on('disconnect', async () => {
        if ((await io.in(id).fetchSockets()).length > 0) return; // another tab/socket still online
        const room = manager.roomOf(id);
        manager.disconnect(id, clock());
        flush(room);
      });
    });

    let ticks = 0;
    const timer = setInterval(() => {
      manager.tick(clock());
      const full = ++ticks % STATE_EVERY_TICKS === 0;
      for (const room of manager.rooms.values()) {
        flush(room);
        if (full) sendState(room);
      }
    }, TICK_MS);
    return () => clearInterval(timer);
  }
  ```
- [ ] **Step 4: Implement `src/index.ts`**
  ```ts
  import { createServer } from 'node:http';
  import type { AddressInfo } from 'node:net';
  import { pathToFileURL } from 'node:url';
  import { Server } from 'socket.io';
  import { RoomManager } from './engine/RoomManager.js';
  import { attachSocketHandlers } from './socket.js';

  export async function startServer(port: number, corsOrigins: (string | RegExp)[]) {
    const http = createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
      } else res.writeHead(404).end();
    });
    const io = new Server(http, { pingInterval: 25_000, pingTimeout: 20_000, cors: { origin: corsOrigins } });
    const stop = attachSocketHandlers(io, new RoomManager(), Date.now);
    await new Promise<void>((r) => http.listen(port, r));
    return {
      port: (http.address() as AddressInfo).port,
      close: () => new Promise<void>((r) => { stop(); io.close(() => r()); }),
    };
  }

  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const origins = (process.env.CORS_ORIGINS ?? 'https://play.aidot.me').split(',').map((s) => s.trim());
    startServer(Number(process.env.PORT ?? 3000), [...origins, /^http:\/\/localhost(:\d+)?$/])
      .then((s) => console.log(`hide-and-seek server listening on :${s.port}`));
  }
  ```
- [ ] **Step 5: Run** `npx vitest run test/server.test.ts` → PASS; then `npm test` → all PASS; `npm run typecheck` → 0 errors.
- [ ] **Step 6: Manual smoke** `npm run build && PORT=3999 node dist/index.js` → logs `listening on :3999`; `curl localhost:3999/health` → `{"ok":true}`; Ctrl-C.
- [ ] **Step 7: Commit** `feat(server): Socket.IO adapter, tick loop and HTTP entry`

---

### Task 17: Deployment files + docs

**Files:** Create `server/Dockerfile`, `server/.dockerignore`, `docs/deploy-server.md`, `CLAUDE.md`

- [ ] **Step 1: `server/Dockerfile`**
  ```dockerfile
  FROM node:22-alpine AS build
  WORKDIR /app
  COPY package*.json ./
  RUN npm ci
  COPY tsconfig*.json ./
  COPY src ./src
  RUN npm run build && npm prune --omit=dev

  FROM node:22-alpine
  WORKDIR /app
  ENV NODE_ENV=production PORT=3000
  COPY --from=build /app/package.json ./
  COPY --from=build /app/node_modules ./node_modules
  COPY --from=build /app/dist ./dist
  USER node
  EXPOSE 3000
  HEALTHCHECK CMD wget -qO- http://localhost:3000/health || exit 1
  CMD ["node", "dist/index.js"]
  ```
  `server/.dockerignore`: `node_modules`, `dist`, `test`
- [ ] **Step 2: Verify** `docker build -t hide-and-seek-server server && docker run --rm -d -p 3998:3000 --name hs hide-and-seek-server && curl -s localhost:3998/health && docker stop hs` → `{"ok":true}`.
- [ ] **Step 3: `docs/deploy-server.md`** — VPS steps (`docker run -d --restart unless-stopped -p 127.0.0.1:3000:3000 -e CORS_ORIGINS=https://play.aidot.me hide-and-seek-server`), Cloudflare proxied DNS for `api.aidot.me`, and the Nginx block:
  ```nginx
  server {
    listen 443 ssl;
    server_name api.aidot.me;
    location / {
      proxy_pass http://127.0.0.1:3000;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_set_header Host $host;
      proxy_read_timeout 3600s;
    }
  }
  ```
  plus the note: in-memory state — restarting the container ends every running game (ARCHITECTURE §8.5).
- [ ] **Step 4: `CLAUDE.md`** (repo root) — Architecture Map per global rules: Modules list (file map above), Mermaid data flow:
  ```mermaid
  flowchart LR
    C[Client socket] -->|validate.ts| S[socket.ts]
    S -->|room:* / capture / referee| M[RoomManager]
    M --> R[Room]
    R -->|Effect queue| S
    T[500ms tick] --> M
    S -->|buildRoomState per viewer| C
  ```
  Boundaries: External — Cloudflare/Nginx, clients (Android, Web). Internal — `Room` methods take `now`, emit `Effect`s; only `socket.ts` touches Socket.IO; only `index.ts` reads the real clock. Last Updated: 2026-12-08 — initial server.
- [ ] **Step 5: Commit** `chore(server): Dockerfile, deploy guide, architecture map`

---

### Task 18: Final verification and PR

- [ ] `npm test` (fresh) → quote pass count; `npm run typecheck` → 0 errors; `npm run build` → exit 0.
- [ ] `git push -u origin feat/server-phase1`
- [ ] `gh pr create --title "feat(server): Phase 1 authoritative game server" --body ...` (summary of modules, test count, known limitations link to ARCHITECTURE §8; ends with the Claude Code attribution line).

---

## Self-review (writing-plans)

- **Spec coverage:** §3.1 roles/host rights → T12/T13; §3.2 phases/radar/end/restart → T9/T12; §3.3 statuses → T10–T12; §3.4 fence → T10; §3.5 disconnect/host/join rules → T8/T12/T14; §4.1 auth → T15; §4.2 types → T1; §4.3 events → T16; §4.4 server events → T9–T13/T16; §5.1 capture → T5/T6/T11; §5.2 anti-cheat → T7/T10; §2 ping/CORS/Nginx → T16/T17; §8 limitations → T17 docs. Android/Web are out of scope (Phase 1 `/server` only).
- **Placeholders:** none; every step has code or an exact command.
- **Type consistency:** `Effect`, `JoinAuth`, `Player` defined in T8 and reused; `captureCodeFor` (T9) used by T11/T13 tests; `buildRoomState(room, viewerId, now)` signature identical in T13/T16; error codes all exist in protocol after T1 (`INVALID_ACTION` added there).
