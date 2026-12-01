// Step 21: the import upload page (/imports), for CSV files over 200 rows
// (SPEC.md 5, import_inventory_file). The chat gives an admin a one-time
// link, good for 15 minutes, bound to their company, themselves and the kind
// of import; this page sends the file with that link's token. The server
// checks the token, that the signed-in person is the one it was made for and
// is still an admin, then starts the import. Progress is in the chat:
// "check import <number>".
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";

const KIND_WORDS: Record<string, string> = {
  sales: "sales from the till (date, sku, qty, reference)",
  count: "a stock count (sku, counted_qty)",
  price_list: "a supplier price list (supplier, supplier_sku, sku, name, unit_cost, pack_size)",
};

export function Imports() {
  const params = new URLSearchParams(window.location.search);
  const company = params.get("company") ?? "";
  const kind = params.get("kind") ?? "";
  const token = params.get("token") ?? "";
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  if (!company || !token || !KIND_WORDS[kind]) {
    return (
      <Alert variant="destructive">
        <AlertDescription>This upload link is incomplete. Ask for a new one in the chat (import_inventory_file).</AlertDescription>
      </Alert>
    );
  }

  async function upload() {
    if (!file) return;
    if (file.size > 2_000_000) return setMessage({ ok: false, text: "The file is over 2 MB. Split it into smaller files." });
    setBusy(true);
    try {
      const csv = await file.text();
      const res = await fetch("/api/imports/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ company, token, csv }) });
      const body = (await res.json()) as { message: string };
      setMessage({ ok: res.ok, text: body.message });
    } catch (e) {
      setMessage({ ok: false, text: `The upload failed: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Import a CSV file</CardTitle>
        <CardDescription>This link imports {KIND_WORDS[kind]}. It works once, for 15 minutes.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <input aria-label="CSV file" type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {message && (
          <Alert variant={message.ok ? "default" : "destructive"}>
            <AlertDescription>{message.text}</AlertDescription>
          </Alert>
        )}
      </CardContent>
      <CardFooter>
        <Button disabled={!file || busy || message?.ok === true} onClick={upload}>
          {busy ? "Uploading…" : "Start the import"}
        </Button>
      </CardFooter>
    </Card>
  );
}
