"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  ArrowRight,
  Braces,
  Coins,
  Eye,
  EyeOff,
  MailCheck,
  Route,
  type LucideIcon,
} from "lucide-react";
import { createBrowserClient } from "@/lib/supabase/client";
import { safeNext } from "@/lib/next-path";
import { useI18n, type T } from "@/components/i18n-provider";
import { Button, Input, Label } from "@/components/ui";

const MIN_PASSWORD = 8;
const CREDITS_PER_USD = 1_000_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Mode = "login" | "signup";

interface Fields {
  email: string;
  password: string;
  confirm: string;
}

type FieldErrors = Partial<Record<keyof Fields, string>>;

export interface AuthFormProps {
  mode: Mode;
  /** Post-auth destination from ?next, already sanitised by the page. */
  next?: string;
  /** Callback errors arrive as ?error on the login route. */
  initialError?: string;
}

function friendlyError(t: T, message: string): string {
  const m = message.toLowerCase();
  if (m === "missing_code") {
    return t("auth.err.missingCode");
  }
  if (m.includes("invalid login credentials")) {
    return t("auth.err.badCredentials");
  }
  if (m.includes("email not confirmed")) {
    return t("auth.err.unconfirmed");
  }
  if (m.includes("already registered") || m.includes("already been registered")) {
    return t("auth.err.exists");
  }
  if (m.includes("password should be")) {
    return t("auth.err.passwordLength", { min: MIN_PASSWORD });
  }
  if (m.includes("invalid email") || m.includes("unable to validate email")) {
    return t("auth.err.badEmail");
  }
  if (m.includes("rate limit") || m.includes("too many")) {
    return t("auth.err.rateLimit");
  }
  return t("auth.err.generic");
}

function validate(t: T, fields: Fields, mode: Mode): FieldErrors {
  const errors: FieldErrors = {};
  const email = fields.email.trim();

  if (!email) errors.email = t("auth.err.emailRequired");
  else if (!EMAIL_RE.test(email)) errors.email = t("auth.err.emailInvalid");

  if (!fields.password) {
    errors.password =
      mode === "login" ? t("auth.err.passwordRequired") : t("auth.err.choosePassword");
  } else if (mode === "signup" && fields.password.length < MIN_PASSWORD) {
    errors.password = t("auth.err.passwordLength", { min: MIN_PASSWORD });
  }

  if (mode === "signup" && fields.confirm !== fields.password) {
    errors.confirm = t("auth.err.mismatch");
  }

  return errors;
}

function formatUsd(credits: number): string {
  return (credits / CREDITS_PER_USD).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: credits < CREDITS_PER_USD ? 4 : 2,
  });
}

interface AsideCopy {
  eyebrow: string;
  headline: string;
  sub: string;
}

function asideCopy(t: T, mode: Mode): AsideCopy {
  return mode === "login"
    ? {
        eyebrow: t("auth.aside.login.eyebrow"),
        headline: t("auth.aside.login.headline"),
        sub: t("auth.aside.login.sub"),
      }
    : {
        eyebrow: t("auth.aside.signup.eyebrow"),
        headline: t("auth.aside.signup.headline"),
        sub: t("auth.aside.signup.sub"),
      };
}

function features(t: T): ReadonlyArray<{ icon: LucideIcon; title: string; body: string }> {
  return [
    {
      icon: Coins,
      title: t("auth.feature.credits.title"),
      body: t("auth.feature.credits.body"),
    },
    {
      icon: Braces,
      title: t("auth.feature.formats.title"),
      body: t("auth.feature.formats.body"),
    },
    {
      icon: Route,
      title: t("auth.feature.failover.title"),
      body: t("auth.feature.failover.body"),
    },
  ];
}

export function AuthAside({
  mode,
  bonusCredits = 0,
}: {
  mode: Mode;
  bonusCredits?: number;
}) {
  const { t, locale } = useI18n();
  const numLocale = locale === "vi" ? "vi-VN" : locale;
  const copy = asideCopy(t, mode);
  const bonus =
    mode === "signup" && Number.isFinite(bonusCredits) && bonusCredits > 0
      ? Math.floor(bonusCredits)
      : null;

  return (
    <aside className="relative order-2 flex flex-col justify-between overflow-hidden border-line bg-panel p-6 md:p-10 lg:order-1 lg:border-r">
      <div className="pointer-events-none absolute inset-0 grid-bg" aria-hidden />
      <div className="pointer-events-none absolute inset-0 glow" aria-hidden />

      <div className="relative">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-[13px] font-semibold text-fg"
        >
          <Image className="brand-logo" src="/brand/logo.jpg" alt="" width={36} height={36} />
          VxezeRouter
        </Link>

        <p className="mt-10 text-[11px] font-medium uppercase tracking-[0.14em] text-mint">
          {copy.eyebrow}
        </p>
        <h2 className="mt-2 max-w-md text-balance text-2xl font-semibold leading-tight tracking-tight md:text-3xl">
          {copy.headline}
        </h2>
        <p className="mt-3 max-w-md text-[13px] leading-relaxed text-muted">
          {copy.sub}
        </p>

        <ul className="mt-8 max-w-md space-y-4">
          {features(t).map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-3">
              <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md border border-line bg-panel-2 text-mint">
                <Icon size={14} />
              </span>
              <div>
                <p className="text-[12.5px] font-medium text-fg">{title}</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{body}</p>
              </div>
            </li>
          ))}
        </ul>

        {bonus !== null && (
          <div className="mt-8 flex max-w-md items-start gap-3 rounded-lg border border-mint/25 bg-mint/10 p-3">
            <Coins size={16} className="mt-0.5 shrink-0 text-mint" />
            <div>
              <p className="num text-[12.5px] font-medium text-mint">
                {t("auth.bonus.title", {
                  credits: bonus.toLocaleString(numLocale),
                })}
              </p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
                {t("auth.bonus.body", { usd: formatUsd(bonus) })}
              </p>
            </div>
          </div>
        )}
      </div>

      <div className="relative mt-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line/70 pt-4 font-mono text-[11px] text-dim">
        <span>/v1/chat/completions</span>
        <span>/v1/messages</span>
        <span>sk-hub-…</span>
      </div>
    </aside>
  );
}

export function AuthForm({ mode, next, initialError }: AuthFormProps) {
  const router = useRouter();
  const supabase = useMemo(() => createBrowserClient(), []);
  const { t } = useI18n();

  const [fields, setFields] = useState<Fields>({
    email: "",
    password: "",
    confirm: "",
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(
    initialError ? friendlyError(t, initialError) : null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);

  const isSignup = mode === "signup";
  const destination = safeNext(next);
  const switchedHref = isSignup
    ? destination === "/dashboard"
      ? "/login"
      : `/login?next=${encodeURIComponent(destination)}`
    : destination === "/dashboard"
      ? "/signup"
      : `/signup?next=${encodeURIComponent(destination)}`;

  function update(name: keyof Fields, value: string) {
    setFields((current) => ({ ...current, [name]: value }));
    setErrors((current) =>
      current[name] ? { ...current, [name]: undefined } : current,
    );
    if (formError) setFormError(null);
    if (resent) setResent(false);
  }

  function resetEmail() {
    setPendingEmail(null);
    setFields({ email: "", password: "", confirm: "" });
    setErrors({});
    setFormError(null);
    setResent(false);
    setResendError(null);
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    const found = validate(t, fields, mode);
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    const email = fields.email.trim();
    setSubmitting(true);
    setFormError(null);

    if (mode === "login") {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password: fields.password,
      });
      if (error) {
        setFormError(friendlyError(t, error.message));
        setSubmitting(false);
        return;
      }
      router.replace(destination);
      router.refresh();
      return;
    }

    const redirectTo = `${window.location.origin}/auth/callback${
      destination === "/dashboard" ? "" : `?next=${encodeURIComponent(destination)}`
    }`;

    const { data, error } = await supabase.auth.signUp({
      email,
      password: fields.password,
      options: { emailRedirectTo: redirectTo },
    });

    if (error) {
      setFormError(friendlyError(t, error.message));
      setSubmitting(false);
      return;
    }

    // With email confirmations on, Supabase reports an existing address as a
    // user with no identities instead of returning an error.
    if (!data.session && data.user?.identities?.length === 0) {
      setFormError(t("auth.err.exists"));
      setSubmitting(false);
      return;
    }

    if (data.session) {
      router.replace(destination);
      router.refresh();
      return;
    }

    setPendingEmail(email);
    setSubmitting(false);
  }

  async function resend() {
    if (!pendingEmail || resending) return;
    setResending(true);
    setResendError(null);
    setResent(false);

    const redirectTo = `${window.location.origin}/auth/callback${
      destination === "/dashboard" ? "" : `?next=${encodeURIComponent(destination)}`
    }`;
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: pendingEmail,
      options: { emailRedirectTo: redirectTo },
    });

    if (error) setResendError(friendlyError(t, error.message));
    else setResent(true);
    setResending(false);
  }

  if (pendingEmail) {
    return (
      <div className="rounded-xl border border-line bg-panel p-5">
        <span className="grid size-10 place-items-center rounded-lg border border-mint/25 bg-mint/10 text-mint">
          <MailCheck size={18} />
        </span>
        <h1 className="mt-4 text-lg font-semibold tracking-tight">
          {t("auth.pending.title")}
        </h1>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
          {t("auth.pending.body", { email: pendingEmail })}
        </p>

        {resendError && (
          <p role="alert" className="mt-3 text-[12px] text-bad">
            {resendError}
          </p>
        )}
        {resent && (
          <p className="mt-3 text-[12px] text-ok">{t("auth.resent")}</p>
        )}

        <div className="mt-5 flex flex-col gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={resend}
            loading={resending}
          >
            {t("auth.resend")}
          </Button>
          <Button type="button" variant="ghost" onClick={resetEmail}>
            {t("auth.useDifferent")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <Link
        href="/"
        className="mb-6 inline-flex items-center gap-2 text-[13px] font-semibold lg:hidden"
      >
        <Image className="brand-logo" src="/brand/logo.jpg" alt="" width={30} height={30} />
        VxezeRouter
      </Link>

      <h1 className="text-lg font-semibold tracking-tight">
        {isSignup ? t("auth.signup.title") : t("auth.login.title")}
      </h1>
      <p className="mt-1 text-[12.5px] text-muted">
        {isSignup ? t("auth.signup.sub") : t("auth.login.sub")}
      </p>

      {formError && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] leading-relaxed text-bad"
        >
          {formError}
        </div>
      )}

      <form className="mt-5 flex flex-col gap-4" onSubmit={onSubmit} noValidate>
        <div>
          <Label htmlFor="auth-email">{t("auth.email")}</Label>
          <Input
            id="auth-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            value={fields.email}
            onChange={(event) => update("email", event.target.value)}
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? "auth-email-error" : undefined}
            placeholder="you@example.com"
          />
          {errors.email && (
            <p id="auth-email-error" className="mt-1.5 text-[12px] text-bad">
              {errors.email}
            </p>
          )}
        </div>

        <div>
          <Label htmlFor="auth-password">{t("auth.password")}</Label>
          <div className="relative">
            <Input
              id="auth-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete={isSignup ? "new-password" : "current-password"}
              value={fields.password}
              onChange={(event) => update("password", event.target.value)}
              className="pr-10"
              aria-invalid={errors.password ? true : undefined}
              aria-describedby={
                errors.password ? "auth-password-error" : undefined
              }
              placeholder={
                isSignup
                  ? t("auth.password.placeholder", { min: MIN_PASSWORD })
                  : "••••••••"
              }
            />
            <button
              type="button"
              onClick={() => setShowPassword((shown) => !shown)}
              aria-label={
                showPassword ? t("auth.hidePassword") : t("auth.showPassword")
              }
              className="absolute right-1.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-dim hover:text-fg"
            >
              {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          {errors.password && (
            <p id="auth-password-error" className="mt-1.5 text-[12px] text-bad">
              {errors.password}
            </p>
          )}
        </div>

        {isSignup && (
          <div>
            <Label htmlFor="auth-confirm">{t("auth.confirm")}</Label>
            <Input
              id="auth-confirm"
              name="confirm"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              value={fields.confirm}
              onChange={(event) => update("confirm", event.target.value)}
              aria-invalid={errors.confirm ? true : undefined}
              aria-describedby={
                errors.confirm ? "auth-confirm-error" : undefined
              }
              placeholder={t("auth.confirm.placeholder")}
            />
            {errors.confirm && (
              <p id="auth-confirm-error" className="mt-1.5 text-[12px] text-bad">
                {errors.confirm}
              </p>
            )}
          </div>
        )}

        <Button type="submit" variant="primary" loading={submitting} className="mt-1 w-full">
          {isSignup ? t("auth.signup.submit") : t("auth.login.submit")}
          {!submitting && <ArrowRight size={15} />}
        </Button>
      </form>

      <p className="mt-5 text-[12.5px] text-muted">
        {isSignup ? t("auth.hasAccount") : t("auth.newHere")}{" "}
        <Link
          href={switchedHref}
          className="font-medium text-mint hover:underline"
        >
          {isSignup ? t("auth.login.submit") : t("auth.createAccount")}
        </Link>
      </p>
    </div>
  );
}
