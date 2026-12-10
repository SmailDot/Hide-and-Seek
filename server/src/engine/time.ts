export const MS_PER_SECOND = 1000;

export const shiftedBy = (timeMs: number | null, deltaMs: number): number | null =>
  timeMs === null ? null : timeMs + deltaMs;
