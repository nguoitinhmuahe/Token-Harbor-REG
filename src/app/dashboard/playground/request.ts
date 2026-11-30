// Match secrets issued by generateApiKey, never the masked display label.
export function fullApiKey(value: string): string {
  const key = value.trim();
  if (!/^sk-hub-[a-zA-Z0-9]{40}$/.test(key)) {
    throw new Error("Paste the full API key shown at creation (sk-hub- followed by 40 letters or digits), not its masked label. If you no longer have it, create a new key in Manage keys.");
  }
  return key;
}

interface StreamChunk {
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  choices?: Array<{ delta?: { content?: unknown } | null }>;
  error?: { message?: string } | string;
}

export async function readCompletion(
  response: Response,
  onChunk: (chunk: StreamChunk) => void,
): Promise<void> {
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error?.message ?? `Request failed (${response.status}). Check your key, balance and model availability.`);
  }
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
    throw new Error("The gateway did not return a chat stream. Please try again.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  const consume = (line: string) => {
    if (!line.startsWith("data:")) return;
    const raw = line.slice(5).trim();
    if (!raw) return;
    if (raw === "[DONE]") {
      finished = true;
      return;
    }
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(raw);
      if (!chunk || typeof chunk !== "object") throw new Error();
    } catch {
      throw new Error("The gateway returned an invalid chat stream. Please try again.");
    }
    if (chunk.error) {
      throw new Error(typeof chunk.error === "string" ? chunk.error : chunk.error.message ?? "The gateway stream failed. Please try again.");
    }
    onChunk(chunk);
  };

  try {
    while (!finished) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1 && !finished) {
        consume(buffer.slice(0, newline).replace(/\r$/, ""));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
      if (done) {
        if (!finished && buffer) consume(buffer.replace(/\r$/, ""));
        if (!finished) throw new Error("The stream ended before completion. Any partial reply is shown; try again.");
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
