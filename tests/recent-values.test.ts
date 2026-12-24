import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readRecentValues, rememberRecentValue } from "../src/lib/recent-values";

function installFakeWindow(): Map<string, string> {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
  (globalThis as { window?: unknown }).window = { localStorage };
  return store;
}

test("recent-values: remembers trimmed values newest-first, deduped, capped at 20", () => {
  installFakeWindow();
  for (let i = 1; i <= 25; i++) {
    rememberRecentValue("contact", `  หน่วยงาน ${i}  `);
  }
  rememberRecentValue("contact", "หน่วยงาน 10"); // ซ้ำ → ย้ายขึ้นบนสุด ไม่เพิ่มจำนวน
  rememberRecentValue("contact", "   "); // ว่าง → ไม่บันทึก

  const list = readRecentValues("contact");
  assert.equal(list.length, 20);
  assert.equal(list[0], "หน่วยงาน 10");
  assert.equal(list[1], "หน่วยงาน 25");
  assert.ok(!list.includes("หน่วยงาน 5"));
  assert.ok(!list.includes(""));
});

test("recent-values: tolerates missing storage and corrupt stored JSON", () => {
  delete (globalThis as { window?: unknown }).window;
  assert.deepEqual(readRecentValues("contact"), []);
  assert.doesNotThrow(() => rememberRecentValue("contact", "abc"));

  const store = installFakeWindow();
  store.set("pcms:recent-values:contact", "{not-json");
  assert.deepEqual(readRecentValues("contact"), []);
  store.set("pcms:recent-values:contact", JSON.stringify(["ก", 42, null, " ", "ก", "ข"]));
  assert.deepEqual(readRecentValues("contact"), ["ก", "ข"]);
});

test("recent-values: journal contact input is wired to persisted suggestions", () => {
  const dialog = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/AccountingDialogs.tsx"),
    "utf8",
  );
  const manager = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/AccountingManager.tsx"),
    "utf8",
  );

  assert.match(dialog, /<FieldSuggestionInput/);
  assert.match(dialog, /suggestions=\{contactOptions\}/);
  assert.match(dialog, /bg-sky-50 text-sky-900/);
  assert.doesNotMatch(
    dialog,
    /<datalist|list="journal-contact-suggestions"/,
    "ต้องใช้รายการป๊อปอัปของธีม ไม่ใช่ datalist ของเบราว์เซอร์ที่พื้นดำ",
  );
  assert.match(dialog, /rememberRecentValue\(CONTACT_HISTORY_KEY, contactName\)/);
  assert.match(manager, /contactSuggestions=\{journalContactSuggestions\}/);
  // ตัวเลือกผู้ติดต่อย้ายไปคำนวณฝั่งเซิร์ฟเวอร์ที่ accounting-payload (ไม่ต้องส่ง journals ทั้งชุด)
  const payload = fs.readFileSync(
    path.resolve(process.cwd(), "src/lib/accounting-payload.ts"),
    "utf8",
  );
  assert.match(payload, /voucher\.sourceType !== "manual"/);
});

test("recent-highlight: aura is wired to remaining accounting sub-views", () => {
  const read = (file: string) =>
    fs.readFileSync(path.resolve(process.cwd(), file), "utf8");

  const vatTab = read("src/components/AccountingVatTab.tsx");
  assert.match(vatTab, /useRecentKeys\("expense"\)/);
  assert.match(vatTab, /recentExpenseKeys\.includes\(`expense-\$\{rec\.id\}`\)/);
  assert.match(
    vatTab,
    /row\.voucher[\s\S]*recentJournalKeys\.includes\(row\.voucher\.id\)[\s\S]*recentExpenseKeys\.includes\(/,
  );

  const calendar = read("src/components/ExpenseUseDateCalendarTab.tsx");
  assert.match(calendar, /useRecentKeys\("expense-month"\)/);
  assert.match(calendar, /recentMonthKeys\.includes\(`month-\$\{ym\}`\)/);
  assert.match(
    calendar,
    /recentExpenseKeys\.includes\(`expense-\$\{rec\.id\}`\)/,
  );

  const expenses = read("src/components/ExpensesManager.tsx");
  assert.match(expenses, /useRecentKeys\("category"\)/);
  assert.match(expenses, /markRecent\("category", `category-\$\{/);
  assert.match(
    expenses,
    /markRecent\("expense-month", `month-\$\{useDate\.slice\(0, 7\)\}`\)/,
  );
  assert.match(
    expenses,
    /recentCategoryKeys\.includes\(`category-\$\{cat\.id\}`\)/,
  );

  const dialogs = read("src/components/AccountingDialogs.tsx");
  assert.match(dialogs, /useRecentKeys\("journal"\)/);
  assert.match(dialogs, /recentJournalKeys\.includes\(m\.voucherId\)/);

  const useDateTab = read("src/components/ExpenseUseDateTab.tsx");
  assert.match(useDateTab, /useRecentKeys\("expense"\)/);
  assert.match(useDateTab, /recentExpenseKeys\.includes\(`expense-\$\{rec\.id\}`\)/);

  const reports = read("src/components/AccountingReportsTab.tsx");
  assert.match(reports, /useRecentKeys\("journal"\)/);
  assert.match(reports, /recentJournalKeys\.includes\(row\.voucher\.id\)/);
  assert.match(reports, /recentJournalKeys\.includes\(v\.id\)/);
});
