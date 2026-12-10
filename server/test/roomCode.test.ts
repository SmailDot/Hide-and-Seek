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
