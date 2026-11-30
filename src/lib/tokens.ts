const DATA_URL = /data:[^;,]+;base64,[A-Za-z0-9+/=]+/g;

// Rough approximation of a single image's provider-side token cost.
const IMAGE_TOKENS = 850;

/**
 * Approximates prompt/completion tokens for payloads where the upstream omits
 * usage. Base64 data URIs are unwrapped so a screenshot counts like an image
 * instead of like its encoded string length.
 */
export function estimateTokens(value: unknown): number {
  if (value === null || value === undefined) return 0;
  let raw: string;
  if (typeof value === "string") {
    raw = value;
  } else {
    try {
      raw = JSON.stringify(value) ?? "";
    } catch {
      return 0;
    }
  }
  if (raw.length === 0) return 0;
  let images = 0;
  const stripped = raw.replace(DATA_URL, () => {
    images += 1;
    return "";
  });
  return Math.ceil(stripped.length / 4) + images * IMAGE_TOKENS;
}

export function estimateMessageTokens(messages: unknown[]): number {
  return messages.reduce<number>((sum, message) => sum + estimateTokens(message), 0);
}
