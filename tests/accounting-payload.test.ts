import assert from "node:assert/strict";
import test from "node:test";
import {
  buildJournalFormOptions,
  filterJournalVouchers,
  stripAccountMovements,
  sumJournalDebit,
  toLightOverview,
} from "../src/lib/accounting-payload";
import {
  buildVatTabPayload,
  inputVatSourceLabel,
} from "../src/lib/vat-report";
import type {
  AccountingOverviewData,
  GeneralLedgerAccountRow,
  JournalVoucher,
} from "../src/lib/accounting-types";

function makeVoucher(
  id: string,
  overrides: Partial<JournalVoucher> = {},
): JournalVoucher {
  return {
    id,
    documentNo: `JV20261201000${id}`,
    journalType: "JV",
    entryDate: "2026-12-01",
    yearMonth: "2026-12",
    contactName: "ผู้ติดต่อ",
    referenceNo: "",
    description: "รายการทดสอบ",
    remarks: "",
    totalDebit: 100,
    totalCredit: 100,
    status: "approved",
    sourceType: "manual",
    lines: [
      {
        accountCode: "11111",
        accountName: "เงินสด",
        debit: 100,
        credit: 0,
        memo: "ทดสอบ",
      },
      {
        accountCode: "31000",
        accountName: "ทุน",
        debit: 0,
        credit: 100,
        memo: "",
      },
    ],
    ...overrides,
  } as JournalVoucher;
}

test("accounting-payload: filterJournalVouchers filters by book/status/search and sorts like the old screen", () => {
  const vouchers = [
    makeVoucher("1", { entryDate: "2026-12-01", totalDebit: 100 }),
    makeVoucher("2", {
      entryDate: "2026-12-03",
      totalDebit: 300,
      journalType: "UV",
      documentNo: "UV202612030001",
    }),
    makeVoucher("3", {
      entryDate: "2026-12-02",
      totalDebit: 200,
      status: "void",
      contactName: "ธนาคารกสิกรไทย",
    }),
  ];

  const byDateDesc = filterJournalVouchers(vouchers, {
    book: "all",
    status: "all",
    search: "",
    sortField: "date",
    sortDir: "desc",
  });
  assert.deepEqual(
    byDateDesc.map((v) => v.id),
    ["2", "3", "1"],
  );

  const uvOnly = filterJournalVouchers(vouchers, { book: "UV" });
  assert.deepEqual(
    uvOnly.map((v) => v.id),
    ["2"],
  );

  const approvedOnly = filterJournalVouchers(vouchers, { status: "approved" });
  assert.deepEqual(
    approvedOnly.map((v) => v.id),
    ["2", "1"],
  );

  const searchContact = filterJournalVouchers(vouchers, { search: "กสิกร" });
  assert.deepEqual(
    searchContact.map((v) => v.id),
    ["3"],
  );

  const searchLine = filterJournalVouchers(vouchers, { search: "เงินสด" });
  assert.equal(searchLine.length, 3);

  const byAmountAsc = filterJournalVouchers(vouchers, {
    sortField: "amount",
    sortDir: "asc",
  });
  assert.deepEqual(
    byAmountAsc.map((v) => v.id),
    ["1", "3", "2"],
  );

  // ยอดรวมเดบิตไม่นับใบที่ยกเลิก
  assert.equal(sumJournalDebit(vouchers), 400);
});

test("accounting-payload: stripAccountMovements removes movements and toLightOverview can omit journals", () => {
  const accounts = [
    {
      id: 1,
      accountCode: "11111",
      accountName: "เงินสด",
      description: "",
      accountType: "asset",
      primaryGroup: "สินทรัพย์หมุนเวียน",
      secondaryGroup: "เงินสด",
      normalBalance: "debit",
      isSystem: true,
      sortOrder: 1,
      totalDebit: 100,
      totalCredit: 0,
      endingBalance: 100,
      movementCount: 1,
      movements: [
        {
          voucherId: "manual-1",
          documentNo: "JV1",
          journalType: "JV",
          entryDate: "2026-12-01",
          contactName: "",
          description: "",
          memo: "",
          debit: 100,
          credit: 0,
          runningBalance: 100,
          status: "approved",
        },
      ],
    },
  ] as unknown as GeneralLedgerAccountRow[];

  const stripped = stripAccountMovements(accounts);
  assert.equal(stripped[0].movements.length, 0);
  assert.equal(stripped[0].movementCount, 1);
  assert.equal(accounts[0].movements.length, 1);

  const overview = {
    selectedYear: "all",
    availableYears: [],
    availableMonths: [],
    accounts,
    journals: [makeVoucher("1")],
    categoryCounts: { all: 1, asset: 1, liability: 0, equity: 0, revenue: 0, expense: 0 },
    journalCounts: { all: 1, JV: 1, UV: 0, SV: 0, PV: 0, RV: 0 },
    summary: {
      totalAssets: 0,
      totalLiabilities: 0,
      totalEquity: 0,
      totalRevenue: 0,
      totalExpense: 0,
      netProfit: 0,
      totalJournalDebit: 0,
      totalJournalCredit: 0,
    },
  } as AccountingOverviewData;

  const withoutJournals = toLightOverview(overview);
  assert.equal(withoutJournals.journals.length, 0);
  assert.equal(withoutJournals.accounts[0].movements.length, 0);

  const withJournals = toLightOverview(overview, { includeJournals: true });
  assert.equal(withJournals.journals.length, 1);
  assert.equal(withJournals.accounts[0].movements.length, 0);
});

test("vat-report: buildVatTabPayload keeps the same rows but strips full vouchers and skips void SV", () => {
  const vouchers = [
    makeVoucher("uv1", {
      journalType: "UV",
      documentNo: "UV202612010001",
      totalDebit: 107,
      totalCredit: 107,
      lines: [
        {
          accountCode: "51020",
          accountName: "ค่าใช้จ่าย",
          debit: 100,
          credit: 0,
          memo: "memo ภายใน",
        },
        {
          accountCode: "17111",
          accountName: "ภาษีซื้อ 7%",
          debit: 7,
          credit: 0,
          memo: "",
        },
        {
          accountCode: "11111",
          accountName: "เงินสด",
          debit: 0,
          credit: 107,
          memo: "",
        },
      ],
    }),
    makeVoucher("sv1", {
      journalType: "SV",
      documentNo: "SV202612-TT",
      channel: "TikTok",
      totalDebit: 107,
      totalCredit: 107,
    }),
    makeVoucher("sv-void", {
      journalType: "SV",
      status: "void",
      documentNo: "SV202612-VOID",
    }),
  ];

  const payload = buildVatTabPayload(vouchers, []);
  assert.equal(payload.svVouchers.length, 1);
  assert.equal(payload.svVouchers[0].id, "sv1");
  assert.equal(payload.inputVatRows.length, 1);
  const row = payload.inputVatRows[0];
  assert.equal(row.vatAmount, 7);
  assert.equal(row.baseAmount, 100);
  assert.equal(inputVatSourceLabel(row), "สมุดรายวันซื้อ UV");
  assert.equal(row.voucher?.id, "uv1");
  assert.equal(row.voucher?.journalType, "UV");
  assert.equal(row.voucher?.documentNo, "UV202612010001");
  assert.equal(
    "lines" in (row.voucher as unknown as Record<string, unknown>),
    false,
    "payload แท็บภาษีต้องไม่แนบ lines ของใบสำคัญเต็ม",
  );
});

test("accounting-payload: buildJournalFormOptions derives suggestions and reference history from manual vouchers", () => {
  const vouchers = [
    makeVoucher("1", {
      contactName: " ธนาคารกสิกรไทย ",
      description: "จ่ายค่าธรรมเนียม",
      referenceNo: "REF-001",
      documentNo: "JV202612010001",
    }),
    makeVoucher("2", {
      contactName: "ธนาคารกสิกรไทย",
      description: "จ่ายค่าธรรมเนียม",
      referenceNo: "",
      documentNo: "JV202612010002",
    }),
    makeVoucher("3", {
      contactName: "กรมสรรพากร",
      description: "ปิดภาษี",
      referenceNo: "REF-001",
      documentNo: "JV202612010003",
    }),
    makeVoucher("4", {
      sourceType: "sales",
      contactName: "แพลตฟอร์ม TikTok",
      description: "ยอดขายอัตโนมัติ",
      referenceNo: "AUTO",
    }),
  ];

  const options = buildJournalFormOptions(vouchers);
  assert.deepEqual(options.contactSuggestions, [
    "ธนาคารกสิกรไทย",
    "กรมสรรพากร",
  ]);
  assert.deepEqual(options.descriptionSuggestions, [
    "จ่ายค่าธรรมเนียม",
    "ปิดภาษี",
  ]);
  assert.deepEqual(
    options.referenceHistory.map((r) => r.referenceNo),
    ["REF-001", "REF-001"],
  );
  assert.equal(options.referenceHistory[0].documentNo, "JV202612010001");
});
