// Step 20: the account and billing page (/ when signed in, and /billing).
//
// Shows who you are and, for each company you belong to, its plan and this
// month's usage. Admins get "Upgrade" (to Stripe Checkout) and "Manage
// billing" (Stripe's customer portal). No card field anywhere: payment only
// happens on Stripe's own pages, and the plan only changes when Stripe's
// signed webhook tells the server (src/platform/billing/billing.ts).
//
// /billing?company=<id>&plan=pro is the link the chat gives you: it puts that
// company first and highlights that plan. The link alone does nothing; the
// button press is checked on the server (signed in, admin of that company).
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";

interface Limits {
  name: string;
  price: string;
  unitsPerMonth: number;
  reportsPerMonth: number;
}
interface Company {
  id: string;
  name: string;
  role: "admin" | "member";
  account: { plan: string; status: string; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; hasStripeCustomer: boolean };
  limits: Limits;
  usage: { used: number; period: string } | null;
}
interface AccountView {
  user: { name: string; email: string };
  companies: Company[];
  plans: (Limits & { id: "pro" | "team" })[];
  upsell: boolean;
}

export function Account() {
  const params = new URLSearchParams(window.location.search);
  const focus = params.get("company");
  const wanted = params.get("plan");
  const paid = params.get("paid") === "1";
  const [view, setView] = useState<AccountView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function load() {
    const res = await fetch("/api/billing/account", { credentials: "include" });
    if (!res.ok) {
      setError("Could not load your account. Refresh the page.");
      return;
    }
    setView((await res.json()) as AccountView);
  }
  useEffect(() => {
    void load();
    // Right after paying, Stripe's webhook may land a second or two after
    // the browser comes back: look again shortly.
    if (paid) {
      const timer = setTimeout(() => void load(), 3000);
      return () => clearTimeout(timer);
    }
  }, [paid]);

  async function go(path: "checkout" | "portal", company: string, plan?: string) {
    setError(null);
    setBusy(`${path}:${company}:${plan ?? ""}`);
    const res = await fetch(`/api/billing/${path}`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(plan ? { company, plan } : { company }),
    });
    const body = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
    if (res.ok && body?.url) {
      window.location.assign(body.url);
      return;
    }
    setBusy(null);
    setError(body?.error ?? "Something went wrong. Try again.");
  }

  if (!view) {
    return error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : <p className="text-sm text-muted-foreground">Loading…</p>;
  }
  // Found in the live test: a link from ChatGPT (signed in there as Indus's
  // admin) opened in a browser signed in as Alpha's admin, and the page
  // quietly showed Alpha, with Alpha's buttons. Nothing could leak (the
  // server only acts for companies this person belongs to), but someone
  // could pay for the wrong company. So:
  //  - a link that names one of your companies shows ONLY that company;
  //  - a link that names a company you are not in says so, and offers to
  //    sign out and sign in as the right account, instead of showing others.
  const linked = focus ? view.companies.find((c) => c.id === focus) : undefined;
  const wrongAccount = focus !== null && !linked;
  const companies = linked ? [linked] : wrongAccount ? [] : view.companies;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Your Stockroom account</CardTitle>
          <CardDescription>
            Signed in as {view.user.name} ({view.user.email}). Use Stockroom from Claude or ChatGPT; this page is for plans and billing.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button variant="outline" onClick={() => authClient.signOut().then(() => window.location.assign("/"))}>
            Sign out
          </Button>
        </CardFooter>
      </Card>

      {wrongAccount && (
        <Alert variant="destructive">
          <AlertDescription>
            <p>
              This link is for a company that {view.user.email} doesn't belong to. You are probably signed in here with a different account than the one you
              use in Claude or ChatGPT.
            </p>
            <Button className="mt-2" variant="outline" onClick={() => authClient.signOut().then(() => window.location.reload())}>
              Sign out and sign in with the other account
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {linked && view.companies.length > 1 && (
        <p className="text-sm text-muted-foreground">
          Showing {linked.name}, the company this link is for. <a className="underline" href="/billing">Show all your companies</a>
        </p>
      )}
      {paid && (
        <Alert>
          <AlertDescription>Thanks. Your plan changes as soon as Stripe confirms the payment, usually within a few seconds.</AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {companies.map((c) => {
        const used = c.usage?.used ?? 0;
        const share = Math.min(100, Math.round((used / c.limits.unitsPerMonth) * 100));
        const isAdmin = c.role === "admin";
        const paying = c.account.plan !== "free" && c.account.status !== "none" && c.account.status !== "canceled";
        return (
          <Card key={c.id} className={c.id === focus ? "ring-2 ring-primary" : undefined}>
            <CardHeader>
              <CardTitle>{c.name}</CardTitle>
              <CardDescription>
                {c.limits.name} plan · you are {isAdmin ? "an admin" : "a member"}
                {c.account.cancelAtPeriodEnd && c.account.currentPeriodEnd
                  ? ` · ends ${new Date(c.account.currentPeriodEnd).toLocaleDateString()}`
                  : ""}
                {c.account.status === "past_due" ? " · payment failed, Stripe is retrying" : ""}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div>
                <div className="flex justify-between text-sm">
                  <span>Usage this month</span>
                  <span>
                    {used.toLocaleString()} of {c.limits.unitsPerMonth.toLocaleString()} units
                  </span>
                </div>
                <div className="mt-1 h-2 rounded bg-muted" role="progressbar" aria-valuenow={share} aria-valuemin={0} aria-valuemax={100}>
                  <div className="h-2 rounded bg-primary" style={{ width: `${share}%` }} />
                </div>
              </div>
              {isAdmin && !paying && view.upsell && (
                <div className="grid gap-2">
                  {view.plans.map((p) => (
                    <Button
                      key={p.id}
                      variant={p.id === wanted && c.id === focus ? "default" : "outline"}
                      disabled={busy !== null}
                      onClick={() => go("checkout", c.id, p.id)}
                    >
                      {busy === `checkout:${c.id}:${p.id}` ? "Opening Stripe…" : `Upgrade to ${p.name}: ${p.price}, ${p.unitsPerMonth.toLocaleString()} units`}
                    </Button>
                  ))}
                </div>
              )}
              {isAdmin && c.account.hasStripeCustomer && (
                <Button variant="outline" disabled={busy !== null} onClick={() => go("portal", c.id)}>
                  {busy === `portal:${c.id}:` ? "Opening Stripe…" : "Manage billing (change plan, cancel, invoices)"}
                </Button>
              )}
              {!isAdmin && <p className="text-sm text-muted-foreground">Only an admin of {c.name} can change its plan.</p>}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
