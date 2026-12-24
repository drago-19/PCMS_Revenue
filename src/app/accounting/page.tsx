import {
  AccountingManager,
  type MainAccountingTab,
} from "@/components/AccountingManager";
import type { ReportSubTab } from "@/components/AccountingReportsTab";
import type { VatReportSubView } from "@/components/AccountingVatTab";
import type { JournalBookType } from "@/lib/accounting-types";
import {
  getAccountingOverview,
  type JournalVouchersPage,
} from "@/lib/accounting";
import { buildVatTabPayload } from "@/lib/vat-report";
import {
  buildJournalFormOptions,
  filterJournalVouchers,
  sumJournalDebit,
  toLightOverview,
} from "@/lib/accounting-payload";
import { getExpensesOverview } from "@/lib/expenses";
import { getDocumentSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "บริหารบัญชี · บัญชีแยกประเภท สมุดรายวัน รายงานบัญชี และรายจ่าย",
  description:
    "ระบบบริหารบัญชีครบวงจร: บัญชีแยกประเภท 5 หมวดหลัก สมุดรายวัน 5 เล่ม งบทดลอง งบกำไรขาดทุน งบดุล และบิลค่าใช้จ่ายบริษัท",
};

function parseInitialTab(raw?: string): MainAccountingTab {
  if (
    raw === "journals" ||
    raw === "reports" ||
    raw === "vat" ||
    raw === "expenses" ||
    raw === "credit_note"
  ) {
    return raw;
  }
  return "ledger";
}

function parseInitialBook(raw?: string): "all" | JournalBookType {
  if (raw === "JV" || raw === "UV" || raw === "SV" || raw === "PV" || raw === "RV") {
    return raw;
  }
  return "all";
}

function parseInitialReport(raw?: string): ReportSubTab {
  if (
    raw === "trial_balance" ||
    raw === "income_statement" ||
    raw === "balance_sheet" ||
    raw === "movements" ||
    raw === "closing"
  ) {
    return raw;
  }
  return "trial_balance";
}

function parseInitialVat(raw?: string): VatReportSubView {
  if (
    raw === "input_docs" ||
    raw === "pp30_summary" ||
    raw === "pp36_report" ||
    raw === "input_vat" ||
    raw === "output_vat"
  ) {
    return raw;
  }
  return "pp30_summary";
}

function parseInitialExp(raw?: string): "ledger" | "wht" | "table" {
  if (raw === "ledger" || raw === "wht" || raw === "table") {
    return raw;
  }
  return "ledger";
}

export default async function AccountingPage({
  searchParams,
}: {
  searchParams: Promise<{
    period?: string;
    year?: string;
    tab?: string;
    book?: string;
    report?: string;
    vat?: string;
    exp?: string;
  }>;
}) {
  const params = await searchParams;
  const selectedPeriod = params.period || params.year || "all";
  const initialTab = parseInitialTab(params.tab);
  const initialBook = parseInitialBook(params.book);
  const initialReport = parseInitialReport(params.report);
  const initialVat = parseInitialVat(params.vat);
  const initialExp = parseInitialExp(params.exp);
  const expenseYear = /^\d{4}$/.test(selectedPeriod) ? selectedPeriod : "all";

  const [data, expensesData, creditNotesData, settings] = await Promise.all([
    getAccountingOverview(selectedPeriod),
    getExpensesOverview(expenseYear),
    getExpensesOverview(expenseYear, undefined, "credit_note"),
    getDocumentSettings(),
  ]);

  // ส่งเฉพาะข้อมูลแท็บที่เปิด: ตัด movements ของผังบัญชีทุกแท็บ
  // แท็บรายงานส่ง journals เฉพาะเมื่อเปิดแท็บย่อยที่ต้องใช้; แท็บภาษีส่งข้อมูลที่คำนวณแล้วแบบไม่แนบใบสำคัญเต็ม
  const initialJournalsIncluded =
    initialTab === "reports" &&
    (initialReport === "movements" || initialReport === "closing");
  const initialVatData =
    initialTab === "vat"
      ? buildVatTabPayload(data.journals, [
          ...(expensesData.records ?? []),
          ...(creditNotesData.records ?? []),
        ])
      : null;
  const clientData = toLightOverview(data, {
    includeJournals: initialJournalsIncluded,
  });
  const journalOptions = buildJournalFormOptions(data.journals);
  let initialJournalPage: JournalVouchersPage | null = null;
  if (initialTab === "journals") {
    const filtered = filterJournalVouchers(data.journals, {
      book: initialBook,
      status: "all",
      search: "",
      sortField: "date",
      sortDir: "desc",
    });
    const pageSize = 20;
    initialJournalPage = {
      rows: filtered.slice(0, pageSize),
      total: filtered.length,
      totalDebitSum: sumJournalDebit(filtered),
      page: 1,
      pageSize,
      journalCounts: data.journalCounts,
    };
  }

  return (
    <div className="flex flex-col gap-[14px]">
      <AccountingManager
        initialData={clientData}
        expensesData={expensesData}
        creditNotesData={creditNotesData}
        initialPeriod={selectedPeriod}
        initialTab={initialTab}
        initialBook={initialBook}
        initialReport={initialReport}
        initialVat={initialVat}
        initialExp={initialExp}
        seller={settings}
        initialJournalsIncluded={initialJournalsIncluded}
        initialJournalPage={initialJournalPage}
        initialVatData={initialVatData}
        journalOptions={journalOptions}
      />
    </div>
  );
}
