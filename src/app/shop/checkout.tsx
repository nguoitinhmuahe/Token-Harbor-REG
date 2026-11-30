"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ArrowRight,
  CheckCircle2,
  Gift,
  Loader2,
  QrCode,
  ReceiptText,
  ShieldCheck,
} from "lucide-react";
import { createBrowserClient } from "@/lib/supabase/client";
import { formatVnd } from "@/lib/vnd";
import { packageById } from "@/lib/packages";
import {
  Badge,
  Button,
  Input,
  Label,
  Modal,
  Select,
  Tabs,
} from "@/components/ui";

type Tab = "manual" | "redeem";
type AuthState = "loading" | "out" | "in";
type Method = "bank" | "crypto";

interface OrderApiResponse {
  ok?: boolean;
  error?: string;
  order?: {
    id?: string;
    package_name?: string;
    credits?: number;
  };
}

interface RedeemApiResponse {
  ok?: boolean;
  error?: string;
  balance?: number;
  kind?: "wallet" | "credits";
}

interface SettingsRow {
  key: string;
  value: unknown;
}

export interface CheckoutProps {
  packageId: string;
  label?: string;
  className?: string;
  size?: "sm" | "md";
  variant?: "primary" | "secondary";
  returnTo?: string;
}

function formatCredits(credits: number): string {
  return credits.toLocaleString("en-US");
}

function formatUsd(credits: number): string {
  return `$${(credits / 1_000_000).toFixed(2)}`;
}

export function Checkout({
  packageId,
  label,
  className,
  size = "md",
  variant = "primary",
  returnTo = "/shop",
}: CheckoutProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("manual");
  const [auth, setAuth] = useState<AuthState>("loading");

  const [qrUrl, setQrUrl] = useState("");
  const [instructions, setInstructions] = useState("");
  const [settingsLoading, setSettingsLoading] = useState(false);

  const [method, setMethod] = useState<Method>("bank");
  const [txRef, setTxRef] = useState("");
  const [order, setOrder] = useState<OrderApiResponse["order"] | null>(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [code, setCode] = useState("");
  const [redeemError, setRedeemError] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const [redeemedKind, setRedeemedKind] = useState<"wallet" | "credits">("credits");
  const [newBalance, setNewBalance] = useState<number | null>(null);

  const supabaseRef = useRef<SupabaseClient | null>(null);
  const client = useCallback((): SupabaseClient => {
    if (!supabaseRef.current) supabaseRef.current = createBrowserClient();
    return supabaseRef.current;
  }, []);

  const pack = useMemo(() => packageById(packageId), [packageId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    setTab("manual");
    setMethod("bank");
    setTxRef("");
    setOrder(null);
    setError("");
    setCode("");
    setRedeemError("");
    setNewBalance(null);
    setQrUrl("");
    setInstructions("");
    setAuth("loading");

    const load = async () => {
      const { data } = await client().auth.getUser();
      if (cancelled) return;
      if (!data.user) {
        setAuth("out");
        return;
      }
      setAuth("in");
      setSettingsLoading(true);
      const { data: rows } = await client()
        .from("settings")
        .select("key, value")
        .in("key", ["payment_qr_url", "payment_instructions"])
        .returns<SettingsRow[]>();
      if (cancelled) return;
      const map = new Map((rows ?? []).map((row) => [row.key, row.value]));
      const qr = map.get("payment_qr_url");
      const text = map.get("payment_instructions");
      setQrUrl(typeof qr === "string" ? qr : "");
      setInstructions(typeof text === "string" ? text : "");
      setSettingsLoading(false);
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [open, client]);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  async function submitOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    const reference = txRef.trim();
    if (!reference) {
      setError("Enter the transaction reference from your transfer.");
      return;
    }

    setSubmitting(true);
    setError("");

    try {
      const res = await fetch("/api/user/orders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          package_id: packageId,
          payment_method: method,
          transaction_ref: reference,
        }),
      });
      const payload = (await res
        .json()
        .catch(() => null)) as OrderApiResponse | null;

      if (!res.ok || payload?.ok !== true) {
        setError(payload?.error ?? `Could not submit the order (${res.status}).`);
        return;
      }

      setOrder(payload.order ?? {});
      setTxRef("");
      router.refresh();
    } catch {
      setError("Network error — check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function submitRedeem(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (redeeming) return;

    const trimmed = code.trim();
    if (!trimmed) {
      setRedeemError("Enter a gift code.");
      return;
    }

    setRedeeming(true);
    setRedeemError("");

    try {
      const res = await fetch("/api/user/redeem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: trimmed }),
      });
      const payload = (await res
        .json()
        .catch(() => null)) as RedeemApiResponse | null;

      if (!res.ok || payload?.ok !== true) {
        setRedeemError(payload?.error ?? `Could not redeem the code (${res.status}).`);
        return;
      }

      setRedeemedKind(payload.kind === "wallet" ? "wallet" : "credits");
      setNewBalance(
        typeof payload.balance === "number" ? payload.balance : null,
      );
      setCode("");
      router.refresh();
    } catch {
      setRedeemError("Network error — check your connection and try again.");
    } finally {
      setRedeeming(false);
    }
  }

  const loginHref = `/login?next=${encodeURIComponent(returnTo)}`;

  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={className}
        onClick={() => setOpen(true)}
      >
        {label ?? (pack ? `Buy ${pack.name}` : "Buy credits")}
      </Button>

      <Modal
        open={open}
        onClose={close}
        title={pack ? `Buy ${pack.name}` : "Buy credits"}
        width="md"
      >
        {auth === "loading" && (
          <div className="flex items-center justify-center gap-2 py-10 text-[12.5px] text-muted">
            <Loader2 size={15} className="animate-spin" />
            Checking your session…
          </div>
        )}

        {auth === "out" && (
          <div className="py-2 text-center">
            <span className="mx-auto grid size-11 place-items-center rounded-full bg-mint/10 text-mint">
              <ShieldCheck size={20} />
            </span>
            <h3 className="mt-3 text-[14px] font-semibold">
              Sign in to continue
            </h3>
            <p className="mx-auto mt-1 max-w-xs text-[12.5px] text-muted">
              Orders and gift codes are tied to your account, so you need a
              session before paying.
            </p>
            <Link href={loginHref} className="mt-4 inline-flex">
              <Button type="button" variant="primary">
                Sign in
                <ArrowRight size={14} />
              </Button>
            </Link>
            <p className="mt-3 text-[11.5px] text-dim">
              No account yet?{" "}
              <Link href="/signup" className="text-mint hover:underline">
                Create one
              </Link>
            </p>
          </div>
        )}

        {auth === "in" && (
          <div>
            <div className="mb-4 flex items-center justify-between rounded-lg border border-line bg-panel-2 px-3 py-2.5">
              <div>
                <div className="text-[12.5px] font-medium">
                  {pack?.name ?? "Credit package"}
                </div>
                <div className="num text-[11.5px] text-muted">
                  {pack ? formatCredits(pack.credits) : "—"} credits
                </div>
              </div>
              <div className="num text-[15px] font-semibold">
                {pack?.price ?? "—"}
              </div>
            </div>

            <Tabs<Tab>
              value={tab}
              onChange={setTab}
              className="mb-4 w-full"
              items={[
                { value: "manual", label: "Manual payment" },
                { value: "redeem", label: "Redeem gift code" },
              ]}
            />

            {tab === "manual" && (
              <>
                {order ? (
                  <div className="rounded-lg border border-ok/30 bg-ok/[0.06] px-4 py-4 text-center">
                    <CheckCircle2
                      size={26}
                      className="mx-auto text-ok"
                    />
                    <h3 className="mt-2 text-[13.5px] font-semibold">
                      Order submitted
                    </h3>
                    <p className="mt-1 text-[12px] text-muted">
                      {order.package_name ?? pack?.name ?? "Package"} ·{" "}
                      {formatCredits(order.credits ?? pack?.credits ?? 0)}{" "}
                      credits will land once the operator approves it.
                    </p>
                    {order.id && (
                      <p className="mt-2 font-mono text-[11px] text-dim">
                        order {order.id}
                      </p>
                    )}
                    <Badge tone="warn" className="mt-2">
                      pending review
                    </Badge>
                    <div className="mt-4 flex items-center justify-center gap-2">
                      <Button type="button" variant="secondary" onClick={close}>
                        Close
                      </Button>
                      <Link href="/dashboard">
                        <Button type="button" variant="primary">
                          <ReceiptText size={14} />
                          My orders
                        </Button>
                      </Link>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={submitOrder} className="space-y-3.5">
                    {settingsLoading ? (
                      <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-line py-8 text-[12px] text-muted">
                        <Loader2 size={14} className="animate-spin" />
                        Loading payment details…
                      </div>
                    ) : (
                      <>
                        {qrUrl ? (
                          <div className="rounded-lg border border-line bg-white p-2">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={qrUrl}
                              alt="Payment QR code"
                              className="mx-auto max-h-56 w-auto rounded"
                            />
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 rounded-lg border border-dashed border-line px-3 py-2.5 text-[11.5px] text-muted">
                            <QrCode size={14} className="shrink-0 text-dim" />
                            No QR code uploaded — use the instructions below.
                          </div>
                        )}

                        {instructions && (
                          <p className="rounded-lg border border-line bg-panel-2 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
                            {instructions}
                          </p>
                        )}
                      </>
                    )}

                    <div>
                      <Label htmlFor={`method-${packageId}`}>
                        Payment method
                      </Label>
                      <Select
                        id={`method-${packageId}`}
                        value={method}
                        onChange={(e) =>
                          setMethod(e.target.value === "crypto" ? "crypto" : "bank")
                        }
                      >
                        <option value="bank">Bank transfer</option>
                        <option value="crypto">Crypto</option>
                      </Select>
                    </div>

                    <div>
                      <Label htmlFor={`ref-${packageId}`}>
                        Transaction reference
                      </Label>
                      <Input
                        id={`ref-${packageId}`}
                        value={txRef}
                        onChange={(e) => setTxRef(e.target.value)}
                        placeholder="e.g. bank trace id or tx hash"
                        maxLength={120}
                        autoComplete="off"
                        required
                      />
                      <p className="mt-1 text-[11px] text-dim">
                        Paste the reference from the transfer so it can be
                        matched. One reference per order.
                      </p>
                    </div>

                    {error && (
                      <p
                        role="alert"
                        className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad"
                      >
                        {error}
                      </p>
                    )}

                    <Button
                      type="submit"
                      variant="primary"
                      className="w-full"
                      loading={submitting}
                      disabled={settingsLoading}
                    >
                      Submit order
                    </Button>
                  </form>
                )}
              </>
            )}

            {tab === "redeem" && (
              <>
                {newBalance !== null ? (
                  <div className="rounded-lg border border-ok/30 bg-ok/[0.06] px-4 py-4 text-center">
                    <Gift size={26} className="mx-auto text-ok" />
                    <h3 className="mt-2 text-[13.5px] font-semibold">
                      Code redeemed
                    </h3>
                    <p className="mt-1 text-[12px] text-muted">
                      New balance:{" "}
                      <span className="num font-medium text-fg">
                        {redeemedKind === "wallet" ? formatVnd(newBalance) : `${formatCredits(newBalance)} credits`}
                      </span>{" "}
                      {redeemedKind === "credits" ? `(${formatUsd(newBalance)})` : "in your wallet"}
                    </p>
                    <div className="mt-4 flex items-center justify-center gap-2">
                      <Button type="button" variant="secondary" onClick={close}>
                        Close
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        onClick={() => setNewBalance(null)}
                      >
                        Redeem another
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={submitRedeem} className="space-y-3.5">
                    <div>
                      <Label htmlFor={`code-${packageId}`}>Gift code</Label>
                      <Input
                        id={`code-${packageId}`}
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        placeholder="GIFT-XXXX-XXXX"
                        className="font-mono uppercase"
                        maxLength={64}
                        autoComplete="off"
                        autoCapitalize="characters"
                        required
                      />
                      <p className="mt-1 text-[11px] text-dim">
                        Codes are case-insensitive. Wallet codes add VND; credit codes add usage credits
                        immediately — no approval step.
                      </p>
                    </div>

                    {redeemError && (
                      <p
                        role="alert"
                        className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad"
                      >
                        {redeemError}
                      </p>
                    )}

                    <Button
                      type="submit"
                      variant="primary"
                      className="w-full"
                      loading={redeeming}
                    >
                      Redeem code
                    </Button>
                  </form>
                )}
              </>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}

export default Checkout;
