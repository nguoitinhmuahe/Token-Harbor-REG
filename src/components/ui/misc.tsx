import Link from "next/link";
import { cn } from "./cn";

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-block size-4 animate-spin rounded-full border-2 border-muted border-t-transparent",
        className,
      )}
    />
  );
}

export function Empty({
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
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border border-dashed border-line px-6 py-10 text-center",
        className,
      )}
    >
      <p className="text-[13px] font-medium">{title}</p>
      {hint && <p className="mt-1 max-w-sm text-[12px] text-muted">{hint}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Pager({
  page,
  pages,
  base,
  query,
}: {
  page: number;
  pages: number;
  base: string;
  query?: Record<string, string | undefined>;
}) {
  if (pages <= 1) return null;
  const href = (target: number) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v) params.set(k, v);
    params.set("page", String(target));
    return `${base}?${params.toString()}`;
  };
  return (
    <div className="mt-3 flex items-center justify-between text-[12px] text-muted">
      <span className="num">
        page {page} / {pages}
      </span>
      <div className="flex gap-2">
        {page > 1 ? (
          <Link
            href={href(page - 1)}
            className="rounded-md border border-line px-2.5 py-1 hover:border-line-2 hover:text-fg"
          >
            prev
          </Link>
        ) : (
          <span className="rounded-md border border-line px-2.5 py-1 opacity-40">
            prev
          </span>
        )}
        {page < pages ? (
          <Link
            href={href(page + 1)}
            className="rounded-md border border-line px-2.5 py-1 hover:border-line-2 hover:text-fg"
          >
            next
          </Link>
        ) : (
          <span className="rounded-md border border-line px-2.5 py-1 opacity-40">
            next
          </span>
        )}
      </div>
    </div>
  );
}
