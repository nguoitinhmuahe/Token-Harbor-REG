const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const PREFIX = "sk-hub-";
const BODY_LEN = 40;

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

function encode(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export interface GeneratedKey {
  key: string;
  hash: string;
  display: string;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function maskKey(key: string): string {
  if (key.length <= 14) return key;
  return `${key.slice(0, 11)}…${key.slice(-4)}`;
}

export async function generateApiKey(): Promise<GeneratedKey> {
  const key = PREFIX + encode(randomBytes(BODY_LEN));
  return { key, hash: await sha256Hex(key), display: maskKey(key) };
}

export function newRedemptionCode(): string {
  const chunk = () => encode(randomBytes(4)).toUpperCase();
  return `TOPUP-${chunk()}-${chunk()}`;
}
