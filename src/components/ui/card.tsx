import { cn } from "./cn";

export function Card({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "frost-card rounded-xl border border-line bg-panel p-4 md:p-5",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  hint,
  action,
  className,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-4 flex items-start justify-between gap-3", className)}>
      <div>
        <h2 className="text-[13px] font-semibold tracking-tight">{title}</h2>
        {hint && <p className="mt-0.5 text-[12px] text-muted">{hint}</p>}
      </div>
      {action}
    </div>
  );
}

export function Stat({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "default" | "ok" | "warn" | "bad";
}) {
  const tones = {
    default: "text-fg",
    ok: "text-ok",
    warn: "text-warn",
    bad: "text-bad",
  } as const;
  return (
    <Card className="p-4">
      <div className="text-[11px] uppercase tracking-wide text-dim">{label}</div>
      <div className={cn("num mt-1 text-2xl font-semibold", tones[tone])}>
        {value}
      </div>
      {hint && <div className="mt-0.5 text-[11px] text-dim">{hint}</div>}
    </Card>
  );
}
