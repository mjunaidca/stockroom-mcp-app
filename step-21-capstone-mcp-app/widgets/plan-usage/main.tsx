// PlanUsage: the company's plan and how much of each limit is used (SPEC.md 7.2).
// Shown by get_my_plan.
//
// No checkout here, by design (book lesson 20.15: no screen holds a
// checkout). For an admin, one button opens our own billing page in the
// browser through the host (the standard ui/open-link request); payment then
// happens on Stripe's page, and the plan changes only when Stripe's webhook
// tells the server. The URL comes from the tool result, built by the server.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget } from "../shared/useStockroomWidget";
import { textOf } from "../shared/format";
import { displayText } from "../shared/confirm";

interface Plan {
  plan: string;
  plan_name: string;
  price: string;
  status: string;
  usage: Record<"users" | "stocked_products" | "imports_this_month", { used: number; limit: number }>;
  billing_url: string | null;
  can_manage: boolean;
}

const LABELS = { users: "People", stocked_products: "Stocked products", imports_this_month: "Imports this month" } as const;

function Bar({ used, limit }: { used: number; limit: number }) {
  const share = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  return (
    <div className="h-2 rounded bg-muted" role="progressbar" aria-valuenow={share} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-2 rounded ${share >= 100 ? "bg-danger" : "bg-primary"}`} style={{ width: `${share}%` }} />
    </div>
  );
}

function PlanUsage() {
  const { app, error, result } = useStockroomWidget("plan-usage");
  const [opened, setOpened] = useState<string | null>(null);
  if (error) return <p className="p-3 text-danger">Could not connect: {error.message}</p>;
  if (!result) return <p className="p-3 text-muted-foreground">Loading…</p>;
  const plan = result.structuredContent as Plan | undefined;
  if (!plan || result.isError) return <p className="p-3">{displayText(textOf(result))}</p>;

  async function openBilling() {
    if (!app || !plan?.billing_url) return;
    const { isError } = await app.openLink({ url: plan.billing_url });
    setOpened(isError ? `Open ${plan.billing_url} in your browser.` : "Opened the billing page in your browser.");
  }

  return (
    <section className="space-y-3 p-3">
      <header className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold">{plan.plan_name} plan</h2>
        <span className="text-muted-foreground">{plan.price}</span>
      </header>
      {(Object.keys(LABELS) as (keyof typeof LABELS)[]).map((k) => (
        <div key={k} className="space-y-1">
          <div className="flex justify-between">
            <span>{LABELS[k]}</span>
            <span className="tabular-nums">
              {plan.usage[k].used.toLocaleString("en-US")} of {plan.usage[k].limit.toLocaleString("en-US")}
            </span>
          </div>
          <Bar used={plan.usage[k].used} limit={plan.usage[k].limit} />
        </div>
      ))}
      {plan.status === "past_due" && <p className="text-danger">The last payment failed; Stripe is retrying.</p>}
      {plan.billing_url && plan.can_manage && (
        <button type="button" className="rounded-md border px-3 py-1.5 hover:bg-muted" onClick={openBilling}>
          Plans and billing (opens in your browser)
        </button>
      )}
      {opened && <p className="text-xs text-muted-foreground">{opened}</p>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlanUsage />
  </StrictMode>,
);
