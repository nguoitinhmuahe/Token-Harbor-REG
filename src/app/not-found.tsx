import type { Metadata } from "next";
import Link from "next/link";
import { Activity, ArrowLeft, FileQuestion } from "lucide-react";
import { Card } from "@/components/ui";
import { getI18n } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("notfound.title"), description: t("notfound.body") };
}

export default async function NotFound() {
  const { t } = await getI18n();

  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden bg-ink px-4 py-12">
      <div className="grid-bg absolute inset-0" aria-hidden="true" />
      <div className="glow absolute inset-x-0 top-0 h-64" aria-hidden="true" />

      <Card className="relative w-full max-w-md border-line-2 bg-panel/90 p-8 text-center backdrop-blur">
        <Link
          href="/"
          className="text-[13px] font-semibold tracking-tight text-fg transition-colors hover:text-mint"
        >
          VxezeRouter
        </Link>

        <div className="mx-auto mt-6 grid size-12 place-items-center rounded-full bg-mint/10 text-mint">
          <FileQuestion size={22} />
        </div>

        <p className="mt-5 font-mono text-[11px] uppercase tracking-[0.32em] text-dim">
          404
        </p>
        <h1 className="mt-2 text-xl font-semibold tracking-tight">
          {t("notfound.title")}
        </h1>
        <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
          {t("notfound.body")}
        </p>

        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
          <Link
            href="/"
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mint/60 bg-mint px-4 text-[12.5px] font-medium text-mint-ink transition-colors hover:bg-mint/90"
          >
            <ArrowLeft size={14} />
            {t("notfound.home")}
          </Link>
          <Link
            href="/status"
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel-2 px-4 text-[12.5px] text-fg transition-colors hover:border-line-2"
          >
            <Activity size={14} />
            {t("notfound.status")}
          </Link>
        </div>

        <p className="mt-6 text-[11.5px] leading-relaxed text-dim">
          {t("notfound.api")}{" "}
          <code className="font-mono text-muted">/v1</code>{" "}
          {t("notfound.api.manage")}{" "}
          <Link href="/dashboard" className="text-muted hover:text-fg">
            {t("nav.dashboard")}
          </Link>
          .
        </p>
      </Card>
    </main>
  );
}
