// The step's promise: each user sees only their own notes, and only admins
// can use admin tools. Two companies, three people:
//   Ayesha: admin of her own company
//   Bilal:  member of Ayesha's company (plus admin of his personal one)
//   Chen:   admin of a third company, unrelated
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, rpc } from "./helpers";
import { joinCompany, newUser, type TestUser } from "./users";

let ayesha: TestUser;
let bilal: TestUser;
let bilalInAyeshas: TestUser;
let chen: TestUser;
let ayeshasNoteId: string;

beforeAll(async () => {
  ayesha = await newUser("ayesha");
  bilal = await newUser("bilal");
  bilalInAyeshas = await joinCompany(bilal, ayesha.orgId, "member");
  chen = await newUser("chen");
  const created = await callTool("create_note", { title: "Ayesha's private note", body: "Only for Ayesha." }, ayesha);
  ayeshasNoteId = created.result?.structuredContent?.id as string;
});

describe("each user sees only their own notes", () => {
  it("the owner can read it", async () => {
    const read = await callTool("get_note", { id: ayeshasNoteId }, ayesha);
    expect(read.result?.structuredContent?.body).toBe("Only for Ayesha.");
  });

  for (const [who, user] of [
    ["a member of the same company", () => bilalInAyeshas],
    ["a user in another company", () => chen],
  ] as const) {
    it(`${who} can't read, list, attach or delete it`, async () => {
      const read = await callTool("get_note", { id: ayeshasNoteId }, user());
      expect(read.result?.isError).toBe(true);
      // Same answer as for a note that never existed: no hint it is there.
      expect(read.result?.content[0]?.text).toContain("No note has the ID");

      const listed = await callTool("list_notes", {}, user());
      const ids = (listed.result?.structuredContent?.notes as { id: string }[]).map((n) => n.id);
      expect(ids).not.toContain(ayeshasNoteId);

      const resources = await rpc<{ resources: { uri: string }[] }>("resources/list", {}, user());
      expect(resources.result?.resources.map((r) => r.uri)).not.toContain(`note://${ayeshasNoteId}`);
      const attached = await rpc("resources/read", { uri: `note://${ayeshasNoteId}` }, user());
      expect(attached.error?.code).toBe(-32602);

      const deleted = await callTool("delete_note", { id: ayeshasNoteId }, user());
      expect(deleted.result?.isError).toBe(true);
    });
  }

  it("the note survives the others' attempts", async () => {
    const read = await callTool("get_note", { id: ayeshasNoteId }, ayesha);
    expect(read.result?.isError).toBeFalsy();
  });
});

describe("list_company_members is admin only", () => {
  it("an admin sees everyone in their company, and only them", async () => {
    const reply = await callTool("list_company_members", {}, ayesha);
    const members = reply.result?.structuredContent?.members as { email: string; role: string }[];
    expect(members).toHaveLength(2);
    expect(members.map((m) => m.role).sort()).toEqual(["admin", "member"]);
    expect(members.some((m) => m.email.startsWith("chen-"))).toBe(false);
  });

  it("a member gets a clear permission error", async () => {
    const reply = await callTool("list_company_members", {}, bilalInAyeshas);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("Permission denied (403)");
    expect(reply.result?.structuredContent).toBeUndefined();
  });

  it("the same person is an admin in their own company", async () => {
    // Bilal's role depends on which company his token is for.
    const reply = await callTool("list_company_members", {}, bilal);
    expect(reply.result?.isError).toBeFalsy();
    expect(reply.result?.structuredContent?.members).toHaveLength(1);
  });

  it("a demotion takes effect on the very next call, with the same token", async () => {
    const setRole = (role: string) =>
      env.DB.prepare(`UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?`)
        .bind(role, ayesha.userId, ayesha.orgId)
        .run();
    await setRole("member");
    const demoted = await callTool("list_company_members", {}, ayesha);
    await setRole("admin");
    expect(demoted.result?.isError).toBe(true);
  });
});
