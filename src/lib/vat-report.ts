import type { JournalVoucher } from "./accounting-types";
import type { ExpenseRecord } from "./expense-math";

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export interface InputVatVoucher {
  id: string;
  dbId?: number;
  journalType: string;
  documentNo: string;
  status: JournalVoucher["status"];
  entryDate: string;
  yearMonth: string;
  contactName: string;
  description: string;
  referenceNo: string;
  totalDebit: number;
  totalCredit: number;
}

export interface InputVatRow {
  id: string;
  /** journal = มาจากสมุดรายวันซื้อ (UV) หรือสมุดรายวันทั่วไป (JV) ที่มีบรรทัด 17111, expense = บิลค่าใช้จ่ายที่ยังไม่มีใบสำคัญ UV */
  source: "journal" | "expense";
  yearMonth: string;
  entryDate: string;
  documentNo: string;
  taxInvoiceNo: string;
  vendorName: string;
  vendorTaxId: string;
  categoryLabel: string;
  baseAmount: number;
  vatAmount: number;
  voucher?: InputVatVoucher;
  record?: ExpenseRecord;
}

/** ป้าย "ที่มา" ของรายการภาษีซื้อ — long = ข้อความเต็มสำหรับ CSV */
/** ข้อมูลที่ส่งให้แท็บภาษี — ไม่แนบใบสำคัญเต็มทุกใบ (ลด payload จาก 574 KB เหลือ ~252 KB) */
export interface VatTabPayload {
  svVouchers: JournalVoucher[];
  inputVatRows: InputVatRow[];
}

/** คัดเฉพาะฟิลด์อ้างอิงของใบสำคัญสำหรับรายการภาษีซื้อ — เปิดใบสำคัญเต็มเมื่อคลิกผ่าน API รายใบ */
function toInputVatVoucher(v: InputVatVoucher): InputVatVoucher {
  return {
    id: v.id,
    dbId: v.dbId,
    journalType: v.journalType,
    documentNo: v.documentNo,
    status: v.status,
    entryDate: v.entryDate,
    yearMonth: v.yearMonth,
    contactName: v.contactName,
    description: v.description,
    referenceNo: v.referenceNo,
    totalDebit: v.totalDebit,
    totalCredit: v.totalCredit,
  };
}

export function buildVatTabPayload(
  journals: JournalVoucher[],
  expenseRecords: ExpenseRecord[],
): VatTabPayload {
  const svVouchers = journals.filter(
    (j) => j.journalType === "SV" && j.status !== "void",
  );
  const inputVatRows = buildInputVatRows(journals, expenseRecords).map((row) =>
    row.voucher ? { ...row, voucher: toInputVatVoucher(row.voucher) } : row,
  );
  return { svVouchers, inputVatRows };
}

export function inputVatSourceLabel(
  row: Pick<InputVatRow, "source" | "voucher">,
  long = false,
): string {
  if (row.source !== "journal") return "บิลค่าใช้จ่าย";
  const isJv = row.voucher?.journalType === "JV";
  if (long) return isJv ? "สมุดรายวันทั่วไป (JV)" : "สมุดรายวันซื้อ (UV)";
  return isJv ? "สมุดรายวันทั่วไป JV" : "สมุดรายวันซื้อ UV";
}

/**
 * รายการภาษีซื้อ 7% (บัญชี 17111) สำหรับรายงานภาษีซื้อ ภ.พ.30
 * ใช้สมุดรายวันซื้อ (UV) และสมุดรายวันทั่วไป (JV) ที่มีบรรทัด 17111 เป็นแหล่งหลัก — บิลค่าใช้จ่ายที่ไม่มีใบสำคัญ UV (เช่น ปิดสมุดรายวันอัตโนมัติ)
 * ยังแสดงเป็นรายการจากบิลเพื่อไม่ให้ภาษีซื้อหาย
 */
export function buildInputVatRows(
  journals: JournalVoucher[],
  expenseRecords: ExpenseRecord[],
): InputVatRow[] {
  const rows: InputVatRow[] = [];
  const coveredExpenseIds = new Set<number>();
  const recordsById = new Map<number, ExpenseRecord>();
  const recordsByUvDocNo = new Map<string, ExpenseRecord>();
  for (const rec of expenseRecords) {
    recordsById.set(rec.id, rec);
    const rawSuffix = rec.documentNo.replace(/^(EXP|CN)/i, "");
    recordsByUvDocNo.set(
      rec.recordKind === "credit_note"
        ? `UVCN${rawSuffix}`
        : `UV${rawSuffix}`,
      rec,
    );
  }

  for (const voucher of journals) {
    if (
      (voucher.journalType !== "UV" && voucher.journalType !== "JV") ||
      voucher.status === "void"
    ) {
      continue;
    }
    const vat = round2(
      voucher.lines
        .filter((l) => l.accountCode.trim() === "17111")
        .reduce(
          (s, l) => s + (Number(l.debit) || 0) - (Number(l.credit) || 0),
          0,
        ),
    );
    if (vat === 0) continue;
    const base =
      vat > 0
        ? round2(Math.max(0, voucher.totalDebit - vat))
        : round2(-Math.max(0, voucher.totalCredit + vat));
    const linkedMatch = /^uv-(\d+)$/.exec(voucher.id);
    const rec = linkedMatch
      ? recordsById.get(Number(linkedMatch[1]))
      : recordsByUvDocNo.get(voucher.documentNo);
    if (rec) coveredExpenseIds.add(rec.id);

    const expenseLine = voucher.lines.find(
      (l) =>
        l.accountCode.trim() !== "17111" &&
        (vat > 0 ? (Number(l.debit) || 0) > 0 : (Number(l.credit) || 0) > 0),
    );
    rows.push({
      id: `${voucher.journalType === "JV" ? "jv" : "uv"}-${voucher.id}`,
      source: "journal",
      // ใบสำคัญที่ติ๊ก "ยังไม่เลือกเดือนที่ใช้" มี yearMonth = "" — ห้ามเดาเป็นเดือนวันที่เอกสาร
      // ไม่งั้นรายการจะถูกจัดเข้า ภ.พ.30 ผิดงวดก่อนผู้ใช้เลือกเดือนเอง
      yearMonth: voucher.yearMonth,
      entryDate: voucher.entryDate,
      documentNo: voucher.documentNo,
      taxInvoiceNo: rec?.taxInvoiceNo || voucher.referenceNo || "",
      vendorName: rec?.vendorName || voucher.contactName || voucher.description,
      vendorTaxId: rec?.vendorTaxId || "",
      categoryLabel: rec
        ? `${rec.categoryAccountCode} ${rec.categoryName}`.trim()
        : expenseLine
          ? `${expenseLine.accountCode} ${expenseLine.accountName}`.trim()
          : voucher.description,
      baseAmount: base,
      vatAmount: vat,
      voucher,
      record: rec,
    });
  }

  for (const rec of expenseRecords) {
    if (rec.paymentStatus === "void") continue;
    if (coveredExpenseIds.has(rec.id)) continue;
    const sign = rec.recordKind === "credit_note" ? -1 : 1;
    const vat = round2(sign * rec.vatAmount);
    if (vat === 0) continue;
    const base = round2(
      sign * (rec.subtotalAmount || rec.amount - rec.vatAmount),
    );
    rows.push({
      id: `exp-${rec.id}`,
      source: "expense",
      yearMonth: rec.yearMonth || rec.entryDate.slice(0, 7),
      entryDate: rec.entryDate,
      documentNo: rec.documentNo,
      taxInvoiceNo: rec.taxInvoiceNo || "",
      vendorName: rec.vendorName || rec.title,
      vendorTaxId: rec.vendorTaxId || "",
      categoryLabel: `${rec.categoryAccountCode} ${rec.categoryName}`.trim(),
      baseAmount: base,
      vatAmount: vat,
      record: rec,
    });
  }

  rows.sort((a, b) => {
    const cmp = b.entryDate.localeCompare(a.entryDate);
    if (cmp !== 0) return cmp;
    return b.documentNo.localeCompare(a.documentNo);
  });
  return rows;
}
