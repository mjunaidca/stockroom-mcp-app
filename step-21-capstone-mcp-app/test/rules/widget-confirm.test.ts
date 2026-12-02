// The PO card showed the model-facing fallback text, sealed code included, in
// claude.ai (found on production). The widget now reads it into a question.
import { describe, expect, it } from "vitest";
import { pendingConfirmation } from "../../widgets/shared/confirm";

const reply =
  'Not done yet: this needs the user\'s confirmation. Show the user exactly this: "Approve PO-7 to the supplier "Summit Pipe & Fitting" for 2672.00 (3 lines): total 2672.00 is over the 2500.00 approval limit. It can then be sent.". ' +
  'Ask them for a clear yes. Only after they answer, call approve_purchase_order again with the same arguments plus confirmation_code: "v1.eyJabc.def". The code works for 5 minutes, only for you, and only for this exact action.';

describe("the widget's confirmation question", () => {
  it("keeps the summary for the person and the code for the button, and nothing meant for the model", () => {
    const p = pendingConfirmation(reply)!;
    expect(p.summary).toBe('Approve PO-7 to the supplier "Summit Pipe & Fitting" for 2672.00 (3 lines): total 2672.00 is over the 2500.00 approval limit. It can then be sent.');
    expect(p.code).toBe("v1.eyJabc.def");
    expect(p.typed).toBeNull();
    expect(p.summary).not.toMatch(/confirmation_code|call approve_purchase_order|v1\./);
  });

  it("asks for the typed words when the action needs them", () => {
    const typedReply = reply.replace("Ask them for a clear yes. ", "Ask them to type CANCEL PO-7 to confirm. ");
    expect(pendingConfirmation(typedReply)?.typed).toBe("CANCEL PO-7");
  });

  it("anything else is not a confirmation", () => {
    expect(pendingConfirmation("Approved: PO-7 ...")).toBeNull();
    expect(pendingConfirmation("Not done yet: something else")).toBeNull();
  });
});

describe("what every widget shows of a reply", () => {
  it("a pending confirmation is shown as its question only; anything else as it is", async () => {
    const { displayText } = await import("../../widgets/shared/confirm");
    expect(displayText(reply)).toBe('Waiting for your confirmation in the chat: Approve PO-7 to the supplier "Summit Pipe & Fitting" for 2672.00 (3 lines): total 2672.00 is over the 2500.00 approval limit. It can then be sent.');
    expect(displayText(reply)).not.toContain("confirmation_code");
    expect(displayText("Draft saved: PO-8")).toBe("Draft saved: PO-8");
  });
});
