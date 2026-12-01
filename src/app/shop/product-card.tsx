"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, ShoppingCart, Wallet } from "lucide-react";
import type { Product } from "@/lib/types";
import { formatVnd } from "@/lib/vnd";
import { useToast } from "@/components/toast";
import { useI18n } from "@/components/i18n-provider";
import { Badge, Spinner, cn } from "@/components/ui";

interface PurchaseResponse {
  ok?: boolean;
  error?: string;
  credits_added?: number;
}

export interface ProductCardProps {
  product: Product;
  signedIn: boolean;
  walletVnd: number;
  canAfford: boolean;
}

const LOGIN_HREF = "/login?next=%2Fshop";

/** Mint/violet tints keyed off the product name so a grid reads as varied. */
const THUMBS = [
  { bg: "bg-linear-to-br from-mint/25 to-violet/20", text: "text-mint" },
  { bg: "bg-linear-to-br from-violet/25 to-mint/15", text: "text-violet" },
  { bg: "bg-linear-to-br from-ok/20 to-mint/20", text: "text-ok" },
  { bg: "bg-linear-to-br from-violet/25 to-bad/15", text: "text-violet" },
];

const CTA_BASE =
  "mt-auto inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg text-[13px] font-medium transition-colors";
const CTA_PRIMARY = cn(
  CTA_BASE,
  "border border-mint/60 bg-mint text-mint-ink hover:bg-mint/90",
);
const CTA_SECONDARY = cn(
  CTA_BASE,
  "border border-line bg-panel-2 text-fg hover:border-line-2",
);

function formatCredits(value: number, locale: string): string {
  return value.toLocaleString(locale);
}

function discountPercent(list: number | null, price: number): number | null {
  if (list === null || list <= price) return null;
  return Math.round(((list - price) / list) * 100);
}

export function ProductCard({
  product,
  signedIn,
  walletVnd,
  canAfford,
}: ProductCardProps) {
  const router = useRouter();
  const toast = useToast();
  const { t, locale } = useI18n();
  const numLocale = locale === "vi" ? "vi-VN" : locale;
  const [buying, setBuying] = useState(false);

  const discount = discountPercent(product.list_price_vnd, product.price_vnd);
  const initial = product.name.trim().charAt(0).toUpperCase() || "?";
  const thumb = THUMBS[(product.name.charCodeAt(0) || 0) % THUMBS.length];
  const features = product.features.slice(0, 4);
  const shortfall = Math.max(0, product.price_vnd - walletVnd);

  async function buy() {
    if (buying) return;
    setBuying(true);
    try {
      const res = await fetch("/api/user/purchase", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ product_id: product.id }),
      });
      const payload = (await res.json().catch(() => null)) as
        | PurchaseResponse
        | null;

      if (!res.ok || payload?.ok !== true) {
        toast(
          payload?.error ?? t("product.failed", { status: res.status }),
          true,
        );
        return;
      }

      const added = payload.credits_added ?? product.credits;
      toast(
        t("product.bought", {
          name: product.name,
          credits: formatCredits(added, numLocale),
        }),
      );
      router.refresh();
    } catch {
      toast(t("product.network"), true);
    } finally {
      setBuying(false);
    }
  }

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border bg-panel transition-colors",
        product.badge
          ? "border-mint/30 hover:border-mint/50"
          : "border-line hover:border-line-2",
      )}
    >
      <div
        className={cn(
          "relative flex h-28 items-center justify-center",
          thumb.bg,
        )}
      >
        <span className={cn("text-4xl font-semibold", thumb.text)}>
          {initial}
        </span>
        {product.badge && (
          <span className="absolute left-3 top-3">
            <Badge tone="mint">{product.badge}</Badge>
          </span>
        )}
        {discount !== null && (
          <span className="absolute right-3 top-3 rounded-md border border-ok/25 bg-ok/10 px-1.5 py-0.5 text-[11px] font-medium text-ok">
            -{discount}%
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col p-4">
        <div className="text-[11px] uppercase tracking-wide text-dim">
          {product.category}
        </div>
        <h3 className="mt-0.5 text-[15px] font-semibold">{product.name}</h3>

        {product.blurb && (
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
            {product.blurb}
          </p>
        )}

        <div className="mt-3 flex flex-wrap items-baseline gap-2">
          <span className="num text-2xl font-semibold">
            {formatVnd(product.price_vnd)}
          </span>
          {product.list_price_vnd !== null &&
            product.list_price_vnd > product.price_vnd && (
              <span className="num text-[12.5px] text-dim line-through">
                {formatVnd(product.list_price_vnd)}
              </span>
            )}
        </div>
        <div className="num mt-1 text-[12px] text-mint">
          {t("product.credits", { credits: formatCredits(product.credits, numLocale) })}
        </div>

        {features.length > 0 && (
          <ul className="mt-3 space-y-1.5 text-[12px] text-muted">
            {features.map((feature) => (
              <li key={feature} className="flex items-start gap-2">
                <Check size={14} className="mt-0.5 shrink-0 text-mint" aria-hidden />
                {feature}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 flex flex-1 flex-col justify-end">
          {!signedIn ? (
            <Link href={LOGIN_HREF} className={CTA_PRIMARY}>
              {t("product.signin")}
              <ArrowRight size={14} />
            </Link>
          ) : !canAfford ? (
            <>
              <Link href="/dashboard/wallet" className={CTA_SECONDARY}>
                <Wallet size={14} />
                {t("product.topup")}
              </Link>
              <p className="mt-1.5 text-center text-[11px] text-dim">
                {t("product.short", { amount: formatVnd(shortfall) })}
              </p>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void buy()}
              disabled={buying}
              className={cn(CTA_PRIMARY, "disabled:opacity-50")}
            >
              {buying ? (
                <Spinner className="size-3.5" />
              ) : (
                <ShoppingCart size={14} />
              )}
              {t("product.buy")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default ProductCard;
