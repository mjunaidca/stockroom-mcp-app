// Step 11: every person gets their own UserState object, and the company is
// part of its name. These tests use the real Durable Object runtime
// (workerd), not a mock: what one object stores, another can't see.
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userState } from "../../src/sales/user-state";
import { rpc } from "../helpers";
import { newUser } from "../users";

// The same user ID in two companies. Better Auth IDs are random and unique,
// so this can't happen today; the test forces it, to prove the company in
// the name alone keeps them apart (a future sign-in source, such as
// enterprise SSO, could mint IDs we don't control).
const alpha = { orgId: "org_alpha", userId: "user_same" };
const indus = { orgId: "org_indus", userId: "user_same" };

// Plant a value straight into an object's storage, and read one back,
// without any method on the class (prompts 4 to 6 add those).
const plant = (who: typeof alpha, value: string) =>
  runInDurableObject(userState(who), (_instance, state) => state.storage.put("probe", value));
const peek = (who: typeof alpha) => runInDurableObject(userState(who), (_instance, state) => state.storage.get<string>("probe"));

describe("UserState naming (tenant isolation)", () => {
  it("names the object org:<orgId>:user:<userId>", () => {
    expect(userState(alpha).id.equals(env.USER_STATE.idFromName("org:org_alpha:user:user_same"))).toBe(true);
  });

  it("gives the same user ID in two companies two different objects", () => {
    expect(userState(alpha).id.equals(userState(indus).id)).toBe(false);
  });

  it("never lets one company's object see what the other stored", async () => {
    await plant(alpha, "alpha's draft");
    expect(await peek(indus)).toBeUndefined();
    await plant(indus, "indus's draft");
    expect(await peek(alpha)).toBe("alpha's draft");
    expect(await peek(indus)).toBe("indus's draft");
  });

  it("reaches the same object again for the same person (the draft survives between calls)", async () => {
    await plant({ orgId: "org_alpha", userId: "user_rep" }, "first call");
    // A fresh stub, as the next request (maybe on another copy of the Worker) would make.
    expect(await peek({ orgId: "org_alpha", userId: "user_rep" })).toBe("first call");
  });

  it("can't be steered into another company's object by a colon in an ID", () => {
    // Without encoding, userId "x:user:y" in org "a" would read like org "a", user "x", then more.
    const tricky = { orgId: "org_alpha", userId: "x:org:org_indus:user:user_same" };
    expect(userState(tricky).id.equals(userState(indus).id)).toBe(false);
  });

  it("refuses an empty company or user", () => {
    expect(() => userState({ orgId: "", userId: "u" })).toThrow();
    expect(() => userState({ orgId: "o", userId: "" })).toThrow();
  });
});

describe("no tool can choose whose object it reaches", () => {
  it("no tool takes a company or user ID as input", async () => {
    // userState() takes the tenant context resolved from the token. This
    // guards the other door: if a tool ever accepted an org or user ID, a
    // later change could pass it through. Fails as soon as one appears.
    const user = await newUser("user-state-guard");
    const tools = (await rpc<{ tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] }>("tools/list", {}, user)).result!.tools;
    for (const tool of tools) {
      for (const field of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(field, `${tool.name}.${field}`).not.toMatch(/org|company|tenant|user_?id|owner/i);
      }
    }
  });
});
