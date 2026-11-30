import type { Metadata } from "next";
import Link from "next/link";
import { Activity, ArrowLeft, FileQuestion } from "lucide-react";
import { Card } from "@/components/ui";

export const metadata: Metadata = {
  title: "Page not found",
  description:
    "The page you requested does not exist on VxezeRouter. Jump back to the landing page or check platform status.",
};

export default function NotFound() {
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
          This route fell off the map
        </h1>
        <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
          The page or model you followed does not exist, was renamed, or never
          shipped. Your keys and balance are untouched.
        </p>

        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
          <Link
            href="/"
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mint/60 bg-mint px-4 text-[12.5px] font-medium text-mint-ink transition-colors hover:bg-mint/90"
          >
            <ArrowLeft size={14} />
            Back home
          </Link>
          <Link
            href="/status"
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel-2 px-4 text-[12.5px] text-fg transition-colors hover:border-line-2"
          >
            <Activity size={14} />
            Platform status
          </Link>
        </div>

        <p className="mt-6 text-[11.5px] leading-relaxed text-dim">
          Looking for the API? Point clients at{" "}
          <code className="font-mono text-muted">/v1</code> — manage keys from
          the{" "}
          <Link href="/dashboard" className="text-muted hover:text-fg">
            dashboard
          </Link>
          .
        </p>
      </Card>
    </main>
  );
}
