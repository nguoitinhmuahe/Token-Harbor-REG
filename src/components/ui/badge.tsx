import { cn } from "./cn";

type Tone = "neutral" | "ok" | "warn" | "bad" | "mint" | "violet";

const tones: Record<Tone, string> = {
  neutral: "bg-panel-2 text-muted border-line",
  ok: "bg-ok/10 text-ok border-ok/25",
  warn: "bg-warn/10 text-warn border-warn/25",
  bad: "bg-bad/10 text-bad border-bad/25",
  mint: "bg-mint/10 text-mint border-mint/25",
  violet: "bg-violet/10 text-violet border-violet/25",
};

export function Badge({
  tone = "neutral",
  className,
  children,
}: {
  tone?: Tone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
