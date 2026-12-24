import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  createManualJournalEntry,
  deleteManualJournalEntry,
  getAccountingOverview,
  resolveJournalYearMonth,
  updateManualJournalEntry,
} from "../src/lib/accounting";
import { ensureSchema, runWithCompany } from "../src/lib/db";
import { buildInputVatRows } from "../src/lib/vat-report";
import type { JournalVoucher } from "../src/lib/accounting-types";

test("tax-month-unset: resolveJournalYearMonth keeps empty month when explicitly unset", () => {
  assert.equal(resolveJournalYearMonth(undefined, "2026-12-15"), "2026-12");
  assert.equal(resolveJournalYearMonth("", "2026-12-15"), "");
  assert.equal(resolveJournalYearMonth("2026-11", "2026-12-15"), "2026-11");
  assert.equal(resolveJournalYearMonth("bad", "2026-12-15"), "2026-12");
});

test("tax-month-unset: input VAT rows do not guess a tax month for unset vouchers", () => {
  const voucher = {
    id: "manual-501",
    documentNo: "JV202612100001",
    journalType: "JV",
    entryDate: "2026-12-10",
    yearMonth: "",
    contactName: "ผู้ขายทดสอบ",
    referenceNo: "INV-UNSET",
    description: "ซื้อของยังไม่เลือกเดือนภาษี",
    remarks: "",
    totalDebit: 107,
    totalCredit: 107,
    status: "approved",
    lines: [
      { accountCode: "51020", accountName: "ค่าใช้จ่าย", debit: 100, credit: 0, memo: "" },
      { accountCode: "17111", accountName: "ภาษีซื้อ 7%", debit: 7, credit: 0, memo: "" },
      { accountCode: "11111", accountName: "เงินสด", debit: 0, credit: 107, memo: "" },
    ],
  } as JournalVoucher;

  const rows = buildInputVatRows([voucher], []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "journal");
  assert.equal(rows[0].yearMonth, "");
});

test("tax-month-unset: dialog has a checkbox to leave the tax month unset", () => {
  const dialog = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/AccountingDialogs.tsx"),
    "utf8",
  );
  assert.match(dialog, /ยังไม่เลือกเดือนที่ใช้ \(ไปกำหนดทีหลังได้\)/);
  assert.match(dialog, /const \[taxMonthUnset, setTaxMonthUnset\]/);
  assert.match(dialog, /taxMonth: taxMonthUnset \? "" : taxMonth/);
  assert.match(
    dialog,
    /voucher\.yearMonth[\s\S]{0,80}: "ยังไม่เลือกเดือนที่ใช้"/,
    "หน้ารายละเอียดใบสำคัญต้องบอกว่าเดือนที่ใช้ภาษียังไม่ถูกเลือก",
  );
});

test("tax-month-unset: VAT month filter offers an ยังไม่เลือกเดือน option", () => {
  const vatTab = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/AccountingVatTab.tsx"),
    "utf8",
  );
  assert.match(vatTab, /const UNSET_MONTH_FILTER = "__unset__"/);
  assert.match(
    vatTab,
    /<SelectItem value=\{UNSET_MONTH_FILTER\}>\s*ยังไม่เลือกเดือน \(/,
  );
  assert.match(vatTab, /inputVatRows\.filter\(\(r\) => !r\.yearMonth\)/);
  assert.match(vatTab, /outputVatRows\.filter\(\(r\) => !r\.yearMonth\)/);
  assert.match(vatTab, /unsetVatRowCount/);
});

test("journal edit: PUT forwards journalType so the document type change is saved", () => {
  const route = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/api/accounting/journals/route.ts"),
    "utf8",
  );
  assert.match(route, /function parseJournalType\(raw: unknown\)/);
  assert.match(route, /journalType: parseJournalType\(body\.journalType\)/);
  assert.match(route, /documentPrefix: parseDocumentPrefix\(body\.documentPrefix\)/);
});

test("tax-month-unset: manual journal saves empty tax month, shows in period range, and can be assigned later", async (t) => {
  try {
    await ensureSchema();
  } catch {
    t.skip("ไม่มี Postgres หรือ credential — ข้าม integration test");
    return;
  }

  await runWithCompany("seeheng", async () => {
    let createdId = 0;
    try {
      const created = await createManualJournalEntry({
        entryDate: "2026-12-15",
        taxMonth: "",
        journalType: "JV",
        documentPrefix: "JV",
        contactName: "ทดสอบยังไม่เลือกเดือนภาษี",
        referenceNo: `T-UNSET-${Date.now()}`.slice(0, 80),
        description: "ทดสอบติ๊กยังไม่เลือกเดือนที่ใช้ภาษี",
        status: "approved",
        lines: [
          { accountCode: "51020", accountName: "ค่าใช้จ่าย", debit: 100, credit: 0, memo: "" },
          { accountCode: "11111", accountName: "เงินสด", debit: 0, credit: 100, memo: "" },
        ],
      });
      createdId = created.dbId || 0;
      assert.ok(createdId > 0);
      assert.equal(created.yearMonth, "");

      // year_month ว่างต้องไม่ทำให้ใบสำคัญหลุดจากตัวกรองงวดแบบช่วงเดือน (fallback เดือนของวันที่เอกสาร)
      const overview = await getAccountingOverview("2026-11_2026-12");
      assert.ok(overview.journals.some((j) => j.id === created.id));
      assert.ok(overview.availableMonths.includes("2026-12"));

      const unsetInOverview = overview.journals.find((j) => j.id === created.id);
      assert.equal(unsetInOverview?.yearMonth, "");

      // กลับมาแก้ไขเพื่อกำหนดเดือนที่ใช้ภาษีทีหลังได้
      const updated = await updateManualJournalEntry(createdId, {
        entryDate: "2026-12-15",
        taxMonth: "2026-11",
        contactName: "ทดสอบยังไม่เลือกเดือนภาษี",
        referenceNo: created.referenceNo,
        description: created.description,
        status: "approved",
        lines: created.lines,
      });
      assert.equal(updated?.yearMonth, "2026-11");
    } finally {
      if (createdId) {
        await deleteManualJournalEntry(createdId);
      }
    }
  });
});
