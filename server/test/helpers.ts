import { DEFAULT_CONFIG, mergeConfig } from '../src/engine/config.js';
import { Room, type Effect } from '../src/engine/Room.js';
import type { GeofenceConfig, RoomConfig, ServerEventName } from '../src/types/protocol.js';

export const T0 = 1_000_000;
export const HUNT = T0 + 180_000;
export const fence: GeofenceConfig = { type: 'CIRCLE', center: { lat: 25, lng: 121 }, radiusMeters: 200, bufferMeters: 15 };
const DEGREES_PER_METER = 1 / 111_195;
export const at = (northMeters: number) => ({ lat: 25 + northMeters * DEGREES_PER_METER, lng: 121 });
const TAIPEI = { lat: 25.03, lng: 121.56 };
export const nearTaipei = (eastMeters: number, northMeters: number) => ({
  lat: TAIPEI.lat + northMeters * DEGREES_PER_METER,
  lng: TAIPEI.lng + (eastMeters * DEGREES_PER_METER) / Math.cos((TAIPEI.lat * Math.PI) / 180),
});
export const rectangleNearTaipei = (eastMeters: number, northMeters: number) => [
  nearTaipei(0, 0), nearTaipei(eastMeters, 0), nearTaipei(eastMeters, northMeters), nearTaipei(0, northMeters),
];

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
