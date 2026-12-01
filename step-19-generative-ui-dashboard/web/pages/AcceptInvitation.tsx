import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { SignIn } from "./SignIn";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";

// The page an invitation link opens (/accept-invitation?id=...), made by the
// invite_member tool. The person signs in, or creates an account, with the
// email the invitation was for, then accepts. Better Auth checks the email,
// that the invitation is still pending and that it hasn't expired, then adds
// them to the company with the invited role.
export function AcceptInvitation() {
  const invitationId = new URLSearchParams(window.location.search).get("id");
  const { data: session, isPending, refetch } = authClient.useSession();
  const [state, setState] = useState<"ready" | "busy" | "joined">("ready");
  const [error, setError] = useState<string | null>(null);

  if (!invitationId) {
    return (
      <Alert variant="destructive">
        <AlertDescription>This invitation link is incomplete. Ask your admin to send it again.</AlertDescription>
      </Alert>
    );
  }
  if (isPending) return <p className="text-sm text-muted-foreground">Loading...</p>;
  if (!session) {
    return (
      <SignIn
        intro="You've been invited to a company on Stockroom. Sign in, or create an account, with the email address the invitation was sent to."
        onSignedIn={() => refetch()}
      />
    );
  }

  async function accept() {
    setError(null);
    setState("busy");
    const result = await authClient.organization.acceptInvitation({ invitationId: invitationId! });
    if (result.error) {
      setState("ready");
      setError(result.error.message ?? "This invitation could not be accepted.");
      return;
    }
    setState("joined");
  }

  if (state === "joined") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>You've joined the company</CardTitle>
          <CardDescription>
            To use its data in Claude or ChatGPT, disconnect Stockroom there and connect it again, then choose this company.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Join a company on Stockroom</CardTitle>
        <CardDescription>Signed in as {session.user.email}. The invitation must be for this email.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button onClick={accept} disabled={state === "busy"}>
          {state === "busy" ? "Joining..." : "Accept the invitation"}
        </Button>
        <Button variant="link" onClick={() => authClient.signOut().then(() => refetch())}>
          Use a different account
        </Button>
      </CardContent>
    </Card>
  );
}
