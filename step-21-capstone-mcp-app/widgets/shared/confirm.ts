// Step 21 (found in claude.ai): a widget button that needs a confirmation got
// the two-call fallback's text, which is written FOR THE MODEL ("call ...
// again with confirmation_code: v1.eyJ..."), and the PO card showed it
// verbatim. A person should never see the sealed code or instructions meant
// for the model. This reads that reply into what a person needs: what is
// being confirmed, and whether they must type something. The code stays
// inside the widget and goes back only when the person presses Confirm.
//
// Why a widget click may confirm: the person pressed Approve, read the
// question, and pressed Confirm, in our own interface. That is the human
// "yes" the fallback asks for, given more directly than a model relaying it.
// The code is still checked by the server: sealed, 5 minutes, this person,
// this exact action and version.
export interface PendingConfirmation {
  summary: string;
  code: string;
  // The words the person must type, when the action asks for them.
  typed: string | null;
}

export function pendingConfirmation(text: string): PendingConfirmation | null {
  if (!text.startsWith("Not done yet")) return null;
  const code = /confirmation_code: "([^"]+)"/.exec(text)?.[1];
  const summary = /Show the user exactly this: "([\s\S]*)"\. (?:Ask them|Only after)/.exec(text)?.[1];
  if (!code || !summary) return null;
  return { summary, code, typed: /Ask them to type (.+?) to confirm\./.exec(text)?.[1] ?? null };
}

// What a widget may show of any reply: a pending confirmation becomes the
// question alone (the code and the model's instructions stay out of sight);
// everything else is shown as it is.
export function displayText(text: string): string {
  const ask = pendingConfirmation(text);
  return ask ? `Waiting for your confirmation in the chat: ${ask.summary}` : text;
}
