export type CaptureCode =
  | { kind: 'QR'; victimId: string; pin: string }
  | { kind: 'PIN'; pin: string };

const BARE_PIN = /^\d{4}$/;
const QR_VICTIM_AND_PIN = /^(.+):(\d{4})$/;

const qrPrefixFor = (roomCode: string) => `CTAG:${roomCode}:`;

export function parseCaptureCode(raw: string, roomCode: string): CaptureCode | null {
  const code = raw.trim();
  if (BARE_PIN.test(code)) return { kind: 'PIN', pin: code };
  return parseQrPayload(code, roomCode);
}

function parseQrPayload(code: string, roomCode: string): CaptureCode | null {
  const prefix = qrPrefixFor(roomCode);
  if (!code.startsWith(prefix)) return null;
  const match = QR_VICTIM_AND_PIN.exec(code.slice(prefix.length));
  return match ? { kind: 'QR', victimId: match[1], pin: match[2] } : null;
}
