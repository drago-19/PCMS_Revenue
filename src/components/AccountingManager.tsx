"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BookOpenTextIcon,
  CalendarIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileBarChart2Icon,
  FileMinusIcon,
  FolderKanbanIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  ReceiptIcon,
  ScaleIcon,
  SearchIcon,
  Settings2Icon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  AccountLedgerDetailDialog,
  CreateManualJournalDialog,
  JournalVoucherDetailDialog,
  ManageChartOfAccountDialog,
  type InitialJournalDraft,
} from "@/components/AccountingDialogs";
import {
  AccountingReportsTab,
  type ReportSubTab,
} from "@/components/AccountingReportsTab";
import {
  AccountingVatTab,
  type VatReportSubView,
} from "@/components/AccountingVatTab";
import { ExpensesManager } from "@/components/ExpensesManager";
import { ExpenseVoucherDialog } from "@/components/ExpenseVoucherDialog";
import { Badge } from "@/components/ui/badge";
import { PrimaryTabGrid, SectionTabs } from "@/components/SectionTabs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { JournalVouchersPage } from "@/lib/accounting";
import {
  RECENT_AURA_CLASS,
  RECENT_AURA_ROW_CLASS,
  markRecent,
  useRecentKeys,
} from "@/lib/recent-highlight";
import type { JournalFormOptions } from "@/lib/accounting-payload";
import type {
  InputVatVoucher,
  VatTabPayload,
} from "@/lib/vat-report";
import {
  ACCOUNT_TYPE_META,
  JOURNAL_BOOK_META,
  type AccountType,
  type AccountingOverviewData,
  type GeneralLedgerAccountRow,
  type JournalBookType,
  type JournalVoucher,
} from "@/lib/accounting-types";
import type {
  ExpenseRecord,
  ExpensesOverviewData,
} from "@/lib/expense-math";
import {
  formatBaht,
  formatThaiDate,
  formatThaiMonthYearShort,
  THAI_MONTHS_ABBR,
} from "@/lib/format";
import type { SellerInfo } from "@/lib/seller";
import { cn } from "@/lib/utils";

export type MainAccountingTab =
  | "ledger"
  | "journals"
  | "reports"
  | "vat"
  | "expenses"
  | "credit_note";
type AccountCategoryFilter = "all" | AccountType;
type JournalBookFilter = "all" | JournalBookType;

function downloadCsvFile(filename: string, csvContent: string) {
  const bom = "\uFEFF";
  const blob = new Blob([bom + csvContent], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** อัปเดต URL ให้ตรงแท็บปัจจุบัน โดยไม่ให้ Next วิ่งไปเรนเดอร์หน้าใหม่ */
function syncAccountingTabUrl(tab: MainAccountingTab) {
  if (typeof window === "undefined") return;
  const sp = new URLSearchParams(window.location.search);
  if (tab === "ledger") sp.delete("tab");
  else sp.set("tab", tab);
  const qs = sp.toString();
  window.history.replaceState(null, "", qs ? `/accounting?${qs}` : "/accounting");
}

/** ปุ่มสถานะใบสำคัญในตารางสมุดรายวัน — แสดงป้ายเบา ๆ ก่อน ค่อยสร้าง Select เฉพาะแถวที่คลิก (ลดการ mount Select ครบ 20 แถวพร้อมกัน) */
function JournalStatusControl({
  voucher,
  editingId,
  onEditingIdChange,
  onUpdateStatus,
}: {
  voucher: JournalVoucher;
  editingId: string | null;
  onEditingIdChange: (id: string | null) => void;
  onUpdateStatus: (
    dbId: number,
    status: "approved" | "pending" | "void",
  ) => void;
}) {
  const statusLabel =
    voucher.status === "approved"
      ? "อนุมัติแล้ว"
      : voucher.status === "pending"
        ? "รอดำเนินการ"
        : "ยกเลิก";
  const pillTone =
    voucher.status === "approved"
      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
      : voucher.status === "pending"
        ? "border-amber-200 bg-amber-50 text-amber-800"
        : "border-slate-200 bg-slate-100 text-slate-600";
  const dotTone =
    voucher.status === "approved"
      ? "bg-emerald-500"
      : voucher.status === "pending"
        ? "bg-amber-500"
        : "bg-slate-400";

  if (editingId !== voucher.id) {
    return (
      <button
        type="button"
        aria-label={`เปลี่ยนสถานะเอกสาร ${voucher.documentNo}`}
        onClick={() => onEditingIdChange(voucher.id)}
        className={cn(
          "inline-flex h-8 min-h-8 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-bold",
          pillTone,
        )}
      >
        <span className={cn("size-2 rounded-full", dotTone)} />
        {statusLabel}
      </button>
    );
  }

  return (
    <Select
      open
      value={voucher.status}
      onOpenChange={(open) => {
        if (!open) onEditingIdChange(null);
      }}
      onValueChange={(val) => {
        onEditingIdChange(null);
        if (voucher.dbId) {
          onUpdateStatus(voucher.dbId, val as "approved" | "pending" | "void");
        }
      }}
    >
      <SelectTrigger
        aria-label={`เปลี่ยนสถานะเอกสาร ${voucher.documentNo}`}
        className={cn(
          "h-8 min-h-8 w-[132px] rounded-full border px-2.5 text-[11.5px] font-bold",
          pillTone,
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="approved">อนุมัติแล้ว</SelectItem>
        <SelectItem value="pending">รอดำเนินการ</SelectItem>
        <SelectItem value="void">ยกเลิก</SelectItem>
      </SelectContent>
    </Select>
  );
}

const THAI_SHORT_MONTHS = THAI_MONTHS_ABBR;

function formatThaiYearMonth(ym: string): string {
  return formatThaiMonthYearShort(ym);
}

function formatAccountingPeriodLabel(period: string): string {
  if (!period || period === "all") return "ทุกช่วงเวลา";
  if (/^\d{4}$/.test(period)) return `ปี ${period}`;
  if (/^\d{4}-\d{2}$/.test(period)) return formatThaiYearMonth(period);
  const mRange = /^(\d{4}-\d{2})_(\d{4}-\d{2})$/.exec(period);
  if (mRange) {
    return `${formatThaiYearMonth(mRange[1])} - ${formatThaiYearMonth(mRange[2])}`;
  }
  const dRange = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(period);
  if (dRange) {
    return `${formatThaiDate(dRange[1])} - ${formatThaiDate(dRange[2])}`;
  }
  return period;
}

function FlowAccountPeriodPopover({
  selectedPeriod,
  availableYears,
  availableMonths,
  isPending,
  onSelectPeriod,
}: {
  selectedPeriod: string;
  availableYears: string[];
  availableMonths: string[];
  isPending: boolean;
  onSelectPeriod: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<
    "main" | "month" | "year" | "fiscal" | "range"
  >("main");
  const [pickerYear, setPickerYear] = useState<number>(() => {
    if (/^\d{4}/.test(selectedPeriod)) {
      return Number(selectedPeriod.slice(0, 4));
    }
    const latestYm = availableMonths[0];
    return latestYm ? Number(latestYm.slice(0, 4)) : new Date().getFullYear();
  });
  const [rangeStart, setRangeStart] = useState<string>(() => {
    const m = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(selectedPeriod);
    return m ? m[1] : `${new Date().getFullYear()}-01-01`;
  });
  const [rangeEnd, setRangeEnd] = useState<string>(() => {
    const m = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(selectedPeriod);
    return m ? m[2] : new Date().toISOString().slice(0, 10);
  });

  const applyPeriod = (val: string) => {
    onSelectPeriod(val);
    setOpen(false);
    setView("main");
  };

  // Reference anchor based on latest available data month or current date
  const anchorYm =
    availableMonths[0] || new Date().toISOString().slice(0, 7);
  const [anchorYrNum, anchorMoNum] = anchorYm.split("-").map(Number);

  const shiftYearMonth = (yr: number, mo: number, deltaMonths: number) => {
    const d = new Date(yr, mo - 1 + deltaMonths, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  };

  const thisMonthYm = shiftYearMonth(anchorYrNum, anchorMoNum, 0);
  const prevMonthYm = shiftYearMonth(anchorYrNum, anchorMoNum, -1);
  const last3StartYm = shiftYearMonth(anchorYrNum, anchorMoNum, -2);
  const last12StartYm = shiftYearMonth(anchorYrNum, anchorMoNum, -11);
  const thisYearStr = String(anchorYrNum);
  const prevYearStr = String(anchorYrNum - 1);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setView("main");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={isPending}
          aria-label="เลือกช่วงเวลาวันที่"
          className="inline-flex h-10 min-h-[40px] w-full max-w-full min-w-0 items-center justify-center gap-2 whitespace-nowrap rounded-[10px] border border-sky-300 bg-sky-50/70 px-3.5 text-[13px] font-bold text-sky-700 shadow-xs transition-colors hover:bg-sky-100/70 disabled:opacity-60 lg:w-auto"
        >
          {isPending ? (
            <Loader2Icon className="size-4 animate-spin text-sky-600" />
          ) : (
            <CalendarIcon className="size-4 text-sky-600" />
          )}
          <span className="truncate">วันที่: {formatAccountingPeriodLabel(selectedPeriod)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[330px] p-0">
        {view === "main" ? (
          <div className="flex flex-col">
            {/* ทางลัด (Shortcuts) */}
            <div className="p-3.5">
              <div className="mb-2.5 text-[12px] font-semibold text-muted-foreground">
                ทางลัด
              </div>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => applyPeriod(thisMonthYm)}
                  className={cn(
                    "min-h-9 rounded-lg border px-2 py-1.5 text-[12px] font-semibold transition-colors",
                    selectedPeriod === thisMonthYm
                      ? "border-sky-600 bg-sky-50 text-sky-700"
                      : "border-border bg-background text-foreground hover:bg-muted/60",
                  )}
                >
                  เดือนนี้
                </button>
                <button
                  type="button"
                  onClick={() => applyPeriod(prevMonthYm)}
                  className={cn(
                    "min-h-9 rounded-lg border px-2 py-1.5 text-[12px] font-semibold transition-colors",
                    selectedPeriod === prevMonthYm
                      ? "border-sky-600 bg-sky-50 text-sky-700"
                      : "border-border bg-background text-foreground hover:bg-muted/60",
                  )}
                >
                  เดือนที่แล้ว
                </button>
                <button
                  type="button"
                  onClick={() => applyPeriod(`${last3StartYm}_${thisMonthYm}`)}
                  className={cn(
                    "min-h-9 rounded-lg border px-2 py-1.5 text-[12px] font-semibold transition-colors",
                    selectedPeriod === `${last3StartYm}_${thisMonthYm}`
                      ? "border-sky-600 bg-sky-50 text-sky-700"
                      : "border-border bg-background text-foreground hover:bg-muted/60",
                  )}
                >
                  3 เดือนล่าสุด
                </button>
                <button
                  type="button"
                  onClick={() => applyPeriod(`${last12StartYm}_${thisMonthYm}`)}
                  className={cn(
                    "min-h-9 rounded-lg border px-2 py-1.5 text-[12px] font-semibold transition-colors",
                    selectedPeriod === `${last12StartYm}_${thisMonthYm}`
                      ? "border-sky-600 bg-sky-50 text-sky-700"
                      : "border-border bg-background text-foreground hover:bg-muted/60",
                  )}
                >
                  12 เดือนล่าสุด
                </button>
                <button
                  type="button"
                  onClick={() => applyPeriod(thisYearStr)}
                  className={cn(
                    "min-h-9 rounded-lg border px-2 py-1.5 text-[12px] font-semibold transition-colors",
                    selectedPeriod === thisYearStr
                      ? "border-sky-600 bg-sky-50 text-sky-700"
                      : "border-border bg-background text-foreground hover:bg-muted/60",
                  )}
                >
                  ปีนี้
                </button>
                <button
                  type="button"
                  onClick={() => applyPeriod(prevYearStr)}
                  className={cn(
                    "min-h-9 rounded-lg border px-2 py-1.5 text-[12px] font-semibold transition-colors",
                    selectedPeriod === prevYearStr
                      ? "border-sky-600 bg-sky-50 text-sky-700"
                      : "border-border bg-background text-foreground hover:bg-muted/60",
                  )}
                >
                  ปีที่แล้ว
                </button>
              </div>
            </div>

            {/* กำหนดเอง (Custom) */}
            <div className="border-t border-border px-3.5 py-2.5">
              <div className="mb-1.5 text-[12px] font-semibold text-muted-foreground">
                กำหนดเอง
              </div>
              <div className="flex flex-col">
                <button
                  type="button"
                  onClick={() => setView("month")}
                  className="flex min-h-10 items-center justify-between rounded-lg px-2 py-2 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <CalendarIcon className="size-4 text-muted-foreground" />
                    เลือกเดือน
                  </span>
                  <ChevronRightIcon className="size-4 text-muted-foreground" />
                </button>
                <button
                  type="button"
                  onClick={() => setView("year")}
                  className="flex min-h-10 items-center justify-between rounded-lg px-2 py-2 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <CalendarIcon className="size-4 text-muted-foreground" />
                    เลือกปี
                  </span>
                  <ChevronRightIcon className="size-4 text-muted-foreground" />
                </button>
                <button
                  type="button"
                  onClick={() => setView("fiscal")}
                  className="flex min-h-10 items-center justify-between rounded-lg px-2 py-2 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <CalendarIcon className="size-4 text-muted-foreground" />
                    เลือกปีงบประมาณ
                  </span>
                  <ChevronRightIcon className="size-4 text-muted-foreground" />
                </button>
                <button
                  type="button"
                  onClick={() => setView("range")}
                  className="flex min-h-10 items-center justify-between rounded-lg px-2 py-2 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <CalendarIcon className="size-4 text-muted-foreground" />
                    กำหนดช่วงวันที่
                  </span>
                  <ChevronRightIcon className="size-4 text-muted-foreground" />
                </button>
              </div>
            </div>

            {/* ล้าง (Clear) */}
            <div className="border-t border-border px-3.5 py-2.5">
              <button
                type="button"
                onClick={() => applyPeriod("all")}
                className="text-[13px] font-bold text-sky-600 hover:text-sky-700 hover:underline"
              >
                ล้าง
              </button>
            </div>
          </div>
        ) : view === "month" ? (
          <div className="p-3.5">
            <div className="mb-3 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setView("main")}
                className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-sky-700 hover:underline"
              >
                <ChevronLeftIcon className="size-4" />
                กลับ
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="ปีก่อนหน้า"
                  onClick={() => setPickerYear((y) => y - 1)}
                  className="rounded p-1 hover:bg-muted"
                >
                  <ChevronLeftIcon className="size-4" />
                </button>
                <span className="font-mono text-[13.5px] font-bold">
                  {pickerYear}
                </span>
                <button
                  type="button"
                  aria-label="ปีถัดไป"
                  onClick={() => setPickerYear((y) => y + 1)}
                  className="rounded p-1 hover:bg-muted"
                >
                  <ChevronRightIcon className="size-4" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {THAI_SHORT_MONTHS.map((mLabel, idx) => {
                const ym = `${pickerYear}-${String(idx + 1).padStart(2, "0")}`;
                const hasData = availableMonths.includes(ym);
                const isSelected = selectedPeriod === ym;
                return (
                  <button
                    key={ym}
                    type="button"
                    onClick={() => applyPeriod(ym)}
                    className={cn(
                      "flex min-h-9 flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-[12px] font-semibold transition-colors",
                      isSelected
                        ? "border-sky-600 bg-sky-600 text-white"
                        : hasData
                          ? "border-sky-200 bg-sky-50/50 text-foreground hover:bg-sky-100/60"
                          : "border-border bg-background text-muted-foreground hover:bg-muted/50",
                    )}
                  >
                    <span>{mLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : view === "year" || view === "fiscal" ? (
          <div className="p-3.5">
            <div className="mb-3 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setView("main")}
                className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-sky-700 hover:underline"
              >
                <ChevronLeftIcon className="size-4" />
                กลับ
              </button>
              <span className="text-[12.5px] font-bold text-foreground">
                {view === "fiscal" ? "เลือกปีงบประมาณ" : "เลือกปี"}
              </span>
            </div>
            <div className="flex flex-col gap-1.5">
              {Array.from(
                new Set([
                  ...availableYears,
                  String(new Date().getFullYear()),
                  String(new Date().getFullYear() - 1),
                ]),
              )
                .sort((a, b) => b.localeCompare(a))
                .map((yr) => (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => applyPeriod(yr)}
                    className={cn(
                      "flex min-h-9 items-center justify-between rounded-lg border px-3 py-2 text-[13px] font-semibold transition-colors",
                      selectedPeriod === yr
                        ? "border-sky-600 bg-sky-600 text-white"
                        : "border-border bg-background text-foreground hover:bg-muted/60",
                    )}
                  >
                    <span>
                      {view === "fiscal"
                        ? `ปีงบประมาณ ${yr} (1 ม.ค. - 31 ธ.ค. ${yr})`
                        : `ปี ${yr}`}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        ) : (
          <div className="p-3.5">
            <div className="mb-3 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setView("main")}
                className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-sky-700 hover:underline"
              >
                <ChevronLeftIcon className="size-4" />
                กลับ
              </button>
              <span className="text-[12.5px] font-bold text-foreground">
                กำหนดช่วงวันที่
              </span>
            </div>
            <div className="space-y-2.5">
              <div>
                <label className="mb-1 block text-[11.5px] font-semibold text-muted-foreground">
                  ตั้งแต่วันที่
                </label>
                <Input
                  type="date"
                  value={rangeStart}
                  onChange={(e) => setRangeStart(e.target.value)}
                  className="h-9 font-mono text-[12.5px]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] font-semibold text-muted-foreground">
                  ถึงวันที่
                </label>
                <Input
                  type="date"
                  value={rangeEnd}
                  onChange={(e) => setRangeEnd(e.target.value)}
                  className="h-9 font-mono text-[12.5px]"
                />
              </div>
              <Button
                type="button"
                onClick={() => {
                  if (rangeStart && rangeEnd) {
                    applyPeriod(`${rangeStart}_${rangeEnd}`);
                  }
                }}
                className="w-full bg-sky-600 text-[12.5px] font-bold text-white hover:bg-sky-700"
              >
                ตกลง
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

const EMPTY_EXPENSES_DATA: ExpensesOverviewData = {
  categories: [],
  rows: [],
  records: [],
  missingUseDateRecords: [],
  useDateMonths: [],
  ledgerStats: {
    totalRecordsCount: 0,
    paidCount: 0,
    paidAmount: 0,
    pendingCount: 0,
    pendingAmount: 0,
    voidCount: 0,
    vatRecordCount: 0,
    vatInputTotal: 0,
    whtRecordCount: 0,
    whtTotal: 0,
  },
  totalStats: {
    totalPlatformPayout: 0,
    totalExpenses: 0,
    netRemaining: 0,
    profitMarginPercent: null,
    monthsCount: 0,
  },
  availableYears: [],
};

export function AccountingManager({
  initialData: initialDataProp,
  expensesData = EMPTY_EXPENSES_DATA,
  creditNotesData = EMPTY_EXPENSES_DATA,
  initialPeriod,
  initialTab = "ledger",
  initialBook = "all",
  initialReport = "trial_balance",
  initialVat = "pp30_summary",
  initialExp = "ledger",
  seller,
  initialJournalsIncluded = false,
  initialJournalPage = null,
  initialVatData = null,
  journalOptions,
}: {
  initialData: AccountingOverviewData;
  expensesData?: ExpensesOverviewData;
  creditNotesData?: ExpensesOverviewData;
  initialPeriod: string;
  initialTab?: MainAccountingTab;
  initialBook?: JournalBookFilter;
  initialReport?: ReportSubTab;
  initialVat?: VatReportSubView;
  initialExp?: "ledger" | "wht" | "table";
  seller?: SellerInfo;
  /** แท็บที่เปิดตอนโหลดมี journals ทั้งชุดมาด้วยหรือไม่ (reports) */
  initialJournalsIncluded?: boolean;
  initialJournalPage?: JournalVouchersPage | null;
  /** ข้อมูลภาษีที่คำนวณจากเซิร์ฟเวอร์ (แท็บ vat) — ไม่แนบใบสำคัญเต็ม */
  initialVatData?: VatTabPayload | null;
  journalOptions?: JournalFormOptions;
}) {
  const [initialData, setInitialData] = useState(initialDataProp);
  const [journalsLoaded, setJournalsLoaded] = useState(initialJournalsIncluded);
  const [vatData, setVatData] = useState<VatTabPayload | null>(
    initialVatData ?? null,
  );
  const [vatDataError, setVatDataError] = useState<string | null>(null);
  const [vatDataLoading, setVatDataLoading] = useState(false);
  const vatRequestSeq = useRef(0);
  // เมื่อ props ใหม่มาถึง (router.refresh/push) ต้องล้างแคชแท็บภาษีเก่า
  // ไม่งั้นสร้าง/แก้ใบสำคัญจากแท็บอื่นแล้วกลับมาแท็บภาษีจะเห็นข้อมูลชุดเดิม
  useEffect(() => {
    setInitialData(initialDataProp);
    setJournalsLoaded(initialJournalsIncluded);
    setVatData(null);
    setVatDataError(null);
  }, [initialDataProp, initialJournalsIncluded]);
  useEffect(() => {
    if (initialVatData) {
      setVatData(initialVatData);
      setVatDataError(null);
    }
  }, [initialVatData]);
  const safeExpensesData = expensesData ?? EMPTY_EXPENSES_DATA;
  const safeCreditNotesData = creditNotesData ?? EMPTY_EXPENSES_DATA;
  const allExpenseAndCreditRecords = [
    ...(safeExpensesData.records ?? []),
    ...(safeCreditNotesData.records ?? []),
  ];
  // ตัวเลือกช่องพิมพ์ในกล่องใบสำคัญ — เซิร์ฟเวอร์คำนวณส่งมาเล็ก ๆ แทนการส่ง journals ทั้งชุด
  const journalContactSuggestions = journalOptions?.contactSuggestions ?? [];
  const journalDescriptionSuggestions =
    journalOptions?.descriptionSuggestions ?? [];
  const journalReferenceHistory = journalOptions?.referenceHistory ?? [];
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [activeTab, setActiveTab] = useState<MainAccountingTab>(initialTab);
  const [selectedPeriod, setSelectedPeriod] = useState<string>(
    initialPeriod || "all",
  );
  const [categoryFilter, setCategoryFilter] =
    useState<AccountCategoryFilter>("all");
  const [journalBookFilter, setJournalBookFilter] =
    useState<JournalBookFilter>(initialBook);
  const [reportSubTab, setReportSubTab] = useState<ReportSubTab>(initialReport);
  const [vatSubView, setVatSubView] = useState<VatReportSubView>(initialVat);
  const [expSubView, setExpSubView] = useState<"ledger" | "wht" | "table">(
    initialExp,
  );
  const [searchQuery, setSearchQuery] = useState("");

  // Sorting, status filter, selection & pagination states (FlowAccount parity)
  const [ledgerSortField, setLedgerSortField] = useState<"code" | "balance">("code");
  const [ledgerSortDir, setLedgerSortDir] = useState<"asc" | "desc">("asc");
  const [selectedAccountCodes, setSelectedAccountCodes] = useState<Set<string>>(
    () => new Set(),
  );
  const [ledgerPageSize, setLedgerPageSize] = useState<number>(50);
  const [ledgerPage, setLedgerPage] = useState<number>(1);

  const [journalStatusFilter, setJournalStatusFilter] = useState<
    "all" | "approved" | "pending" | "void"
  >("all");
  const [journalSortField, setJournalSortField] = useState<"date" | "amount">(
    "date",
  );
  const [journalSortDir, setJournalSortDir] = useState<"asc" | "desc">("desc");
  const [selectedJournalIds, setSelectedJournalIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [journalPageSize, setJournalPageSize] = useState<number>(20);
  const [journalPage, setJournalPage] = useState<number>(1);
  const [journalList, setJournalList] = useState<JournalVouchersPage | null>(
    initialJournalPage,
  );
  const [journalListLoading, setJournalListLoading] = useState(false);
  const [journalReloadTick, setJournalReloadTick] = useState(0);
  const recentJournalKeys = useRecentKeys("journal");
  const recentAccountKeys = useRecentKeys("account");
  const [journalStatusEditingId, setJournalStatusEditingId] = useState<
    string | null
  >(null);
  const journalRequestSeq = useRef(0);
  const skipInitialJournalFetch = useRef(Boolean(initialJournalPage));
  const [tabDataLoading, setTabDataLoading] = useState(false);
  const [tabDataError, setTabDataError] = useState<string | null>(null);
  const fullRequestSeq = useRef(0);

  useEffect(() => {
    setSelectedPeriod(initialPeriod);
  }, [initialPeriod]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setJournalBookFilter(initialBook);
  }, [initialBook]);

  useEffect(() => {
    setReportSubTab(initialReport);
  }, [initialReport]);

  useEffect(() => {
    setVatSubView(initialVat);
  }, [initialVat]);

  useEffect(() => {
    setExpSubView(initialExp);
  }, [initialExp]);

  useEffect(() => {
    function handleAccountingNav(event: Event) {
      const custom = event as CustomEvent<{
        tab?: MainAccountingTab;
        book?: JournalBookFilter;
        report?: ReportSubTab;
        vat?: VatReportSubView;
        exp?: "ledger" | "wht" | "table";
      }>;
      const detail = custom.detail;
      if (!detail) return;
      if (detail.tab) {
        setActiveTab(detail.tab);
        syncAccountingTabUrl(detail.tab);
      }
      if (detail.book) setJournalBookFilter(detail.book);
      if (detail.report) setReportSubTab(detail.report);
      if (detail.vat) setVatSubView(detail.vat);
      if (detail.exp) setExpSubView(detail.exp);
      // เปลี่ยนแท็บจากเมนูข้างแล้วกลับขึ้นบนสุด กันหน้าจอกระโดดค้างตำแหน่งเลื่อนเดิม
      window.scrollTo({ top: 0 });
    }
    window.addEventListener("pcms:accounting-nav", handleAccountingNav);
    return () => {
      window.removeEventListener("pcms:accounting-nav", handleAccountingNav);
    };
  }, []);

  // Dialog states
  const [selectedAccount, setSelectedAccount] =
    useState<GeneralLedgerAccountRow | null>(null);
  const [accountMovementsLoading, setAccountMovementsLoading] = useState(false);
  const accountMovementsSeq = useRef(0);

  // เปิดรายละเอียดบัญชี: ผังบัญชีถูกตัด movements ออกเพื่อลดข้อมูลต้นทาง จึงดึงรายการเดินบัญชีของบัญชีนั้นจาก API
  const openAccountDetail = async (acc: GeneralLedgerAccountRow) => {
    const seq = ++accountMovementsSeq.current;
    setSelectedAccount({ ...acc, movements: acc.movements ?? [] });
    setAccountMovementsLoading(true);
    try {
      const sp = new URLSearchParams({
        period: selectedPeriod || "all",
        code: acc.accountCode,
      });
      const res = await fetch(`/api/accounting/account-movements?${sp.toString()}`);
      const json = (await res.json()) as {
        movements?: GeneralLedgerAccountRow["movements"];
      };
      if (seq !== accountMovementsSeq.current) return;
      if (res.ok && json.movements) {
        setSelectedAccount((prev) =>
          prev && prev.accountCode === acc.accountCode
            ? { ...prev, movements: json.movements! }
            : prev,
        );
      }
    } catch {
      // แสดงเป็นไม่มีรายการเดินบัญชีถ้าดึงไม่สำเร็จ
    } finally {
      if (seq === accountMovementsSeq.current) setAccountMovementsLoading(false);
    }
  };
  const [editingCoaAccount, setEditingCoaAccount] =
    useState<GeneralLedgerAccountRow | null>(null);
  const [selectedVoucher, setSelectedVoucher] =
    useState<JournalVoucher | null>(null);
  const [createJvOpen, setCreateJvOpen] = useState(false);
  const [initialJvDraft, setInitialJvDraft] =
    useState<InitialJournalDraft | null>(null);
  const [manageCoaOpen, setManageCoaOpen] = useState(false);
  const [vatVoucherRecord, setVatVoucherRecord] =
    useState<ExpenseRecord | null>(null);
  const [vatEditRecord, setVatEditRecord] = useState<ExpenseRecord | null>(
    null,
  );

  async function openVoucherById(voucherId: string): Promise<void> {
    try {
      const sp = new URLSearchParams({
        id: voucherId,
        period: selectedPeriod || "all",
      });
      const res = await fetch(`/api/accounting/voucher?${sp.toString()}`);
      const json = (await res.json()) as {
        voucher?: JournalVoucher;
        error?: string;
      };
      if (!res.ok || !json.voucher) {
        throw new Error(json.error || "ไม่พบใบสำคัญนี้");
      }
      setSelectedVoucher(json.voucher);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "ไม่สามารถเปิดใบสำคัญได้",
      );
    }
  }

  const handleOpenEditAccount = (acc: GeneralLedgerAccountRow) => {
    setEditingCoaAccount(acc);
    setManageCoaOpen(true);
  };

  const handleOpenRecordEntryForAccount = (acc: GeneralLedgerAccountRow) => {
    const contraAccount =
      acc.accountCode === "31000"
        ? { code: "11121.01", name: "กสิกรไทย (บัญชีกระแสรายวัน/ออมทรัพย์หลัก)" }
        : { code: "31000", name: "ทุนจดทะเบียนชำระแล้ว" };
    setInitialJvDraft({
      documentPrefix: acc.accountType === "asset" ? "OP" : "JV",
      entryDate: new Date().toISOString().slice(0, 10),
      description: `ตั้งยอดยกมา / บันทึกรายการ ${acc.accountCode} ${acc.accountName}`,
      lines: [
        {
          accountCode: acc.accountCode,
          accountName: acc.accountName,
          debit: 0,
          credit: 0,
          memo: `รายการบัญชี ${acc.accountName}`,
        },
        {
          accountCode: contraAccount.code,
          accountName: contraAccount.name,
          debit: 0,
          credit: 0,
          memo: "บัญชีคู่ตรงข้าม",
        },
      ],
    });
    setCreateJvOpen(true);
  };

  const handlePeriodChange = (nextPeriod: string) => {
    setSelectedPeriod(nextPeriod);
    setJournalList(null);
    setTabDataError(null);
    if (activeTab !== "vat") setVatData(null);
    if (activeTab === "journals") setJournalPage(1);
    startTransition(() => {
      const sp = new URLSearchParams(
        typeof window !== "undefined" ? window.location.search : "",
      );
      if (nextPeriod === "all") {
        sp.delete("period");
      } else {
        sp.set("period", nextPeriod);
      }
      if (activeTab === "ledger") sp.delete("tab");
      else sp.set("tab", activeTab);
      const qs = sp.toString();
      router.push(qs ? `/accounting?${qs}` : "/accounting", { scroll: false });
    });
  };

  const handleTabChange = (next: MainAccountingTab) => {
    setActiveTab(next);
    syncAccountingTabUrl(next);
  };

  const refreshData = () => {
    if (activeTab === "vat") {
      startTransition(() => {
        void loadVatData(selectedPeriod);
        void loadShellOnly(selectedPeriod);
      });
      return;
    }
    if (activeTab === "reports") {
      setVatData(null);
      setVatDataError(null);
      void loadFullOverview(selectedPeriod);
      return;
    }
    if (activeTab === "journals") {
      setVatData(null);
      setVatDataError(null);
      setJournalReloadTick((tick) => tick + 1);
      startTransition(() => {
        void loadShellOnly(selectedPeriod);
      });
      return;
    }
    setVatData(null);
    setVatDataError(null);
    startTransition(() => {
      router.refresh();
    });
  };

  // Filtered Chart of Accounts / General Ledger rows
  const filteredAccounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = initialData.accounts.filter((acc) => {
      if (categoryFilter !== "all" && acc.accountType !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        acc.accountCode.toLowerCase().includes(q) ||
        acc.accountName.toLowerCase().includes(q) ||
        acc.description.toLowerCase().includes(q) ||
        acc.primaryGroup.toLowerCase().includes(q) ||
        acc.secondaryGroup.toLowerCase().includes(q) ||
        ACCOUNT_TYPE_META[acc.accountType].label.toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      const mul = ledgerSortDir === "asc" ? 1 : -1;
      if (ledgerSortField === "balance") {
        return (a.endingBalance - b.endingBalance) * mul;
      }
      return a.accountCode.localeCompare(b.accountCode) * mul;
    });
  }, [
    initialData.accounts,
    categoryFilter,
    searchQuery,
    ledgerSortField,
    ledgerSortDir,
  ]);

  const totalLedgerPages = Math.max(
    1,
    ledgerPageSize > 0
      ? Math.ceil(filteredAccounts.length / ledgerPageSize)
      : 1,
  );
  const safeLedgerPage = Math.min(ledgerPage, totalLedgerPages);
  const pagedAccounts = useMemo(() => {
    if (ledgerPageSize <= 0) return filteredAccounts;
    const start = (safeLedgerPage - 1) * ledgerPageSize;
    return filteredAccounts.slice(start, start + ledgerPageSize);
  }, [filteredAccounts, safeLedgerPage, ledgerPageSize]);

  // รายการสมุดรายวันดึงทีละหน้าจากเซิร์ฟเวอร์ (ไม่โหลดทั้ง 579 ใบมารอที่หน้าเว็บ)
  function buildJournalQuery(page: number, pageSize: number): URLSearchParams {
    return new URLSearchParams({
      period: selectedPeriod || "all",
      book: journalBookFilter,
      status: journalStatusFilter,
      search: searchQuery.trim(),
      sortField: journalSortField,
      sortDir: journalSortDir,
      page: String(page),
      pageSize: String(pageSize),
    });
  }

  async function fetchJournalPage(
    page: number,
    pageSize: number,
  ): Promise<JournalVouchersPage> {
    const sp = buildJournalQuery(page, pageSize);
    const res = await fetch(`/api/accounting/journals?${sp.toString()}`);
    const json = (await res.json()) as {
      data?: JournalVouchersPage;
      error?: string;
    };
    if (!res.ok || !json.data) {
      throw new Error(json.error || "โหลดรายการสมุดรายวันไม่สำเร็จ");
    }
    return json.data;
  }

  async function loadJournalList(): Promise<void> {
    const seq = ++journalRequestSeq.current;
    setJournalListLoading(true);
    try {
      const data = await fetchJournalPage(journalPage, journalPageSize);
      if (seq !== journalRequestSeq.current) return;
      setJournalList(data);
      setInitialData((prev) => ({
        ...prev,
        journalCounts: data.journalCounts,
      }));
    } catch (err) {
      if (seq === journalRequestSeq.current) {
        toast.error(
          err instanceof Error ? err.message : "โหลดรายการสมุดรายวันไม่สำเร็จ",
        );
        setJournalList((prev) =>
          prev ?? {
            rows: [],
            total: 0,
            totalDebitSum: 0,
            page: 1,
            pageSize: journalPageSize,
            journalCounts: {
              all: 0,
              JV: 0,
              UV: 0,
              SV: 0,
              PV: 0,
              RV: 0,
            },
          },
        );
      }
    } finally {
      if (seq === journalRequestSeq.current) setJournalListLoading(false);
    }
  }

  async function fetchFullOverview(
    period: string,
  ): Promise<AccountingOverviewData | null> {
    const sp = new URLSearchParams({ period: period || "all", light: "1" });
    const res = await fetch(`/api/accounting?${sp.toString()}`);
    const json = (await res.json()) as {
      data?: AccountingOverviewData;
      error?: string;
    };
    if (!res.ok || !json.data) {
      throw new Error(json.error || "โหลดข้อมูลบัญชีไม่สำเร็จ");
    }
    return json.data;
  }

  async function loadFullOverview(period: string): Promise<void> {
    const seq = ++fullRequestSeq.current;
    setTabDataError(null);
    setTabDataLoading(true);
    try {
      const data = await fetchFullOverview(period);
      if (!data || seq !== fullRequestSeq.current) return;
      setInitialData(data);
      setJournalsLoaded(true);
    } catch (err) {
      if (seq === fullRequestSeq.current) {
        const message =
          err instanceof Error ? err.message : "โหลดข้อมูลบัญชีไม่สำเร็จ";
        setTabDataError(message);
        toast.error(message);
      }
    } finally {
      if (seq === fullRequestSeq.current) setTabDataLoading(false);
    }
  }

  async function loadShellOnly(period: string): Promise<void> {
    try {
      const sp = new URLSearchParams({
        period: period || "all",
        light: "1",
        journals: "0",
      });
      const res = await fetch(`/api/accounting?${sp.toString()}`);
      const json = (await res.json()) as { data?: AccountingOverviewData };
      if (!res.ok || !json.data) return;
      setInitialData({ ...json.data, journals: [] });
      setJournalsLoaded(false);
    } catch {
      // ใช้ข้อมูลเดิมต่อได้ถ้าดึง shell ล้มเหลว
    }
  }

  async function loadVatData(period: string): Promise<void> {
    const seq = ++vatRequestSeq.current;
    setVatDataError(null);
    setVatDataLoading(true);
    try {
      const sp = new URLSearchParams({ period: period || "all" });
      const res = await fetch(`/api/accounting/vat-tab?${sp.toString()}`);
      const json = (await res.json()) as {
        data?: VatTabPayload;
        error?: string;
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error || "โหลดข้อมูลภาษีไม่สำเร็จ");
      }
      if (seq !== vatRequestSeq.current) return;
      setVatData(json.data);
    } catch (err) {
      if (seq === vatRequestSeq.current) {
        const message =
          err instanceof Error ? err.message : "โหลดข้อมูลภาษีไม่สำเร็จ";
        setVatDataError(message);
        toast.error(message);
      }
    } finally {
      if (seq === vatRequestSeq.current) setVatDataLoading(false);
    }
  }

  // แท็บภาษีส่งมาเฉพาะข้อมูลอ้างอิงของใบสำคัญ — คลิกดูรายการจึงดึงใบเต็มรายใบ
  const handleVatViewJournal = async (v: InputVatVoucher) => {
    const maybeFull = v as Partial<JournalVoucher>;
    if (Array.isArray(maybeFull.lines) && maybeFull.lines.length > 0) {
      setSelectedVoucher(v as JournalVoucher);
      return;
    }
    try {
      const sp = new URLSearchParams({
        id: v.id,
        period: selectedPeriod || "all",
      });
      const res = await fetch(`/api/accounting/voucher?${sp.toString()}`);
      const json = (await res.json()) as {
        voucher?: JournalVoucher;
        error?: string;
      };
      if (!res.ok || !json.voucher) {
        throw new Error(json.error || "ไม่พบใบสำคัญนี้");
      }
      setSelectedVoucher(json.voucher);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "ไม่สามารถเปิดใบสำคัญได้",
      );
    }
  };

  useEffect(() => {
    if (activeTab !== "journals") return;
    if (skipInitialJournalFetch.current) {
      skipInitialJournalFetch.current = false;
      return;
    }
    const delay = searchQuery.trim() ? 220 : 0;
    const timer = window.setTimeout(() => {
      void loadJournalList();
    }, delay);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeTab,
    selectedPeriod,
    journalBookFilter,
    journalStatusFilter,
    searchQuery,
    journalSortField,
    journalSortDir,
    journalPage,
    journalPageSize,
    journalReloadTick,
  ]);

  useEffect(() => {
    // แท็บภาษีโหลดชุดข้อมูลที่คำนวณแล้ว (ไม่แนบใบสำคัญเต็ม); แท็บรายงานโหลด journals เมื่อแท็บย่อยต้องใช้
    if (activeTab !== "vat") return;
    if (vatData || vatDataLoading) return;
    void loadVatData(selectedPeriod);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, selectedPeriod, vatData]);

  const journalRows = journalList?.rows ?? [];
  const journalTotal = journalList?.total ?? 0;
  const journalTotalDebitSum = journalList?.totalDebitSum ?? 0;
  const totalJournalPages = Math.max(
    1,
    journalPageSize > 0 ? Math.ceil(journalTotal / journalPageSize) : 1,
  );
  const safeJournalPage =
    journalPageSize > 0 ? Math.min(journalPage, totalJournalPages) : 1;

  const handleExportGeneralLedgerCsv = () => {
    const headers = [
      "รหัสบัญชี",
      "ชื่อบัญชี",
      "รายละเอียด",
      "กลุ่มบัญชีหลัก",
      "ประเภทบัญชีย่อย",
      "หมวดบัญชี",
      "รวมเดบิต",
      "รวมเครดิต",
      "ยอดคงเหลือสุทธิ",
      "จำนวนรายการเดินบัญชี",
    ];
    const sourceRows =
      selectedAccountCodes.size > 0
        ? filteredAccounts.filter((acc) =>
            selectedAccountCodes.has(acc.accountCode),
          )
        : filteredAccounts;
    const rows = sourceRows.map((acc) => [
      acc.accountCode,
      acc.accountName,
      acc.description,
      acc.primaryGroup,
      acc.secondaryGroup,
      ACCOUNT_TYPE_META[acc.accountType].label,
      acc.totalDebit.toFixed(2),
      acc.totalCredit.toFixed(2),
      acc.endingBalance.toFixed(2),
      acc.movementCount,
    ]);
    const csv = [
      headers.map(escapeCsvCell).join(","),
      ...rows.map((r) => r.map(escapeCsvCell).join(",")),
    ].join("\n");
    downloadCsvFile(
      `general-ledger-${selectedPeriod || "all"}.csv`,
      csv,
    );
    toast.success(
      selectedAccountCodes.size > 0
        ? `ดาวน์โหลดบัญชีแยกประเภทที่เลือก ${sourceRows.length} รายการเรียบร้อย`
        : "ดาวน์โหลดไฟล์ตารางบัญชีแยกประเภทเรียบร้อย",
    );
  };

  const handleExportJournalsCsv = async () => {
    const headers = [
      "วันที่",
      "เลขที่เอกสาร",
      "สมุดรายวัน",
      "ผู้ติดต่อ",
      "คำอธิบายหลัก",
      "รหัสบัญชี",
      "ชื่อบัญชี",
      "คำอธิบายย่อย",
      "เดบิต",
      "เครดิต",
      "สถานะ",
    ];
    let allRows: JournalVoucher[];
    try {
      const all = await fetchJournalPage(1, 0);
      allRows = all.rows;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "โหลดรายการสมุดรายวันไม่สำเร็จ",
      );
      return;
    }
    const sourceJournals =
      selectedJournalIds.size > 0
        ? allRows.filter((v) => selectedJournalIds.has(v.id))
        : allRows;
    const rows: (string | number)[][] = [];
    for (const v of sourceJournals) {
      for (const l of v.lines) {
        rows.push([
          v.entryDate,
          v.documentNo,
          JOURNAL_BOOK_META[v.journalType].label,
          v.contactName,
          v.description,
          l.accountCode,
          l.accountName,
          l.memo,
          l.debit.toFixed(2),
          l.credit.toFixed(2),
          v.status === "approved"
            ? "อนุมัติแล้ว"
            : v.status === "pending"
              ? "รอดำเนินการ"
              : "ยกเลิก",
        ]);
      }
    }
    const csv = [
      headers.map(escapeCsvCell).join(","),
      ...rows.map((r) => r.map(escapeCsvCell).join(",")),
    ].join("\n");
    downloadCsvFile(
      `journal-vouchers-${journalBookFilter}-${selectedPeriod || "all"}.csv`,
      csv,
    );
    toast.success(
      selectedJournalIds.size > 0
        ? `ดาวน์โหลดสมุดรายวันที่เลือก ${sourceJournals.length} ใบสำคัญเรียบร้อย`
        : "ดาวน์โหลดไฟล์ตารางสมุดรายวันเรียบร้อย",
    );
  };

  const handleJournalSaved = (voucher?: JournalVoucher) => {
    if (voucher?.id) markRecent("journal", voucher.id);
    refreshData();
  };

  const handleDeleteManualJournal = async (dbId: number, docNo: string) => {
    try {
      const res = await fetch(`/api/accounting/journals?id=${dbId}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "ไม่สามารถลบสมุดรายวันได้");
      }
      toast.success(`ลบสมุดรายวัน ${docNo} เรียบร้อย`);
      refreshData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
    }
  };

  const handleUpdateJournalStatus = async (
    dbId: number,
    nextStatus: "approved" | "pending" | "void",
  ) => {
    try {
      const res = await fetch("/api/accounting/journals", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: dbId, status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "ไม่สามารถเปลี่ยนสถานะเอกสารได้");
      }
      const statusLabel =
        nextStatus === "approved"
          ? "อนุมัติแล้ว"
          : nextStatus === "pending"
            ? "รอดำเนินการ"
            : "ยกเลิก";
      toast.success(`อัปเดตสถานะเป็น "${statusLabel}" เรียบร้อย`);
      if (selectedVoucher && selectedVoucher.dbId === dbId) {
        setSelectedVoucher({ ...selectedVoucher, status: nextStatus });
      }
      markRecent("journal", `manual-${dbId}`);
      refreshData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
    }
  };

  const handleEditVoucher = (voucher: JournalVoucher) => {
    const prefix = voucher.documentNo.startsWith("OP")
      ? "OP"
      : voucher.journalType;
    const isAutoVoucher =
      voucher.sourceType === "expense_purchase" ||
      voucher.sourceType === "expense_payment" ||
      voucher.sourceType === "sales";
    setInitialJvDraft({
      editId: isAutoVoucher ? undefined : voucher.dbId,
      overrideVoucherId: isAutoVoucher ? voucher.id : undefined,
      editDocumentNo: voucher.documentNo,
      documentPrefix: prefix,
      entryDate: voucher.entryDate,
      taxMonth: voucher.yearMonth,
      description: voucher.description,
      contactName: voucher.contactName,
      referenceNo: voucher.referenceNo,
      remarks: voucher.remarks,
      lines: voucher.lines.map((l) => ({ ...l })),
    });
    setCreateJvOpen(true);
  };

  const handleViewBillAccounting = async (rec: ExpenseRecord) => {
    let journals = initialData.journals;
    if (!journalsLoaded) {
      try {
        const data = await fetchFullOverview(selectedPeriod);
        if (data) {
          setInitialData(data);
          setJournalsLoaded(true);
          journals = data.journals;
        }
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "โหลดข้อมูลบัญชีไม่สำเร็จ",
        );
        return;
      }
    }
    const uv = journals.find((j) => j.id === `uv-${rec.id}`);
    const pv = journals.find((j) => j.id === `pv-${rec.id}`);
    const voucher = uv ?? pv;
    if (!voucher) {
      toast.error("ยังไม่พบบันทึกบัญชีของบิลนี้");
      return;
    }
    setSelectedVoucher(voucher);
  };

  const handleDuplicateVoucher = (voucher: JournalVoucher) => {
    const prefix = voucher.documentNo.startsWith("OP")
      ? "OP"
      : voucher.journalType;
    setInitialJvDraft({
      documentPrefix: prefix,
      entryDate: new Date().toISOString().slice(0, 10),
      description: `${voucher.description} · สำเนา`,
      contactName: voucher.contactName,
      referenceNo: voucher.referenceNo,
      remarks: voucher.remarks,
      lines: voucher.lines.map((l) => ({ ...l })),
    });
    setCreateJvOpen(true);
    toast.info(`คัดลอกรายการจาก ${voucher.documentNo} มาสร้างใบใหม่แล้ว`);
  };

  const periodControl = (
    <FlowAccountPeriodPopover
      selectedPeriod={selectedPeriod}
      availableYears={initialData.availableYears}
      availableMonths={initialData.availableMonths}
      isPending={isPending}
      onSelectPeriod={(val) => handlePeriodChange(val)}
    />
  );

  const periodDisplayLabel = formatAccountingPeriodLabel(selectedPeriod);

  return (
    <div
      className={cn(
        "flex flex-col gap-3.5 transition-opacity duration-150",
        isPending && "opacity-80",
      )}
      aria-busy={isPending || undefined}
    >
      {/* แท็บหลัก (ชั้นนำทางแรก) + แถบงวดเดือนและปุ่มจัดการของแท็บนั้น */}
      <div className="no-print flex flex-col gap-2">
        <PrimaryTabGrid
          ariaLabel="เลือกมุมมองระบบบริหารบัญชี"
          value={activeTab}
          onValueChange={(v) => handleTabChange(v as MainAccountingTab)}
          options={[
            {
              value: "ledger",
              label: "บัญชีแยกประเภท",
              description: "ดูยอดเงินแยกแต่ละบัญชี",
              count: initialData.categoryCounts.all,
              icon: FolderKanbanIcon,
            },
            {
              value: "journals",
              label: "สมุดรายวัน",
              description: "รายการบันทึกบัญชีทุกเล่ม",
              count: initialData.journalCounts.all,
              icon: BookOpenTextIcon,
            },
            {
              value: "reports",
              label: "รายงาน & ปิดงบ",
              description: "งบการเงินและปิดบัญชี",
              icon: FileBarChart2Icon,
            },
            {
              value: "vat",
              label: "ภาษีมูลค่าเพิ่ม",
              description: "ภาษีซื้อ-ขาย ภ.พ.30",
              icon: ScaleIcon,
            },
            {
              value: "expenses",
              label: "บิลค่าใช้จ่าย",
              description: "บันทึก/ดูบิลจ่ายเงิน",
              count: safeExpensesData.records?.length ?? 0,
              icon: ReceiptIcon,
            },
            {
              value: "credit_note",
              label: "ใบลดหนี้",
              description: "บันทึก/แก้ไขใบลดหนี้",
              count: safeCreditNotesData.records?.length ?? 0,
              icon: FileMinusIcon,
            },
          ]}
        />
      </div>

      {/* แสดงสรุป 5 หมวดเฉพาะแท็บที่เกี่ยวกับงบการเงิน */}
      {(activeTab === "ledger" || activeTab === "reports") && (
      <div className="no-print grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        <Card className="flex flex-col justify-between gap-1 border-sky-200/70 bg-gradient-to-br from-sky-50/70 to-card p-3.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11.5px] font-semibold whitespace-nowrap text-sky-900">
              1. สินทรัพย์
            </span>
            <Badge
              variant="outline"
              className="shrink-0 border-sky-200 bg-white px-1.5 font-mono text-[10px] text-sky-700"
            >
              {initialData.categoryCounts.asset} บัญชี
            </Badge>
          </div>
          <div className="font-mono text-[16px] font-bold text-sky-950 sm:text-[18px]">
            ฿{formatBaht(initialData.summary.totalAssets)}
          </div>
          <div className="text-[11px] text-muted-foreground">
            เงินสด ธนาคาร ลูกหนี้ ภาษีซื้อ
          </div>
        </Card>

        <Card className="flex flex-col justify-between gap-1 border-amber-200/70 bg-gradient-to-br from-amber-50/60 to-card p-3.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11.5px] font-semibold whitespace-nowrap text-amber-900">
              2. หนี้สิน
            </span>
            <Badge
              variant="outline"
              className="shrink-0 border-amber-200 bg-white px-1.5 font-mono text-[10px] text-amber-800"
            >
              {initialData.categoryCounts.liability} บัญชี
            </Badge>
          </div>
          <div className="font-mono text-[16px] font-bold text-amber-950 sm:text-[18px]">
            ฿{formatBaht(initialData.summary.totalLiabilities)}
          </div>
          <div className="text-[11px] whitespace-pre-line text-muted-foreground">
            {"เจ้าหนี้การค้า ภาษีขาย\nหัก ณ ที่จ่าย"}
          </div>
        </Card>

        <Card className="flex flex-col justify-between gap-1 border-purple-200/70 bg-gradient-to-br from-purple-50/60 to-card p-3.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11.5px] font-semibold whitespace-nowrap text-purple-900">
              3. ส่วนผู้ถือหุ้น
            </span>
            <Badge
              variant="outline"
              className="shrink-0 border-purple-200 bg-white px-1.5 font-mono text-[10px] text-purple-700"
            >
              {initialData.categoryCounts.equity} บัญชี
            </Badge>
          </div>
          <div className="font-mono text-[16px] font-bold text-purple-950 sm:text-[18px]">
            ฿{formatBaht(initialData.summary.totalEquity)}
          </div>
          <div className="text-[11px] text-muted-foreground">
            ทุนจดทะเบียน และกำไรสะสม
          </div>
        </Card>

        <Card className="flex flex-col justify-between gap-1 border-emerald-200/70 bg-gradient-to-br from-emerald-50/60 to-card p-3.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11.5px] font-semibold whitespace-nowrap text-emerald-900">
              4. รายได้รวม
            </span>
            <Badge
              variant="outline"
              className="shrink-0 border-emerald-200 bg-white px-1.5 font-mono text-[10px] text-emerald-700"
            >
              {initialData.categoryCounts.revenue} บัญชี
            </Badge>
          </div>
          <div className="font-mono text-[16px] font-bold text-emerald-950 sm:text-[18px]">
            ฿{formatBaht(initialData.summary.totalRevenue)}
          </div>
          <div className="text-[11px] whitespace-pre-line text-muted-foreground">
            {"ยอดขายทุกแพลตฟอร์ม\n+ เงินชดเชย"}
          </div>
        </Card>

        <Card className="col-span-2 flex flex-col justify-between gap-1 border-rose-200/70 bg-gradient-to-br from-rose-50/60 to-card p-3.5 sm:col-span-1">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11.5px] font-semibold whitespace-nowrap text-rose-900">
              5. ค่าใช้จ่าย
            </span>
            <Badge
              variant="outline"
              className="shrink-0 border-rose-200 bg-white px-1.5 font-mono text-[10px] text-rose-700"
            >
              {initialData.categoryCounts.expense} บัญชี
            </Badge>
          </div>
          <div className="font-mono text-[16px] font-bold text-rose-950 sm:text-[18px]">
            ฿{formatBaht(initialData.summary.totalExpense)}
          </div>
          <div className="text-[11px] whitespace-pre-line text-muted-foreground">
            {"ค่าธรรมเนียมแพลตฟอร์ม\n+ บิลรายจ่าย"}
          </div>
        </Card>
      </div>
      )}

      {/* Filter & Search Toolbar (Matching FlowAccount Screenshot 2) */}
      {(activeTab === "ledger" || activeTab === "journals") && (
      <Card className="no-print flex flex-col gap-3 p-3.5">
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
          {/* Search Input */}
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setLedgerPage(1);
                setJournalPage(1);
              }}
              placeholder={
                activeTab === "ledger"
                  ? "ค้นหา รหัสบัญชี, ชื่อ, รายละเอียด, กลุ่มบัญชี, ประเภท..."
                  : "ค้นหา เลขที่เอกสาร, คำอธิบายรายการ, รหัสบัญชี..."
              }
              aria-label="ค้นหาข้อมูลทางบัญชี"
              className="h-10 pr-9 pl-9 text-[13px]"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="ล้างคำค้นหา"
                onClick={() => {
                  setSearchQuery("");
                  setLedgerPage(1);
                  setJournalPage(1);
                }}
                className="absolute top-1/2 right-2.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>

          {/* ตัวเลือกช่วงเวลา + ปุ่มจัดการของแท็บ + ตัวกรองสถานะ + ดาวน์โหลด */}
          <div className="flex flex-wrap items-center gap-2">
            {periodControl}
            {activeTab === "ledger" && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setEditingCoaAccount(null);
                  setManageCoaOpen(true);
                }}
                className="min-h-10 gap-1.5 px-3 text-[12.5px] font-semibold"
              >
                <Settings2Icon className="size-3.5 text-sky-700" />
                บริหารผังบัญชี
              </Button>
            )}
            {activeTab === "journals" && (
              <Button
                type="button"
                onClick={() => {
                  const activeBookPrefix =
                    journalBookFilter !== "all" ? journalBookFilter : "JV";
                  setInitialJvDraft({ documentPrefix: activeBookPrefix });
                  setCreateJvOpen(true);
                }}
                className="min-h-10 gap-1.5 bg-sky-600 px-3 text-[12.5px] font-bold text-white hover:bg-sky-700"
              >
                <PlusIcon className="size-3.5" />
                สมุดรายวันใหม่
              </Button>
            )}
            {activeTab === "journals" && (
              <Select
                value={journalStatusFilter}
                onValueChange={(val) => {
                  setJournalStatusFilter(
                    val as "all" | "approved" | "pending" | "void",
                  );
                  setJournalPage(1);
                }}
              >
                <SelectTrigger
                  aria-label="กรองสถานะเอกสารสมุดรายวัน"
                  className="h-10 min-h-[40px] min-w-[165px] rounded-[10px] border-border bg-background px-3 text-[12.5px] font-semibold"
                >
                  <SelectValue placeholder="สถานะเอกสาร" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">แสดงทุกสถานะ</SelectItem>
                  <SelectItem value="approved">อนุมัติแล้ว</SelectItem>
                  <SelectItem value="pending">รอดำเนินการ</SelectItem>
                  <SelectItem value="void">ยกเลิก</SelectItem>
                </SelectContent>
              </Select>
            )}

            <Button
              type="button"
              variant="outline"
              onClick={
                activeTab === "ledger"
                  ? handleExportGeneralLedgerCsv
                  : handleExportJournalsCsv
              }
              className="min-h-10 gap-1.5 text-[12.5px] font-semibold"
            >
              <DownloadIcon className="size-4 text-emerald-700" />
              {activeTab === "ledger" && selectedAccountCodes.size > 0
                ? `ดาวน์โหลดที่เลือก (${selectedAccountCodes.size})`
                : activeTab === "journals" && selectedJournalIds.size > 0
                  ? `ดาวน์โหลดที่เลือก (${selectedJournalIds.size})`
                  : "ดาวน์โหลด Excel"}
            </Button>
          </div>
        </div>

        {/* Sub-Filter Bar: หมวดบัญชี 5 หมวด (for Ledger) OR สมุดรายวัน 5 เล่ม (for Journals) */}
        {activeTab === "ledger" ? (
          <div className="border-t border-border pt-2.5">
            <div className="mb-1.5 inline-flex items-center gap-1.5 text-[12px] font-bold text-foreground">
              <FolderKanbanIcon className="size-3.5 text-sky-700" />
              หมวดบัญชี
            </div>
            <SectionTabs
              ariaLabel="กรองหมวดบัญชี"
              value={categoryFilter}
              onValueChange={(v) =>
                setCategoryFilter(v as AccountCategoryFilter)
              }
              gridClassName="grid-cols-2 sm:grid-cols-3 xl:grid-cols-6"
              options={[
                { value: "all", label: "ทั้งหมด", description: "หมวดหมู่ทั้งหมด", count: initialData.categoryCounts.all },
                { value: "asset", label: "1. สินทรัพย์", count: initialData.categoryCounts.asset },
                { value: "liability", label: "2. หนี้สิน", count: initialData.categoryCounts.liability },
                { value: "equity", label: "3. ส่วนผู้ถือหุ้น", description: "3. ส่วนของผู้ถือหุ้น", count: initialData.categoryCounts.equity },
                { value: "revenue", label: "4. รายได้", count: initialData.categoryCounts.revenue },
                { value: "expense", label: "5. ค่าใช้จ่าย", count: initialData.categoryCounts.expense },
              ]}
            />
          </div>
        ) : (
          <div className="border-t border-border pt-2.5">
            <div className="mb-1.5 inline-flex items-center gap-1.5 text-[12px] font-bold text-foreground">
              <BookOpenTextIcon className="size-3.5 text-sky-700" />
              สมุดรายวัน
            </div>
            <SectionTabs
              ariaLabel="เลือกเล่มสมุดรายวัน"
              value={journalBookFilter}
              onValueChange={(v) => {
                setJournalBookFilter(v as JournalBookFilter);
                setJournalPage(1);
              }}
              gridClassName="grid-cols-2 sm:grid-cols-3 xl:grid-cols-6"
              options={[
                { value: "all", label: "ทั้งหมด", description: "สมุดรายวันทั้งหมด", count: initialData.journalCounts.all },
                { value: "JV", label: "ทั่วไป (JV)", description: "สมุดรายวันทั่วไป", count: initialData.journalCounts.JV },
                { value: "UV", label: "ซื้อ (UV)", description: "สมุดรายวันซื้อ", count: initialData.journalCounts.UV },
                { value: "SV", label: "ขาย (SV)", description: "สมุดรายวันขาย", count: initialData.journalCounts.SV },
                { value: "PV", label: "จ่าย (PV)", description: "สมุดรายวันจ่าย", count: initialData.journalCounts.PV },
                { value: "RV", label: "รับ (RV)", description: "สมุดรายวันรับ", count: initialData.journalCounts.RV },
              ]}
            />
          </div>
        )}
      </Card>
      )}

      {/* Main Content Table */}
      {activeTab === "expenses" || activeTab === "credit_note" ? (
        <ExpensesManager
          key={activeTab}
          recordKind={activeTab === "credit_note" ? "credit_note" : "expense"}
          initialData={
            activeTab === "credit_note" ? safeCreditNotesData : safeExpensesData
          }
          initialYear={
            /^\d{4}$/.test(selectedPeriod) ? selectedPeriod : "all"
          }
          initialExpSubView={expSubView}
          seller={seller}
          editRecordRequest={vatEditRecord}
          onEditRecordRequestHandled={() => setVatEditRecord(null)}
          onViewBillAccounting={handleViewBillAccounting}
          periodControl={periodControl}
        />
      ) : activeTab === "vat" ? (
        !vatData ? (
          vatDataError ? (
            <Card className="flex flex-col items-center justify-center gap-2 p-10 text-[13px] font-semibold text-muted-foreground">
              <span>{vatDataError}</span>
              <Button
                type="button"
                variant="outline"
                onClick={() => void loadVatData(selectedPeriod)}
              >
                ลองใหม่
              </Button>
            </Card>
          ) : (
            <Card
              role="status"
              aria-live="polite"
              className="flex items-center justify-center gap-2 p-10 text-[13px] font-semibold text-muted-foreground"
            >
              <Loader2Icon className="size-4 animate-spin text-sky-600" />
              กำลังโหลดข้อมูลภาษี...
            </Card>
          )
        ) : (
        <AccountingVatTab
          accountingData={initialData}
          expensesData={safeExpensesData}
          creditNotesData={safeCreditNotesData}
          vatData={vatData}
          periodLabel={periodDisplayLabel}
          periodControl={periodControl}
          seller={seller}
          subView={vatSubView}
          onSubViewChange={setVatSubView}
          onGoToCreateExpense={() => {
            handleTabChange("expenses");
            setExpSubView("ledger");
          }}
          onViewRecord={(rec) => setVatVoucherRecord(rec)}
          onViewJournal={(voucher) => void handleVatViewJournal(voucher)}
          onOpenVatClosingJv={({ yearMonth, outputVat, inputVat }) => {
            const outAmt = Math.round((outputVat || 0) * 100) / 100;
            const inAmt = Math.round((inputVat || 0) * 100) / 100;
            const netAmt = Math.round((outAmt - inAmt) * 100) / 100;
            const draftLines = [];
            if (outAmt > 0) {
              draftLines.push({
                accountCode: "27111",
                accountName: "ภาษีขาย 7%",
                debit: outAmt,
                credit: 0,
                memo: `ปิดบัญชีภาษีขายประจำเดือน ${formatThaiMonthYearShort(yearMonth)}`,
              });
            }
            if (inAmt > 0) {
              draftLines.push({
                accountCode: "17111",
                accountName: "ภาษีซื้อ 7%",
                debit: 0,
                credit: inAmt,
                memo: `ปิดบัญชีภาษีซื้อประจำเดือน ${formatThaiMonthYearShort(yearMonth)}`,
              });
            }
            if (netAmt > 0) {
              draftLines.push({
                accountCode: "27115",
                accountName: "เจ้าหนี้กรมสรรพากร (ภ.พ.30 รอชำระ)",
                debit: 0,
                credit: netAmt,
                memo: `ตั้งค้างจ่ายภาษีมูลค่าเพิ่ม ภ.พ.30 งวด ${formatThaiMonthYearShort(yearMonth)}`,
              });
            } else if (netAmt < 0) {
              draftLines.push({
                accountCode: "17111",
                accountName: "ภาษีซื้อ 7%",
                debit: Math.abs(netAmt),
                credit: 0,
                memo: `เครดิตภาษีซื้อยกไปเดือนถัดไป งวด ${formatThaiMonthYearShort(yearMonth)}`,
              });
            }
            setInitialJvDraft({
              documentPrefix: "JV",
              entryDate: `${yearMonth}-28`,
              description: `ปิดบัญชีภาษีมูลค่าเพิ่ม ภ.พ.30 ประจำงวดเดือน ${formatThaiMonthYearShort(yearMonth)}`,
              contactName: "กรมสรรพากร",
              referenceNo: `ภ.พ.30 งวด ${formatThaiMonthYearShort(yearMonth)}`,
              lines:
                draftLines.length >= 2
                  ? draftLines
                  : [
                      {
                        accountCode: "27111",
                        accountName: "ภาษีขาย 7%",
                        debit: 0,
                        credit: 0,
                        memo: `ปิดบัญชีภาษีขายประจำเดือน ${formatThaiMonthYearShort(yearMonth)}`,
                      },
                      {
                        accountCode: "27115",
                        accountName: "เจ้าหนี้กรมสรรพากร (ภ.พ.30 รอชำระ)",
                        debit: 0,
                        credit: 0,
                        memo: `ตั้งค้างจ่าย ภ.พ.30 งวด ${formatThaiMonthYearShort(yearMonth)}`,
                      },
                    ],
            });
            setCreateJvOpen(true);
          }}
        />
        )
      ) : activeTab === "reports" ? (
        <AccountingReportsTab
          data={initialData}
          periodLabel={periodDisplayLabel}
          periodControl={periodControl}
          subTab={reportSubTab}
          onSubTabChange={setReportSubTab}
          journalsAvailable={journalsLoaded}
          journalsError={tabDataError}
          onRequireJournals={() => {
            if (!journalsLoaded && !tabDataLoading) {
              void loadFullOverview(selectedPeriod);
            }
          }}
          onSelectAccount={(acc) => {
            void openAccountDetail(acc);
          }}
          onSelectVoucher={(v) => setSelectedVoucher(v)}
          onOpenClosingEntry={() => {
            const revLines = initialData.accounts
              .filter(
                (a) =>
                  a.accountType === "revenue" && Math.abs(a.endingBalance) >= 0.005,
              )
              .map((a) => ({
                accountCode: a.accountCode,
                accountName: a.accountName,
                debit: a.endingBalance > 0 ? a.endingBalance : 0,
                credit: a.endingBalance < 0 ? Math.abs(a.endingBalance) : 0,
                memo: `โอนปิดหมวดรายได้ ${a.accountName}`,
              }));
            const expLines = initialData.accounts
              .filter(
                (a) =>
                  a.accountType === "expense" && Math.abs(a.endingBalance) >= 0.005,
              )
              .map((a) => ({
                accountCode: a.accountCode,
                accountName: a.accountName,
                debit: a.endingBalance < 0 ? Math.abs(a.endingBalance) : 0,
                credit: a.endingBalance > 0 ? a.endingBalance : 0,
                memo: `โอนปิดหมวดค่าใช้จ่าย ${a.accountName}`,
              }));
            const net = initialData.summary.netProfit;
            const retainedLine = {
              accountCode: "32000",
              accountName: "กำไร (ขาดทุน) สะสมยังไม่ได้จัดสรร",
              debit: net < 0 ? Math.abs(net) : 0,
              credit: net >= 0 ? net : 0,
              memo: "รับโอนกำไร (ขาดทุน) สุทธิจากการปิดงบบัญชี",
            };
            const allLines = [...revLines, ...expLines, retainedLine];
            setInitialJvDraft({
              documentPrefix: "JV",
              entryDate: new Date().toISOString().slice(0, 10),
              description: `ปิดงบบัญชีรายได้และค่าใช้จ่าย โอนเข้ากำไรสะสม (${periodDisplayLabel})`,
              contactName: "ปิดงบบัญชีประจำงวด",
              referenceNo: `ปิดงบ ${periodDisplayLabel}`,
              lines:
                allLines.length >= 2
                  ? allLines
                  : [
                      {
                        accountCode: "41010",
                        accountName: "รายได้จากการขายสินค้าและบริการ",
                        debit: 0,
                        credit: 0,
                        memo: "โอนปิดหมวดรายได้",
                      },
                      retainedLine,
                    ],
            });
            setCreateJvOpen(true);
          }}
        />
      ) : activeTab === "ledger" ? (
        <Card className="overflow-hidden border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5 text-[12.5px]">
            <div className="font-semibold text-foreground">
              ทั้งหมด{" "}
              <span className="font-mono font-bold text-sky-700">
                {filteredAccounts.length}
              </span>{" "}
              รายการผังบัญชี
              {selectedAccountCodes.size > 0 && (
                <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 font-mono text-[11px] font-bold text-sky-800">
                  เลือกไว้ {selectedAccountCodes.size} บัญชี
                </span>
              )}
              <span className="ml-2 text-muted-foreground">
                ({periodDisplayLabel} · คลิกที่แถวบัญชีเพื่อดูรายการเดินบัญชีแยกประเภท เดบิต/เครดิต)
              </span>
            </div>
            <div className="font-mono text-[12px] text-muted-foreground">
              รวมเดบิต ฿{formatBaht(initialData.summary.totalJournalDebit)} = เครดิต ฿{formatBaht(initialData.summary.totalJournalCredit)}
            </div>
          </div>

          <div className="hidden overflow-x-auto min-[1360px]:block print:block">
            <table className="w-full min-w-[1040px] border-collapse text-left text-[13px]">
              <thead className="bg-sky-600 text-white">
                <tr>
                  <th className="w-[44px] px-3 py-3 text-center">
                    <input
                      type="checkbox"
                      aria-label="เลือกผังบัญชีทั้งหมดในหน้านี้"
                      checked={
                        pagedAccounts.length > 0 &&
                        pagedAccounts.every((a) =>
                          selectedAccountCodes.has(a.accountCode),
                        )
                      }
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setSelectedAccountCodes((prev) => {
                          const next = new Set(prev);
                          for (const acc of pagedAccounts) {
                            if (checked) next.add(acc.accountCode);
                            else next.delete(acc.accountCode);
                          }
                          return next;
                        });
                      }}
                      className="size-4 cursor-pointer rounded border-white/60 accent-sky-800"
                    />
                  </th>
                  <th className="w-[140px] px-4 py-3 font-semibold">
                    <button
                      type="button"
                      onClick={() => {
                        if (ledgerSortField === "code") {
                          setLedgerSortDir((d) => (d === "asc" ? "desc" : "asc"));
                        } else {
                          setLedgerSortField("code");
                          setLedgerSortDir("asc");
                        }
                      }}
                      className="inline-flex items-center gap-1 font-semibold text-white hover:underline"
                    >
                      <span>รหัสบัญชี</span>
                      {ledgerSortField === "code" &&
                        (ledgerSortDir === "asc" ? (
                          <ArrowUpIcon className="size-3.5" />
                        ) : (
                          <ArrowDownIcon className="size-3.5" />
                        ))}
                    </button>
                  </th>
                  <th className="min-w-[220px] px-4 py-3 font-semibold">
                    ชื่อ / รายละเอียด
                  </th>
                  <th className="w-[240px] px-4 py-3 font-semibold">
                    กลุ่มบัญชี / ประเภท
                  </th>
                  <th className="w-[140px] px-4 py-3 font-semibold">
                    หมวดบัญชี
                  </th>
                  <th className="w-[175px] px-4 py-3 text-right font-semibold">
                    <button
                      type="button"
                      onClick={() => {
                        if (ledgerSortField === "balance") {
                          setLedgerSortDir((d) => (d === "asc" ? "desc" : "asc"));
                        } else {
                          setLedgerSortField("balance");
                          setLedgerSortDir("desc");
                        }
                      }}
                      className="inline-flex items-center justify-end gap-1 font-semibold text-white hover:underline"
                    >
                      <span>ยอดคงเหลือ</span>
                      {ledgerSortField === "balance" &&
                        (ledgerSortDir === "asc" ? (
                          <ArrowUpIcon className="size-3.5" />
                        ) : (
                          <ArrowDownIcon className="size-3.5" />
                        ))}
                    </button>
                  </th>
                  <th className="w-[100px] px-3 py-3 text-center font-semibold">
                    จัดการ
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-card">
                {pagedAccounts.map((acc) => {
                  const meta = ACCOUNT_TYPE_META[acc.accountType];
                  const hasBalance = Math.abs(acc.endingBalance) >= 0.005;
                  const isChecked = selectedAccountCodes.has(acc.accountCode);
                  return (
                    <tr
                      key={acc.accountCode}
                      onClick={() => void openAccountDetail(acc)}
                      className={cn(
                        "cursor-pointer transition-colors hover:bg-sky-50/50",
                        isChecked && "bg-sky-50/40",
                        recentAccountKeys.includes(acc.accountCode) &&
                          RECENT_AURA_ROW_CLASS,
                      )}
                    >
                      <td
                        className="w-[44px] px-3 py-3.5 text-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          aria-label={`เลือกบัญชี ${acc.accountCode} ${acc.accountName}`}
                          checked={isChecked}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSelectedAccountCodes((prev) => {
                              const next = new Set(prev);
                              if (checked) next.add(acc.accountCode);
                              else next.delete(acc.accountCode);
                              return next;
                            });
                          }}
                          className="size-4 cursor-pointer rounded border-border accent-sky-600"
                        />
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 font-mono text-[13px] font-bold text-foreground">
                        {acc.accountCode}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-foreground">
                            {acc.accountName}
                          </span>
                          {acc.movementCount > 0 && (
                            <span className="rounded-full bg-sky-100 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-sky-800">
                              {acc.movementCount} รายการ
                            </span>
                          )}
                        </div>
                        {acc.description && (
                          <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                            {acc.description}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="text-[12.5px] font-bold text-foreground">
                          {acc.primaryGroup}
                        </div>
                        <div className="text-[11.5px] text-muted-foreground">
                          {acc.secondaryGroup}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-[11.5px] font-semibold",
                            meta.badgeClass,
                          )}
                        >
                          {meta.label}
                        </Badge>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono text-[13.5px] font-bold">
                        {hasBalance ? (
                          <span
                            className={cn(
                              acc.endingBalance < 0
                                ? "text-rose-600"
                                : "text-foreground",
                            )}
                          >
                            {formatBaht(acc.endingBalance)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </td>
                      <td
                        className="whitespace-nowrap px-3 py-3.5 text-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`ดูรายการเดินบัญชี ${acc.accountCode}`}
                            onClick={() => void openAccountDetail(acc)}
                          >
                            <EyeIcon className="size-4 text-sky-700" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`แก้ไขผังบัญชี ${acc.accountCode}`}
                            onClick={() => handleOpenEditAccount(acc)}
                          >
                            <PencilIcon className="size-4 text-amber-700" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* มือถือ/แท็บเล็ต: การ์ดผังบัญชี (ตารางซ่อนเมื่อจอแคบกว่า 1024px) */}
          <div className="flex flex-col gap-2 p-3 min-[1360px]:hidden print:hidden">
            {pagedAccounts.map((acc) => {
              const meta = ACCOUNT_TYPE_META[acc.accountType];
              const hasBalance = Math.abs(acc.endingBalance) >= 0.005;
              const isChecked = selectedAccountCodes.has(acc.accountCode);
              return (
                <div
                  key={acc.accountCode}
                  role="button"
                  tabIndex={0}
                  onClick={() => void openAccountDetail(acc)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void openAccountDetail(acc);
                    }
                  }}
                  className={cn(
                    "min-h-11 cursor-pointer rounded-xl border border-border bg-card p-3 text-[12.5px] transition-colors active:bg-muted/50",
                    isChecked && "border-sky-300 bg-sky-50/40",
                    recentAccountKeys.includes(acc.accountCode) &&
                      RECENT_AURA_CLASS,
                  )}
                >
                  <div className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      aria-label={`เลือกบัญชี ${acc.accountCode} ${acc.accountName}`}
                      checked={isChecked}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setSelectedAccountCodes((prev) => {
                          const next = new Set(prev);
                          if (checked) next.add(acc.accountCode);
                          else next.delete(acc.accountCode);
                          return next;
                        });
                      }}
                      onClick={(e) => e.stopPropagation()}
                      className="mt-0.5 size-4 shrink-0 cursor-pointer rounded border-border accent-sky-600"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-mono text-[13px] font-bold text-foreground">
                          {acc.accountCode}
                        </span>
                        <Badge
                          variant="outline"
                          className={cn(
                            "shrink-0 text-[12px] font-semibold",
                            meta.badgeClass,
                          )}
                        >
                          {meta.label}
                        </Badge>
                      </div>
                      <div className="mt-0.5 break-words font-semibold text-foreground">
                        {acc.accountName}
                        {acc.movementCount > 0 && (
                          <span className="ml-1.5 whitespace-nowrap rounded-full bg-sky-100 px-2 py-0.5 font-mono text-[12px] font-semibold text-sky-800">
                            {acc.movementCount} รายการ
                          </span>
                        )}
                      </div>
                      {acc.description && (
                        <div className="mt-0.5 break-words text-[12px] text-muted-foreground">
                          {acc.description}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-muted/50 px-2.5 py-2">
                    <div className="min-w-0">
                      <div className="text-[12px] text-muted-foreground">
                        กลุ่มบัญชี / ประเภท
                      </div>
                      <div className="break-words text-[12.5px] font-semibold text-foreground">
                        {acc.primaryGroup}
                        <span className="block text-[12px] font-normal text-muted-foreground">
                          {acc.secondaryGroup}
                        </span>
                      </div>
                    </div>
                    <div className="min-w-0 text-right">
                      <div className="text-[12px] text-muted-foreground">
                        ยอดคงเหลือ
                      </div>
                      <div
                        className={cn(
                          "font-mono text-[13px] font-bold tabular-nums",
                          !hasBalance
                            ? "text-muted-foreground"
                            : acc.endingBalance < 0
                              ? "text-rose-600"
                              : "text-foreground",
                        )}
                      >
                        {hasBalance ? formatBaht(acc.endingBalance) : "-"}
                      </div>
                    </div>
                  </div>
                  <div
                    className="mt-2 flex items-center justify-end gap-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-10 gap-1.5"
                      onClick={() => void openAccountDetail(acc)}
                    >
                      <EyeIcon className="size-4 text-sky-700" />
                      ดูรายการเดินบัญชี
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-10 gap-1.5"
                      onClick={() => handleOpenEditAccount(acc)}
                    >
                      <PencilIcon className="size-4 text-amber-700" />
                      แก้ไข
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Pagination Footer (Matching FlowAccount) */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/15 px-4 py-2.5 text-[12px]">
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">รายการต่อหน้า:</span>
              {(
                [
                  { label: "20", val: 20 },
                  { label: "50", val: 50 },
                  { label: "100", val: 100 },
                  { label: "ทั้งหมด", val: 0 },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.val}
                  type="button"
                  onClick={() => {
                    setLedgerPageSize(opt.val);
                    setLedgerPage(1);
                  }}
                  className={cn(
                    "min-h-8 rounded-md px-2.5 py-1 font-mono text-[11.5px] font-semibold transition-colors",
                    ledgerPageSize === opt.val
                      ? "bg-sky-600 text-white"
                      : "bg-background text-foreground hover:bg-muted",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-muted-foreground">
                หน้า {safeLedgerPage} / {totalLedgerPages} (รวม{" "}
                {filteredAccounts.length} บัญชี)
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="หน้าก่อนหน้า"
                  disabled={safeLedgerPage <= 1}
                  onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeftIcon className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="หน้าถัดไป"
                  disabled={safeLedgerPage >= totalLedgerPages}
                  onClick={() =>
                    setLedgerPage((p) => Math.min(totalLedgerPages, p + 1))
                  }
                >
                  <ChevronRightIcon className="size-4" />
                </Button>
              </div>
            </div>
          </div>
        </Card>
      ) : (
        /* Tab 2: สมุดรายวัน 5 เล่ม (Journals Table matching FlowAccount Screenshot 1) */
        <Card className="overflow-hidden border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5 text-[12.5px]">
            <div className="font-semibold text-foreground">
              รายการสมุดรายวันทั้งหมด{" "}
              <span className="font-mono font-bold text-sky-700">
                {journalTotal}
              </span>{" "}
              ใบสำคัญ
              {journalListLoading && (
                <span className="ml-2 inline-flex items-center gap-1 text-[11.5px] font-medium text-muted-foreground">
                  <Loader2Icon className="size-3.5 animate-spin text-sky-600" />
                  กำลังโหลด...
                </span>
              )}
              {selectedJournalIds.size > 0 && (
                <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 font-mono text-[11px] font-bold text-sky-800">
                  เลือกไว้ {selectedJournalIds.size} ใบ
                </span>
              )}
              <span className="ml-2 text-muted-foreground">
                (คลิกที่แถวเอกสารเพื่อดูไส้ใน เดบิต/เครดิต แก้ไข สร้างซ้ำ และพิมพ์ใบสำคัญ)
              </span>
            </div>
            <div className="font-mono text-[12px] font-semibold text-sky-900">
              ยอดรวมสมุดรายวันที่แสดง: ฿
              {formatBaht(journalTotalDebitSum)}
            </div>
          </div>

          {journalList === null ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center justify-center gap-2 px-4 py-12 text-[13px] font-semibold text-muted-foreground"
            >
              <Loader2Icon className="size-4 animate-spin text-sky-600" />
              กำลังโหลดรายการสมุดรายวัน...
            </div>
          ) : journalTotal === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <div className="text-[14px] font-bold text-foreground">
                ไม่พบรายการสมุดรายวันตามตัวกรองที่เลือก
              </div>
              <p className="mt-1 max-w-[460px] text-[12.5px] text-muted-foreground">
                คุณสามารถกดปุ่มด้านล่างเพื่อสร้างใบสำคัญในสมุดรายวันเล่มนี้ บันทึกยอดยกมาต้นงวด หรือปรับปรุงบัญชีได้ทันที
              </p>
              <Button
                type="button"
                onClick={() => {
                  const activeBookPrefix =
                    journalBookFilter !== "all" ? journalBookFilter : "JV";
                  setInitialJvDraft({
                    documentPrefix: activeBookPrefix,
                  });
                  setCreateJvOpen(true);
                }}
                className="mt-3 gap-1.5 bg-sky-600 text-white hover:bg-sky-700"
              >
                <PlusIcon className="size-4" />
                {journalBookFilter !== "all"
                  ? `สร้าง${JOURNAL_BOOK_META[journalBookFilter].label}`
                  : "สร้างสมุดรายวันทั่วไป"}
              </Button>
            </div>
          ) : (
            <>
              <div className="hidden overflow-x-auto min-[1360px]:block print:block">
                <table className="w-full min-w-[1040px] border-collapse text-left text-[13px]">
                  <thead className="bg-sky-600 text-white">
                    <tr>
                      <th className="w-[44px] px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          aria-label="เลือกใบสำคัญทั้งหมดในหน้านี้"
                          checked={
                            journalRows.length > 0 &&
                            journalRows.every((v) =>
                              selectedJournalIds.has(v.id),
                            )
                          }
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSelectedJournalIds((prev) => {
                              const next = new Set(prev);
                              for (const v of journalRows) {
                                if (checked) next.add(v.id);
                                else next.delete(v.id);
                              }
                              return next;
                            });
                          }}
                          className="size-4 cursor-pointer rounded border-white/60 accent-sky-800"
                        />
                      </th>
                      <th className="w-[100px] px-3 py-3 font-semibold">
                        <button
                          type="button"
                          onClick={() => {
                            setJournalPage(1);
                            if (journalSortField === "date") {
                              setJournalSortDir((d) =>
                                d === "asc" ? "desc" : "asc",
                              );
                            } else {
                              setJournalSortField("date");
                              setJournalSortDir("desc");
                            }
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-white hover:underline"
                        >
                          <span>วันที่</span>
                          {journalSortField === "date" &&
                            (journalSortDir === "asc" ? (
                              <ArrowUpIcon className="size-3.5" />
                            ) : (
                              <ArrowDownIcon className="size-3.5" />
                            ))}
                        </button>
                      </th>
                      <th className="w-[150px] px-3 py-3 font-semibold">
                        เลขที่เอกสาร
                      </th>
                      <th className="px-4 py-3 font-semibold">
                        คำอธิบายรายการย่อย / คู่บัญชี
                      </th>
                      <th className="w-[110px] px-3 py-3 text-right font-semibold">
                        <button
                          type="button"
                          onClick={() => {
                            setJournalPage(1);
                            if (journalSortField === "amount") {
                              setJournalSortDir((d) =>
                                d === "asc" ? "desc" : "asc",
                              );
                            } else {
                              setJournalSortField("amount");
                              setJournalSortDir("desc");
                            }
                          }}
                          className="inline-flex items-center justify-end gap-1 font-semibold text-white hover:underline"
                        >
                          <span>ยอดรวมสุทธิ</span>
                          {journalSortField === "amount" &&
                            (journalSortDir === "asc" ? (
                              <ArrowUpIcon className="size-3.5" />
                            ) : (
                              <ArrowDownIcon className="size-3.5" />
                            ))}
                        </button>
                      </th>
                      <th className="w-[110px] px-3 py-3 font-semibold">
                        สถานะ
                      </th>
                      <th className="w-[90px] px-2 py-3 text-center font-semibold">
                        จัดการ
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border bg-card">
                    {journalRows.map((voucher) => {
                      const bookMeta = JOURNAL_BOOK_META[voucher.journalType];
                      const isChecked = selectedJournalIds.has(voucher.id);
                      const isManualEditable =
                        voucher.sourceType === "manual" && Boolean(voucher.dbId);
                      return (
                        <tr
                          key={voucher.id}
                          onClick={() => setSelectedVoucher(voucher)}
                          className={cn(
                            "cursor-pointer transition-colors hover:bg-sky-50/50",
                            isChecked && "bg-sky-50/40",
                            recentJournalKeys.includes(voucher.id) &&
                              RECENT_AURA_ROW_CLASS,
                          )}
                        >
                          <td
                            className="w-[44px] px-3 py-3.5 text-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              aria-label={`เลือกใบสำคัญ ${voucher.documentNo}`}
                              checked={isChecked}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setSelectedJournalIds((prev) => {
                                  const next = new Set(prev);
                                  if (checked) next.add(voucher.id);
                                  else next.delete(voucher.id);
                                  return next;
                                });
                              }}
                              className="size-4 cursor-pointer rounded border-border accent-sky-600"
                            />
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 font-mono text-[12.5px] text-foreground">
                            {formatThaiDate(voucher.entryDate)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[13px] font-bold text-sky-700">
                                {voucher.documentNo}
                              </span>
                              <Badge
                                variant="outline"
                                className={cn(
                                  "px-1.5 py-0 text-[10px] font-bold",
                                  bookMeta.badgeClass,
                                )}
                              >
                                {voucher.journalType}
                              </Badge>
                            </div>
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              {bookMeta.label}
                            </div>
                          </td>
                          <td className="px-3 py-3.5">
                            <div className="font-semibold text-foreground">
                              {voucher.description}
                            </div>
                            <div className="mt-1.5 flex flex-col gap-1">
                              {voucher.lines.slice(0, 1).map((l, i) => (
                                <div
                                  key={i}
                                  className="rounded-md bg-muted/60 px-2.5 py-1.5 text-[11.5px] leading-snug"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-mono font-semibold text-foreground">
                                      {l.accountCode}
                                    </span>
                                    <span
                                      className={cn(
                                        "shrink-0 whitespace-nowrap font-mono text-[11px] font-semibold",
                                        l.debit > 0
                                          ? "text-sky-700"
                                          : "text-amber-800",
                                      )}
                                    >
                                      {l.debit > 0
                                        ? `เดบิต ${formatBaht(l.debit)}`
                                        : `เครดิต ${formatBaht(l.credit)}`}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 break-words text-muted-foreground">
                                    {l.accountName}
                                  </div>
                                </div>
                              ))}
                              {voucher.lines.length > 1 && (
                                <span className="text-[11px] text-muted-foreground">
                                  … และอีก {voucher.lines.length - 1} บรรทัด
                                  (คลิกที่แถวเพื่อดูทั้งหมด)
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono text-[13.5px] font-bold text-foreground">
                            {formatBaht(voucher.totalDebit)}
                          </td>
                          <td
                            className="whitespace-nowrap px-4 py-3.5"
                            onClick={(e) => {
                              if (isManualEditable) e.stopPropagation();
                            }}
                          >
                            {isManualEditable && voucher.dbId ? (
                              <JournalStatusControl
                                voucher={voucher}
                                editingId={journalStatusEditingId}
                                onEditingIdChange={setJournalStatusEditingId}
                                onUpdateStatus={handleUpdateJournalStatus}
                              />
                            ) : (
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold",
                                  voucher.status === "approved"
                                    ? "bg-emerald-50 text-emerald-700"
                                    : voucher.status === "pending"
                                      ? "bg-amber-50 text-amber-800"
                                      : "bg-slate-100 text-slate-600",
                                )}
                                title={
                                  voucher.sourceType === "sales" ||
                                  voucher.sourceType === "receipt"
                                    ? "ซิงก์อัตโนมัติจากไฟล์รายได้ที่อัปโหลดในระบบ"
                                    : "ซิงก์อัตโนมัติจากบิลรายจ่ายในระบบ"
                                }
                              >
                                <span
                                  className={cn(
                                    "size-2 rounded-full",
                                    voucher.status === "approved"
                                      ? "bg-emerald-500"
                                      : voucher.status === "pending"
                                        ? "bg-amber-500"
                                        : "bg-slate-400",
                                  )}
                                />
                                {voucher.status === "approved"
                                  ? voucher.sourceType === "sales" ||
                                    voucher.sourceType === "receipt"
                                    ? "ผูกจากไฟล์รายได้แล้ว"
                                    : "อนุมัติแล้ว"
                                  : voucher.status === "pending"
                                    ? "รอดำเนินการ"
                                    : "ยกเลิก"}
                              </span>
                            )}
                          </td>
                          <td
                            className="whitespace-nowrap px-3 py-3.5 text-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`ดูใบสำคัญ ${voucher.documentNo}`}
                                onClick={() => setSelectedVoucher(voucher)}
                              >
                                <EyeIcon className="size-4 text-sky-700" />
                              </Button>
                              {isManualEditable && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`แก้ไขใบสำคัญ ${voucher.documentNo}`}
                                  onClick={() => handleEditVoucher(voucher)}
                                >
                                  <PencilIcon className="size-4 text-amber-700" />
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`สร้างซ้ำใบสำคัญ ${voucher.documentNo}`}
                                onClick={() => handleDuplicateVoucher(voucher)}
                              >
                                <CopyIcon className="size-4 text-emerald-700" />
                              </Button>
                              {isManualEditable && voucher.dbId && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`ลบสมุดรายวัน ${voucher.documentNo}`}
                                  onClick={() =>
                                    handleDeleteManualJournal(
                                      voucher.dbId!,
                                      voucher.documentNo,
                                    )
                                  }
                                >
                                  <Trash2Icon className="size-4 text-muted-foreground hover:text-destructive" />
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* มือถือ/แท็บเล็ต: การ์ดต่อใบสำคัญ (ตารางซ่อนบนจอ <1024px) */}
              <div className="flex flex-col gap-2 p-3 min-[1360px]:hidden print:hidden">
                {journalRows.map((voucher) => {
                  const bookMeta = JOURNAL_BOOK_META[voucher.journalType];
                  const isChecked = selectedJournalIds.has(voucher.id);
                  const isManualEditable =
                    voucher.sourceType === "manual" && Boolean(voucher.dbId);
                  return (
                    <div
                      key={voucher.id}
                      onClick={() => setSelectedVoucher(voucher)}
                      className={cn(
                        "flex cursor-pointer flex-col gap-2 rounded-xl border border-border bg-card p-3 shadow-2xs transition-colors",
                        isChecked && "border-sky-300 bg-sky-50/40",
                        recentJournalKeys.includes(voucher.id) &&
                          RECENT_AURA_CLASS,
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2">
                          <input
                            type="checkbox"
                            aria-label={`เลือกใบสำคัญ ${voucher.documentNo}`}
                            checked={isChecked}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSelectedJournalIds((prev) => {
                                const next = new Set(prev);
                                if (checked) next.add(voucher.id);
                                else next.delete(voucher.id);
                                return next;
                              });
                            }}
                            className="mt-0.5 size-4 shrink-0 cursor-pointer rounded border-border accent-sky-600"
                          />
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[13px] font-bold text-sky-700">
                                {voucher.documentNo}
                              </span>
                              <Badge
                                variant="outline"
                                className={cn(
                                  "px-1.5 py-0 text-[10px] font-bold",
                                  bookMeta.badgeClass,
                                )}
                              >
                                {voucher.journalType}
                              </Badge>
                            </div>
                            <span className="text-[11px] text-muted-foreground">
                              {formatThaiDate(voucher.entryDate)} · {bookMeta.label}
                            </span>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[13.5px] font-bold text-foreground">
                          {formatBaht(voucher.totalDebit)}
                        </span>
                      </div>

                      <div className="flex flex-col gap-1">
                        <div className="text-[12.5px] font-semibold text-foreground">
                          {voucher.description}
                        </div>
                        <div className="flex flex-col gap-1">
                          {voucher.lines.slice(0, 1).map((l, i) => (
                            <div
                              key={i}
                              className="rounded-md bg-muted/60 px-2.5 py-1.5 text-[12px] leading-snug"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono font-semibold text-foreground">
                                  {l.accountCode}
                                </span>
                                <span
                                  className={cn(
                                    "shrink-0 whitespace-nowrap font-mono text-[12px] font-semibold",
                                    l.debit > 0
                                      ? "text-sky-700"
                                      : "text-amber-800",
                                  )}
                                >
                                  {l.debit > 0
                                    ? `เดบิต ${formatBaht(l.debit)}`
                                    : `เครดิต ${formatBaht(l.credit)}`}
                                </span>
                              </div>
                              <div className="mt-0.5 break-words text-muted-foreground">
                                {l.accountName}
                              </div>
                            </div>
                          ))}
                          {voucher.lines.length > 1 && (
                            <span className="text-[11px] text-muted-foreground">
                              … และอีก {voucher.lines.length - 1} บรรทัด
                              (แตะที่การ์ดเพื่อดูทั้งหมด)
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
                        {isManualEditable && voucher.dbId ? (
                          <JournalStatusControl
                            voucher={voucher}
                            editingId={journalStatusEditingId}
                            onEditingIdChange={setJournalStatusEditingId}
                            onUpdateStatus={handleUpdateJournalStatus}
                          />
                        ) : (
                          <span
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold",
                              voucher.status === "approved"
                                ? "bg-emerald-50 text-emerald-700"
                                : voucher.status === "pending"
                                  ? "bg-amber-50 text-amber-800"
                                  : "bg-slate-100 text-slate-600",
                            )}
                          >
                            <span
                              className={cn(
                                "size-2 rounded-full",
                                voucher.status === "approved"
                                  ? "bg-emerald-500"
                                  : voucher.status === "pending"
                                    ? "bg-amber-500"
                                    : "bg-slate-400",
                              )}
                            />
                            {voucher.status === "approved"
                              ? voucher.sourceType === "sales" ||
                                voucher.sourceType === "receipt"
                                ? "ผูกจากไฟล์รายได้แล้ว"
                                : "อนุมัติแล้ว"
                              : voucher.status === "pending"
                                ? "รอดำเนินการ"
                                : "ยกเลิก"}
                          </span>
                        )}

                        <div
                          className="flex items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`ดูใบสำคัญ ${voucher.documentNo}`}
                            onClick={() => setSelectedVoucher(voucher)}
                          >
                            <EyeIcon className="size-4 text-sky-700" />
                          </Button>
                          {isManualEditable && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`แก้ไขใบสำคัญ ${voucher.documentNo}`}
                              onClick={() => handleEditVoucher(voucher)}
                            >
                              <PencilIcon className="size-4 text-amber-700" />
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`สร้างซ้ำใบสำคัญ ${voucher.documentNo}`}
                            onClick={() => handleDuplicateVoucher(voucher)}
                          >
                            <CopyIcon className="size-4 text-emerald-700" />
                          </Button>
                          {isManualEditable && voucher.dbId && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`ลบสมุดรายวัน ${voucher.documentNo}`}
                              onClick={() =>
                                handleDeleteManualJournal(
                                  voucher.dbId!,
                                  voucher.documentNo,
                                )
                              }
                            >
                              <Trash2Icon className="size-4 text-muted-foreground hover:text-destructive" />
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Pagination Footer (Matching FlowAccount) */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/15 px-4 py-2.5 text-[12px]">
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">รายการต่อหน้า:</span>
                  {(
                    [
                      { label: "20", val: 20 },
                      { label: "50", val: 50 },
                      { label: "100", val: 100 },
                      { label: "ทั้งหมด", val: 0 },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => {
                        setJournalPageSize(opt.val);
                        setJournalPage(1);
                      }}
                      className={cn(
                        "min-h-8 rounded-md px-2.5 py-1 font-mono text-[11.5px] font-semibold transition-colors",
                        journalPageSize === opt.val
                          ? "bg-sky-600 text-white"
                          : "bg-background text-foreground hover:bg-muted",
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-muted-foreground">
                    หน้า {safeJournalPage} / {totalJournalPages} (รวม{" "}
                    {journalTotal} ใบสำคัญ)
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      aria-label="หน้าก่อนหน้า"
                      disabled={safeJournalPage <= 1}
                      onClick={() => setJournalPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeftIcon className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      aria-label="หน้าถัดไป"
                      disabled={safeJournalPage >= totalJournalPages}
                      onClick={() =>
                        setJournalPage((p) =>
                          Math.min(totalJournalPages, p + 1),
                        )
                      }
                    >
                      <ChevronRightIcon className="size-4" />
                    </Button>
                  </div>
                </div>
              </div>
            </>
          )}
        </Card>
      )}

      {/* Dialogs (Lazy-mounted when open for zero background overhead) */}
      {selectedAccount && (
        <AccountLedgerDetailDialog
          open={Boolean(selectedAccount)}
          onOpenChange={(open) => {
            if (!open) {
              accountMovementsSeq.current += 1;
              setAccountMovementsLoading(false);
              setSelectedAccount(null);
            }
          }}
          account={selectedAccount}
          movementsLoading={accountMovementsLoading}
          onSelectVoucher={(voucherId) => {
            void openVoucherById(voucherId);
          }}
          onEditAccount={handleOpenEditAccount}
          onRecordEntryForAccount={handleOpenRecordEntryForAccount}
        />
      )}

      {vatVoucherRecord && (
        <ExpenseVoucherDialog
          open={Boolean(vatVoucherRecord)}
          onOpenChange={(open) => {
            if (!open) setVatVoucherRecord(null);
          }}
          record={vatVoucherRecord}
          seller={seller}
          onViewAccounting={(rec) => {
            setVatVoucherRecord(null);
            void handleViewBillAccounting(rec);
          }}
          onEditRecord={(rec) => {
            setVatVoucherRecord(null);
            handleTabChange("expenses");
            setExpSubView("ledger");
            setVatEditRecord(rec);
          }}
        />
      )}

      {selectedVoucher && (
        <JournalVoucherDetailDialog
          open={Boolean(selectedVoucher)}
          onOpenChange={(open) => {
            if (!open) setSelectedVoucher(null);
          }}
          voucher={selectedVoucher}
          seller={seller}
          onEdit={handleEditVoucher}
          onDuplicate={handleDuplicateVoucher}
          onStatusChange={handleUpdateJournalStatus}
          onOpenExpenseBill={(voucher) => {
            const m = /^(?:uv|pv)-(\d+)$/.exec(voucher.id);
            const rec = m
              ? allExpenseAndCreditRecords.find((r) => r.id === Number(m[1]))
              : undefined;
            if (!rec) {
              toast.error("ไม่พบบิลค่าใช้จ่ายต้นทางของใบสำคัญนี้");
              return;
            }
            setSelectedVoucher(null);
            handleTabChange("expenses");
            setExpSubView("ledger");
            setVatEditRecord(rec);
          }}
          onOpenAccount={(code) => {
            const acc = initialData.accounts.find(
              (a) => a.accountCode === code,
            );
            if (!acc) {
              toast.error(`ไม่พบผังบัญชีรหัส ${code}`);
              return;
            }
            setSelectedVoucher(null);
            handleOpenEditAccount(acc);
          }}
        />
      )}

      {createJvOpen && (
        <CreateManualJournalDialog
          open={createJvOpen}
          onOpenChange={setCreateJvOpen}
          accounts={initialData.accounts}
          onCreated={handleJournalSaved}
          initialDraft={initialJvDraft}
          contactSuggestions={journalContactSuggestions}
          descriptionSuggestions={journalDescriptionSuggestions}
          existingReferenceHistory={journalReferenceHistory}
        />
      )}

      {manageCoaOpen && (
        <ManageChartOfAccountDialog
          open={manageCoaOpen}
          onOpenChange={setManageCoaOpen}
          onSaved={(accountCode) => {
            if (accountCode) markRecent("account", accountCode);
            refreshData();
          }}
          accounts={initialData.accounts}
          initialAccount={editingCoaAccount}
        />
      )}
    </div>
  );
}
