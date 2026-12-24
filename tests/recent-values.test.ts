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
