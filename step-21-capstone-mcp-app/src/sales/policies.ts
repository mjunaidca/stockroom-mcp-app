// Policy documents: splitting them into passages and storing them
// (book lessons 19.13 and 19.15). Used by npm run embed (db/embed.ts) on
// your computer and by the add_policy_document tool in the Worker, so both
// split and store a document in exactly the same way.

import { type Embedder, toPgVector } from "./embed.ts";

// Limits for one document. A policy is a short list of rules; anything much
// bigger is probably the wrong file, and would cost tokens to embed.
export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_RULES = 60;
export const MAX_RULE_CHARS = 1_000;

export interface Passage {
  // The line in the file where the rule is: what an answer cites.
  line: number;
  content: string;
}

export interface SplitDocument {
  title: string;
  passages: Passage[];
}

export class PolicyFormatError extends Error {
  override name = "PolicyFormatError";
}

// One passage per numbered rule. The format is deliberately plain:
//
//   # Discounts                      <- line 1: the title
//   Owner: Sales Manager. ...        <- anything else that isn't a rule is skipped
//
//   1. A new customer may get ...    <- line 4: passage { line: 4, ... }
//      ... on their first order.     <- a wrapped line joins the rule above
//
// Lines are counted in the file as written, including the title and blank
// lines, so "Discounts, line 4" is exactly where a person finds the rule.
export function splitPolicy(text: string): SplitDocument {
  if (text.length > MAX_DOCUMENT_CHARS) {
    throw new PolicyFormatError(`The document is ${text.length} characters; the limit is ${MAX_DOCUMENT_CHARS}. Split it into smaller documents.`);
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const titleLine = lines.find((l) => l.trim().length > 0) ?? "";
  const title = titleLine.replace(/^#+\s*/, "").trim();
  if (!/^#\s+\S/.test(titleLine.trim())) throw new PolicyFormatError('The first line must be a title, such as "# Discounts".');

  // A rule starts on a numbered line and carries on over the lines below it
  // (a long rule wrapped over several lines) until a blank line, a heading
  // or the next number. Its citation is the line where it starts.
  const passages: Passage[] = [];
  let open: Passage | null = null;
  lines.forEach((raw, i) => {
    const m = /^\s*\d{1,3}[.)]\s+(.+)$/.exec(raw);
    if (m) {
      open = { line: i + 1, content: m[1]!.trim() };
      passages.push(open);
    } else if (raw.trim() === "" || /^\s*#/.test(raw)) {
      open = null;
    } else if (open) {
      open.content += ` ${raw.trim()}`;
    }
  });
  for (const p of passages) {
    if (p.content.length > MAX_RULE_CHARS) {
      throw new PolicyFormatError(`The rule starting on line ${p.line} is ${p.content.length} characters; keep each rule under ${MAX_RULE_CHARS}.`);
    }
  }
  if (passages.length === 0) throw new PolicyFormatError('No numbered rules found. Write each rule on its own line, starting "1. ", "2. ", ...');
  if (passages.length > MAX_RULES) throw new PolicyFormatError(`${passages.length} rules; the limit is ${MAX_RULES} per document.`);
  return { title, passages };
}

// What gets embedded for a passage: the document's title plus the rule, so
// "at most 10%" is placed near discounts even though the rule alone never
// says the word "discount". The stored content stays the rule as written.
export function textToEmbed(title: string, content: string): string {
  return `${title}: ${content}`;
}

// Anything that runs SQL inside a transaction where app.tenant_id is already
// set: the Worker's TenantTx, or db/embed.ts's own client.
export interface CompanyTx {
  orgId: string;
  query(sql: string, params?: unknown[]): Promise<unknown[]>;
}

export interface StoredDocument {
  documentId: string;
  title: string;
  file: string;
  passages: number;
  replaced: boolean;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// A document ready to store: split, fingerprinted and embedded. Making it
// needs no database, so the Worker does it BEFORE opening a transaction and
// never holds a connection while it waits on the model.
export interface PreparedDocument {
  documentId: string;
  file: string;
  title: string;
  passages: Passage[];
  vectors: number[][];
  model: string;
  sha256: string;
  updatedBy: string;
}

export async function prepareDocument(
  embedder: Embedder,
  doc: { documentId: string; file: string; text: string; updatedBy: string },
): Promise<PreparedDocument> {
  const { title, passages } = splitPolicy(doc.text);
  const vectors = await embedder.embed(passages.map((p) => textToEmbed(title, p.content)));
  return { documentId: doc.documentId, file: doc.file, title, passages, vectors, model: embedder.model, sha256: await sha256Hex(doc.text), updatedBy: doc.updatedBy };
}

// Replaces one document for the company in the CURRENT transaction: delete
// the old version (its passages go with it, by ON DELETE CASCADE) and insert
// the new one. The caller's transaction makes it all-or-nothing: nobody ever
// searches a half-replaced document. Embedding already happened, so a model
// failure can't leave the company with no document.
export async function storeDocument(tx: CompanyTx, doc: PreparedDocument): Promise<StoredDocument> {
  const deleted = await tx.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2 RETURNING document_id", [
    tx.orgId,
    doc.documentId,
  ]);
  await tx.query(
    `INSERT INTO policy_documents (org_id, document_id, title, file, content_sha256, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [tx.orgId, doc.documentId, doc.title, doc.file, doc.sha256, doc.updatedBy],
  );
  // One INSERT for every passage: the arrays are unnested side by side.
  await tx.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, p.line, p.content, p.embedding::vector, $6
       FROM unnest($3::int[], $4::text[], $5::text[]) AS p(line, content, embedding)`,
    [tx.orgId, doc.documentId, doc.passages.map((p) => p.line), doc.passages.map((p) => p.content), doc.vectors.map(toPgVector), doc.model],
  );
  return { documentId: doc.documentId, title: doc.title, file: doc.file, passages: doc.passages.length, replaced: deleted.length > 0 };
}

// Both steps, for scripts that already hold a transaction (npm run embed).
export async function replaceDocument(
  tx: CompanyTx,
  embedder: Embedder,
  doc: { documentId: string; file: string; text: string; updatedBy: string },
): Promise<StoredDocument> {
  return storeDocument(tx, await prepareDocument(embedder, doc));
}

// Retires one document: its row goes, and its passages follow by cascade, so
// search can never cite it again. Returns the title, or null if there was no
// such document (removing twice is harmless: idempotent).
export async function removeDocument(tx: CompanyTx, documentId: string): Promise<string | null> {
  const rows = (await tx.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2 RETURNING title", [tx.orgId, documentId])) as { title: string }[];
  return rows[0]?.title ?? null;
}
