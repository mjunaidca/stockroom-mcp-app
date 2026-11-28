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
    const active = await authClient.organization.setActive({ organizationId });
    if (active.error) {
      setBusy(null);
      setError(active.error.message ?? "Could not select that company.");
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
