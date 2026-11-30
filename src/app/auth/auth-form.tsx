"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  ArrowRight,
  Boxes,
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

function friendlyError(message: string): string {
  const m = message.toLowerCase();
  if (m === "missing_code") {
    return "That confirmation link is incomplete. Open it again from your inbox, or create the account once more to get a fresh link.";
  }
  if (m.includes("invalid login credentials")) {
    return "Email or password is incorrect.";
  }
  if (m.includes("email not confirmed")) {
    return "Confirm your email first — the link is in your inbox.";
  }
  if (m.includes("already registered") || m.includes("already been registered")) {
    return "That email already has an account. Sign in instead.";
  }
  if (m.includes("password should be")) {
    return `Use at least ${MIN_PASSWORD} characters.`;
  }
  if (m.includes("invalid email") || m.includes("unable to validate email")) {
    return "That email address doesn't look right.";
  }
  if (m.includes("rate limit") || m.includes("too many")) {
    return "Too many attempts. Wait a minute and try again.";
  }
  return message;
}

function validate(fields: Fields, mode: Mode): FieldErrors {
  const errors: FieldErrors = {};
  const email = fields.email.trim();

  if (!email) errors.email = "Email is required.";
  else if (!EMAIL_RE.test(email)) errors.email = "Enter a valid email address.";

  if (!fields.password) {
    errors.password = mode === "login" ? "Password is required." : "Choose a password.";
  } else if (mode === "signup" && fields.password.length < MIN_PASSWORD) {
    errors.password = `Use at least ${MIN_PASSWORD} characters.`;
  }

  if (mode === "signup" && fields.confirm !== fields.password) {
    errors.confirm = "Passwords do not match.";
  }

  return errors;
}

function formatCredits(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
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

const ASIDE_COPY: Record<Mode, AsideCopy> = {
  login: {
    eyebrow: "Console access",
    headline: "Your keys, credits and routes are where you left them.",
    sub: "Sign back in to rotate keys, watch spend and keep traffic flowing.",
  },
  signup: {
    eyebrow: "Create account",
    headline: "One endpoint. Every model. Hard failover.",
    sub: "Prepaid credits, both wire protocols, and an upstream pool that steps aside the moment a provider degrades.",
  },
};

const FEATURES: ReadonlyArray<{ icon: LucideIcon; title: string; body: string }> = [
  {
    icon: Coins,
    title: "Prepaid, metered credits",
    body: "1,000,000 credits = $1. Charges land per token, minimum 1 credit.",
  },
  {
    icon: Braces,
    title: "OpenAI and Anthropic formats",
    body: "One base URL serves /v1/chat/completions and /v1/messages without translation on your side.",
  },
  {
    icon: Route,
    title: "Live upstream failover",
    body: "A degrading provider cools down; the next healthy key takes the request.",
  },
];

export function AuthAside({
  mode,
  bonusCredits = 0,
}: {
  mode: Mode;
  bonusCredits?: number;
}) {
  const copy = ASIDE_COPY[mode];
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
          <span className="grid size-7 place-items-center rounded-md bg-mint/15 text-mint">
            <Boxes size={15} />
          </span>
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
          {FEATURES.map(({ icon: Icon, title, body }) => (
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
                {formatCredits(bonus)} credits on signup
              </p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
                About {formatUsd(bonus)} of usage at list price. Added when the
                account is created.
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

  const [fields, setFields] = useState<Fields>({
    email: "",
    password: "",
    confirm: "",
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(
    initialError ? friendlyError(initialError) : null,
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

    const found = validate(fields, mode);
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
        setFormError(friendlyError(error.message));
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
      setFormError(friendlyError(error.message));
      setSubmitting(false);
      return;
    }

    // With email confirmations on, Supabase reports an existing address as a
    // user with no identities instead of returning an error.
    if (!data.session && data.user?.identities?.length === 0) {
      setFormError("That email already has an account. Sign in instead.");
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

    if (error) setResendError(friendlyError(error.message));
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
          Check your email
        </h1>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
          We sent a confirmation link to{" "}
          <span className="break-all font-mono text-[12px] text-fg">
            {pendingEmail}
          </span>
          . Open it to finish creating the account.
        </p>

        {resendError && (
          <p role="alert" className="mt-3 text-[12px] text-bad">
            {resendError}
          </p>
        )}
        {resent && (
          <p className="mt-3 text-[12px] text-ok">
            Sent again. Give it a minute, and check spam.
          </p>
        )}

        <div className="mt-5 flex flex-col gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={resend}
            loading={resending}
          >
            Resend confirmation link
          </Button>
          <Button type="button" variant="ghost" onClick={resetEmail}>
            Use a different email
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
        <span className="grid size-7 place-items-center rounded-md bg-mint/15 text-mint">
          <Boxes size={15} />
        </span>
        VxezeRouter
      </Link>

      <h1 className="text-lg font-semibold tracking-tight">
        {isSignup ? "Create your account" : "Sign in"}
      </h1>
      <p className="mt-1 text-[12.5px] text-muted">
        {isSignup
          ? "Email and password only. Bonus credits are added when the account is created."
          : "Use the email and password on your account."}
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
          <Label htmlFor="auth-email">Email</Label>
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
          <Label htmlFor="auth-password">Password</Label>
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
              placeholder={isSignup ? `At least ${MIN_PASSWORD} characters` : "••••••••"}
            />
            <button
              type="button"
              onClick={() => setShowPassword((shown) => !shown)}
              aria-label={showPassword ? "Hide password" : "Show password"}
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
            <Label htmlFor="auth-confirm">Confirm password</Label>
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
              placeholder="Repeat the password"
            />
            {errors.confirm && (
              <p id="auth-confirm-error" className="mt-1.5 text-[12px] text-bad">
                {errors.confirm}
              </p>
            )}
          </div>
        )}

        <Button type="submit" variant="primary" loading={submitting} className="mt-1 w-full">
          {isSignup ? "Create account" : "Sign in"}
          {!submitting && <ArrowRight size={15} />}
        </Button>
      </form>

      <p className="mt-5 text-[12.5px] text-muted">
        {isSignup ? "Already have an account?" : "New here?"}{" "}
        <Link
          href={switchedHref}
          className="font-medium text-mint hover:underline"
        >
          {isSignup ? "Sign in" : "Create an account"}
        </Link>
      </p>
    </div>
  );
}
