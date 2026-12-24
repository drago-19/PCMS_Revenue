"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  CalendarDaysIcon,
  FileTextIcon,
  Loader2Icon,
  PlusIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ExpenseRecord, ExpenseUseDateMonthSummary } from "@/lib/expenses";
import { formatTHB, formatThaiMonthYearShort } from "@/lib/format";
import {
  RECENT_AURA_CLASS,
  RECENT_AURA_ROW_CLASS,
  useRecentKeys,
} from "@/lib/recent-highlight";
import { cn } from "@/lib/utils";

const THAI_MONTHS_SHORT = [
  "ม.ค.",
  "ก.พ.",
  "มี.ค.",
  "เม.ย.",
  "พ.ค.",
  "มิ.ย.",
  "ก.ค.",
  "ส.ค.",
  "ก.ย.",
  "ต.ค.",
  "พ.ย.",
  "ธ.ค.",
];

const THAI_MONTHS_FULL = [
  "มกราคม",
  "กุมภาพันธ์",
  "มีนาคม",
  "เมษายน",
  "พฤษภาคม",
  "มิถุนายน",
  "กรกฎาคม",
  "สิงหาคม",
  "กันยายน",
  "ตุลาคม",
  "พฤศจิกายน",
  "ธันวาคม",
];

function formatThaiDateDMY(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

interface ExpenseUseDateCalendarTabProps {
  months: ExpenseUseDateMonthSummary[];
  selectedMonth: string;
  onSelectMonth: (ym: string) => void;
  onPrintVoucher: (rec: ExpenseRecord) => void;
  onCreateNew: () => void;
}

export function ExpenseUseDateCalendarTab({
  months,
  selectedMonth,
  onSelectMonth,
  onPrintVoucher,
  onCreateNew,
}: ExpenseUseDateCalendarTabProps) {
  const recentExpenseKeys = useRecentKeys("expense");
  const recentMonthKeys = useRecentKeys("expense-month");
  const selectedYear = selectedMonth.slice(0, 4);
  const selectedMm = selectedMonth.slice(5, 7);
  const selectedMonthIdx = Number(selectedMm) - 1;

  const [bills, setBills] = useState<ExpenseRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const monthMap = useMemo(() => {
    const map = new Map<string, ExpenseUseDateMonthSummary>();
    for (const m of months) map.set(m.yearMonth, m);
    return map;
  }, [months]);

  const years = useMemo(() => {
    const set = new Set<string>(months.map((m) => m.yearMonth.slice(0, 4)));
    set.add(selectedYear);
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [months, selectedYear]);

  // โหลดรายการบิลของเดือนที่เลือก (กรองด้วยวันที่ใช้ ไม่ใช่เดือนของวันที่เอกสาร)
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetch(`/api/expenses/records?useDateMonth=${selectedMonth}`)
      .then((res) => res.json())
      .then((json) => {
        if (!alive) return;
        setBills(Array.isArray(json.records) ? json.records : []);
      })
      .catch(() => {
        if (alive) setBills([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedMonth, months]);

  const selectedMonthSummary = monthMap.get(selectedMonth);
  const monthTitle =
    selectedMonthIdx >= 0 && selectedMonthIdx < 12
      ? `${THAI_MONTHS_FULL[selectedMonthIdx]} ${Number(selectedYear) + 543} (${selectedMonth})`
      : selectedMonth;

  return (
    <div className="flex flex-col gap-3">
      <Card className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-2xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
            <CalendarDaysIcon className="size-4 text-[#fe2c55]" />
            ปฏิทินเดือนที่ใช้
          </span>
          <span className="text-[11px] leading-relaxed text-slate-500">
            เลือกเดือนเพื่อดูบิลที่กำหนด &ldquo;เดือนที่ใช้&rdquo; เข้าเดือนนั้น
            แล้วกดดู/พิมพ์ใบสำคัญจ่ายได้ทันที
          </span>
        </div>
        <Button
          type="button"
          size="sm"
          className="h-9 shrink-0 gap-1.5 rounded-lg bg-[#fe2c55] px-3.5 text-xs font-bold text-white shadow-xs hover:bg-[#e0264b]"
          onClick={onCreateNew}
        >
          <PlusIcon className="size-4" />
          สร้างบิลรายจ่ายใหม่
        </Button>
      </Card>

      <Card className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-slate-700">ปี:</span>
          <div className="flex flex-wrap gap-1.5">
            {years.map((yr) => (
              <Button
                key={yr}
                type="button"
                size="sm"
                variant={yr === selectedYear ? "default" : "outline"}
                className={cn(
                  "h-7.5 px-3 text-xs font-semibold rounded-lg",
                  yr === selectedYear
                    ? "bg-[#fe2c55] text-white hover:bg-[#e0264b]"
                    : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50",
                )}
                onClick={() => onSelectMonth(`${yr}-${selectedMm}`)}
              >
                {Number(yr) + 543}
              </Button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {THAI_MONTHS_SHORT.map((label, idx) => {
            const mm = String(idx + 1).padStart(2, "0");
            const ym = `${selectedYear}-${mm}`;
            const summary = monthMap.get(ym);
            const isSelected = ym === selectedMonth;
            const count = summary?.count ?? 0;
            const total = summary?.total ?? 0;
            return (
              <button
                key={ym}
                type="button"
                aria-pressed={isSelected}
                aria-label={`เลือกเดือน ${THAI_MONTHS_FULL[idx]} ${Number(selectedYear) + 543}`}
                onClick={() => onSelectMonth(ym)}
                className={cn(
                  "flex flex-col items-start gap-0.5 rounded-xl border p-2.5 text-left transition-colors",
                  isSelected
                    ? "border-[#fe2c55] bg-[#fe2c55] text-white shadow-xs"
                    : count > 0
                      ? "border-slate-200 bg-white text-slate-800 hover:border-[#fe2c55]/60 hover:bg-rose-50/40"
                      : "border-slate-200 bg-slate-50/60 text-slate-500 hover:bg-slate-50",
                  recentMonthKeys.includes(`month-${ym}`) && RECENT_AURA_CLASS,
                )}
              >
                <span className="text-xs font-bold">{label}</span>
                <span
                  className={cn(
                    "text-[11px] font-semibold",
                    isSelected ? "text-white/90" : "text-slate-500",
                  )}
                >
                  {count} ใบ
                </span>
                <span
                  className={cn(
                    "font-mono text-[11px] font-bold",
                    isSelected
                      ? "text-white"
                      : count > 0
                        ? "text-slate-800"
                        : "text-slate-400",
                  )}
                >
                  {formatTHB(total)}
                </span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-0 pb-1 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-bold text-slate-900">{monthTitle}</span>
            <span className="text-[11px] text-slate-500">
              บิลที่กำหนดเดือนที่ใช้เข้าเดือนนี้ {selectedMonthSummary?.count ?? 0} ใบ
              {" · "}รวม {formatTHB(selectedMonthSummary?.total ?? 0)}
            </span>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 p-8 text-xs font-semibold text-slate-500">
            <Loader2Icon className="size-4 animate-spin text-[#fe2c55]" />
            กำลังโหลดรายการบิล...
          </div>
        ) : bills.length === 0 ? (
          <div className="flex flex-col items-center gap-1 p-8 text-center">
            <p className="text-sm font-bold text-slate-800">
              ยังไม่มีบิลที่กำหนดเดือนที่ใช้เข้าเดือนนี้
            </p>
            <p className="text-xs text-slate-500">
              กำหนดเดือนที่ใช้ของบิลได้ที่แท็บ &ldquo;บิลที่ยังไม่ได้กำหนดเดือนที่ใช้&rdquo;
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-200">
            {bills.map((rec) => {
              const isRecent = recentExpenseKeys.includes(`expense-${rec.id}`);
              return (
              <li
                key={rec.id}
                className={cn(
                  "flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between",
                  isRecent && "rounded-lg",
                  isRecent && RECENT_AURA_ROW_CLASS,
                )}
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className="border-emerald-200 bg-emerald-50 px-1.5 py-0 font-mono text-[10px] font-bold text-emerald-800"
                    >
                      ใช้ {formatThaiMonthYearShort(rec.useDate)}
                    </Badge>
                    <button
                      type="button"
                      onClick={() => onPrintVoucher(rec)}
                      title="คลิกเพื่อดู / พิมพ์ใบสำคัญจ่าย"
                      className="inline-flex items-center gap-1 font-mono text-xs font-bold text-slate-900 transition-colors hover:text-[#fe2c55]"
                    >
                      {rec.documentNo}
                      <FileTextIcon className="size-3.5 text-sky-600" />
                    </button>
                  </div>
                  <span className="truncate text-xs font-semibold text-slate-800">
                    {rec.vendorName || rec.title}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    เอกสาร {formatThaiDateDMY(rec.entryDate)} ·{" "}
                    {rec.categoryAccountCode
                      ? `${rec.categoryAccountCode} / ${rec.categoryName}`
                      : rec.categoryName}{" "}
                    · {formatTHB(rec.amount)}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`ดู / พิมพ์ใบสำคัญจ่าย ${rec.documentNo}`}
                    className="h-9 gap-1.5 rounded-lg border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
                    onClick={() => onPrintVoucher(rec)}
                  >
                    <FileTextIcon className="size-3.5 text-[#fe2c55]" />
                    ดู / พิมพ์ใบสำคัญจ่าย
                  </Button>
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
