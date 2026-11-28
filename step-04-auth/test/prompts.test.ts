import { describe, expect, it } from "vitest";
import { rpc } from "./helpers";

interface PromptList {
  prompts: { name: string; title?: string; arguments?: { name: string; required?: boolean }[] }[];
}
interface GetPrompt {
  description?: string;
  messages: { role: string; content: { type: string; text: string } }[];
}

describe("the summarize_notes prompt", () => {
  it("is listed with one optional tag argument", async () => {
    const reply = await rpc<PromptList>("prompts/list");
    expect(reply.result?.prompts).toEqual([
      expect.objectContaining({
        name: "summarize_notes",
        title: "Summarize account notes",
        arguments: [expect.objectContaining({ name: "tag", required: false })],
      }),
    ]);
  });

  it("without a tag, asks for all of this week's notes through the notes tools", async () => {
    const reply = await rpc<GetPrompt>("prompts/get", { name: "summarize_notes", arguments: {} });
    const text = reply.result?.messages[0]?.content.text ?? "";
    expect(reply.result?.messages).toHaveLength(1);
    expect(reply.result?.messages[0]?.role).toBe("user");
    expect(text).toContain("all the account notes");
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain(new Date().toISOString().slice(0, 10)); // today's date, since the model has no clock
    expect(text).not.toContain("with tag");
  });

  it("with a tag, cleans it up and passes it to list_notes", async () => {
    const reply = await rpc<GetPrompt>("prompts/get", { name: "summarize_notes", arguments: { tag: " Karachi-Foods " } });
    const text = reply.result?.messages[0]?.content.text ?? "";
    expect(text).toContain('Call list_notes with tag "karachi-foods"');
    expect(reply.result?.description).toContain("karachi-foods");
  });

  it("refuses a tag that could not exist", async () => {
    const reply = await rpc<GetPrompt>("prompts/get", { name: "summarize_notes", arguments: { tag: "two words" } });
    expect(reply.result).toBeUndefined();
    expect(reply.error?.code).toBe(-32602);
  });
});
