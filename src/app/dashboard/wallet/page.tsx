import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Bitcoin, ShoppingBag, Wallet } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { formatVnd } from "@/lib/vnd";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Empty,
  Stat,
  TableWrap,
  Td,
  Th,
} from "@/components/ui";
import { RedeemForm } from "./redeem-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Wallet",
  description: "Top up your wallet, redeem a code and review wallet purchases.",
};

const WALLET_MOVEMENTS = 20;

const STATUS_TONES: Record<string, "warn" | "ok" | "bad"> = {
  pending: "warn",
  approved: "ok",
  rejected: "bad",
};

interface ProfileBalances {
  wallet_vnd: number;
  balance_credits: number;
}

interface WalletOrder {
  id: string;
  package_name: string;
  amount_display: string;
  credits: number;
  payment_method: string;
  status: string;
  created_at: string;
}

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const stamp = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date);
  return `${stamp} UTC`;
}

function formatCredits(value: number): string {
  return value.toLocaleString("en-US");
}

export default async function WalletPage() {
  const { userId, profile } = await requireUser();

  const db = createServiceClient();
  const [profileResult, movementsResult] = await Promise.all([
    db
      .from("profiles")
      .select("wallet_vnd, balance_credits")
      .eq("id", userId)
      .maybeSingle<ProfileBalances>(),
    db
      .from("orders")
      .select(
        "id, package_name, amount_display, credits, payment_method, status, created_at",
      )
      .eq("user_id", userId)
      .eq("payment_method", "wallet")
      .order("created_at", { ascending: false })
      .limit(WALLET_MOVEMENTS)
      .returns<WalletOrder[]>(),
  ]);

  const wallet = profileResult.data?.wallet_vnd ?? 0;
  const credits = profileResult.data?.balance_credits ?? profile.balance_credits;
  const movements = movementsResult.data ?? [];
  const queryError = profileResult.error ?? movementsResult.error;

  return (
    <div className="space-y-5">
      <Card className="flex flex-col gap-3 border-mint/20 bg-mint/[0.04] sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <ShoppingBag size={16} className="mt-0.5 shrink-0 text-mint" />
          <div>
            <p className="text-[13px] font-medium">Cần thêm credit?</p>
            <p className="mt-0.5 text-[12px] text-muted">
              Mua gói bằng số dư ví rồi dùng credit cho mọi model trên gateway.
            </p>
          </div>
        </div>
        <Link href="/shop" className="inline-flex shrink-0">
          <Button variant="primary" size="sm">
            Mua gói
            <ArrowRight size={13} />
          </Button>
        </Link>
      </Card>

      {queryError && (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          Không tải được dữ liệu ví: {queryError.message}
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Stat
          label="Số dư ví"
          value={formatVnd(wallet)}
          hint="dùng để mua gói credit"
          tone={wallet === 0 ? "warn" : "ok"}
        />
        <Stat
          label="Credit"
          value={formatCredits(credits)}
          hint="đã trừ vào các request gateway"
          tone={credits === 0 ? "bad" : "ok"}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Nạp tiền bằng mã"
            hint="Mã ví cộng VND; mã credits cộng credit sử dụng API — không cần duyệt."
          />
          <RedeemForm />
        </Card>

        <Card className="flex flex-col">
          <CardHeader
            title="Nạp bằng Bitcoin"
            hint="Thanh toán ví nạp trực tiếp qua mạng Bitcoin."
            action={<Badge tone="warn">Sắp ra mắt</Badge>}
          />
          <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-line px-6 py-8 text-center">
            <span className="grid size-10 place-items-center rounded-lg bg-panel-2 text-dim">
              <Bitcoin size={18} />
            </span>
            <p className="mt-3 text-[12.5px] font-medium">Sắp ra mắt</p>
            <p className="mt-1 max-w-xs text-[12px] text-muted">
              Nạp ví bằng Bitcoin đang được hoàn thiện. Khi mở, địa chỉ nạp và
              tỷ giá sẽ hiển thị tại đây.
            </p>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Lịch sử ví"
          hint="Các đơn mua đã trả bằng số dư ví."
          action={
            <span className="inline-flex items-center gap-1 text-[12px] text-muted">
              <Wallet size={13} />
              Ví
            </span>
          }
        />

        {movements.length === 0 ? (
          <Empty
            title="Chưa có giao dịch ví"
            hint="Mua một gói bằng số dư ví để thấy giao dịch đầu tiên ở đây."
            action={
              <Link href="/shop" className="inline-flex">
                <Button variant="primary" size="sm">
                  <ShoppingBag size={13} />
                  Mua gói
                </Button>
              </Link>
            }
          />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>Thời gian</Th>
                <Th>Gói</Th>
                <Th className="text-right">Số tiền</Th>
                <Th className="text-right">Credit</Th>
                <Th>Trạng thái</Th>
              </tr>
            </thead>
            <tbody>
              {movements.map((row) => (
                <tr key={row.id} className="hover:bg-panel-2/50">
                  <Td className="whitespace-nowrap text-[11.5px] text-muted">
                    {formatWhen(row.created_at)}
                  </Td>
                  <Td className="font-medium">{row.package_name}</Td>
                  <Td className="num text-right">{row.amount_display}</Td>
                  <Td className="num text-right text-muted">
                    {formatCredits(row.credits)}
                  </Td>
                  <Td>
                    <Badge tone={STATUS_TONES[row.status] ?? "neutral"}>
                      {row.status}
                    </Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
