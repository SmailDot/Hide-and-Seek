const UNAMBIGUOUS_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;

const randomCharacter = (rng: () => number) =>
  UNAMBIGUOUS_ALPHABET[Math.floor(rng() * UNAMBIGUOUS_ALPHABET.length)];

export function generateRoomCode(rng: () => number, exists: (code: string) => boolean): string {
  for (;;) {
    const code = Array.from({ length: ROOM_CODE_LENGTH }, () => randomCharacter(rng)).join('');
    if (!exists(code)) return code;
  }
}
