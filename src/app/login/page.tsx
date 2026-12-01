import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionProfile } from "@/lib/auth";
import { getI18n } from "@/lib/i18n/server";
import { safeNext } from "@/lib/next-path";
import { AuthAside, AuthForm } from "@/app/auth/auth-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("auth.login.title"), description: t("auth.login.sub") };
}

function first(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; error?: string | string[] }>;
}) {
  const params = await searchParams;
  const next = safeNext(params.next);

  const session = await getSessionProfile();
  if (session) redirect(next);

  return (
    <main className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <AuthAside mode="login" />
      <section className="order-1 flex items-center justify-center px-4 py-10 lg:order-2 lg:py-16">
        <div className="w-full max-w-sm">
          <AuthForm
            mode="login"
            next={next}
            initialError={first(params.error)}
          />
        </div>
      </section>
    </main>
  );
}
