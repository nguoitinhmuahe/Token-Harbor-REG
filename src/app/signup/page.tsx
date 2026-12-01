import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionProfile } from "@/lib/auth";
import { getI18n } from "@/lib/i18n/server";
import { safeNext } from "@/lib/next-path";
import { getSettings } from "@/lib/settings";
import { AuthAside, AuthForm } from "@/app/auth/auth-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("auth.signup.title"), description: t("auth.signup.sub") };
}

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const params = await searchParams;
  const next = safeNext(params.next);

  const session = await getSessionProfile();
  if (session) redirect(next);

  const settings = await getSettings();

  return (
    <main className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <AuthAside mode="signup" bonusCredits={settings.signup_bonus_credits} />
      <section className="order-1 flex items-center justify-center px-4 py-10 lg:order-2 lg:py-16">
        <div className="w-full max-w-sm">
          <AuthForm mode="signup" next={next} />
        </div>
      </section>
    </main>
  );
}
