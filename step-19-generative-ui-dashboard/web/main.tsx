// The pages a person sees while connecting Stockroom to Claude or ChatGPT.
// Four pages, so a plain switch on the path instead of a router library.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { SignIn } from "./pages/SignIn";
import { SelectCompany } from "./pages/SelectCompany";
import { Consent } from "./pages/Consent";
import { AcceptInvitation } from "./pages/AcceptInvitation";

function Page() {
  switch (window.location.pathname) {
    case "/select-company":
      return <SelectCompany />;
    case "/consent":
      return <Consent />;
    case "/accept-invitation":
      return <AcceptInvitation />;
    default:
      return <SignIn />;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main className="flex min-h-svh items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <Page />
      </div>
    </main>
  </StrictMode>,
);
