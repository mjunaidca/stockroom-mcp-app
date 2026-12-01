// Step 17: which company a sign-in connects (src/platform/auth/company-choice.ts).
// Found by the coverage report: tests mint tokens directly, so this logic,
// which decides the company inside every token, had never run in a test.
import { describe, expect, it } from "vitest";
import { companyForConsent, needsCompanyPicker } from "../src/platform/auth/company-choice";

const alpha = { organizationId: "org-alpha", role: "admin" };
const beta = { organizationId: "org-beta", role: "member" };

describe("the company picker", () => {
  it("never shows for someone in one company", () => {
    expect(needsCompanyPicker([alpha], null, false)).toBe(false);
    expect(needsCompanyPicker([alpha], "org-other", true)).toBe(false);
  });

  it("shows on the first visit for someone in two companies", () => {
    expect(needsCompanyPicker([alpha, beta], "org-alpha", false)).toBe(true);
  });

  it("lets them through when they come back with one of their companies", () => {
    expect(needsCompanyPicker([alpha, beta], "org-beta", true)).toBe(false);
  });

  it("shows again when they come back with a company that isn't theirs, or none", () => {
    expect(needsCompanyPicker([alpha, beta], "org-someone-else", true)).toBe(true);
    expect(needsCompanyPicker([alpha, beta], null, true)).toBe(true);
  });
});

describe("the company a consent (and its tokens) is tied to", () => {
  it("is the chosen company when it is theirs", () => {
    expect(companyForConsent([alpha, beta], "org-beta")).toBe("org-beta");
  });

  it("is never a company they don't belong to", () => {
    expect(companyForConsent([alpha, beta], "org-someone-else")).toBe("org-alpha");
    expect(companyForConsent([alpha], undefined)).toBe("org-alpha");
  });

  it("refuses someone with no company at all", () => {
    expect(() => companyForConsent([], "org-alpha")).toThrow(/does not belong to any company/);
  });
});
