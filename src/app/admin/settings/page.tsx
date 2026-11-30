import type { Metadata } from "next";
import { getSettings } from "@/lib/settings";
import { Card } from "@/components/ui";
import { SettingsForm } from "./settings-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Settings",
  description: "Site identity, pricing fallback, payment details and model catalog.",
};

export default async function AdminSettingsPage() {
  const settings = await getSettings();

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-muted">
        Changes take effect on the next request. Pricing here is the fallback used
        only when a model has no per-model price.
      </p>

      <Card>
        <SettingsForm initial={settings} />
      </Card>
    </div>
  );
}
