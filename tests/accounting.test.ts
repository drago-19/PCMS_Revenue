import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateAccountEndingBalance,
  createChartOfAccount,
  createManualJournalEntry,
  deleteChartOfAccount,
  deleteManualJournalEntry,
  getAccountingOverview,
  getJournalVoucherById,
  inferAccountTypeFromCode,
  invalidateAccountingCache,
  listChartOfAccounts,
  parseAccountingPeriodFilter,
  splitSalesVoucherAmounts,
  updateChartOfAccount,
  updateManualJournalEntry,
  updateManualJournalStatus,
  validateJournalEntryLines,
} from "../src/lib/accounting";
import { ensureSchema, query, runWithCompany } from "../src/lib/db";
import {
  createExpenseCategory,
  createExpenseRecord,
  deleteExpenseCategory,
  deleteExpenseRecord,
} from "../src/lib/expenses";
import { buildInputVatRows, inputVatSourceLabel } from "../src/lib/vat-report";
import type { JournalVoucher } from "../src/lib/accounting-types";

test("accounting: buildInputVatRows pulls 17111 from UV journals and falls back to expense bills without UV", () => {
  const uvVoucher = {
    id: "manual-99",
    documentNo: "UV202608120001",
    journalType: "UV",
    entryDate: "2026-08-12",
    yearMonth: "2026-08",
    contactName: "TikTok Shop",
    referenceNo: "INV-001",
    description: "ค่าธรรมเนียม",
    remarks: "",
    totalDebit: 27.69,
    totalCredit: 27.69,
    status: "approved",
    lines: [
      { accountCode: "53010.03", accountName: "ค่านายหน้า", debit: 25.88, credit: 0, memo: "" },
      { accountCode: "17111", accountName: "ภาษีซื้อ 7%", debit: 1.81, credit: 0, memo: "" },
      { accountCode: "21390", accountName: "ค่าใช้จ่ายค้างจ่าย", debit: 0, credit: 27.69, memo: "" },
    ],
  } as JournalVoucher;
  const rows = buildInputVatRows([uvVoucher], [
    {
      id: 10,
      documentNo: "EXP202609020001",
      entryDate: "2026-09-02",
      useDate: "",
      yearMonth: "2026-09",
      categoryId: 1,
      categoryName: "การตลาด",
      categoryAccountCode: "51020.01",
      categoryColor: "rose",
      title: "ค่าโฆษณา",
      amount: 250,
      subtotalAmount: 233.64,
      vatType: "exclude",
      vatAmount: 16.36,
      whtRate: 0,
      whtAmount: 0,
      netPaidAmount: 250,
      vendorName: "Shopee",
      vendorTaxId: "0105558019581",
      taxInvoiceNo: "TI-002",
      paymentStatus: "paid",
      paymentMethod: "transfer",
      attachmentUrl: null,
      attachmentName: null,
      note: null,
      createdAt: "",
      updatedAt: "",
      items: [],
    } as never,
  ]);
  assert.equal(rows.length, 2);
  const fromJournal = rows.find((r) => r.source === "journal");
  assert.ok(fromJournal);
  assert.equal(fromJournal?.yearMonth, "2026-08");
  assert.equal(fromJournal?.baseAmount, 25.88);
  assert.equal(fromJournal?.vatAmount, 1.81);
  const fromExpense = rows.find((r) => r.source === "expense");
  assert.ok(fromExpense);
  assert.equal(fromExpense?.yearMonth, "2026-09");
  assert.equal(fromExpense?.baseAmount, 233.64);
  assert.equal(fromExpense?.vatAmount, 16.36);
});

test("accounting: buildInputVatRows includes JV vouchers with 17111 and labels them as JV", () => {
  const jv = {
    id: "manual-376",
    documentNo: "JV202607210001",
    journalType: "JV",
    entryDate: "2026-07-21",
    yearMonth: "2026-08",
    contactName: "ธนาคารทิสโก้ บมจ.",
    referenceNo: "7198434",
    description: "เครื่องพิมพ์ INKJET (SL DTG-X2S)",
    remarks: "",
    totalDebit: 798650.68,
    totalCredit: 798650.68,
    status: "approved",
    lines: [
      { accountCode: "12613", accountName: "เครื่องพิมพ์ SL DTG-X2S", debit: 731775.7, credit: 0, memo: "" },
      { accountCode: "17113", accountName: "ดอกเบี้ยเช่าซื้อรอตัดบัญชี", debit: 52150.58, credit: 0, memo: "" },
      { accountCode: "17111", accountName: "ภาษีซื้อ 7%", debit: 14724.4, credit: 0, memo: "" },
      { accountCode: "21210.01", accountName: "เจ้าหนี้-ธนาคารทิสโก้", debit: 0, credit: 573577.68, memo: "" },
      { accountCode: "11111", accountName: "เงินสดในมือ", debit: 0, credit: 225073, memo: "" },
    ],
  } as JournalVoucher;
  const rows = buildInputVatRows([jv], []);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].vatAmount.toFixed(2)), 14724.4);
  assert.equal(Number(rows[0].baseAmount.toFixed(2)), 783926.28);
  assert.equal(inputVatSourceLabel(rows[0]), "สมุดรายวันทั่วไป JV");
  assert.equal(inputVatSourceLabel(rows[0], true), "สมุดรายวันทั่วไป (JV)");
  const voidRows = buildInputVatRows([{ ...jv, status: "void" } as JournalVoucher], []);
  assert.equal(voidRows.length, 0);
});

test("accounting: pure helpers validate double-entry journal lines and ending balances accurately", () => {
  // 1. Account type inference from code prefix
  assert.equal(inferAccountTypeFromCode("11121.01"), "asset");
  assert.equal(inferAccountTypeFromCode("21210"), "liability");
  assert.equal(inferAccountTypeFromCode("31000"), "equity");
  assert.equal(inferAccountTypeFromCode("41010.01"), "revenue");
  assert.equal(inferAccountTypeFromCode("53031.01"), "expense");

  // 2. Ending balance calculation (Debit normal vs Credit normal)
  assert.equal(calculateAccountEndingBalance("debit", 200000, 34605), 165395);
  assert.equal(calculateAccountEndingBalance("credit", 5000, 57470), 52470);

  // 3. Balanced journal lines pass validation
  const balanced = validateJournalEntryLines([
    {
      accountCode: "11121.01",
      accountName: "กสิกรไทย",
      debit: 165395,
      credit: 0,
      memo: "ยอดยกมา",
    },
    {
      accountCode: "32000",
      accountName: "กำไรสะสม",
      debit: 0,
      credit: 165395,
      memo: "ยอดยกมา",
    },
  ]);
  assert.equal(balanced.valid, true);
  assert.equal(balanced.totalDebit, 165395);
  assert.equal(balanced.totalCredit, 165395);
  assert.equal(balanced.diff, 0);

  // 4. Unbalanced journal lines fail validation
  const unbalanced = validateJournalEntryLines([
    {
      accountCode: "11121.01",
      accountName: "กสิกรไทย",
      debit: 10000,
      credit: 0,
      memo: "",
    },
    {
      accountCode: "32000",
      accountName: "กำไรสะสม",
      debit: 0,
      credit: 9500,
      memo: "",
    },
  ]);
  assert.equal(unbalanced.valid, false);
  assert.equal(unbalanced.diff, 500);

  // 5. Period filter parser supports single month, year, month range, and date range
  assert.deepEqual(parseAccountingPeriodFilter("all"), {
    mode: "all",
    raw: "all",
  });
  assert.deepEqual(parseAccountingPeriodFilter("2026"), {
    mode: "year",
    raw: "2026",
    start: "2026",
    end: "2026",
  });
  assert.deepEqual(parseAccountingPeriodFilter("2026-10"), {
    mode: "month",
    raw: "2026-10",
    start: "2026-10",
    end: "2026-10",
  });
  assert.deepEqual(parseAccountingPeriodFilter("2026-08_2026-10"), {
    mode: "month_range",
    raw: "2026-08_2026-10",
    start: "2026-08",
    end: "2026-10",
  });
  assert.deepEqual(parseAccountingPeriodFilter("2026-01-01_2026-03-31"), {
    mode: "date_range",
    raw: "2026-01-01_2026-03-31",
    start: "2026-01-01",
    end: "2026-03-31",
  });
});

test("accounting: splitSalesVoucherAmounts แยกภาษีขาย 7% (27111) ออกจากรายได้ขายสินค้า และยอดรวมสมดุล", () => {
  const s = splitSalesVoucherAmounts(1337860.16, 1183);
  assert.equal(s.grossRevenue, 1339043.16);
  assert.equal(s.outputVat, 87600.95);
  assert.equal(s.salesRevenue, 1250259.21);
  assert.equal(s.compensationRevenue, 1183);
  assert.equal(
    Math.round((s.salesRevenue + s.compensationRevenue + s.outputVat) * 100) / 100,
    s.grossRevenue,
  );

  // รายได้ขายสินค้าไม่พอตัดภาษี (มีแต่เงินชดเชย) → ตัดจากเงินชดเชย ไม่ให้รายได้ขายสินค้าติดลบ
  const compOnly = splitSalesVoucherAmounts(0, 1183);
  assert.equal(compOnly.salesRevenue, 0);
  assert.equal(compOnly.outputVat, 77.39);
  assert.equal(compOnly.compensationRevenue, 1105.61);
});

test("accounting: ใบสำคัญขายอัตโนมัติ (SV) มีบรรทัดเครดิต 27111 ภาษีขาย 7% และเดบิต=เครดิตเสมอ", async (t) => {
  try {
    await ensureSchema();
  } catch {
    t.skip("ไม่มี Postgres หรือ credential — ข้าม integration test");
    return;
  }

  await runWithCompany("seeheng", async () => {
    const imports = await query<{ id: number }>(
      `SELECT id FROM imports ORDER BY id LIMIT 1`,
    );
    if (imports.length === 0) {
      t.skip("ไม่มีไฟล์นำเข้าใน schema seeheng — ข้าม integration test");
      return;
    }
    const importId = imports[0].id;
    const month = "2031-07";
    const tag = `TEST-SV-VAT-${Date.now()}`;
    try {
      await query(
        `INSERT INTO transactions (import_id, external_id, transaction_type, is_order, created_date, paid_date, currency,
           income, fee_total, adjustment, payout, checks_json, warnings_json, normalized_json, channel,
           order_code, product_detail, created_at)
         VALUES ($1, $2, 'คำสั่งซื้อ', 1, $3, $3, 'THB', 1070, 0, 0, 1000, '[]', '[]', '{}'::jsonb, 'TikTok', $4, 'SKU · item × 1', now())`,
        [importId, `${tag}-ORDER`, `${month}-15`, `OC-${tag}`],
      );
      await query(
        `INSERT INTO transactions (import_id, external_id, transaction_type, is_order, created_date, paid_date, currency,
           income, fee_total, adjustment, payout, checks_json, warnings_json, normalized_json, channel,
           created_at)
         VALUES ($1, $2, 'การชดเชยจากแพลตฟอร์ม', 0, $3, $3, 'THB', 0, 0, 0, 118.3, '[]', '[]', '{}'::jsonb, 'TikTok', now())`,
        [importId, `${tag}-COMP`, `${month}-15`],
      );
      invalidateAccountingCache();

      const overview = await getAccountingOverview(month);
      const sv = overview.journals.find((j) => j.id === `sv-${month}-TikTok`);
      assert.ok(sv, "ต้องมีใบสำคัญขาย SV อัตโนมัติของงวดทดสอบ");

      const line = (code: string) => sv!.lines.find((l) => l.accountCode === code);
      // gross = 1070 + 118.30 = 1188.30 · ภาษีขาย = 1188.30 × 7/107 = 77.74
      assert.equal(line("11311")?.debit, 1188.3);
      assert.equal(line("41010.01")?.credit, 992.26);
      assert.equal(line("42010")?.credit, 118.3);
      assert.equal(line("27111")?.credit, 77.74);
      assert.equal(sv!.totalDebit, sv!.totalCredit);
      assert.equal(sv!.totalDebit, 1188.3);
    } finally {
      await query(`DELETE FROM transactions WHERE external_id LIKE $1`, [`${tag}%`]);
      invalidateAccountingCache();
    }
  });
});

test("accounting: ชื่อบัญชีในบรรทัดใบสำคัญตามผังบัญชีล่าสุด (เปลี่ยนชื่อผังแล้วใบเก่า/ใบใหม่ตรงกัน)", async (t) => {
  try {
    await ensureSchema();
  } catch {
    t.skip("ไม่มี Postgres หรือ credential — ข้าม integration test");
    return;
  }

  await runWithCompany("seeheng", async () => {
    const coa = await listChartOfAccounts();
    const bank = coa.find((a) => a.accountCode === "11121.01");
    assert.ok(bank, "ต้องมีบัญชี 11121.01 ในผังบัญชี");
    const renameInput = (name: string) => ({
      accountCode: bank!.accountCode,
      accountName: name,
      description: bank!.description,
      accountType: bank!.accountType,
      primaryGroup: bank!.primaryGroup,
      secondaryGroup: bank!.secondaryGroup,
      normalBalance: bank!.normalBalance,
    });
    const renamedName = `${bank!.accountName} · TEST`;
    let journalId = 0;
    try {
      // บันทึกจากฟอร์มที่ส่งชื่อเก่ามา → ต้องเก็บ/คืนชื่อปัจจุบันจากผังบัญชี
      const created = await createManualJournalEntry({
        entryDate: "2026-12-27",
        journalType: "JV",
        documentPrefix: "JV",
        description: "ทดสอบชื่อบัญชีตามผังบัญชี",
        status: "approved",
        lines: [
          {
            accountCode: "11121.01",
            accountName: "กสิกรไทย · ชื่อเก่าที่ฝังในฟอร์ม",
            debit: 100,
            credit: 0,
            memo: "ทดสอบ",
          },
          {
            accountCode: "31000",
            accountName: "ชื่อเก่า 31000",
            debit: 0,
            credit: 100,
            memo: "ทดสอบ",
          },
        ],
      });
      journalId = created.dbId || 0;
      assert.equal(
        created.lines.find((l) => l.accountCode === "11121.01")?.accountName,
        bank!.accountName,
      );

      // เปลี่ยนชื่อในผังบัญชี → ใบสำคัญที่บันทึกไว้ต้องแสดงชื่อใหม่ทั้งรายการรวมและรายใบ
      await updateChartOfAccount(bank!.id, renameInput(renamedName));
      const overview = await getAccountingOverview("2026-12");
      const saved = overview.journals.find((j) => j.id === `manual-${journalId}`);
      assert.equal(
        saved?.lines.find((l) => l.accountCode === "11121.01")?.accountName,
        renamedName,
      );
      const single = await getJournalVoucherById(`manual-${journalId}`, "2026-12");
      assert.equal(
        single?.lines.find((l) => l.accountCode === "11121.01")?.accountName,
        renamedName,
      );
    } finally {
      await updateChartOfAccount(bank!.id, renameInput(bank!.accountName)).catch(
        () => {},
      );
      if (journalId > 0) {
        await deleteManualJournalEntry(journalId).catch(() => {});
      }
    }
  });
});

test("accounting: chart_of_accounts seeding, custom COA CRUD, manual JV/OP creation, and General Ledger aggregation", async (t) => {
  try {
    await ensureSchema();
  } catch {
    t.skip("ไม่มี Postgres หรือ credential — ข้าม integration test");
    return;
  }

  await runWithCompany("seeheng", async () => {
    let customAccountId = 0;
    let manualJournalDbId = 0;

    try {
      // 1. Seed & list standard 5-category Chart of Accounts
      const coa = await listChartOfAccounts();
      assert.ok(coa.length >= 30, "ต้องมีผังบัญชีมาตรฐานอย่างน้อย 30 บัญชีครบ 5 หมวด");
      assert.ok(coa.some((a) => a.accountCode === "11111" && a.accountType === "asset"));
      assert.ok(coa.some((a) => a.accountCode === "11121.01" && a.accountType === "asset"));
      assert.ok(coa.some((a) => a.accountCode === "21210" && a.accountType === "liability"));
      assert.ok(coa.some((a) => a.accountCode === "31000" && a.accountType === "equity"));
      assert.ok(coa.some((a) => a.accountCode === "41010.01" && a.accountType === "revenue"));
      assert.ok(coa.some((a) => a.accountCode === "51020" && a.accountType === "expense"));

      // 2. Add a custom account in COA
      const customCode = `11129.${Date.now().toString().slice(-4)}`;
      const createdAcc = await createChartOfAccount({
        accountCode: customCode,
        accountName: "บัญชีธนาคารทดสอบระบบ",
        accountType: "asset",
        primaryGroup: "สินทรัพย์หมุนเวียน",
        secondaryGroup: "เงินสดและรายการเทียบเท่าเงินสด",
        description: "สำหรับทดสอบระบบบัญชีแยกประเภท",
      });
      customAccountId = createdAcc.id;
      assert.equal(createdAcc.accountCode, customCode);
      assert.equal(createdAcc.isSystem, false);

      // 3. Create a manual Opening Balance Journal Entry (OP...)
      const voucher = await createManualJournalEntry({
        entryDate: "2026-01-01",
        journalType: "JV",
        documentPrefix: "OP",
        contactName: "ยอดยกมาต้นงวดทดสอบ",
        description: "ทดสอบตั้งยอดยกมาต้นปี 2026",
        lines: [
          {
            accountCode: customCode,
            accountName: "บัญชีธนาคารทดสอบระบบ",
            debit: 50000,
            credit: 0,
            memo: "ฝากเงินต้นงวด",
          },
          {
            accountCode: "31000",
            accountName: "ทุนจดทะเบียนชำระแล้ว",
            debit: 0,
            credit: 50000,
            memo: "ทุนจดทะเบียนต้นงวด",
          },
        ],
      });
      manualJournalDbId = voucher.dbId || 0;
      assert.ok(voucher.documentNo.startsWith("OP20260101"));
      assert.equal(voucher.totalDebit, 50000);
      assert.equal(voucher.totalCredit, 50000);

      // 4. Verify General Ledger Overview reflects the movement and balances
      const overview = await getAccountingOverview("2026");
      assert.equal(overview.selectedYear, "2026");
      const targetLedger = overview.accounts.find(
        (a) => a.accountCode === customCode,
      );
      assert.ok(targetLedger, "ต้องพบบัญชีที่สร้างใหม่ในตารางบัญชีแยกประเภท");
      assert.equal(targetLedger.totalDebit, 50000);
      assert.equal(targetLedger.totalCredit, 0);
      assert.equal(targetLedger.endingBalance, 50000);
      assert.equal(targetLedger.movementCount, 1);
      assert.equal(targetLedger.movements[0].runningBalance, 50000);

      // Verify total journal Debit == Credit across the entire overview
      assert.equal(
        overview.summary.totalJournalDebit,
        overview.summary.totalJournalCredit,
        "ผลรวมเดบิตและเครดิตของสมุดรายวันทั้งหมดต้องเท่ากันเสมอ",
      );

      // 5. Test editing manual journal entry & changing status (FlowAccount parity)
      const updatedVoucher = await updateManualJournalEntry(manualJournalDbId, {
        entryDate: "2026-01-05",
        journalType: "RV",
        documentPrefix: "RV",
        contactName: "ลูกค้าโอนเงิน",
        referenceNo: "REF-RV-001",
        description: "แก้ไขเป็นสมุดรายวันรับ RV",
        remarks: "ทดสอบแก้ไขสมุดรายวัน",
        status: "pending",
        lines: [
          {
            accountCode: customCode,
            accountName: "บัญชีธนาคารทดสอบระบบ",
            debit: 75000,
            credit: 0,
            memo: "รับเงินฝากเพิ่ม",
          },
          {
            accountCode: "31000",
            accountName: "ทุนจดทะเบียนชำระแล้ว",
            debit: 0,
            credit: 75000,
            memo: "ทุนจดทะเบียนเพิ่ม",
          },
        ],
      });
      assert.ok(updatedVoucher);
      assert.equal(updatedVoucher.journalType, "RV");
      assert.equal(updatedVoucher.status, "pending");
      assert.equal(updatedVoucher.totalDebit, 75000);
      assert.equal(updatedVoucher.remarks, "ทดสอบแก้ไขสมุดรายวัน");

      await updateManualJournalStatus(manualJournalDbId, "approved");
      const overviewAfterEdit = await getAccountingOverview("2026");
      const editedInOverview = overviewAfterEdit.journals.find(
        (j) => j.dbId === manualJournalDbId,
      );
      assert.ok(editedInOverview);
      assert.equal(editedInOverview.status, "approved");
      assert.equal(editedInOverview.totalDebit, 75000);
    } finally {
      if (manualJournalDbId > 0) {
        await deleteManualJournalEntry(manualJournalDbId).catch(() => {});
      }
      if (customAccountId > 0) {
        await deleteChartOfAccount(customAccountId).catch(() => {});
      }
    }
  });

  // Verify dragon19 (public schema) also gets its own isolated COA seeded even after seeheng ran first
  await runWithCompany("dragon19", async () => {
    const d19Overview = await getAccountingOverview("all");
    assert.ok(
      d19Overview.accounts.length >= 30,
      "dragon19 ต้องมีผังบัญชีครบ 5 หมวดแยกอิสระจาก seeheng",
    );
    assert.equal(
      d19Overview.summary.totalJournalDebit,
      d19Overview.summary.totalJournalCredit,
    );
  });
});

test("accounting: bill paid immediately credits cash/bank in UV with no 21210 payable and no auto PV", async (t) => {
  try {
    await ensureSchema();
  } catch {
    t.skip("ไม่มี Postgres หรือ credential — ข้าม integration test");
    return;
  }

  await runWithCompany("seeheng", async () => {
    let catId = 0;
    const recordIds: number[] = [];
    try {
      const cat = await createExpenseCategory(
        `ค่าทดสอบบิลจ่ายทันที_${Date.now()}`,
        "rose",
        "51020.99",
      );
      catId = cat.id;

      // 1. บิลจ่ายเงินสดทันที → UV เครดิตเงินสด 11111 ตรง ๆ ไม่มี 21210 และไม่มี PV อัตโนมัติ
      const cashBill = await createExpenseRecord({
        entryDate: "2026-12-19",
        categoryId: catId,
        title: "ถุงลิ้นทดสอบ",
        amount: 1680,
        vatType: "exclude",
        paymentStatus: "paid",
        paymentMethod: "cash",
        vendorName: "ผู้ขายทดสอบ",
      });
      recordIds.push(cashBill.id);

      const overview = await getAccountingOverview("2026-12");
      const cashUv = overview.journals.find((j) => j.id === `uv-${cashBill.id}`);
      assert.ok(cashUv, "บิลจ่ายเงินสดต้องมีใบ UV อัตโนมัติ");
      assert.ok(
        !cashUv!.lines.some((l) => l.accountCode === "21210"),
        "บิลจ่ายทันทีต้องไม่ผ่านบัญชี 21210 เจ้าหนี้การค้า",
      );
      const cashCredit = cashUv!.lines.find((l) => l.credit > 0);
      assert.equal(cashCredit?.accountCode, "11111");
      assert.equal(cashCredit?.credit, 1797.6);
      assert.equal(
        overview.journals.find((j) => j.id === `pv-${cashBill.id}`),
        undefined,
        "บิลจ่ายทันทีต้องไม่มี PV อัตโนมัติ",
      );

      // 2. บิลโอนพร้อมหัก ณ ที่จ่าย 3% → เครดิตธนาคาร = ยอดสุทธิที่จ่ายจริง + เครดิต 27120 = ภาษีหัก
      const transferBill = await createExpenseRecord({
        entryDate: "2026-12-19",
        categoryId: catId,
        title: "ค่าบริการทดสอบ",
        amount: 1000,
        vatType: "exclude",
        whtRate: 3,
        paymentStatus: "paid",
        paymentMethod: "transfer",
        vendorName: "ผู้ให้บริการทดสอบ",
      });
      recordIds.push(transferBill.id);

      const overview2 = await getAccountingOverview("2026-12");
      const transferUv = overview2.journals.find(
        (j) => j.id === `uv-${transferBill.id}`,
      );
      assert.ok(transferUv);
      const bankCredit = transferUv!.lines.find(
        (l) => l.accountCode === "11121.01",
      );
      const whtCredit = transferUv!.lines.find(
        (l) => l.accountCode === "27120",
      );
      assert.equal(bankCredit?.credit, 1040);
      assert.equal(whtCredit?.credit, 30);
      assert.equal(
        transferUv!.lines.reduce((s, l) => s + l.debit, 0).toFixed(2),
        transferUv!.lines.reduce((s, l) => s + l.credit, 0).toFixed(2),
      );
      assert.equal(
        overview2.journals.find((j) => j.id === `pv-${transferBill.id}`),
        undefined,
      );

      // 3. บิลค้างจ่าย (accrued) → ยังเครดิต 21210 ตามเดิม
      const accruedBill = await createExpenseRecord({
        entryDate: "2026-12-19",
        categoryId: catId,
        title: "บิลค้างจ่ายทดสอบ",
        amount: 500,
        vatType: "none",
        paymentStatus: "pending",
        paymentMethod: "accrued",
        vendorName: "ผู้ขายค้างจ่าย",
      });
      recordIds.push(accruedBill.id);

      const overview3 = await getAccountingOverview("2026-12");
      const accruedUv = overview3.journals.find(
        (j) => j.id === `uv-${accruedBill.id}`,
      );
      assert.ok(accruedUv);
      const payableCredit = accruedUv!.lines.find(
        (l) => l.accountCode === "21210",
      );
      assert.equal(payableCredit?.credit, 500);
    } finally {
      for (const id of recordIds) {
        await deleteExpenseRecord(id).catch(() => {});
      }
      if (catId > 0) {
        await deleteExpenseCategory(catId).catch(() => {});
      }
    }
  });
});
