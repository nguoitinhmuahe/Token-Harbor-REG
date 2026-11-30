import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  Banknote,
  KeyRound,
  ShieldCheck,
  Wallet,
  Zap,
} from "lucide-react";
import { getSessionProfile } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { formatVnd } from "@/lib/vnd";
import { PAGE_SIZE } from "@/lib/types";
import type { Product } from "@/lib/types";
import { SiteNav } from "@/components/site-nav";
import { Badge, Card, Empty } from "@/components/ui";
import { ProductCard } from "./product-card";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Mua credits",
  description:
    "Mua credits dùng cho mọi model AI — OpenAI, Claude, Gemini, DeepSeek. Nạp ví nội địa, mua là dùng ngay.",
};

const COLUMNS =
  "id, slug, name, category, credits, price_vnd, list_price_vnd, badge, blurb, features, is_active, sort, created_at";

const PROVIDERS = [
  "OpenAI",
  "Claude",
  "Gemini",
  "DeepSeek",
  "Qwen",
  "Kimi",
  "Grok",
];

const TRUST = [
  {
    icon: Zap,
    title: "Giao ngay tức thì",
    hint: "Credits vào tài khoản ngay khi thanh toán bằng ví.",
  },
  {
    icon: KeyRound,
    title: "Một key dùng mọi tool",
    hint: "OpenAI, Claude, Gemini… qua một endpoint chuẩn duy nhất.",
  },
  {
    icon: Banknote,
    title: "Thanh toán nội địa",
    hint: "Nạp ví bằng chuyển khoản ngân hàng Việt Nam.",
  },
];

const LINK_PRIMARY =
  "inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-mint/60 bg-mint px-4 text-[13px] font-medium text-mint-ink transition-colors hover:bg-mint/90";
const LINK_SECONDARY =
  "inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-line bg-panel-2 px-4 text-[13px] text-fg transition-colors hover:border-line-2";

function formatCredits(value: number): string {
  return value.toLocaleString("vi-VN");
}

export default async function ShopPage() {
  const session = await getSessionProfile();
  const db = createServiceClient();

  const { data, error } = await db
    .from("products")
    .select(COLUMNS)
    .eq("is_active", true)
    .order("sort", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(PAGE_SIZE)
    .returns<Product[]>();

  let walletVnd = 0;
  if (session) {
    const { data: wallet } = await db
      .from("profiles")
      .select("wallet_vnd")
      .eq("id", session.userId)
      .maybeSingle<{ wallet_vnd: number }>();
    walletVnd = wallet?.wallet_vnd ?? 0;
  }

  const products = data ?? [];
  const credits = session?.profile.balance_credits ?? 0;

  return (
    <div className="min-h-dvh bg-ink">
      <SiteNav />

      <section className="relative overflow-hidden border-b border-line">
        <div className="grid-bg pointer-events-none absolute inset-0" aria-hidden />
        <div className="glow pointer-events-none absolute inset-x-0 top-0 h-72" aria-hidden />
        <div className="relative mx-auto max-w-6xl px-4 py-12 md:py-16">
          <div className="grid gap-8 md:grid-cols-[1.4fr_1fr] md:items-center">
            <div>
              <Badge tone="mint" className="mb-4">
                AI API MARKETPLACE
              </Badge>
              <h1 className="max-w-xl text-3xl font-semibold leading-tight tracking-tight md:text-[2.6rem]">
                Mua là dùng ngay — một key, mọi model AI
              </h1>
              <p className="mt-3 max-w-xl text-[13.5px] leading-relaxed text-muted">
                Nạp ví, chọn gói, rồi gọi mọi model lớn qua một endpoint chuẩn
                OpenAI và Anthropic. Không hợp đồng, không chờ duyệt, credits
                không hết hạn.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <a href="#san-pham" className={LINK_PRIMARY}>
                  Mua ngay
                  <ArrowRight size={14} />
                </a>
                <Link href="/dashboard/wallet" className={LINK_SECONDARY}>
                  <Wallet size={14} />
                  Nạp ví
                </Link>
              </div>
              <p className="mt-3 text-[12px] text-dim">
                hoặc{" "}
                <Link
                  href="/dashboard/billing"
                  className="text-muted underline-offset-2 hover:text-fg hover:underline"
                >
                  chuyển khoản thủ công
                </Link>
              </p>
            </div>

            {session ? (
              <Card className="border-mint/25 bg-panel-2/60">
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-dim">
                  <Wallet size={14} />
                  Tài khoản của bạn
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-[11px] text-dim">Số dư ví</div>
                    <div className="num text-xl font-semibold text-mint">
                      {formatVnd(walletVnd)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-dim">Credits</div>
                    <div className="num text-xl font-semibold">
                      {formatCredits(credits)}
                    </div>
                  </div>
                </div>
                <Link
                  href="/dashboard/wallet"
                  className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] text-mint hover:underline"
                >
                  Nạp thêm vào ví
                  <ArrowRight size={13} />
                </Link>
              </Card>
            ) : (
              <Card className="border-line bg-panel-2/60">
                <div className="flex items-center gap-2 text-[13px] font-medium">
                  <ShieldCheck size={16} className="text-mint" />
                  Đăng nhập để mua
                </div>
                <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
                  Đơn hàng và credits gắn với tài khoản của bạn, nên cần một
                  phiên đăng nhập trước khi thanh toán.
                </p>
                <Link href="/login?next=%2Fshop" className={`${LINK_PRIMARY} mt-4`}>
                  Đăng nhập để mua
                  <ArrowRight size={14} />
                </Link>
                <p className="mt-3 text-[11.5px] text-dim">
                  Chưa có tài khoản?{" "}
                  <Link href="/signup?next=%2Fshop" className="text-mint hover:underline">
                    Tạo tài khoản
                  </Link>
                </p>
              </Card>
            )}
          </div>

          <div className="mt-10 border-t border-line/60 pt-6">
            <p className="text-[11px] uppercase tracking-wide text-dim">
              Hơn 200 model từ các nhà cung cấp hàng đầu
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {PROVIDERS.map((provider) => (
                <span
                  key={provider}
                  className="rounded-full border border-line bg-panel-2/60 px-3 py-1 text-[12px] text-muted"
                >
                  {provider}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section
        id="san-pham"
        className="mx-auto max-w-6xl scroll-mt-20 px-4 py-12"
      >
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">
              Sản phẩm nổi bật
            </h2>
            <p className="mt-1 text-[12.5px] text-muted">
              Chọn gói phù hợp — credits dùng cho mọi model và không hết hạn.
            </p>
          </div>
          <Badge tone="mint">Credits không hết hạn</Badge>
        </div>

        {error ? (
          <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
            Không tải được danh sách sản phẩm: {error.message}
          </Card>
        ) : products.length === 0 ? (
          <Empty
            title="Chưa có sản phẩm nào"
            hint="Cửa hàng đang được cập nhật. Vui lòng quay lại sau, hoặc nạp ví để sẵn sàng khi gói mở bán."
          />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {products.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                signedIn={Boolean(session)}
                walletVnd={walletVnd}
                canAfford={walletVnd >= product.price_vnd}
              />
            ))}
          </div>
        )}
      </section>

      <section className="mx-auto max-w-6xl px-4 pb-14">
        <div className="grid gap-4 sm:grid-cols-3">
          {TRUST.map((item) => (
            <Card key={item.title} className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-mint/10 text-mint">
                <item.icon size={17} />
              </span>
              <div>
                <h3 className="text-[13px] font-semibold">{item.title}</h3>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
                  {item.hint}
                </p>
              </div>
            </Card>
          ))}
        </div>
      </section>

      <footer className="border-t border-line bg-panel/40">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-6 text-[12px] text-muted md:flex-row md:items-center md:justify-between">
          <span className="text-dim">
            Credits không hết hạn · mua là dùng ngay · hỗ trợ thanh toán nội địa.
          </span>
          <nav className="flex flex-wrap items-center gap-4">
            <Link href="/" className="hover:text-fg">
              Trang chủ
            </Link>
            <Link href="/status" className="hover:text-fg">
              Trạng thái
            </Link>
            <Link href="/dashboard/billing" className="hover:text-fg">
              Nạp tiền
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
