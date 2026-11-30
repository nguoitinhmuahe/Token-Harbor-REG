import type { Metadata } from "next";
import Link from "next/link";
import { KeyRound, TriangleAlert } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { publicModels } from "@/lib/models";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { Button, Card, Empty } from "@/components/ui";
import { Playground, type PlaygroundKey } from "./playground";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Playground",
  description:
    "Send streamed chat completions through the gateway with one of your own keys.",
};

export default async function PlaygroundPage() {
  const { userId, profile } = await requireUser();
  const supabase = await createSupabaseServer();

  const [keyResult, models] = await Promise.all([
    supabase
      .from("api_keys")
      .select("id, name, key_display")
      .eq("user_id", userId)
      .eq("is_active", true)
      .order("created_at", { ascending: false })
      .returns<PlaygroundKey[]>(),
    publicModels(),
  ]);

  const keys = keyResult.data ?? [];

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-muted">
        Messages stream from{" "}
        <code className="font-mono text-dim">/v1/chat/completions</code> using
        your own key. Usage is metered against your balance exactly like a real
        client.
      </p>

      {profile.balance_credits <= 0 && (
        <Card className="flex flex-col gap-3 border-warn/30 bg-warn/[0.06] sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warn" />
            <div>
              <p className="text-[13px] font-medium text-warn">
                Your balance is empty
              </p>
              <p className="mt-0.5 text-[12px] text-muted">
                The gateway rejects requests until credits are added. The
                playground will return a 402.
              </p>
            </div>
          </div>
          <Link href="/shop" className="inline-flex shrink-0">
            <Button variant="primary" size="sm">
              Buy credits
            </Button>
          </Link>
        </Card>
      )}

      {keyResult.error ? (
        <Card><p role="alert">Could not load API keys. Please refresh and try again.</p></Card>
      ) : keys.length === 0 ? (
        <Card>
          <Empty
            title="No active API key"
            hint="The playground authenticates with a real key, so create one before sending a message."
            action={
              <Link href="/dashboard/keys" className="inline-flex">
                <Button variant="primary" size="sm">
                  <KeyRound size={14} />
                  Create an API key
                </Button>
              </Link>
            }
          />
        </Card>
      ) : models.length === 0 ? (
        <Card>
          <Empty
            title="No models available"
            hint="The operator has not enabled any models yet. Try again once a model is published."
          />
        </Card>
      ) : (
        <Playground
          models={models}
          keys={keys}
          balance={profile.balance_credits}
        />
      )}
    </div>
  );
}
