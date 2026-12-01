import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { ToastProvider } from "@/components/toast";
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

export const metadata: Metadata = {
  title: {
    default: "VxezeRouter — one endpoint for every model",
    template: "%s · VxezeRouter",
  },
  description:
    "OpenAI- and Anthropic-compatible LLM gateway with prepaid credits, upstream key failover and per-key rate limits.",
  icons: { icon: "/brand/logo.jpg", apple: "/brand/logo.jpg" },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="font-sans [font-feature-settings:'ss01']">
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
