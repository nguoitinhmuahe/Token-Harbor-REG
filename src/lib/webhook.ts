import { env } from "@/lib/env";
import { hostAllowed } from "@/lib/egress";
import { getSettings } from "@/lib/settings";

type Kind = "discord" | "telegram" | "generic";

function kindOf(url: string): Kind {
  if (/discord(app)?\.com\/api\/webhooks\//.test(url)) return "discord";
  if (/api\.telegram\.org\/bot[^/]+\/sendMessage/.test(url)) return "telegram";
  return "generic";
}

function payloadFor(kind: Kind, text: string, url: string): string {
  if (kind === "discord") return JSON.stringify({ content: text });
  if (kind === "telegram") {
    const chatId = new URL(url).searchParams.get("chat_id");
    return JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML" });
  }
  return JSON.stringify({ text });
}

export async function notifyAdmin(
  text: string,
  override?: string,
): Promise<void> {
  let target = override?.trim() || env.adminWebhookUrl.trim();
  if (!target) {
    const settings = await getSettings();
    target = settings.admin_webhook_url.trim();
  }
  if (!target) return;

  const kind = kindOf(target);
  try {
    const parsed = new URL(target);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !hostAllowed(parsed.hostname)
    ) {
      return;
    }
    await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payloadFor(kind, text, target),
      cache: "no-store",
    });
  } catch {
    // a webhook failure never blocks the order
  }
}
