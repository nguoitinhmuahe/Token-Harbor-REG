import type { Metadata } from "next";
import Link from "next/link";
import { KeyRound, TriangleAlert } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { publicModels } from "@/lib/models";
import { getI18n } from "@/lib/i18n/server";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { Button, Card, Empty } from "@/components/ui";
import { Playground, type PlaygroundKey } from "./playground";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("shell.playground"), description: t("play.session.hint") };
}

export default async function PlaygroundPage() {
  const { userId, profile } = await requireUser();
  const { t } = await getI18n();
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
        {t("play.intro.before")}{" "}
        <code className="font-mono text-dim">/v1/chat/completions</code>{" "}
        {t("play.intro.after")}
      </p>

      {profile.balance_credits <= 0 && (
        <Card className="flex flex-col gap-3 border-warn/30 bg-warn/[0.06] sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warn" />
            <div>
              <p className="text-[13px] font-medium text-warn">
                {t("play.emptyBalance.title")}
              </p>
              <p className="mt-0.5 text-[12px] text-muted">
                {t("play.emptyBalance.body")}
              </p>
            </div>
          </div>
          <Link href="/shop" className="inline-flex shrink-0">
            <Button variant="primary" size="sm">
              {t("play.buyCredits")}
            </Button>
          </Link>
        </Card>
      )}

      {keyResult.error ? (
        <Card><p role="alert">{t("play.loadError")}</p></Card>
      ) : keys.length === 0 ? (
        <Card>
          <Empty
            title={t("play.emptyKey.title")}
            hint={t("play.emptyKey.hint")}
            action={
              <Link href="/dashboard/keys" className="inline-flex">
                <Button variant="primary" size="sm">
                  <KeyRound size={14} />
                  {t("play.createKey")}
                </Button>
              </Link>
            }
          />
        </Card>
      ) : models.length === 0 ? (
        <Card>
          <Empty
            title={t("play.emptyModels.title")}
            hint={t("play.emptyModels.hint")}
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
