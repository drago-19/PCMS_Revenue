import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const read = (file: string) =>
  fs.readFileSync(path.resolve(process.cwd(), file), "utf8");

test("journal doc no: new manual journal scans every voucher with the same prefix, not just same entry_date", () => {
  const src = read("src/lib/accounting.ts");
  const start = src.indexOf(
    "const seqRow = await queryOne<{ max_seq: number }>(",
  );
  assert.ok(start >= 0, "seqRow query must exist");
  const block = src.slice(start, start + 800);
  assert.match(block, /WHERE document_no LIKE \$1/);
  assert.doesNotMatch(
    block,
    /entry_date\s*=/,
    "must not filter by entry_date (edited-date vouchers keep their old doc number)",
  );
  assert.match(block, /\[`\$\{docPrefix\}%`\]/);
});
