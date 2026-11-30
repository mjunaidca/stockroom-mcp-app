import { useState } from "react";
import { authClient, follow } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";

// Shown only to people in more than one company: the company chosen here is
// the one the AI app connects to (it goes into the access token).
export function SelectCompany() {
  const { data: companies, isPending } = authClient.useListOrganizations();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function choose(organizationId: string) {
    setError(null);
    setBusy(organizationId);
    // Plain fetch on purpose, NOT authClient.organization.setActive. On this
    // page the Better Auth client adds the signed OAuth request to every POST,
    // and any response that refreshes the session cookie inside an OAuth flow
    // is answered by re-running authorize, which (not yet a continuation)
    // says "go to the picker" and the client follows that redirect by itself.
    // That navigation raced our continue call below: on a fast local server
    // continue won; on the live server (1.6 s round trip to D1) the page
    // reloaded the picker and continue was cancelled, so the user looped.
    // Without the signed request, set-active just sets the company.
    const active = await fetch("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ organizationId }),
    });
    if (!active.ok) {
      setBusy(null);
      const body = (await active.json().catch(() => null)) as { message?: string } | null;
      setError(body?.message ?? "Could not select that company.");
      return;
    }
    // Resume the connect flow. The server checks the choice again itself.
    const next = await authClient.oauth2.continue({ postLogin: true });
    if (next.error) {
      setBusy(null);
      setError(next.error.message ?? "Could not continue. Start the connection again.");
      return;
    }
    follow(next);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Choose a company</CardTitle>
        <CardDescription>The AI app will only see this company's sales data.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {isPending && <p className="text-sm text-muted-foreground">Loading your companies...</p>}
        {companies?.map((company) => (
          <Button
            key={company.id}
            variant="outline"
            className="justify-start"
            disabled={busy !== null}
            onClick={() => choose(company.id)}
          >
            {busy === company.id ? "Connecting..." : company.name}
          </Button>
        ))}
      </CardContent>
    </Card>
  );
}
