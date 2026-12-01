import { useEffect, useState } from "react";
import { authClient, follow } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";

// What each requested scope means, in plain words.
const SCOPE_TEXT: Record<string, string> = {
  openid: "Know who you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected without asking you to sign in again",
  // Step 16: what the app may do in Stockroom (src/platform/scopes.ts enforces them).
  "stockroom:read": "Read your company's sales data",
  "stockroom:write": "Record orders and start imports and reports for you",
  "stockroom:admin": "Manage your company (members, settings, playbook, policies, approvals). Only works if you are an admin",
};

export function Consent() {
  const params = new URLSearchParams(window.location.search);
  const clientId = params.get("client_id") ?? "";
  const scopes = (params.get("scope") ?? "").split(" ").filter(Boolean);
  const [clientName, setClientName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // The name comes from the client's own metadata document (CIMD), which
    // our server fetched and checked, not from the URL.
    authClient.oauth2
      .publicClient({ query: { client_id: clientId } })
      .then((result) => setClientName(result.data?.client_name ?? clientId));
  }, [clientId]);

  async function answer(accept: boolean) {
    setError(null);
    setBusy(true);
    const result = await authClient.oauth2.consent({ accept });
    if (result.error) {
      setBusy(false);
      setError(result.error.message ?? "Could not save your answer. Start the connection again.");
      return;
    }
    follow(result);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Allow {clientName ?? "this app"} to use Stockroom?</CardTitle>
        <CardDescription>
          It will be able to read the sales data of the company you chose. You can
          disconnect it at any time from the app's connector settings.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <ul className="list-disc pl-5 text-sm">
          <li>Use the Stockroom sales tools as you (read only)</li>
          {scopes.map((scope) => (
            <li key={scope}>{SCOPE_TEXT[scope] ?? scope}</li>
          ))}
        </ul>
      </CardContent>
      <CardFooter className="mt-6 flex gap-2">
        <Button variant="outline" className="flex-1" disabled={busy} onClick={() => answer(false)}>
          Deny
        </Button>
        <Button className="flex-1" disabled={busy} onClick={() => answer(true)}>
          Allow
        </Button>
      </CardFooter>
    </Card>
  );
}
