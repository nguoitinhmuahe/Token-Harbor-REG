"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui";
import { useToast } from "@/components/toast";

type Action = "approve" | "reject";

async function readError(res: Response): Promise<string> {
  try {
    const raw: unknown = await res.json();
    if (raw && typeof raw === "object" && "error" in raw) {
      const value = (raw as { error?: unknown }).error;
      if (typeof value === "string" && value.length > 0) return value;
    }
  } catch {
    // fall through to the generic message
  }
  return `Request failed (${res.status}).`;
}

export function OrderActions({
  orderId,
  packageName,
  email,
}: {
  orderId: string;
  packageName: string;
  email: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState<Action | null>(null);

  const run = async (action: Action) => {
    if (pending) return;
    setPending(action);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) throw new Error(await readError(res));
      toast(
        `${action === "approve" ? "Approved" : "Rejected"} ${packageName} for ${email}.`,
      );
      router.refresh();
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "Could not update the order.",
        true,
      );
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="inline-flex gap-1.5">
      <Button
        size="sm"
        variant="primary"
        loading={pending === "approve"}
        disabled={pending !== null}
        onClick={() => void run("approve")}
      >
        {pending !== "approve" && <Check size={13} />}
        Approve
      </Button>
      <Button
        size="sm"
        variant="danger"
        loading={pending === "reject"}
        disabled={pending !== null}
        onClick={() => void run("reject")}
      >
        {pending !== "reject" && <X size={13} />}
        Reject
      </Button>
    </div>
  );
}
