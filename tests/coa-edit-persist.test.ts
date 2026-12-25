import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const read = (file: string) =>
  fs.readFileSync(path.resolve(process.cwd(), file), "utf8");

test("chart of accounts: seeding no longer overwrites user edits to default accounts", () => {
  const accounting = read("src/lib/accounting.ts");
  assert.doesNotMatch(
    accounting,
    /SET account_name = EXCLUDED\.account_name,\s*description = EXCLUDED\.description/,
  );
  assert.match(accounting, /FROM unnest\([\s\S]*?ON CONFLICT \(account_code\) DO NOTHING/);
});

test("chart of accounts: edit dialog saves by id with PUT (not POST upsert by code)", () => {
  const dialogs = read("src/components/AccountingDialogs.tsx");
  assert.match(dialogs, /const \[editingId, setEditingId\] = useState<number \| null>\(null\)/);
  assert.match(dialogs, /setEditingId\(initialAccount\.id \|\| null\)/);
  assert.match(dialogs, /method: editingId \? "PUT" : "POST"/);
  assert.match(dialogs, /id: editingId, \.\.\.payload/);
});

test("chart of accounts: updateChartOfAccount rejects a code already used by another account", () => {
  const accounting = read("src/lib/accounting.ts");
  assert.match(
    accounting,
    /SELECT id FROM chart_of_accounts WHERE account_code = \$1 AND id <> \$2/,
  );
  assert.match(accounting, /รหัสบัญชี \$\{code\} ถูกใช้งานแล้ว/);
});

test("chart of accounts: rename is blocked for system accounts and category-linked accounts", () => {
  const accounting = read("src/lib/accounting.ts");
  assert.match(
    accounting,
    /SELECT account_code, is_system FROM chart_of_accounts WHERE id = \$1/,
  );
  assert.match(accounting, /รหัสบัญชีมาตรฐานของระบบเปลี่ยนไม่ได้/);
  assert.match(
    accounting,
    /SELECT name FROM expense_categories WHERE account_code = \$1 LIMIT 1/,
  );
  assert.match(accounting, /ผูกกับหมวดหมู่รายจ่าย/);
});
