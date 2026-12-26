import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const read = (file: string) =>
  fs.readFileSync(path.resolve(process.cwd(), file), "utf8");

test("journal reference check: dialog verifies against the server, not only the page-load snapshot", () => {
  const dialogs = read("src/components/AccountingDialogs.tsx");
  assert.match(dialogs, /\/api\/accounting\/reference-check\?\$\{sp\.toString\(\)\}/);
  assert.match(dialogs, /setLiveReferenceMatch\(/);
  assert.match(dialogs, /liveReferenceMatch\.needle === needle/);
  assert.match(dialogs, /excludedIds\.push\(`manual-\$\{initialDraft\.editId\}`\)/);
});

test("journal reference check: endpoint queries journal_entries by trimmed lower-case reference", () => {
  const route = read("src/app/api/accounting/reference-check/route.ts");
  assert.match(route, /requireApiAuth\(request\)/);
  assert.match(route, /findJournalByReferenceNo\(ref, exclude\)/);

  const accounting = read("src/lib/accounting.ts");
  assert.match(
    accounting,
    /export async function findJournalByReferenceNo\(/,
  );
  assert.match(accounting, /WHERE LOWER\(TRIM\(reference_no\)\) = LOWER\(\$1\)/);
});
