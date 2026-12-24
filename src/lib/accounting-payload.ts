import type {
  AccountingOverviewData,
  GeneralLedgerAccountRow,
  JournalVoucher,
} from "./accounting-types";

/** ตัดรายการเดินบัญชียาว ๆ ออกจากผังบัญชีก่อนส่งให้หน้าเว็บ — เปิดบัญชีไหนค่อยดึง movements ผ่าน API */
export function stripAccountMovements(
  accounts: GeneralLedgerAccountRow[],
): GeneralLedgerAccountRow[] {
  return accounts.map((account) =>
    account.movements.length > 0 ? { ...account, movements: [] } : account,
  );
}

/** ข้อมูลตั้งต้นของหน้าบัญชี — เก็บเฉพาะที่ทุกแท็บใช้ร่วมกัน ไม่ส่ง journals ยาว ๆ ไปทุกแท็บ */
export function toLightOverview(
  overview: AccountingOverviewData,
  options: { includeJournals?: boolean } = {},
): AccountingOverviewData {
  return {
    ...overview,
    accounts: stripAccountMovements(overview.accounts),
    journals: options.includeJournals ? overview.journals : [],
  };
}

export interface JournalFormOptions {
  contactSuggestions: string[];
  descriptionSuggestions: string[];
  referenceHistory: Array<{
    referenceNo: string;
    documentNo: string;
    voucherId: string;
  }>;
}

/** ตัวเลือกช่องพิมพ์ในกล่องใบสำคัญ (ผู้ติดต่อ / คำอธิบาย / เลขอ้างอิงที่เคยกรอก) จากใบสำคัญมือ */
export function buildJournalFormOptions(journals: JournalVoucher[]): JournalFormOptions {
  const seenContacts = new Set<string>();
  const contactSuggestions: string[] = [];
  const seenDescriptions = new Set<string>();
  const descriptionSuggestions: string[] = [];
  const referenceHistory: JournalFormOptions["referenceHistory"] = [];

  for (const voucher of journals) {
    if (voucher.sourceType !== "manual") continue;
    if (contactSuggestions.length < 100) {
      const name = voucher.contactName.trim();
      if (name && !seenContacts.has(name)) {
        seenContacts.add(name);
        contactSuggestions.push(name);
      }
    }
    if (descriptionSuggestions.length < 100) {
      const text = voucher.description.trim();
      if (text && !seenDescriptions.has(text)) {
        seenDescriptions.add(text);
        descriptionSuggestions.push(text);
      }
    }
    const ref = voucher.referenceNo.trim();
    if (ref) {
      referenceHistory.push({
        referenceNo: ref,
        documentNo: voucher.documentNo,
        voucherId: voucher.id,
      });
    }
  }

  return { contactSuggestions, descriptionSuggestions, referenceHistory };
}

export interface JournalListFilters {
  book?: string;
  status?: string;
  search?: string;
  sortField?: "date" | "amount";
  sortDir?: "asc" | "desc";
}

/** กรอง/เรียงสมุดรายวันเหมือนที่หน้าจอเคยทำฝั่ง client (ย้ายมาใช้ร่วมกับ API แบ่งหน้า) */
export function filterJournalVouchers(
  journals: JournalVoucher[],
  filters: JournalListFilters = {},
): JournalVoucher[] {
  const book = filters.book || "all";
  const status = filters.status || "all";
  const q = String(filters.search || "").trim().toLowerCase();
  const list = journals.filter((v) => {
    if (book !== "all" && v.journalType !== book) return false;
    if (status !== "all" && v.status !== status) return false;
    if (!q) return true;
    const inHeader =
      v.documentNo.toLowerCase().includes(q) ||
      v.description.toLowerCase().includes(q) ||
      v.contactName.toLowerCase().includes(q) ||
      v.referenceNo.toLowerCase().includes(q);
    if (inHeader) return true;
    return v.lines.some(
      (l) =>
        l.accountCode.toLowerCase().includes(q) ||
        l.accountName.toLowerCase().includes(q) ||
        l.memo.toLowerCase().includes(q),
    );
  });
  const sortField = filters.sortField === "amount" ? "amount" : "date";
  const mul = filters.sortDir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    if (sortField === "amount") {
      return (a.totalDebit - b.totalDebit) * mul;
    }
    const cmp = a.entryDate.localeCompare(b.entryDate);
    if (cmp !== 0) return cmp * mul;
    return a.documentNo.localeCompare(b.documentNo) * mul;
  });
}

/** ยอดรวมเดบิตของใบสำคัญที่กรองแล้ว (ไม่รวม void) สำหรับหัวตารางสมุดรายวัน */
export function sumJournalDebit(journals: JournalVoucher[]): number {
  return (
    Math.round(
      journals
        .filter((j) => j.status !== "void")
        .reduce((s, j) => s + j.totalDebit, 0) * 100,
    ) / 100
  );
}
