import type { Metadata } from "next";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { Button, Card } from "@/components/ui";
import { getI18n } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("banned.title"), description: t("banned.body") };
}

export default async function BannedPage() {
  const { t } = await getI18n();

  return (
    <main className="grid min-h-dvh place-items-center bg-ink px-4">
      <Card className="w-full max-w-sm p-8 text-center">
        <div className="mx-auto grid size-11 place-items-center rounded-full bg-bad/10 text-bad">
          <ShieldAlert size={20} />
        </div>
        <h1 className="mt-4 text-[15px] font-semibold tracking-tight">
          {t("banned.title")}
        </h1>
        <p className="mt-1.5 text-[12.5px] text-muted">{t("banned.body")}</p>
        <Link href="/shop" className="mt-5 inline-flex">
          <Button variant="primary">{t("banned.cta")}</Button>
        </Link>
      </Card>
    </main>
  );
}
