// The pages a person sees while connecting Stockroom to Claude or ChatGPT,
// and (step 20) their account and billing page.
// A handful of pages, so a plain switch on the path instead of a router library.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { SignIn } from "./pages/SignIn";
import { SelectCompany } from "./pages/SelectCompany";
import { Consent } from "./pages/Consent";
import { AcceptInvitation } from "./pages/AcceptInvitation";
import { Account } from "./pages/Account";
import { authClient, inOAuthFlow } from "./lib/auth-client";

// Step 20: before, "/" always showed the sign-in form, even to someone
// already signed in (Muhammad's report). Now: signed in -> the account page;
// not signed in -> sign in, then the account page. Inside a connect flow
// from Claude or ChatGPT the sign-in form stays, because that flow decides
// where to go next.
function Home() {
  const { data: session, isPending, refetch } = authClient.useSession();
  if (inOAuthFlow()) return <SignIn />;
  if (isPending) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!session) return <SignIn onSignedIn={() => void refetch()} intro="Sign in to see your companies, plans and billing." />;
  return <Account />;
}

function Page() {
  switch (window.location.pathname) {
    case "/select-company":
      return <SelectCompany />;
    case "/consent":
      return <Consent />;
    case "/accept-invitation":
      return <AcceptInvitation />;
    default:
      return <Home />;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main className="flex min-h-svh items-center justify-center p-6">
      <div className="w-full max-w-md">
        <Page />
      </div>
    </main>
  </StrictMode>,
);
