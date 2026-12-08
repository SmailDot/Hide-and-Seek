import type { LatLng } from '../types/protocol.js';
import { haversineMeters } from '../engine/geo.js';
import { MS_PER_SECOND } from '../engine/time.js';

const MAX_ACCURACY_METERS = 30;
const MIN_FIX_INTERVAL_SECONDS = 1.5;
const STRIKES_TO_EXCEED = 2;
const KMH_PER_METERS_PER_SECOND = 3.6;

interface Fix {
  point: LatLng;
  timeMs: number;
}

interface SpeedReading {
  speedKmh: number | null;
  exceeded: boolean;
}

const IGNORED_FIX: Readonly<SpeedReading> = Object.freeze({ speedKmh: null, exceeded: false });

export class SpeedTracker {
  private lastAccepted: Fix | null = null;
  private strikes = 0;

  feed(point: LatLng, accuracy: number, timeMs: number, maxKmh: number): Readonly<SpeedReading> {
    if (accuracy > MAX_ACCURACY_METERS) return IGNORED_FIX;
    if (!this.lastAccepted) {
      this.lastAccepted = { point, timeMs };
      return IGNORED_FIX;
    }
    const elapsedSeconds = (timeMs - this.lastAccepted.timeMs) / MS_PER_SECOND;
    if (elapsedSeconds < MIN_FIX_INTERVAL_SECONDS) return IGNORED_FIX;

    const speedKmh = (haversineMeters(this.lastAccepted.point, point) / elapsedSeconds) * KMH_PER_METERS_PER_SECOND;
    this.lastAccepted = { point, timeMs };
    this.strikes = speedKmh > maxKmh ? this.strikes + 1 : 0;
    return { speedKmh, exceeded: this.strikes >= STRIKES_TO_EXCEED };
  }
}
