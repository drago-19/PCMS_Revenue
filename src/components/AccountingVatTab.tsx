"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowDownRightIcon,
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  EyeIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  PrinterIcon,
  ScaleIcon,
  SparklesIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SectionTabs } from "@/components/SectionTabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  AccountingOverviewData,
  JournalVoucher,
} from "@/lib/accounting-types";
import type { ExpenseRecord, ExpensesOverviewData } from "@/lib/expense-math";
import {
  RECENT_AURA_CLASS,
  RECENT_AURA_ROW_CLASS,
  useRecentKeys,
} from "@/lib/recent-highlight";
import {
  buildInputVatRows,
  inputVatSourceLabel,
  type InputVatRow,
  type InputVatVoucher,
  type VatTabPayload,
} from "@/lib/vat-report";
import {
  formatBaht,
  formatThaiDate,
  formatThaiMonthYear,
  formatThaiMonthYearShort,
} from "@/lib/format";
import type { SellerInfo } from "@/lib/seller";
import { cn } from "@/lib/utils";

export type VatReportSubView =
  | "input_docs"
  | "pp30_summary"
  | "pp36_report"
  | "input_vat"
  | "output_vat";

export interface MonthlyVatRow {
  yearMonth: string;
  outputGross: number;
  outputBase: number;
  outputVat: number;
  outputChannelCount: number;
  inputGross: number;
  inputBase: number;
  inputVat: number;
  inputBillCount: number;
  netVat: number; // > 0 = ภาษีต้องชำระ (ภ.พ.30), < 0 = เครดิตภาษียกไป
}

export interface OutputVatChannelRow {
  id: string;
  yearMonth: string;
  entryDate: string;
  documentNo: string;
  channel: string;
  referenceNo: string;
  grossAmount: number;
  baseAmount: number;
  vatAmount: number;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** วันที่แบบฟอร์มราชการ: 9/12/2568 (ไม่มีศูนย์นำหน้า ใช้ปี พ.ศ.) */
function formatBuddhistDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  if (!match) return "-";
  return `${Number(match[3])}/${Number(match[2])}/${Number(match[1]) + 543}`;
}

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

/** ค่าในตัวกรองเดือนภาษีสำหรับรายการที่ติ๊ก "ยังไม่เลือกเดือนที่ใช้" */
const UNSET_MONTH_FILTER = "__unset__";
/** จำนวนรายการภาษีซื้อต่อหน้า (รายการมีได้ถึงหลักร้อย จึงตัดแสดงทีละหน้า) */
const INPUT_VAT_PAGE_SIZE = 20;

/** ป้ายงวดเดือนภาษี — yearMonth ว่างคือใบสำคัญที่ติ๊ก "ยังไม่เลือกเดือนที่ใช้" */
function vatYearMonthLabel(yearMonth: string): string {
  return yearMonth ? formatThaiMonthYearShort(yearMonth) : "ยังไม่เลือกเดือนที่ใช้";
}

/** ป้ายงวดในตาราง/การ์ด — คืนคำว่า "งวด ..." หรือข้อความเมื่อยังไม่เลือก */
function vatPeriodLabel(yearMonth: string): string {
  return yearMonth ? `งวด ${formatThaiMonthYearShort(yearMonth)}` : "ยังไม่เลือกเดือนที่ใช้";
}

export function AccountingVatTab({
  accountingData,
  expensesData,
  creditNotesData,
  vatData,
  periodLabel,
  periodControl,
  subView: controlledSubView,
  onSubViewChange,
  onOpenVatClosingJv,
  onGoToCreateExpense,
  onViewRecord,
  onViewJournal,
  seller,
}: {
  accountingData: AccountingOverviewData;
  expensesData: ExpensesOverviewData;
  creditNotesData?: ExpensesOverviewData;
  /** รายการภาษีซื้อ/ขายที่คำนวณจากเซิร์ฟเวอร์ (ไม่แนบใบสำคัญเต็ม) — ถ้าไม่ส่งมาจะคำนวณจาก accountingData.journals */
  vatData?: VatTabPayload | null;
  periodLabel: string;
  periodControl?: ReactNode;
  subView?: VatReportSubView;
  onSubViewChange?: (next: VatReportSubView) => void;
  onOpenVatClosingJv: (monthRow: {
    yearMonth: string;
    outputVat: number;
    inputVat: number;
  }) => void;
  onGoToCreateExpense?: () => void;
  onViewRecord?: (rec: ExpenseRecord) => void;
  onViewJournal?: (voucher: InputVatVoucher) => void;
  seller?: SellerInfo;
}) {
  const [internalSubView, setInternalSubView] = useState<VatReportSubView>(
    controlledSubView || "pp30_summary",
  );
  const subView = controlledSubView ?? internalSubView;
  const setSubView = (next: VatReportSubView) => {
    setInternalSubView(next);
    onSubViewChange?.(next);
  };
  useEffect(() => {
    if (controlledSubView) {
      setInternalSubView(controlledSubView);
    }
  }, [controlledSubView]);
  const [selectedMonthFilter, setSelectedMonthFilter] = useState<string>("all");
  const [inputVatPage, setInputVatPage] = useState(1);
  const recentJournalKeys = useRecentKeys("journal");
  const recentExpenseKeys = useRecentKeys("expense");
  const [inputDocStatusFilter, setInputDocStatusFilter] = useState<
    "all" | "ready" | "missing_tax_info" | "no_vat"
  >("all");
  const [outputDetail, setOutputDetail] = useState<OutputVatChannelRow | null>(
    null,
  );
  const [monthDetail, setMonthDetail] = useState<MonthlyVatRow | null>(null);
  const [printOpen, setPrintOpen] = useState(false);

  // บิลค่าใช้จ่ายทั้งหมดที่ยังไม่ยกเลิก (สำหรับเมนู "จัดการเอกสารภาษีซื้อ")
  const allActiveExpenseRecords = useMemo<ExpenseRecord[]>(() => {
    const list = expensesData.records.filter((r) => r.paymentStatus !== "void");
    if (selectedMonthFilter === "all") return list;
    if (selectedMonthFilter === UNSET_MONTH_FILTER) return [];
    return list.filter((r) => r.yearMonth === selectedMonthFilter);
  }, [expensesData.records, selectedMonthFilter]);

  const filteredInputDocRecords = useMemo<ExpenseRecord[]>(() => {
    if (inputDocStatusFilter === "all") return allActiveExpenseRecords;
    return allActiveExpenseRecords.filter((rec) => {
      const vat = round2(rec.vatAmount);
      const hasFullTaxDoc =
        vat > 0 &&
        Boolean(rec.taxInvoiceNo?.trim()) &&
        Boolean(rec.vendorTaxId?.trim());
      if (inputDocStatusFilter === "ready") return hasFullTaxDoc;
      if (inputDocStatusFilter === "missing_tax_info")
        return vat > 0 && !hasFullTaxDoc;
      return vat <= 0;
    });
  }, [allActiveExpenseRecords, inputDocStatusFilter]);

  // รายการภาษีซื้อ ภ.พ.36 (บริการจากต่างประเทศ / โฆษณาแพลตฟอร์มต่างประเทศ เช่น TikTok Ads / Facebook Ads)
  const pp36Records = useMemo<ExpenseRecord[]>(() => {
    return allActiveExpenseRecords.filter((r) => {
      const text = `${r.vendorName} ${r.title} ${r.categoryName} ${r.note || ""}`.toLowerCase();
      return (
        text.includes("ภ.พ.36") ||
        text.includes("ต่างประเทศ") ||
        text.includes("โฆษณา") ||
        text.includes("tiktok") ||
        text.includes("facebook") ||
        text.includes("meta") ||
        text.includes("google")
      );
    });
  }, [allActiveExpenseRecords]);

  // 1. รายการภาษีขาย (Output VAT 7%) แยกตามสมุดรายวันขาย (SV) แต่ละแพลตฟอร์ม/เดือน
  const outputVatRows = useMemo<OutputVatChannelRow[]>(() => {
    const svVouchers = vatData
      ? vatData.svVouchers
      : accountingData.journals.filter(
          (j) => j.journalType === "SV" && j.status !== "void",
        );
    return svVouchers.map((v) => {
      const gross = round2(v.totalDebit);
      const vat = round2((gross * 7) / 107);
      const base = round2(gross - vat);
      return {
        id: v.id,
        yearMonth: v.yearMonth,
        entryDate: v.entryDate,
        documentNo: v.documentNo,
        channel: v.channel || v.contactName || "แพลตฟอร์ม",
        referenceNo: v.referenceNo,
        grossAmount: gross,
        baseAmount: base,
        vatAmount: vat,
      };
    });
  }, [vatData, accountingData.journals]);

  // 2. รายการภาษีซื้อ (Input VAT 7%) — สมุดรายวันซื้อ (UV)/สมุดรายวันทั่วไป (JV) บัญชี 17111 + บิลค่าใช้จ่ายที่มี VAT
  // ต้องรวมใบลดหนี้ด้วย ไม่งั้นใบสำคัญ UVCN จับคู่กับบิลไม่ได้และช่องเลขผู้เสียภาษีจะว่าง
  const inputVatRows = useMemo<InputVatRow[]>(() => {
    if (vatData) return vatData.inputVatRows;
    return buildInputVatRows(accountingData.journals, [
      ...expensesData.records,
      ...(creditNotesData?.records ?? []),
    ]);
  }, [
    vatData,
    accountingData.journals,
    expensesData.records,
    creditNotesData?.records,
  ]);

  // 3. ตารางสรุปภาษีมูลค่าเพิ่ม ภ.พ.30 รายเดือน
  const monthlyVatRows = useMemo<MonthlyVatRow[]>(() => {
    const map = new Map<string, MonthlyVatRow>();

    const ensureMonth = (ym: string): MonthlyVatRow => {
      const existing = map.get(ym);
      if (existing) return existing;
      const created: MonthlyVatRow = {
        yearMonth: ym,
        outputGross: 0,
        outputBase: 0,
        outputVat: 0,
        outputChannelCount: 0,
        inputGross: 0,
        inputBase: 0,
        inputVat: 0,
        inputBillCount: 0,
        netVat: 0,
      };
      map.set(ym, created);
      return created;
    };

    for (const outRow of outputVatRows) {
      if (!outRow.yearMonth) continue;
      const m = ensureMonth(outRow.yearMonth);
      m.outputGross = round2(m.outputGross + outRow.grossAmount);
      m.outputBase = round2(m.outputBase + outRow.baseAmount);
      m.outputVat = round2(m.outputVat + outRow.vatAmount);
      m.outputChannelCount += 1;
    }

    for (const inRow of inputVatRows) {
      if (!inRow.yearMonth) continue;
      const m = ensureMonth(inRow.yearMonth);
      const base = round2(inRow.baseAmount);
      const vat = round2(inRow.vatAmount);
      const gross = round2(base + vat);
      m.inputGross = round2(m.inputGross + gross);
      m.inputBase = round2(m.inputBase + base);
      m.inputVat = round2(m.inputVat + vat);
      m.inputBillCount += 1;
    }

    const list = Array.from(map.values()).map((row) => ({
      ...row,
      netVat: round2(row.outputVat - row.inputVat),
    }));

    list.sort((a, b) => b.yearMonth.localeCompare(a.yearMonth));
    return list;
  }, [outputVatRows, inputVatRows]);

  // ใบสำคัญสมุดรายวัน (UV/JV/SV) ที่ติ๊ก "ยังไม่เลือกเดือนที่ใช้" — ใช้เป็นตัวเลือกในช่องกรองเดือน
  const unsetVatRowCount = useMemo(
    () =>
      inputVatRows.filter((row) => !row.yearMonth).length +
      outputVatRows.filter((row) => !row.yearMonth).length,
    [inputVatRows, outputVatRows],
  );

  const filteredMonthlyRows = useMemo(() => {
    if (selectedMonthFilter === "all") return monthlyVatRows;
    // รายการที่ยังไม่เลือกเดือนยังไม่ถูกจัดเข้างวด ภ.พ.30 จึงไม่มีแถวสรุปรายเดือน
    if (selectedMonthFilter === UNSET_MONTH_FILTER) return [];
    return monthlyVatRows.filter((r) => r.yearMonth === selectedMonthFilter);
  }, [monthlyVatRows, selectedMonthFilter]);

  const filteredOutputRows = useMemo(() => {
    if (selectedMonthFilter === "all") return outputVatRows;
    if (selectedMonthFilter === UNSET_MONTH_FILTER) {
      return outputVatRows.filter((r) => !r.yearMonth);
    }
    return outputVatRows.filter((r) => r.yearMonth === selectedMonthFilter);
  }, [outputVatRows, selectedMonthFilter]);

  const filteredInputVatRows = useMemo(() => {
    if (selectedMonthFilter === "all") return inputVatRows;
    if (selectedMonthFilter === UNSET_MONTH_FILTER) {
      return inputVatRows.filter((r) => !r.yearMonth);
    }
    return inputVatRows.filter((r) => r.yearMonth === selectedMonthFilter);
  }, [inputVatRows, selectedMonthFilter]);

  const totalInputVatPages = Math.max(
    1,
    Math.ceil(filteredInputVatRows.length / INPUT_VAT_PAGE_SIZE),
  );
  const safeInputVatPage = Math.min(inputVatPage, totalInputVatPages);
  const pagedInputVatRows = useMemo(
    () =>
      filteredInputVatRows.slice(
        (safeInputVatPage - 1) * INPUT_VAT_PAGE_SIZE,
        safeInputVatPage * INPUT_VAT_PAGE_SIZE,
      ),
    [filteredInputVatRows, safeInputVatPage],
  );

  useEffect(() => {
    setInputVatPage(1);
  }, [selectedMonthFilter, subView]);

  // ฟอร์มพิมพ์รายงานภาษีซื้อเรียงจากวันที่เก่าไปใหม่ตามแบบฟอร์มยื่นสรรพากร
  const printInputVatRows = useMemo(() => {
    return [...filteredInputVatRows].sort((a, b) => {
      const cmp = a.entryDate.localeCompare(b.entryDate);
      if (cmp !== 0) return cmp;
      return a.documentNo.localeCompare(b.documentNo);
    });
  }, [filteredInputVatRows]);

  const printInputVatTotals = useMemo(() => {
    let base = 0;
    let vat = 0;
    for (const row of printInputVatRows) {
      base += round2(row.baseAmount);
      vat += round2(row.vatAmount);
    }
    base = round2(base);
    vat = round2(vat);
    return { base, vat, total: round2(base + vat) };
  }, [printInputVatRows]);

  const printMonthLabel =
    selectedMonthFilter === "all"
      ? "ทุกเดือน"
      : selectedMonthFilter === UNSET_MONTH_FILTER
        ? "ยังไม่เลือกเดือนที่ใช้"
        : formatThaiMonthYear(selectedMonthFilter);

  const outputDetailVoucher = useMemo<JournalVoucher | null>(() => {
    if (!outputDetail) return null;
    const source = vatData ? vatData.svVouchers : accountingData.journals;
    return source.find((j) => j.id === outputDetail.id) ?? null;
  }, [outputDetail, vatData, accountingData.journals]);

  const monthDetailOutputRows = useMemo(() => {
    if (!monthDetail) return [];
    return outputVatRows.filter(
      (row) => row.yearMonth === monthDetail.yearMonth,
    );
  }, [monthDetail, outputVatRows]);

  const monthDetailInputRows = useMemo(() => {
    if (!monthDetail) return [];
    return inputVatRows.filter(
      (row) => row.yearMonth === monthDetail.yearMonth,
    );
  }, [monthDetail, inputVatRows]);

  const totals = useMemo(() => {
    const totalOutputGross = round2(
      filteredMonthlyRows.reduce((s, r) => s + r.outputGross, 0),
    );
    const totalOutputBase = round2(
      filteredMonthlyRows.reduce((s, r) => s + r.outputBase, 0),
    );
    const totalOutputVat = round2(
      filteredMonthlyRows.reduce((s, r) => s + r.outputVat, 0),
    );
    const totalInputGross = round2(
      filteredMonthlyRows.reduce((s, r) => s + r.inputGross, 0),
    );
    const totalInputBase = round2(
      filteredMonthlyRows.reduce((s, r) => s + r.inputBase, 0),
    );
    const totalInputVat = round2(
      filteredMonthlyRows.reduce((s, r) => s + r.inputVat, 0),
    );
    const netVat = round2(totalOutputVat - totalInputVat);
    return {
      totalOutputGross,
      totalOutputBase,
      totalOutputVat,
      totalInputGross,
      totalInputBase,
      totalInputVat,
      netVat,
    };
  }, [filteredMonthlyRows]);

  const handleExportCsv = () => {
    const filterFileTag =
      selectedMonthFilter === UNSET_MONTH_FILTER
        ? "unset-month"
        : selectedMonthFilter;
    if (subView === "pp30_summary") {
      const headers = [
        "งวดภาษี (เดือน)",
        "ยอดขายก่อนภาษี",
        "ภาษีขาย 7%",
        "ยอดขายรวมภาษี",
        "ยอดซื้อก่อนภาษี",
        "ภาษีซื้อ 7%",
        "ส่วนต่างภาษีสุทธิ (ภ.พ.30)",
        "สถานะการชำระ/เครดิตภาษี",
      ];
      const rows = filteredMonthlyRows.map((r) => [
        r.yearMonth,
        r.outputBase.toFixed(2),
        r.outputVat.toFixed(2),
        r.outputGross.toFixed(2),
        r.inputBase.toFixed(2),
        r.inputVat.toFixed(2),
        r.netVat.toFixed(2),
        r.netVat > 0
          ? "ชำระภาษีเพิ่ม (ภ.พ.30)"
          : r.netVat < 0
            ? "เครดิตภาษียกไป"
            : "พอดี 0.00",
      ]);
      const csv = [
        headers.map(escapeCsvCell).join(","),
        ...rows.map((r) => r.map(escapeCsvCell).join(",")),
      ].join("\n");
      downloadCsvFile(`vat-pp30-summary.csv`, csv);
      toast.success("ดาวน์โหลดสรุปแบบ ภ.พ.30 เรียบร้อย");
    } else if (subView === "output_vat") {
      const headers = [
        "งวดเดือน",
        "วันที่",
        "เลขที่เอกสาร",
        "ช่องทางแพลตฟอร์ม",
        "อ้างอิงจำนวนบิล",
        "มูลค่าสินค้า/บริการ (ก่อนภาษี)",
        "ภาษีขาย 7%",
        "ยอดรวมทั้งสิ้น (รวมภาษี)",
      ];
      const rows = filteredOutputRows.map((r) => [
        r.yearMonth || "ยังไม่เลือกเดือนที่ใช้",
        r.entryDate,
        r.documentNo,
        r.channel,
        r.referenceNo,
        r.baseAmount.toFixed(2),
        r.vatAmount.toFixed(2),
        r.grossAmount.toFixed(2),
      ]);
      const csv = [
        headers.map(escapeCsvCell).join(","),
        ...rows.map((r) => r.map(escapeCsvCell).join(",")),
      ].join("\n");
      downloadCsvFile(`output-vat-report-${filterFileTag}.csv`, csv);
      toast.success("ดาวน์โหลดรายงานภาษีขายเรียบร้อย");
    } else {
      const headers = [
        "งวดเดือนภาษี",
        "วันที่ใบกำกับภาษี",
        "ที่มา",
        "เลขที่ใบกำกับภาษีซื้อ",
        "เลขที่เอกสารระบบ",
        "ชื่อผู้ขาย / ร้านค้า",
        "เลขประจำตัวผู้เสียภาษี 13 หลัก",
        "หมวดค่าใช้จ่าย",
        "มูลค่าก่อนภาษี",
        "ภาษีซื้อ 7%",
        "ยอดรวมทั้งสิ้น",
      ];
      const rows = filteredInputVatRows.map((r) => {
        const base = round2(r.baseAmount);
        const vat = round2(r.vatAmount);
        return [
          r.yearMonth || "ยังไม่เลือกเดือนที่ใช้",
          r.entryDate,
          inputVatSourceLabel(r, true),
          r.taxInvoiceNo || "-",
          r.documentNo,
          r.vendorName || "-",
          r.vendorTaxId || "-",
          r.categoryLabel,
          base.toFixed(2),
          vat.toFixed(2),
          round2(base + vat).toFixed(2),
        ];
      });
      const csv = [
        headers.map(escapeCsvCell).join(","),
        ...rows.map((r) => r.map(escapeCsvCell).join(",")),
      ].join("\n");
      downloadCsvFile(`input-vat-report-${filterFileTag}.csv`, csv);
      toast.success("ดาวน์โหลดรายงานภาษีซื้อเรียบร้อย");
    }
  };

  return (
    <div className="flex flex-col gap-3.5">
      {/* Top 3 KPI Summary Cards */}
      <div className="no-print grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card className="flex flex-col justify-between gap-1.5 border-amber-200/80 bg-gradient-to-br from-amber-50/70 to-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1.5 text-[12.5px] font-bold whitespace-nowrap text-amber-900">
              <ArrowUpRightIcon className="size-4 text-amber-700" />
              ภาษีขายรวม 7%
            </span>
            <Badge
              variant="outline"
              className="shrink-0 border-amber-200 bg-white font-mono text-[10.5px] font-semibold text-amber-800"
            >
              27111 · {outputVatRows.length} งวด
            </Badge>
          </div>
          <div className="font-mono text-[20px] font-extrabold text-amber-950">
            ฿{formatBaht(totals.totalOutputVat)}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11.5px] text-muted-foreground">
            <span className="whitespace-nowrap">ฐานภาษีขายก่อนภาษี: ฿{formatBaht(totals.totalOutputBase)}</span>
            <span className="font-mono whitespace-nowrap">รวมภาษี ฿{formatBaht(totals.totalOutputGross)}</span>
          </div>
        </Card>

        <Card className="flex flex-col justify-between gap-1.5 border-sky-200/80 bg-gradient-to-br from-sky-50/70 to-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1.5 text-[12.5px] font-bold whitespace-nowrap text-sky-900">
              <ArrowDownRightIcon className="size-4 text-sky-700" />
              ภาษีซื้อรวม 7%
            </span>
            <Badge
              variant="outline"
              className="shrink-0 border-sky-200 bg-white font-mono text-[10.5px] font-semibold text-sky-800"
            >
              17111 · {inputVatRows.length} รายการ
            </Badge>
          </div>
          <div className="font-mono text-[20px] font-extrabold text-sky-950">
            ฿{formatBaht(totals.totalInputVat)}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11.5px] text-muted-foreground">
            <span className="whitespace-nowrap">ฐานภาษีซื้อก่อนภาษี: ฿{formatBaht(totals.totalInputBase)}</span>
            <span className="font-mono whitespace-nowrap">บิลรายจ่ายที่มีใบกำกับภาษี</span>
          </div>
        </Card>

        <Card
          className={cn(
            "flex flex-col justify-between gap-1.5 p-4",
            totals.netVat > 0
              ? "border-rose-200/80 bg-gradient-to-br from-rose-50/70 to-card"
              : "border-emerald-200/80 bg-gradient-to-br from-emerald-50/70 to-card",
          )}
        >
          <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 text-[12.5px] font-bold whitespace-nowrap",
                  totals.netVat > 0 ? "text-rose-900" : "text-emerald-900",
                )}
              >
                <ScaleIcon className="size-4" />
                ยอดสุทธิ ภ.พ.30
              </span>
              <span className="text-[10.5px] font-medium whitespace-nowrap opacity-75">
                (ภาษีขาย - ภาษีซื้อ)
              </span>
            </span>
            <Badge
              variant="outline"
              className={cn(
                "shrink-0 bg-white font-mono text-[10.5px] font-semibold whitespace-nowrap",
                totals.netVat > 0
                  ? "border-rose-200 text-rose-700"
                  : "border-emerald-200 text-emerald-700",
              )}
            >
              {totals.netVat > 0 ? "ชำระภาษีเพิ่ม (27115)" : "เครดิตภาษียกไป"}
            </Badge>
          </div>
          <div
            className={cn(
              "font-mono text-[20px] font-extrabold",
              totals.netVat > 0 ? "text-rose-700" : "text-emerald-700",
            )}
          >
            ฿{formatBaht(totals.netVat)}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11.5px] text-muted-foreground">
            <span className="whitespace-nowrap">งวดที่แสดง: {periodLabel}</span>
            <span className="whitespace-nowrap">ยื่นภายในวันที่ 15 ของเดือนถัดไป</span>
          </div>
        </Card>
      </div>

      {/* แท็บย่อยของภาษีมูลค่าเพิ่ม (ชั้นที่ 2) */}
      <SectionTabs
        ariaLabel="เลือกประเภทรายงานภาษีมูลค่าเพิ่ม"
        value={subView}
        onValueChange={(v) => setSubView(v as typeof subView)}
        gridClassName="grid-cols-2 sm:grid-cols-3 lg:grid-cols-5"
        options={[
          {
            value: "input_docs",
            label: "เอกสารภาษีซื้อ",
            description: "จัดการเอกสารภาษีซื้อ",
            count: allActiveExpenseRecords.length,
            icon: FolderOpenIcon,
          },
          {
            value: "pp30_summary",
            label: "สรุป ภ.พ.30",
            description: "เตรียมแบบภาษีรายเดือน",
            count: monthlyVatRows.length,
            icon: ScaleIcon,
          },
          {
            value: "pp36_report",
            label: "ภาษีซื้อ ภ.พ.36",
            description: "รายงานภาษีซื้อ ภ.พ.36",
            count: pp36Records.length,
            icon: GlobeIcon,
          },
          {
            value: "input_vat",
            label: "ภาษีซื้อ ภ.พ.30",
            description: "รายงานภาษีซื้อ ภ.พ.30",
            count: inputVatRows.length,
            icon: FileTextIcon,
          },
          {
            value: "output_vat",
            label: "ภาษีขาย ภ.พ.30",
            description: "รายงานภาษีขาย ภ.พ.30",
            count: outputVatRows.length,
            icon: FileSpreadsheetIcon,
          },
        ]}
      />

      {/* แถบเครื่องมือของรายงานภาษี: เลือกเดือนภาษี + พิมพ์/ดาวน์โหลด/ปิดภาษี */}
      <div className="no-print flex flex-col gap-2 rounded-2xl border border-border bg-card p-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex w-full flex-col gap-2 lg:w-auto lg:flex-row lg:items-center lg:gap-2">
          {periodControl}
          <div className="flex w-full flex-col gap-1 lg:w-auto lg:flex-row lg:items-center lg:gap-2">
            <span className="text-[12px] font-bold whitespace-nowrap text-muted-foreground">
              เดือนที่ใช้ภาษี
            </span>
            <Select
            value={selectedMonthFilter}
            onValueChange={(val) => setSelectedMonthFilter(val)}
          >
            <SelectTrigger
              aria-label="กรองตามเดือนภาษี"
              className="h-10 min-h-[40px] w-full rounded-[10px] border-input bg-card px-2.5 text-[12px] font-semibold lg:w-[210px]"
            >
              <SelectValue placeholder="เลือกเดือนภาษี" />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="all">
                ทุกเดือนภาษี ({monthlyVatRows.length})
              </SelectItem>
              <SelectItem value={UNSET_MONTH_FILTER}>
                ยังไม่เลือกเดือน ({unsetVatRowCount})
              </SelectItem>
              {monthlyVatRows.map((m) => (
                <SelectItem key={m.yearMonth} value={m.yearMonth}>
                  เดือนที่ใช้ภาษี {formatThaiMonthYearShort(m.yearMonth)}
                </SelectItem>
              ))}
            </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid w-full grid-cols-2 gap-2 lg:flex lg:w-auto lg:flex-wrap lg:items-center">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (subView === "input_vat") {
                setPrintOpen(true);
              } else {
                window.print();
              }
            }}
            className="min-h-10 w-full gap-1 px-2.5 text-[12px] font-semibold whitespace-nowrap lg:w-auto"
          >
            <PrinterIcon className="size-3.5 text-sky-700" />
            พิมพ์
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={handleExportCsv}
            className="min-h-10 w-full gap-1 px-2.5 text-[12px] font-semibold whitespace-nowrap lg:w-auto"
          >
            <DownloadIcon className="size-3.5 text-emerald-700" />
            ดาวน์โหลด
          </Button>

          <Button
            type="button"
            onClick={() => {
              const latest = filteredMonthlyRows[0] || monthlyVatRows[0] || {
                yearMonth: new Date().toISOString().slice(0, 7),
                outputVat: totals.totalOutputVat,
                inputVat: totals.totalInputVat,
              };
              onOpenVatClosingJv({
                yearMonth: latest.yearMonth,
                outputVat: latest.outputVat,
                inputVat: latest.inputVat,
              });
            }}
            className="col-span-2 min-h-10 w-full gap-1 bg-sky-600 px-2.5 text-[12px] font-bold whitespace-nowrap text-white shadow-xs hover:bg-sky-700 lg:col-span-1 lg:w-auto"
          >
            <SparklesIcon className="size-3.5" />
            ปิดภาษี ภ.พ.30
          </Button>
        </div>
      </div>

      {/* Main Content Card */}
      {subView === "pp30_summary" ? (
        <Card className="overflow-hidden border-border">
          <div className="flex flex-col gap-2 p-2.5 min-[1360px]:hidden print:hidden">
            {filteredMonthlyRows.length === 0 ? (
              <p className="px-2 py-8 text-center text-[12.5px] text-muted-foreground">
                {selectedMonthFilter === UNSET_MONTH_FILTER
                  ? "รายการที่ยังไม่เลือกเดือนที่ใช้ภาษีจะยังไม่ถูกจัดเข้างวด ภ.พ.30 — เลือกดูรายการได้ที่แท็บ ภาษีซื้อ ภ.พ.30"
                  : "ยังไม่มีรายการภาษีขายหรือภาษีซื้อในงวดที่เลือก"}
              </p>
            ) : (
              filteredMonthlyRows.map((row) => {
                const isPayable = row.netVat > 0;
                return (
                  <div
                    key={row.yearMonth}
                    onClick={() => setMonthDetail(row)}
                    className="cursor-pointer rounded-xl border border-border bg-card p-3 text-[12.5px] text-foreground active:bg-muted/50"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] font-bold text-foreground">
                          {formatThaiMonthYearShort(row.yearMonth)}
                        </div>
                        <div className="text-[12px] text-muted-foreground">
                          ขาย {row.outputChannelCount} ช่องทาง · ซื้อ {row.inputBillCount} รายการ
                        </div>
                      </div>
                      <Badge
                        variant="outline"
                        className={cn(
                          "max-w-[55%] shrink-0 text-[12px] font-semibold whitespace-normal",
                          isPayable
                            ? "border-rose-200 bg-rose-50 text-rose-700"
                            : "border-emerald-200 bg-emerald-50 text-emerald-700",
                        )}
                      >
                        {isPayable ? "ชำระภาษีเพิ่ม (ภ.พ.30)" : "เครดิตภาษียกไป"}
                      </Badge>
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-right">
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">ฐานภาษีขาย</div>
                        <div className="font-mono text-[12.5px] break-words tabular-nums">
                          {formatBaht(row.outputBase)}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">ภาษีขาย 7%</div>
                        <div className="font-mono text-[12.5px] font-bold break-words text-amber-800 tabular-nums">
                          {formatBaht(row.outputVat)}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">ภาษีสุทธิ ภ.พ.30</div>
                        <div
                          className={cn(
                            "font-mono text-[12.5px] font-extrabold break-words tabular-nums",
                            isPayable ? "text-rose-700" : "text-emerald-700",
                          )}
                        >
                          {formatBaht(row.netVat)}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-right">
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">ฐานภาษีซื้อ</div>
                        <div className="font-mono text-[12.5px] break-words tabular-nums">
                          {row.inputBase > 0 ? formatBaht(row.inputBase) : "-"}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">ภาษีซื้อ 7%</div>
                        <div className="font-mono text-[12.5px] font-bold break-words text-sky-700 tabular-nums">
                          {row.inputVat > 0 ? formatBaht(row.inputVat) : "-"}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-col gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMonthDetail(row);
                        }}
                        className="min-h-10 w-full gap-1 text-[12px] font-semibold whitespace-nowrap"
                      >
                        <EyeIcon className="size-3.5 text-sky-700" />
                        ดูรายละเอียด
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenVatClosingJv({
                            yearMonth: row.yearMonth,
                            outputVat: row.outputVat,
                            inputVat: row.inputVat,
                          });
                        }}
                        className="min-h-10 w-full gap-1 border-purple-200 bg-purple-50/70 text-[12px] font-semibold whitespace-nowrap text-purple-800 hover:bg-purple-100"
                      >
                        <SparklesIcon className="size-3.5" />
                        ปิดภาษี {formatThaiMonthYearShort(row.yearMonth)}
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
            {filteredMonthlyRows.length > 0 && (
              <div className="rounded-xl border border-border bg-muted/50 p-3 text-[12.5px] font-bold text-foreground">
                <div className="text-[13px]">
                  รวมทั้งหมด ({filteredMonthlyRows.length} เดือน)
                </div>
                <div className="mt-1.5 flex flex-col gap-1 text-[12px] font-semibold">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">ฐานภาษีขาย</span>
                    <span className="font-mono whitespace-nowrap tabular-nums">
                      ฿{formatBaht(totals.totalOutputBase)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">ภาษีขาย 7%</span>
                    <span className="font-mono whitespace-nowrap text-amber-900 tabular-nums">
                      ฿{formatBaht(totals.totalOutputVat)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">ฐานภาษีซื้อ</span>
                    <span className="font-mono whitespace-nowrap tabular-nums">
                      ฿{formatBaht(totals.totalInputBase)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">ภาษีซื้อ 7%</span>
                    <span className="font-mono whitespace-nowrap text-sky-900 tabular-nums">
                      ฿{formatBaht(totals.totalInputVat)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">ภาษีสุทธิ ภ.พ.30</span>
                    <span
                      className={cn(
                        "font-mono whitespace-nowrap tabular-nums",
                        totals.netVat > 0 ? "text-rose-700" : "text-emerald-700",
                      )}
                    >
                      ฿{formatBaht(totals.netVat)}
                    </span>
                  </div>
                </div>
                <div className="mt-1.5 text-[12px] font-normal text-slate-600">
                  {totals.netVat > 0
                    ? "ยอดรวมต้องนำส่งกรมสรรพากร"
                    : "ยอดรวมเครดิตภาษีซื้อ"}
                </div>
              </div>
            )}
          </div>
          <div className="hidden min-[1360px]:block print:block">
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full min-w-[880px] border-collapse text-left text-[12.5px] [&_td]:px-2.5 [&_th]:px-2.5 print:min-w-0">
              <thead className="bg-sky-700 text-white">
                <tr>
                  <th className="px-4 py-3 font-semibold">งวดภาษี (เดือน)</th>
                  <th className="px-3 py-3 text-right font-semibold">
                    ฐานภาษีขาย (ก่อนภาษี)
                  </th>
                  <th className="px-3 py-3 text-right font-semibold">
                    ภาษีขาย 7% (27111)
                  </th>
                  <th className="px-3 py-3 text-right font-semibold">
                    ฐานภาษีซื้อ (ก่อนภาษี)
                  </th>
                  <th className="px-3 py-3 text-right font-semibold">
                    ภาษีซื้อ 7% (17111)
                  </th>
                  <th className="px-3 py-3 text-right font-semibold">
                    ภาษีสุทธิ ภ.พ.30
                  </th>
                  <th className="px-3 py-3 font-semibold">สถานะแบบ ภ.พ.30</th>
                  <th className="no-print px-3 py-3 text-center font-semibold">
                    ปิดบัญชีภาษี
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-card">
                {filteredMonthlyRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="px-4 py-10 text-center text-muted-foreground"
                    >
                      {selectedMonthFilter === UNSET_MONTH_FILTER
                        ? "รายการที่ยังไม่เลือกเดือนที่ใช้ภาษีจะยังไม่ถูกจัดเข้างวด ภ.พ.30 — เลือกดูรายการได้ที่แท็บ ภาษีซื้อ ภ.พ.30"
                        : "ยังไม่มีรายการภาษีขายหรือภาษีซื้อในงวดที่เลือก"}
                    </td>
                  </tr>
                ) : (
                  filteredMonthlyRows.map((row) => {
                    const isPayable = row.netVat > 0;
                    return (
                      <tr
                        key={row.yearMonth}
                        onClick={() => setMonthDetail(row)}
                        className="cursor-pointer transition-colors hover:bg-sky-50/40"
                      >
                        <td className="whitespace-nowrap px-4 py-3 text-[13px] font-bold text-foreground">
                          {formatThaiMonthYearShort(row.yearMonth)}
                          <div className="font-sans text-[11px] font-normal text-muted-foreground">
                            ขาย {row.outputChannelCount} ช่องทาง · ซื้อ {row.inputBillCount} รายการ
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMonthDetail(row);
                            }}
                            className="no-print mt-1 inline-flex min-h-7 items-center gap-1 rounded-md text-[11px] font-semibold text-sky-700 hover:underline"
                          >
                            <EyeIcon className="size-3.5" />
                            ดูรายละเอียด
                          </button>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-foreground">
                          {formatBaht(row.outputBase)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono font-bold text-amber-800">
                          {formatBaht(row.outputVat)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-foreground">
                          {row.inputBase > 0 ? formatBaht(row.inputBase) : "-"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono font-bold text-sky-700">
                          {row.inputVat > 0 ? formatBaht(row.inputVat) : "-"}
                        </td>
                        <td
                          className={cn(
                            "whitespace-nowrap px-3 py-3 text-right font-mono text-[13.5px] font-extrabold",
                            isPayable ? "text-rose-700" : "text-emerald-700",
                          )}
                        >
                          {formatBaht(row.netVat)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-[11px] font-semibold",
                              isPayable
                                ? "border-rose-200 bg-rose-50 text-rose-700"
                                : "border-emerald-200 bg-emerald-50 text-emerald-700",
                            )}
                          >
                            {isPayable
                              ? "ชำระภาษีเพิ่ม (ภ.พ.30)"
                              : "เครดิตภาษียกไป"}
                          </Badge>
                        </td>
                        <td className="no-print whitespace-nowrap px-3 py-3 text-center">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenVatClosingJv({
                                yearMonth: row.yearMonth,
                                outputVat: row.outputVat,
                                inputVat: row.inputVat,
                              });
                            }}
                            className="h-8 gap-1 border-purple-200 bg-purple-50/70 text-[11.5px] font-semibold text-purple-800 hover:bg-purple-100"
                          >
                            <SparklesIcon className="size-3.5" />
                            ปิดภาษี {formatThaiMonthYearShort(row.yearMonth)}
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              {filteredMonthlyRows.length > 0 && (
                <tfoot className="border-t-2 border-slate-300 bg-slate-50 font-bold">
                  <tr>
                    <td className="px-4 py-3 text-slate-900">
                      รวมทั้งหมด ({filteredMonthlyRows.length} เดือน)
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-slate-900">
                      ฿{formatBaht(totals.totalOutputBase)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-amber-900">
                      ฿{formatBaht(totals.totalOutputVat)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-slate-900">
                      ฿{formatBaht(totals.totalInputBase)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-sky-900">
                      ฿{formatBaht(totals.totalInputVat)}
                    </td>
                    <td
                      className={cn(
                        "px-3 py-3 text-right font-mono text-[14px]",
                        totals.netVat > 0 ? "text-rose-700" : "text-emerald-700",
                      )}
                    >
                      ฿{formatBaht(totals.netVat)}
                    </td>
                    <td colSpan={2} className="px-3 py-3 text-[11.5px] text-slate-600">
                      {totals.netVat > 0
                        ? "ยอดรวมต้องนำส่งกรมสรรพากร"
                        : "ยอดรวมเครดิตภาษีซื้อ"}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          </div>
        </Card>
      ) : subView === "output_vat" ? (
        <Card className="overflow-hidden border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-3 text-[12.5px]">
            <div className="font-bold text-foreground">
              รายงานภาษีขาย 7% (ผังบัญชี 27111) แยกตามช่องทางและเดือนภาษี
              <span className="ml-2 font-normal text-muted-foreground">
                (คลิกที่แถวเพื่อดูรายละเอียด)
              </span>
            </div>
            <div className="font-mono text-[12px] font-semibold text-amber-900">
              รวมภาษีขายที่แสดง: ฿
              {formatBaht(
                filteredOutputRows.reduce((s, r) => s + r.vatAmount, 0),
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2 p-2.5 min-[1360px]:hidden print:hidden">
            {filteredOutputRows.map((row) => (
              <div
                key={row.id}
                onClick={() => setOutputDetail(row)}
                className={cn(
                  "cursor-pointer rounded-xl border border-border bg-card p-3 text-[12.5px] text-foreground active:bg-muted/50",
                  recentJournalKeys.includes(row.id) && RECENT_AURA_CLASS,
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-[13px] font-bold break-words text-sky-700">
                      {row.documentNo}
                    </div>
                    <div className="text-[12px] text-muted-foreground">
                      {vatYearMonthLabel(row.yearMonth)} · {formatThaiDate(row.entryDate)}
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className="max-w-[50%] shrink-0 text-[12px] font-semibold whitespace-normal"
                  >
                    {row.channel}
                  </Badge>
                </div>
                <div className="mt-2 text-[12px]">
                  <span className="text-muted-foreground">อ้างอิงจำนวนบิล: </span>
                  <span className="break-words text-foreground">{row.referenceNo}</span>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-right">
                  <div className="min-w-0">
                    <div className="text-[12px] text-muted-foreground">มูลค่าก่อนภาษี</div>
                    <div className="font-mono text-[12.5px] break-words tabular-nums">
                      {formatBaht(row.baseAmount)}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12px] text-muted-foreground">ภาษีขาย 7%</div>
                    <div className="font-mono text-[12.5px] font-bold break-words text-amber-800 tabular-nums">
                      {formatBaht(row.vatAmount)}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12px] text-muted-foreground">ยอดขายรวมภาษี</div>
                    <div className="font-mono text-[12.5px] font-bold break-words tabular-nums">
                      {formatBaht(row.grossAmount)}
                    </div>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOutputDetail(row);
                  }}
                  className="mt-2 min-h-10 w-full gap-1 text-[12px] font-semibold whitespace-nowrap"
                >
                  <EyeIcon className="size-3.5 text-sky-700" />
                  ดูรายละเอียด
                </Button>
              </div>
            ))}
          </div>
          <div className="hidden min-[1360px]:block print:block">
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full min-w-[780px] border-collapse text-left text-[12.5px] print:min-w-0">
              <thead className="bg-sky-700 text-white">
                <tr>
                  <th className="px-4 py-3 font-semibold">งวดเดือน</th>
                  <th className="px-3 py-3 font-semibold">วันที่สมุดรายวัน</th>
                  <th className="px-3 py-3 font-semibold">เลขที่ใบสำคัญขาย</th>
                  <th className="px-3 py-3 font-semibold">ช่องทางแพลตฟอร์ม</th>
                  <th className="px-3 py-3 text-right font-semibold">
                    มูลค่าก่อนภาษี (ฐานภาษี)
                  </th>
                  <th className="px-3 py-3 text-right font-semibold">
                    ภาษีขาย 7%
                  </th>
                  <th className="px-4 py-3 text-right font-semibold">
                    ยอดขายรวมภาษี
                  </th>
                  <th className="no-print px-4 py-3 text-center font-semibold">
                    รายละเอียด
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-card">
                {filteredOutputRows.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => setOutputDetail(row)}
                    className={cn(
                      "cursor-pointer hover:bg-sky-50/40",
                      recentJournalKeys.includes(row.id) && RECENT_AURA_ROW_CLASS,
                    )}
                  >
                    <td className="whitespace-nowrap px-4 py-3 font-bold">
                      {vatYearMonthLabel(row.yearMonth)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 font-mono">
                      {formatThaiDate(row.entryDate)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 font-mono font-bold text-sky-700">
                      {row.documentNo}
                    </td>
                    <td className="px-3 py-3">
                      <span className="font-semibold text-foreground">
                        {row.channel}
                      </span>
                      <span className="ml-2 text-[11.5px] text-muted-foreground">
                        ({row.referenceNo})
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono">
                      {formatBaht(row.baseAmount)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono font-bold text-amber-800">
                      {formatBaht(row.vatAmount)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-bold">
                      {formatBaht(row.grossAmount)}
                    </td>
                    <td className="no-print px-4 py-3 text-center">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOutputDetail(row);
                        }}
                        className="h-8 gap-1 px-2.5 text-[11.5px] font-semibold"
                      >
                        <EyeIcon className="size-3.5 text-sky-700" />
                        ดูรายละเอียด
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </div>
        </Card>
      ) : subView === "input_vat" ? (
        <Card className="overflow-hidden border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-3 text-[12.5px]">
            <div className="font-bold text-foreground">
              รายงานภาษีซื้อ 7% (ผังบัญชี 17111) จากสมุดรายวันซื้อ (UV)/ทั่วไป (JV)
              และบิลค่าใช้จ่าย
              {(onViewJournal || onViewRecord) && (
                <span className="ml-2 font-normal text-muted-foreground">
                  (คลิกที่แถวเพื่อเปิดใบสำคัญสมุดรายวัน / บิล)
                </span>
              )}
            </div>
            <div className="font-mono text-[12px] font-semibold text-sky-900">
              รวมภาษีซื้อที่แสดง: ฿
              {formatBaht(
                filteredInputVatRows.reduce((s, r) => s + r.vatAmount, 0),
              )}
            </div>
          </div>

          {filteredInputVatRows.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <div className="text-[14px] font-bold text-foreground">
                {selectedMonthFilter === UNSET_MONTH_FILTER
                  ? "ไม่มีรายการภาษีซื้อที่ยังไม่เลือกเดือนที่ใช้ภาษี"
                  : "ยังไม่มีรายการภาษีซื้อ 7% ในงวดที่เลือก"}
              </div>
              <p className="mt-1 max-w-[560px] text-[12.5px] text-muted-foreground">
                {selectedMonthFilter === UNSET_MONTH_FILTER
                  ? "ใบสำคัญสมุดรายวันซื้อ (UV) / ทั่วไป (JV) ที่ติ๊ก \"ยังไม่เลือกเดือนที่ใช้\" จะแสดงที่นี่ — เปิดใบสำคัญเพื่อแก้ไขแล้วเลือกเดือนที่ใช้ภาษีได้ภายหลัง"
                  : "ภาษีซื้อจากสมุดรายวันซื้อ (UV) หรือสมุดรายวันทั่วไป (JV) ที่เดบิตบัญชี 17111 และบิลค่าใช้จ่ายที่เลือกคำนวณภาษีมูลค่าเพิ่ม 7% จะปรากฏที่นี่โดยอัตโนมัติ — เลือกเดือนที่ใช้ภาษีจากช่องด้านบนเพื่อกรองตามงวด ภ.พ.30"}
              </p>
            </div>
          ) : (
            <>
            <div className="flex flex-col gap-2 p-2.5 min-[1360px]:hidden print:hidden">
              {pagedInputVatRows.map((row) => {
                const base = round2(row.baseAmount);
                const vat = round2(row.vatAmount);
                const openJournal =
                  row.voucher && onViewJournal
                    ? () => onViewJournal(row.voucher!)
                    : undefined;
                const openBill =
                  row.record && onViewRecord
                    ? () => onViewRecord(row.record!)
                    : undefined;
                const handleOpen = openJournal || openBill;
                return (
                  <div
                    key={row.id}
                    onClick={handleOpen}
                    className={cn(
                      "rounded-xl border border-border bg-card p-3 text-[12.5px] text-foreground",
                      handleOpen && "cursor-pointer active:bg-muted/50",
                      (row.voucher
                        ? recentJournalKeys.includes(row.voucher.id)
                        : recentExpenseKeys.includes(
                            `expense-${row.record?.id ?? ""}`,
                          )) && RECENT_AURA_CLASS,
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-[13px] font-bold break-words text-sky-700">
                          {row.documentNo}
                        </div>
                        <div className="font-mono text-[12px] text-muted-foreground">
                          {formatThaiDate(row.entryDate)} · {vatPeriodLabel(row.yearMonth)}
                        </div>
                      </div>
                      <Badge
                        variant="outline"
                        className={cn(
                          "shrink-0 text-[12px] font-semibold whitespace-nowrap",
                          row.source === "journal"
                            ? "border-sky-200 bg-sky-50 text-sky-800"
                            : "border-slate-200 bg-slate-50 text-slate-700",
                        )}
                      >
                        {inputVatSourceLabel(row)}
                      </Badge>
                    </div>
                    <div className="mt-2 flex flex-col gap-1.5">
                      <div>
                        <div className="text-[12px] text-muted-foreground">เลขที่ใบกำกับภาษีซื้อ</div>
                        <div className="font-mono text-[12.5px] font-bold break-words">
                          {row.taxInvoiceNo || "-"}
                        </div>
                      </div>
                      <div>
                        <div className="text-[12px] text-muted-foreground">ชื่อผู้ขาย / เลขผู้เสียภาษี 13 หลัก</div>
                        <div className="text-[12.5px] font-semibold break-words">
                          {row.vendorName || "-"}
                        </div>
                        {row.vendorTaxId && (
                          <div className="font-mono text-[12px] break-words text-muted-foreground">
                            เลขผู้เสียภาษี: {row.vendorTaxId}
                          </div>
                        )}
                      </div>
                      <div>
                        <div className="text-[12px] text-muted-foreground">หมวดบัญชีค่าใช้จ่าย</div>
                        <div className="text-[12.5px] break-words">{row.categoryLabel}</div>
                      </div>
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-right">
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">มูลค่าก่อนภาษี</div>
                        <div className="font-mono text-[12.5px] break-words tabular-nums">
                          {formatBaht(base)}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">ภาษีซื้อ 7%</div>
                        <div className="font-mono text-[12.5px] font-bold break-words text-sky-700 tabular-nums">
                          {formatBaht(vat)}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">ยอดรวมสุทธิ</div>
                        <div className="font-mono text-[12.5px] font-bold break-words tabular-nums">
                          {formatBaht(base + vat)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="hidden min-[1360px]:block print:block">
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full min-w-[960px] border-collapse text-left text-[12.5px] print:min-w-0">
                <thead className="bg-sky-700 text-white">
                  <tr>
                    <th className="px-4 py-3 font-semibold">วันที่ / งวดภาษี</th>
                    <th className="px-3 py-3 font-semibold">ที่มา</th>
                    <th className="px-3 py-3 font-semibold">เลขที่ใบกำกับภาษีซื้อ</th>
                    <th className="px-3 py-3 font-semibold">เลขที่เอกสาร</th>
                    <th className="px-3 py-3 font-semibold">
                      ชื่อผู้ขาย / เลขผู้เสียภาษี 13 หลัก
                    </th>
                    <th className="px-3 py-3 font-semibold">หมวดบัญชีค่าใช้จ่าย</th>
                    <th className="px-3 py-3 text-right font-semibold">
                      มูลค่าก่อนภาษี
                    </th>
                    <th className="px-3 py-3 text-right font-semibold">
                      ภาษีซื้อ 7%
                    </th>
                    <th className="px-4 py-3 text-right font-semibold">
                      ยอดรวมสุทธิ
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {pagedInputVatRows.map((row) => {
                    const base = round2(row.baseAmount);
                    const vat = round2(row.vatAmount);
                    const openJournal =
                      row.voucher && onViewJournal
                        ? () => onViewJournal(row.voucher!)
                        : undefined;
                    const openBill =
                      row.record && onViewRecord
                        ? () => onViewRecord(row.record!)
                        : undefined;
                    const handleOpen = openJournal || openBill;
                    return (
                      <tr
                        key={row.id}
                        onClick={handleOpen}
                        className={cn(
                          "hover:bg-sky-50/40",
                          handleOpen && "cursor-pointer",
                          (row.voucher
                            ? recentJournalKeys.includes(row.voucher.id)
                            : recentExpenseKeys.includes(
                                `expense-${row.record?.id ?? ""}`,
                              )) && RECENT_AURA_ROW_CLASS,
                        )}
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-mono">
                          <div>{formatThaiDate(row.entryDate)}</div>
                          <div className="text-[11px] text-muted-foreground">
                            {vatPeriodLabel(row.yearMonth)}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-[10.5px] font-semibold",
                              row.source === "journal"
                                ? "border-sky-200 bg-sky-50 text-sky-800"
                                : "border-slate-200 bg-slate-50 text-slate-700",
                            )}
                          >
                            {inputVatSourceLabel(row)}
                          </Badge>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono font-bold text-foreground">
                          {row.taxInvoiceNo || "-"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono font-bold text-sky-700">
                          {row.documentNo}
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-foreground">
                            {row.vendorName || "-"}
                          </div>
                          {row.vendorTaxId && (
                            <div className="font-mono text-[11px] text-muted-foreground">
                              เลขผู้เสียภาษี: {row.vendorTaxId}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-[12px]">
                          {row.categoryLabel}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono">
                          {formatBaht(base)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono font-bold text-sky-700">
                          {formatBaht(vat)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-bold">
                          {formatBaht(base + vat)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </div>
            </>
          )}
          {filteredInputVatRows.length > INPUT_VAT_PAGE_SIZE && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/15 px-4 py-2.5 text-[12px] print:hidden">
              <span className="font-mono text-muted-foreground">
                หน้า {safeInputVatPage} / {totalInputVatPages} (รวม{" "}
                {filteredInputVatRows.length} รายการ)
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="หน้าก่อนหน้ารายการภาษีซื้อ"
                  disabled={safeInputVatPage <= 1}
                  onClick={() => setInputVatPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeftIcon className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="หน้าถัดไปรายการภาษีซื้อ"
                  disabled={safeInputVatPage >= totalInputVatPages}
                  onClick={() =>
                    setInputVatPage((p) =>
                      Math.min(totalInputVatPages, p + 1),
                    )
                  }
                >
                  <ChevronRightIcon className="size-4" />
                </Button>
              </div>
            </div>
          )}
        </Card>
      ) : subView === "input_docs" ? (
        <Card className="overflow-hidden border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-3 text-[12.5px]">
            <div>
              <span className="font-bold text-foreground">
                จัดการเอกสารภาษีซื้อ และตรวจสอบความครบถ้วนของใบกำกับภาษี
              </span>
              <span className="ml-2 text-muted-foreground">
                (ใช้สิทธิ์ขอคืนภาษีซื้อได้ภายใน 6 เดือนนับจากเดือนที่ออกใบกำกับภาษี)
                {onViewRecord && " · คลิกที่แถวเพื่อดูบิล"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { key: "all", label: "ทั้งหมด" },
                    { key: "ready", label: "พร้อมใช้สิทธิ์" },
                    { key: "missing_tax_info", label: "รอกรอกเลขใบกำกับฯ" },
                    { key: "no_vat", label: "ไม่มีภาษีมูลค่าเพิ่ม" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setInputDocStatusFilter(item.key)}
                    className={cn(
                      "min-h-8 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors",
                      inputDocStatusFilter === item.key
                        ? "border-sky-600 bg-sky-600 text-white"
                        : "border-border bg-background text-foreground hover:bg-muted",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              {onGoToCreateExpense && (
                <Button
                  type="button"
                  size="sm"
                  onClick={onGoToCreateExpense}
                  className="h-8 bg-sky-600 text-[12px] font-bold text-white hover:bg-sky-700"
                >
                  + บันทึกบิลภาษีซื้อใหม่
                </Button>
              )}
            </div>
          </div>

          {filteredInputDocRecords.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <div className="text-[14px] font-bold text-foreground">
                ยังไม่มีเอกสารบิลรายจ่ายหรือใบกำกับภาษีซื้อในหมวดที่เลือก
              </div>
              <p className="mt-1 max-w-[520px] text-[12.5px] text-muted-foreground">
                คลิกปุ่ม &ldquo;+ บันทึกบิลภาษีซื้อใหม่&rdquo; หรือไปที่เมนู &ldquo;รายการบิลค่าใช้จ่าย&rdquo; เพื่อบันทึกใบกำกับภาษีซื้อพร้อมแนบรูปใบเสร็จและระบุเลขผู้เสียภาษี 13 หลัก
              </p>
              {onGoToCreateExpense && (
                <Button
                  type="button"
                  onClick={onGoToCreateExpense}
                  className="mt-3 bg-sky-600 font-bold text-white hover:bg-sky-700"
                >
                  ไปยังหน้าบันทึกบิลค่าใช้จ่าย
                </Button>
              )}
            </div>
          ) : (
            <>
            <div className="flex flex-col gap-2 p-2.5 min-[1360px]:hidden print:hidden">
              {filteredInputDocRecords.map((rec) => {
                const base = round2(
                  rec.subtotalAmount || rec.amount - rec.vatAmount,
                );
                const vat = round2(rec.vatAmount);
                const hasFullTaxDoc =
                  vat > 0 &&
                  Boolean(rec.taxInvoiceNo?.trim()) &&
                  Boolean(rec.vendorTaxId?.trim());
                const [yrStr, moStr] = (rec.yearMonth || "2026-01").split("-");
                const expDate = new Date(
                  Number(yrStr) || 2026,
                  (Number(moStr) || 1) - 1 + 5,
                  1,
                );
                const expYm = `${expDate.getFullYear()}-${String(expDate.getMonth() + 1).padStart(2, "0")}`;
                return (
                  <div
                    key={rec.id}
                    onClick={() => onViewRecord?.(rec)}
                    className={cn(
                      "rounded-xl border border-border bg-card p-3 text-[12.5px] text-foreground",
                      onViewRecord && "cursor-pointer active:bg-muted/50",
                      recentExpenseKeys.includes(`expense-${rec.id}`) &&
                        RECENT_AURA_CLASS,
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-[13px] font-bold break-words text-sky-700">
                          {rec.documentNo}
                        </div>
                        <div className="font-mono text-[12px] text-muted-foreground">
                          {formatThaiDate(rec.entryDate)}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-[12px] text-muted-foreground">ภาษีซื้อ 7%</div>
                        <div className="font-mono text-[13px] font-semibold whitespace-nowrap text-sky-700 tabular-nums">
                          {vat > 0 ? formatBaht(vat) : "-"}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-col gap-1.5">
                      <div>
                        <div className="text-[12px] text-muted-foreground">เลขใบกำกับภาษีซื้อ</div>
                        <div className="font-mono text-[12.5px] font-bold break-words">
                          {rec.taxInvoiceNo || "ยังไม่ระบุเลขใบกำกับฯ"}
                        </div>
                      </div>
                      <div>
                        <div className="text-[12px] text-muted-foreground">ผู้จำหน่าย / เลขผู้เสียภาษี</div>
                        <div className="text-[12.5px] font-semibold break-words">
                          {rec.vendorName || rec.title}
                        </div>
                        <div className="font-mono text-[12px] break-words text-muted-foreground">
                          {rec.vendorTaxId
                            ? `เลขผู้เสียภาษี: ${rec.vendorTaxId}`
                            : "ยังไม่ระบุเลขผู้เสียภาษี 13 หลัก"}
                        </div>
                      </div>
                      <div>
                        <div className="text-[12px] text-muted-foreground">กำหนดใช้สิทธิ์ 6 เดือน</div>
                        <div className="font-mono text-[12px] text-muted-foreground">
                          {vat > 0 ? `ภายในงวด ${expYm}` : "-"}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-right">
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">มูลค่าก่อนภาษี</div>
                        <div className="font-mono text-[12.5px] break-words tabular-nums">
                          {formatBaht(base)}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">ภาษีซื้อ 7%</div>
                        <div className="font-mono text-[12.5px] font-bold break-words text-sky-700 tabular-nums">
                          {vat > 0 ? formatBaht(vat) : "-"}
                        </div>
                      </div>
                    </div>
                    <Badge
                      variant="outline"
                      className={cn(
                        "mt-2 h-auto w-fit max-w-full justify-start text-left text-[12px] leading-snug font-semibold whitespace-normal",
                        hasFullTaxDoc
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                          : vat > 0
                            ? "border-amber-200 bg-amber-50 text-amber-800"
                            : "border-slate-200 bg-slate-100 text-slate-700",
                      )}
                    >
                      {hasFullTaxDoc
                        ? "พร้อมใช้สิทธิ์ใบกำกับภาษี"
                        : vat > 0
                          ? "รอระบุเลขใบกำกับฯ / เลขผู้เสียภาษี"
                          : "บิลค่าใช้จ่ายไม่มีภาษีมูลค่าเพิ่ม"}
                    </Badge>
                  </div>
                );
              })}
            </div>
            <div className="hidden min-[1360px]:block print:block">
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full min-w-[880px] border-collapse text-left text-[12.5px] print:min-w-0">
                <thead className="bg-sky-700 text-white">
                  <tr>
                    <th className="px-4 py-3 font-semibold">วันที่เอกสาร</th>
                    <th className="px-3 py-3 font-semibold">เลขเอกสารระบบ</th>
                    <th className="px-3 py-3 font-semibold">เลขใบกำกับภาษีซื้อ</th>
                    <th className="px-3 py-3 font-semibold">ผู้จำหน่าย / เลขผู้เสียภาษี</th>
                    <th className="px-3 py-3 text-right font-semibold">มูลค่าก่อนภาษี</th>
                    <th className="px-3 py-3 text-right font-semibold">ภาษีซื้อ 7%</th>
                    <th className="px-3 py-3 font-semibold">กำหนดใช้สิทธิ์ 6 เดือน</th>
                    <th className="px-4 py-3 font-semibold">สถานะเอกสารภาษีซื้อ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {filteredInputDocRecords.map((rec) => {
                    const base = round2(
                      rec.subtotalAmount || rec.amount - rec.vatAmount,
                    );
                    const vat = round2(rec.vatAmount);
                    const hasFullTaxDoc =
                      vat > 0 &&
                      Boolean(rec.taxInvoiceNo?.trim()) &&
                      Boolean(rec.vendorTaxId?.trim());
                    // Calculate 6-month tax credit claim window from entryDate (YYYY-MM)
                    const [yrStr, moStr] = (rec.yearMonth || "2026-01").split("-");
                    const expDate = new Date(
                      Number(yrStr) || 2026,
                      (Number(moStr) || 1) - 1 + 5,
                      1,
                    );
                    const expYm = `${expDate.getFullYear()}-${String(expDate.getMonth() + 1).padStart(2, "0")}`;
                    return (
                      <tr
                        key={rec.id}
                        onClick={() => onViewRecord?.(rec)}
                        className={cn(
                          "hover:bg-sky-50/40",
                          onViewRecord && "cursor-pointer",
                          recentExpenseKeys.includes(`expense-${rec.id}`) &&
                            RECENT_AURA_ROW_CLASS,
                        )}
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-mono">
                          {formatThaiDate(rec.entryDate)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono font-bold text-sky-700">
                          {rec.documentNo}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono font-bold">
                          {rec.taxInvoiceNo || "ยังไม่ระบุเลขใบกำกับฯ"}
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-foreground">
                            {rec.vendorName || rec.title}
                          </div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {rec.vendorTaxId
                              ? `เลขผู้เสียภาษี: ${rec.vendorTaxId}`
                              : "ยังไม่ระบุเลขผู้เสียภาษี 13 หลัก"}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono">
                          {formatBaht(base)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono font-bold text-sky-700">
                          {vat > 0 ? formatBaht(vat) : "-"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono text-[11.5px] text-muted-foreground">
                          {vat > 0 ? `ภายในงวด ${expYm}` : "-"}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-[11px] font-semibold",
                              hasFullTaxDoc
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : vat > 0
                                  ? "border-amber-200 bg-amber-50 text-amber-800"
                                  : "border-slate-200 bg-slate-100 text-slate-700",
                            )}
                          >
                            {hasFullTaxDoc
                              ? "พร้อมใช้สิทธิ์ใบกำกับภาษี"
                              : vat > 0
                                ? "รอระบุเลขใบกำกับฯ / เลขผู้เสียภาษี"
                                : "บิลค่าใช้จ่ายไม่มีภาษีมูลค่าเพิ่ม"}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </div>
            </>
          )}
        </Card>
      ) : (
        <Card className="overflow-hidden border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-3 text-[12.5px]">
            <div>
              <span className="font-bold text-foreground">
                รายงานภาษีซื้อ ภ.พ.36 (นำส่งภาษีมูลค่าเพิ่ม 7% สำหรับค่าบริการและค่าโฆษณาต่างประเทศ)
              </span>
              <span className="ml-2 text-muted-foreground">
                (เช่น ค่าโฆษณาแพลตฟอร์มต่างประเทศที่ต้องยื่นแบบ ภ.พ.36 ภายในวันที่ 7 ของเดือนถัดไป)
                {onViewRecord && " · คลิกที่แถวเพื่อดูบิล"}
              </span>
            </div>
            <Badge
              variant="outline"
              className="border-sky-200 bg-sky-50 font-semibold text-sky-800"
            >
              รวม {pp36Records.length} รายการ
            </Badge>
          </div>

          {pp36Records.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <div className="text-[14px] font-bold text-foreground">
                ยังไม่มีรายการค่าบริการหรือค่าโฆษณาต่างประเทศที่เข้าข่ายแบบ ภ.พ.36 ในงวดที่เลือก
              </div>
              <p className="mt-1 max-w-[540px] text-[12.5px] text-muted-foreground">
                เมื่อคุณบันทึกบิลค่าใช้จ่ายหมวดค่าโฆษณาออนไลน์ หรือระบุคำว่า &ldquo;ภ.พ.36&rdquo; / &ldquo;ต่างประเทศ&rdquo; ระบบจะดึงมาคำนวณภาษีมูลค่าเพิ่มนำส่ง 7% ตามแบบ ภ.พ.36 ในตารางนี้อัตโนมัติ
              </p>
            </div>
          ) : (
            <>
            <div className="flex flex-col gap-2 p-2.5 min-[1360px]:hidden print:hidden">
              {pp36Records.map((rec) => {
                const base = round2(
                  rec.subtotalAmount || rec.amount - rec.vatAmount,
                );
                const pp36Vat =
                  rec.vatAmount > 0
                    ? round2(rec.vatAmount)
                    : round2(base * 0.07);
                return (
                  <div
                    key={rec.id}
                    onClick={() => onViewRecord?.(rec)}
                    className={cn(
                      "rounded-xl border border-border bg-card p-3 text-[12.5px] text-foreground",
                      onViewRecord && "cursor-pointer active:bg-muted/50",
                      recentExpenseKeys.includes(`expense-${rec.id}`) &&
                        RECENT_AURA_CLASS,
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-[13px] font-bold break-words text-sky-700">
                          {rec.documentNo}
                        </div>
                        <div className="font-mono text-[12px] text-muted-foreground">
                          {formatThaiDate(rec.entryDate)}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-[12px] text-muted-foreground">ภาษีนำส่ง ภ.พ.36 (7%)</div>
                        <div className="font-mono text-[13px] font-bold whitespace-nowrap text-purple-800 tabular-nums">
                          {formatBaht(pp36Vat)}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-col gap-1.5">
                      <div>
                        <div className="text-[12px] text-muted-foreground">ผู้ให้บริการต่างประเทศ / รายการ</div>
                        <div className="text-[12.5px] font-semibold break-words">
                          {rec.vendorName || rec.title}
                        </div>
                      </div>
                      <div>
                        <div className="text-[12px] text-muted-foreground">หมวดบัญชี</div>
                        <div className="text-[12.5px] break-words">
                          <span className="font-mono font-bold">
                            {rec.categoryAccountCode}
                          </span>{" "}
                          <span>{rec.categoryName}</span>
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-right">
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">จำนวนเงินที่จ่าย</div>
                        <div className="font-mono text-[12.5px] break-words tabular-nums">
                          {formatBaht(base)}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12px] text-muted-foreground">ภาษีนำส่ง ภ.พ.36 (7%)</div>
                        <div className="font-mono text-[12.5px] font-bold break-words text-purple-800 tabular-nums">
                          {formatBaht(pp36Vat)}
                        </div>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={(e) => {
                        e.stopPropagation();
                        onViewRecord?.(rec);
                      }}
                      disabled={!onViewRecord}
                      className="mt-2 min-h-10 w-full gap-1 text-[12px] font-semibold whitespace-nowrap"
                    >
                      <EyeIcon className="size-3.5 text-sky-700" />
                      ดูบิล
                    </Button>
                  </div>
                );
              })}
            </div>
            <div className="hidden min-[1360px]:block print:block">
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full min-w-[820px] border-collapse text-left text-[12.5px] print:min-w-0">
                <thead className="bg-sky-700 text-white">
                  <tr>
                    <th className="px-4 py-3 font-semibold">วันที่จ่ายเงิน</th>
                    <th className="px-3 py-3 font-semibold">เลขที่เอกสาร</th>
                    <th className="px-3 py-3 font-semibold">ผู้ให้บริการต่างประเทศ / รายการ</th>
                    <th className="px-3 py-3 font-semibold">หมวดบัญชี</th>
                    <th className="px-3 py-3 text-right font-semibold">จำนวนเงินที่จ่าย</th>
                    <th className="px-4 py-3 text-right font-semibold">ภาษีนำส่ง ภ.พ.36 (7%)</th>
                    <th className="no-print px-4 py-3 text-center font-semibold">รายละเอียด</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {pp36Records.map((rec) => {
                    const base = round2(
                      rec.subtotalAmount || rec.amount - rec.vatAmount,
                    );
                    const pp36Vat =
                      rec.vatAmount > 0
                        ? round2(rec.vatAmount)
                        : round2(base * 0.07);
                    return (
                      <tr
                        key={rec.id}
                        onClick={() => onViewRecord?.(rec)}
                        className={cn(
                          "hover:bg-sky-50/40",
                          onViewRecord && "cursor-pointer",
                          recentExpenseKeys.includes(`expense-${rec.id}`) &&
                            RECENT_AURA_ROW_CLASS,
                        )}
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-mono">
                          {formatThaiDate(rec.entryDate)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono font-bold text-sky-700">
                          {rec.documentNo}
                        </td>
                        <td className="px-3 py-3 font-semibold text-foreground">
                          {rec.vendorName || rec.title}
                        </td>
                        <td className="px-3 py-3 text-[12px]">
                          <span className="font-mono font-bold">
                            {rec.categoryAccountCode}
                          </span>{" "}
                          <span>{rec.categoryName}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono">
                          {formatBaht(base)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-bold text-purple-800">
                          {formatBaht(pp36Vat)}
                        </td>
                        <td className="no-print px-4 py-3 text-center">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              onViewRecord?.(rec);
                            }}
                            disabled={!onViewRecord}
                            className="h-8 gap-1 px-2.5 text-[11.5px] font-semibold"
                          >
                            <EyeIcon className="size-3.5 text-sky-700" />
                            ดูบิล
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </div>
            </>
          )}
        </Card>
      )}

      {/* Dialog: รายละเอียดภาษีขายรายรายการ (ใบสำคัญขาย SV) */}
      <Dialog
        open={Boolean(outputDetail)}
        onOpenChange={(open) => {
          if (!open) setOutputDetail(null);
        }}
      >
        <DialogContent className="max-w-[calc(100vw-1.5rem)] sm:max-w-2xl">
          <DialogHeader className="pr-11 text-left">
            <DialogTitle className="text-[15px] font-bold">
              รายละเอียดภาษีขาย — {outputDetail?.channel}
            </DialogTitle>
            <DialogDescription className="text-[12px]">
              งวดภาษี{" "}
              {outputDetail ? vatYearMonthLabel(outputDetail.yearMonth) : "-"}{" "}
              · ใบสำคัญขาย{" "}
              {outputDetail?.documentNo}
            </DialogDescription>
          </DialogHeader>
          {outputDetail && (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="text-[11px] font-semibold text-muted-foreground">
                    มูลค่าก่อนภาษี (ฐานภาษี)
                  </div>
                  <div className="mt-1 font-mono text-[15px] font-bold text-foreground">
                    ฿{formatBaht(outputDetail.baseAmount)}
                  </div>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
                  <div className="text-[11px] font-semibold text-amber-800">
                    ภาษีขาย 7% (27111)
                  </div>
                  <div className="mt-1 font-mono text-[15px] font-bold text-amber-900">
                    ฿{formatBaht(outputDetail.vatAmount)}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="text-[11px] font-semibold text-muted-foreground">
                    ยอดขายรวมภาษี
                  </div>
                  <div className="mt-1 font-mono text-[15px] font-bold text-foreground">
                    ฿{formatBaht(outputDetail.grossAmount)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-1 text-[12px]">
                <span className="font-bold text-foreground">
                  การลงบัญชีในสมุดรายวันขาย
                </span>
                <span className="text-muted-foreground">
                  วันที่ {formatThaiDate(outputDetail.entryDate)} ·{" "}
                  {outputDetail.referenceNo}
                </span>
              </div>

              {outputDetailVoucher ? (
                <>
                <div className="flex flex-col gap-2 min-[1360px]:hidden print:hidden">
                  {outputDetailVoucher.lines.map((line, idx) => (
                    <div
                      key={`${line.accountCode}-${idx}`}
                      className="rounded-xl border border-border bg-card p-3 text-[12.5px] text-foreground"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-mono text-[13px] font-bold break-words text-sky-700">
                          {line.accountCode}
                        </span>
                      </div>
                      <div className="mt-1 text-[12.5px] font-semibold break-words">
                        {line.accountName}
                      </div>
                      {line.memo && (
                        <div className="text-[12px] break-words text-muted-foreground">
                          {line.memo}
                        </div>
                      )}
                      <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-right">
                        <div className="min-w-0">
                          <div className="text-[12px] text-muted-foreground">เดบิต</div>
                          <div className="font-mono text-[12.5px] break-words tabular-nums">
                            {line.debit > 0 ? formatBaht(line.debit) : "-"}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[12px] text-muted-foreground">เครดิต</div>
                          <div className="font-mono text-[12.5px] break-words tabular-nums">
                            {line.credit > 0 ? formatBaht(line.credit) : "-"}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hidden min-[1360px]:block print:block">
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full min-w-[520px] text-left text-[12px]">
                    <thead className="bg-muted/60 text-[11.5px] text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-semibold">รหัสบัญชี</th>
                        <th className="px-3 py-2 font-semibold">
                          ชื่อบัญชี / รายละเอียด
                        </th>
                        <th className="px-3 py-2 text-right font-semibold">
                          เดบิต
                        </th>
                        <th className="px-3 py-2 text-right font-semibold">
                          เครดิต
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {outputDetailVoucher.lines.map((line, idx) => (
                        <tr key={`${line.accountCode}-${idx}`}>
                          <td className="px-3 py-2 font-mono font-bold text-sky-700">
                            {line.accountCode}
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-foreground">
                              {line.accountName}
                            </div>
                            {line.memo && (
                              <div className="text-[11px] text-muted-foreground">
                                {line.memo}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-right font-mono">
                            {line.debit > 0 ? formatBaht(line.debit) : "-"}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-right font-mono">
                            {line.credit > 0 ? formatBaht(line.credit) : "-"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                </div>
                </>
              ) : (
                <p className="rounded-xl border border-border bg-muted/20 p-3 text-[12px] text-muted-foreground">
                  ไม่พบใบสำคัญสมุดรายวันของรายการนี้ — สรุปยอด: ฐานภาษี ฿
                  {formatBaht(outputDetail.baseAmount)} + ภาษีขาย 7% ฿
                  {formatBaht(outputDetail.vatAmount)} = ฿
                  {formatBaht(outputDetail.grossAmount)}
                </p>
              )}

              <div className="flex flex-wrap justify-end gap-2">
                {outputDetailVoucher && onViewJournal && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      const voucher = outputDetailVoucher;
                      setOutputDetail(null);
                      onViewJournal(voucher);
                    }}
                    className="min-h-10 gap-1.5 bg-sky-600 px-3 text-[12px] font-bold text-white hover:bg-sky-700"
                  >
                    เปิดใบสำคัญสมุดรายวัน
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setOutputDetail(null)}
                  className="min-h-10 px-3 text-[12px] font-semibold"
                >
                  ปิด
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Dialog: รายละเอียดงวดภาษี ภ.พ.30 (รายการขาย + รายการซื้อที่ประกอบเป็นยอดเดือน) */}
      <Dialog
        open={Boolean(monthDetail)}
        onOpenChange={(open) => {
          if (!open) setMonthDetail(null);
        }}
      >
        <DialogContent className="max-w-[calc(100vw-1.5rem)] sm:max-w-3xl">
          <DialogHeader className="pr-11 text-left">
            <DialogTitle className="text-[15px] font-bold">
              รายละเอียดภาษี ภ.พ.30 งวด{" "}
              {monthDetail ? formatThaiMonthYearShort(monthDetail.yearMonth) : ""}
            </DialogTitle>
            <DialogDescription className="text-[12px]">
              ภาษีขาย {monthDetail?.outputChannelCount ?? 0} ช่องทาง · ภาษีซื้อ{" "}
              {monthDetail?.inputBillCount ?? 0} รายการ
            </DialogDescription>
          </DialogHeader>
          {monthDetail && (
            <div className="flex max-h-[70dvh] flex-col gap-3 overflow-y-auto pr-1">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
                  <div className="text-[11px] font-semibold text-amber-800">
                    ภาษีขาย 7%
                  </div>
                  <div className="mt-1 font-mono text-[15px] font-bold text-amber-900">
                    ฿{formatBaht(monthDetail.outputVat)}
                  </div>
                </div>
                <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-3">
                  <div className="text-[11px] font-semibold text-sky-800">
                    ภาษีซื้อ 7%
                  </div>
                  <div className="mt-1 font-mono text-[15px] font-bold text-sky-900">
                    ฿{formatBaht(monthDetail.inputVat)}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="text-[11px] font-semibold text-muted-foreground">
                    ภาษีสุทธิ ภ.พ.30
                  </div>
                  <div
                    className={cn(
                      "mt-1 font-mono text-[15px] font-bold",
                      monthDetail.netVat > 0
                        ? "text-rose-700"
                        : "text-emerald-700",
                    )}
                  >
                    ฿{formatBaht(monthDetail.netVat)}
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="text-[12px] font-bold text-foreground">
                  ภาษีขาย 7% ({monthDetailOutputRows.length} รายการ)
                </div>
                {monthDetailOutputRows.length === 0 ? (
                  <p className="rounded-xl border border-border bg-muted/20 p-3 text-[12px] text-muted-foreground">
                    ไม่มีรายการภาษีขายในงวดนี้
                  </p>
                ) : (
                  <>
                  <div className="flex flex-col gap-2 min-[1360px]:hidden print:hidden">
                    {monthDetailOutputRows.map((row) => (
                      <div
                        key={row.id}
                        onClick={() => {
                          setMonthDetail(null);
                          setOutputDetail(row);
                        }}
                        className="cursor-pointer rounded-xl border border-border bg-card p-3 text-[12.5px] text-foreground active:bg-muted/50"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[13px] font-bold break-words">
                              {row.channel}
                            </div>
                            <div className="font-mono text-[12px] font-bold break-words text-sky-700">
                              {row.documentNo}
                            </div>
                          </div>
                        </div>
                        <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-right">
                          <div className="min-w-0">
                            <div className="text-[12px] text-muted-foreground">ฐานภาษี</div>
                            <div className="font-mono text-[12.5px] break-words tabular-nums">
                              {formatBaht(row.baseAmount)}
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[12px] text-muted-foreground">ภาษีขาย 7%</div>
                            <div className="font-mono text-[12.5px] font-bold break-words text-amber-800 tabular-nums">
                              {formatBaht(row.vatAmount)}
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[12px] text-muted-foreground">รวมภาษี</div>
                            <div className="font-mono text-[12.5px] break-words tabular-nums">
                              {formatBaht(row.grossAmount)}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="hidden min-[1360px]:block print:block">
                  <div className="overflow-x-auto rounded-xl border border-border">
                    <table className="w-full min-w-[540px] text-left text-[12px]">
                      <thead className="bg-muted/60 text-[11.5px] text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-semibold">ช่องทาง</th>
                          <th className="px-3 py-2 font-semibold">
                            ใบสำคัญขาย
                          </th>
                          <th className="px-3 py-2 text-right font-semibold">
                            ฐานภาษี
                          </th>
                          <th className="px-3 py-2 text-right font-semibold">
                            ภาษีขาย 7%
                          </th>
                          <th className="px-3 py-2 text-right font-semibold">
                            รวมภาษี
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {monthDetailOutputRows.map((row) => (
                          <tr
                            key={row.id}
                            onClick={() => {
                              setMonthDetail(null);
                              setOutputDetail(row);
                            }}
                            className="cursor-pointer hover:bg-sky-50/40"
                          >
                            <td className="px-3 py-2 font-semibold text-foreground">
                              {row.channel}
                            </td>
                            <td className="px-3 py-2 font-mono font-bold text-sky-700">
                              {row.documentNo}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono">
                              {formatBaht(row.baseAmount)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-bold text-amber-800">
                              {formatBaht(row.vatAmount)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono">
                              {formatBaht(row.grossAmount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  </div>
                  </>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="text-[12px] font-bold text-foreground">
                  ภาษีซื้อ 7% ({monthDetailInputRows.length} รายการ)
                </div>
                {monthDetailInputRows.length === 0 ? (
                  <p className="rounded-xl border border-border bg-muted/20 p-3 text-[12px] text-muted-foreground">
                    ไม่มีรายการภาษีซื้อในงวดนี้
                  </p>
                ) : (
                  <>
                  <div className="flex flex-col gap-2 min-[1360px]:hidden print:hidden">
                    {monthDetailInputRows.map((row) => {
                      const openRow =
                        (row.voucher && onViewJournal) ||
                        (row.record && onViewRecord);
                      return (
                        <div
                          key={row.id}
                          onClick={() => {
                            if (row.voucher && onViewJournal) {
                              setMonthDetail(null);
                              onViewJournal(row.voucher);
                            } else if (row.record && onViewRecord) {
                              setMonthDetail(null);
                              onViewRecord(row.record);
                            }
                          }}
                          className={cn(
                            "rounded-xl border border-border bg-card p-3 text-[12.5px] text-foreground",
                            openRow && "cursor-pointer active:bg-muted/50",
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-mono text-[13px] font-bold break-words text-sky-700">
                                {row.documentNo}
                              </div>
                              <div className="font-mono text-[12px] text-muted-foreground">
                                {formatThaiDate(row.entryDate)}
                              </div>
                            </div>
                            <span className="shrink-0 text-[12px] font-semibold whitespace-nowrap text-muted-foreground">
                              {inputVatSourceLabel(row)}
                            </span>
                          </div>
                          <div className="mt-2">
                            <div className="text-[12px] text-muted-foreground">ผู้ขาย</div>
                            <div className="text-[12.5px] break-words">{row.vendorName || "-"}</div>
                          </div>
                          <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-muted/50 px-2.5 py-2 text-right">
                            <div className="min-w-0">
                              <div className="text-[12px] text-muted-foreground">ฐานภาษี</div>
                              <div className="font-mono text-[12.5px] break-words tabular-nums">
                                {formatBaht(row.baseAmount)}
                              </div>
                            </div>
                            <div className="min-w-0">
                              <div className="text-[12px] text-muted-foreground">ภาษีซื้อ 7%</div>
                              <div className="font-mono text-[12.5px] font-bold break-words text-sky-700 tabular-nums">
                                {formatBaht(row.vatAmount)}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="hidden min-[1360px]:block print:block">
                  <div className="overflow-x-auto rounded-xl border border-border">
                    <table className="w-full min-w-[560px] text-left text-[12px]">
                      <thead className="bg-muted/60 text-[11.5px] text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-semibold">วันที่</th>
                          <th className="px-3 py-2 font-semibold">ที่มา</th>
                          <th className="px-3 py-2 font-semibold">
                            เลขที่เอกสาร
                          </th>
                          <th className="px-3 py-2 font-semibold">ผู้ขาย</th>
                          <th className="px-3 py-2 text-right font-semibold">
                            ฐานภาษี
                          </th>
                          <th className="px-3 py-2 text-right font-semibold">
                            ภาษีซื้อ 7%
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {monthDetailInputRows.map((row) => (
                          <tr
                            key={row.id}
                            onClick={() => {
                              if (row.voucher && onViewJournal) {
                                setMonthDetail(null);
                                onViewJournal(row.voucher);
                              } else if (row.record && onViewRecord) {
                                setMonthDetail(null);
                                onViewRecord(row.record);
                              }
                            }}
                            className={cn(
                              "hover:bg-sky-50/40",
                              ((row.voucher && onViewJournal) ||
                                (row.record && onViewRecord)) &&
                                "cursor-pointer",
                            )}
                          >
                            <td className="whitespace-nowrap px-3 py-2 font-mono">
                              {formatThaiDate(row.entryDate)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              {inputVatSourceLabel(row)}
                            </td>
                            <td className="px-3 py-2 font-mono font-bold text-sky-700">
                              {row.documentNo}
                            </td>
                            <td className="px-3 py-2">{row.vendorName || "-"}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono">
                              {formatBaht(row.baseAmount)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-bold text-sky-700">
                              {formatBaht(row.vatAmount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  </div>
                  </>
                )}
              </div>

              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setMonthDetail(null)}
                  className="min-h-10 px-3 text-[12px] font-semibold"
                >
                  ปิด
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Dialog: ฟอร์มพิมพ์รายงานภาษีซื้อ (7%) — ฟอร์มขาวดำตามแบบยื่นสรรพากร */}
      <Dialog open={printOpen} onOpenChange={setPrintOpen}>
        <DialogContent
          showCloseButton={false}
          className="max-h-[92vh] w-full max-w-[calc(100%-1.5rem)] overflow-y-auto border border-slate-200 bg-white p-0 shadow-2xl sm:max-w-[900px] print:m-0 print:max-h-none print:max-w-none print:overflow-visible print:border-none print:p-0 print:shadow-none"
        >
          <DialogTitle className="sr-only">
            ฟอร์มพิมพ์รายงานภาษีซื้อ 7%
          </DialogTitle>
          <div className="no-print sticky top-0 z-30 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-[#f8fafc] px-5 py-3 pr-14">
            <div className="flex items-center gap-2">
              <PrinterIcon className="size-4 text-slate-700" />
              <span className="text-sm font-bold text-slate-800">
                พรีวิวฟอร์มพิมพ์รายงานภาษีซื้อ 7%
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs font-semibold"
                onClick={() => setPrintOpen(false)}
              >
                ปิดหน้าต่าง
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-8 gap-1.5 px-4 text-xs font-bold"
                onClick={() => window.print()}
              >
                <PrinterIcon className="size-3.5" />
                สั่งพิมพ์ / บันทึกเป็น PDF
              </Button>
            </div>
          </div>

          <div className="overflow-x-auto print:overflow-visible">
            <div className="vat-input-print min-w-[840px] bg-white px-5 py-6 text-black sm:px-10 lg:min-w-0 print:min-w-0 print:px-[4mm] print:py-[8mm]">
            <h2 className="text-center text-[16px] leading-snug font-bold">
              รายการภาษีซื้อ (7%) ประจำเดือน {printMonthLabel}
            </h2>
            <div className="mt-1 text-center text-[13px] leading-snug">
              ชื่อสถานประกอบการ{" "}
              <span className="font-bold">{seller?.name || "-"}</span>{" "}
              เลขที่ประจำตัวผู้เสียภาษีอากร{" "}
              <span className="font-mono">{seller?.taxId || "-"}</span>
            </div>

            <table className="mt-2 w-full table-fixed border-collapse border border-black text-[11px] leading-tight">
              <colgroup>
                <col className="w-[10%]" />
                <col className="w-[22%]" />
                <col className="w-[11%]" />
                <col className="w-[22%]" />
                <col className="w-[11.7%]" />
                <col className="w-[11.7%]" />
                <col className="w-[11.6%]" />
              </colgroup>
              <thead>
                <tr>
                  <th
                    colSpan={3}
                    className="border border-black px-1.5 py-1 text-center align-middle font-bold"
                  >
                    ใบกำกับภาษี
                  </th>
                  <th
                    rowSpan={2}
                    className="border border-black px-1.5 py-1 text-center align-middle font-bold"
                  >
                    รายการ
                  </th>
                  <th
                    rowSpan={2}
                    className="border border-black px-1.5 py-1 text-center align-middle font-bold"
                  >
                    มูลค่าสินค้า
                    <br />
                    หรือบริการ
                  </th>
                  <th
                    rowSpan={2}
                    className="border border-black px-1.5 py-1 text-center align-middle font-bold"
                  >
                    ภาษีมูลค่าเพิ่ม
                  </th>
                  <th
                    rowSpan={2}
                    className="border border-black px-1.5 py-1 text-center align-middle font-bold"
                  >
                    รวมเงิน
                  </th>
                </tr>
                <tr>
                  <th className="border border-black px-1.5 py-1 text-center align-middle font-bold">
                    วัน เดือน ปี
                  </th>
                  <th className="border border-black px-1.5 py-1 text-center align-middle font-bold">
                    เลขที่
                  </th>
                  <th className="border border-black px-1.5 py-1 text-center align-middle font-bold">
                    เลขผู้เสียภาษี 13 หลัก
                  </th>
                </tr>
              </thead>
              <tbody>
                {printInputVatRows.map((row) => {
                  const base = round2(row.baseAmount);
                  const vat = round2(row.vatAmount);
                  return (
                    <tr key={row.id}>
                      <td className="border border-black px-1.5 py-1 text-center align-middle whitespace-nowrap">
                        {formatBuddhistDate(row.entryDate)}
                      </td>
                      <td className="vat-input-print-wrap border border-black px-1.5 py-1 text-center align-middle break-words">
                        {row.taxInvoiceNo || "-"}
                      </td>
                      <td className="vat-input-print-wrap border border-black px-1.5 py-1 text-center align-middle break-words">
                        {row.vendorTaxId || "-"}
                      </td>
                      <td className="vat-input-print-wrap border border-black px-1.5 py-1 text-center align-middle break-words">
                        {row.vendorName.replace(/\s+/g, " ").trim() || "-"}
                      </td>
                      <td className="border border-black px-1.5 py-1 text-center align-middle whitespace-nowrap">
                        {formatBaht(base)}
                      </td>
                      <td className="border border-black px-1.5 py-1 text-center align-middle whitespace-nowrap">
                        {formatBaht(vat)}
                      </td>
                      <td className="border border-black px-1.5 py-1 text-center align-middle whitespace-nowrap">
                        {formatBaht(base + vat)}
                      </td>
                    </tr>
                  );
                })}
                <tr className="font-bold">
                  <td colSpan={4} className="border border-black px-1.5 py-1" />
                  <td className="border border-black px-1.5 py-1 text-center align-middle whitespace-nowrap">
                    {formatBaht(printInputVatTotals.base)}
                  </td>
                  <td className="border border-black px-1.5 py-1 text-center align-middle whitespace-nowrap">
                    {formatBaht(printInputVatTotals.vat)}
                  </td>
                  <td className="border border-black px-1.5 py-1 text-center align-middle whitespace-nowrap">
                    {formatBaht(printInputVatTotals.total)}
                  </td>
                </tr>
              </tbody>
            </table>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
