// PlanUsage: the company's plan (Step 20; usage returns in Step 21 Prompt H).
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

interface Plan {
  plan: string;
  plan_name: string;
  price: string;
  status: string;
  billing_url: string | null;
  can_manage: boolean;
}

function PlanUsage() {
  const { app, error, result } = useStockroomWidget("plan-usage");
  const [opened, setOpened] = useState<string | null>(null);
  if (error) return <p className="p-3 text-danger">Could not connect: {error.message}</p>;
  if (!result) return <p className="p-3 text-muted-foreground">Loading…</p>;
  const plan = result.structuredContent as Plan | undefined;
  if (!plan || result.isError) return <p className="p-3">{textOf(result)}</p>;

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
      {/* Step 21: what each plan includes (users, products, imports) returns in Prompt H. */}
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
