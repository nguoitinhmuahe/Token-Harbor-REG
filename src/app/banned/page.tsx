import type { Metadata } from "next";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { Button, Card } from "@/components/ui";

export const metadata: Metadata = {
  title: "Account suspended",
  description: "This account has been suspended. Top up credits to resume access.",
};

export default function BannedPage() {
  return (
    <main className="grid min-h-dvh place-items-center bg-ink px-4">
      <Card className="w-full max-w-sm p-8 text-center">
        <div className="mx-auto grid size-11 place-items-center rounded-full bg-bad/10 text-bad">
          <ShieldAlert size={20} />
        </div>
        <h1 className="mt-4 text-[15px] font-semibold tracking-tight">
          Account suspended
        </h1>
        <p className="mt-1.5 text-[12.5px] text-muted">
          This account is currently banned from the gateway. Top up a credit
          package to restore access, or contact the operator if the suspension
          was unexpected.
        </p>
        <Link href="/shop" className="mt-5 inline-flex">
          <Button variant="primary">Buy credits</Button>
        </Link>
      </Card>
    </main>
  );
}
