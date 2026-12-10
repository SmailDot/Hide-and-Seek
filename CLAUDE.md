# Hide-and-Seek

Spec source of truth: `ARCHITECTURE.md`. Deploy guide: `docs/deploy-server.md`.

Run the server: `cd server && npm ci && npm test && npm run dev`

## Architecture Map

### Modules
- `server/src/index.ts` — entry: HTTP + Socket.IO bootstrap, `/health`, env (`PORT`, `CORS_ORIGINS`), real clock, 500 ms tick
- `server/src/socket.ts` — Socket.IO adapter: validates input, calls RoomManager, applies Effects, broadcasts per-viewer state
- `server/src/types/protocol.ts` — wire contract: events, payloads, enums, ack/error codes
- `server/src/engine/RoomManager.ts` — room registry: create/join, room-code lookup, MAX_ROOMS cap, creation rate limit, idle TTL, tick fan-out
- `server/src/engine/Room.ts` — one game's state machine; methods take `now` and return/emit Effects
- `server/src/engine/RoundClock.ts` — hiding/hunting/radar timing, pause/resume shifting
- `server/src/engine/time.ts` — ms constants and null-safe time shifting
- `server/src/engine/captureCode.ts` — parse QR/PIN capture codes
- `server/src/engine/visibility.ts` — `buildRoomState`: the only place that filters state per viewer
- `server/src/engine/config.ts` — default room config, validation/merge, player cap
- `server/src/engine/geo.ts` — haversine, geofence polygon checks
- `server/src/engine/roomCode.ts` — unambiguous room-code generation
- `server/src/security/validate.ts` — runtime validation of client payloads
- `server/src/security/antiCheat.ts` — speed/accuracy tracking (SpeedTracker)
- `server/src/security/captureCodes.ts` — rotating capture PINs with grace window
- `server/src/security/rateLimit.ts` — FailureLimiter (lockout after repeated failures)

### Data Flow
```mermaid
flowchart LR
  C[Client] -->|event| S[socket.ts]
  S -->|parse payload| V[validate.ts]
  S -->|room:* / capture / referee| M[RoomManager]
  M --> R[Room]
  R --- K[RoundClock]
  R -->|Effect queue| S
  T[500ms tick in index.ts] --> M
  S -->|buildRoomState per viewer| C
```

### Boundaries
- External: Cloudflare + Nginx (TLS, WebSocket proxy); Android and Web clients.
- Internal: `Room` methods take `now` and emit `Effect`s; only `socket.ts` touches Socket.IO; only `index.ts` reads the real clock; visibility filtering only in `visibility.ts`.

### Last Updated
2026-12-08 — initial Phase 1 server; final-review polish (socket.ts calls validate.ts, dead teammates lose team vision, graceful SIGTERM/SIGINT shutdown)
