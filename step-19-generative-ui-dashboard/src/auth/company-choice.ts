// Which company a sign-in connects, the root of every tenant decision: the
// consent, and every token issued from it, carries this company (step 07).
// Two small pure functions, so they can be tested on their own (step 17: the
// coverage report showed this logic had no test, because tests mint tokens
// directly and never go through the sign-in pages).
import type { Membership } from "./options";

// Show the company picker? Only to someone in more than one company, and
// again if the company they came back with isn't one of theirs: returning
// from the picker proves nothing by itself.
export function needsCompanyPicker(memberships: Membership[], chosen: string | null | undefined, isContinuation: boolean): boolean {
  if (memberships.length <= 1) return false;
  if (!isContinuation) return true;
  return !memberships.some((m) => m.organizationId === chosen);
}

// The company the consent is tied to: the chosen one if it is theirs,
// otherwise their first. Never a company they don't belong to.
export function companyForConsent(memberships: Membership[], chosen: string | null | undefined): string {
  const match = memberships.find((m) => m.organizationId === chosen) ?? memberships[0];
  if (!match) throw new Error("This account does not belong to any company.");
  return match.organizationId;
}
