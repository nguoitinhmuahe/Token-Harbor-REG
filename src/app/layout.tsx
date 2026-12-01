import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { ToastProvider } from "@/components/toast";
import { I18nProvider } from "@/components/i18n-provider";
import { getI18n } from "@/lib/i18n/server";
import "./globals.css";

const sans = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const mono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return {
    title: {
      default: t("site.title"),
      template: "%s · VxezeRouter",
    },
    description: t("site.description"),
    icons: { icon: "/brand/logo.jpg", apple: "/brand/logo.jpg" },
  };
}

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const { locale, dir, messages } = await getI18n();

  return (
    <html
      lang={locale}
      dir={dir}
      className={`${sans.variable} ${mono.variable}`}
    >
      <body className="font-sans [font-feature-settings:'ss01']">
        <I18nProvider locale={locale} dir={dir} messages={messages}>
          <ToastProvider>{children}</ToastProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
