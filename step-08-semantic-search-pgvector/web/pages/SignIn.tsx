import { useState, type FormEvent } from "react";
import { authClient, follow, inOAuthFlow } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";

// Sign in, or create an account (which also creates your personal company).
// `onSignedIn` lets another page (the invitation page) take over once the
// person is signed in, instead of showing "You're signed in".
export function SignIn({ onSignedIn, intro }: { onSignedIn?: () => void; intro?: string } = {}) {
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email"));
    const password = String(form.get("password"));
    const result =
      mode === "sign-in"
        ? await authClient.signIn.email({ email, password })
        : await authClient.signUp.email({ email, password, name: String(form.get("name")) });
    setBusy(false);
    if (result.error) {
      setError(result.error.message ?? "Something went wrong. Try again.");
      return;
    }
    // In a connect flow the server says where to go next (company, consent
    // or straight back to Claude or ChatGPT). Otherwise we are done here.
    if (follow(result)) return;
    if (onSignedIn) onSignedIn();
    else setDone(true);
  }

  if (done) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>You're signed in</CardTitle>
          <CardDescription>
            Connect Stockroom from Claude or ChatGPT to ask about your sales there.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const signUp = mode === "sign-up";
  return (
    <Card>
      <CardHeader>
        <CardTitle>{signUp ? "Create your Stockroom account" : "Sign in to Stockroom"}</CardTitle>
        <CardDescription>
          {intro ??
            (inOAuthFlow()
              ? "An AI app wants to use your Stockroom sales data. Sign in first."
              : "Use the email and password for your Stockroom account.")}
        </CardDescription>
      </CardHeader>
      <form onSubmit={onSubmit}>
        <CardContent className="grid gap-4">
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {signUp && (
            <div className="grid gap-2">
              <Label htmlFor="name">Name</Label>
              <Input id="name" name="name" autoComplete="name" required maxLength={100} />
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" autoComplete="email" required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete={signUp ? "new-password" : "current-password"}
              minLength={12}
              required
            />
          </div>
        </CardContent>
        <CardFooter className="mt-6 flex flex-col gap-2">
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Please wait..." : signUp ? "Create account" : "Sign in"}
          </Button>
          <Button
            type="button"
            variant="link"
            onClick={() => {
              setError(null);
              setMode(signUp ? "sign-in" : "sign-up");
            }}
          >
            {signUp ? "I already have an account" : "New here? Create an account"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
