"use client";

import React from "react";
import { PlusIcon } from "lucide-react";
import { ExpenseUseMonthSelect } from "@/components/ExpenseUseMonthSelect";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ExpenseRecord } from "@/lib/expenses";
import { formatTHB } from "@/lib/format";
import {
  RECENT_AURA_ROW_CLASS,
  useRecentKeys,
} from "@/lib/recent-highlight";
import { cn } from "@/lib/utils";

function formatThaiDateDMY(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

interface ExpenseUseDateTabProps {
  records: ExpenseRecord[];
  savingId: number | null;
  onAssignUseDate: (id: number, useDate: string) => Promise<boolean>;
  onCreateNew: () => void;
}

export function ExpenseUseDateTab({
  records,
  savingId,
  onAssignUseDate,
  onCreateNew,
}: ExpenseUseDateTabProps) {
  const recentExpenseKeys = useRecentKeys("expense");
  return (
    <div className="flex flex-col gap-3">
      <Card className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-2xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs font-bold text-slate-800">
            บิลที่ยังไม่ได้กำหนดเดือนที่ใช้ ({records.length} ใบ)
          </span>
          <span className="text-[11px] leading-relaxed text-slate-500">
            กด &ldquo;เลือกเดือนที่ใช้&rdquo; ของแต่ละบิล —
            ระบบจะนับค่าใช้จ่ายและภาษีซื้อของบิลนั้นเข้าเดือนที่เลือก
            (ถ้ายังไม่กำหนด จะใช้เดือนของวันที่เอกสาร)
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

      {records.length === 0 ? (
        <Card className="flex flex-col items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-8 text-center shadow-2xs">
          <p className="text-sm font-bold text-slate-800">
            กำหนดเดือนที่ใช้ครบทุกบิลแล้ว
          </p>
          <p className="text-xs text-slate-500">
            ไม่มีบิลที่ยังไม่ได้กำหนดเดือนที่ใช้
          </p>
        </Card>
      ) : (
        <Card className="overflow-hidden rounded-xl border border-slate-200 bg-white p-0 shadow-2xs">
          <div className="divide-y divide-slate-200">
            {records.map((rec) => {
              const busy = savingId === rec.id;
              const isRecent = recentExpenseKeys.includes(`expense-${rec.id}`);
              return (
                <div
                  key={rec.id}
                  className={cn(
                    "flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between",
                    isRecent && "rounded-lg",
                    isRecent && RECENT_AURA_ROW_CLASS,
                  )}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs font-bold text-slate-900">
                        {rec.documentNo}
                      </span>
                      <Badge
                        variant="outline"
                        className="border-slate-200 bg-slate-50 px-1.5 py-0 font-mono text-[10px] font-semibold text-slate-600"
                      >
                        เอกสาร {formatThaiDateDMY(rec.entryDate)}
                      </Badge>
                    </div>
                    <span className="truncate text-xs font-semibold text-slate-800">
                      {rec.vendorName || rec.title}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {rec.categoryAccountCode
                        ? `${rec.categoryAccountCode} / ${rec.categoryName}`
                        : rec.categoryName}{" "}
                      · {formatTHB(rec.amount)}
                    </span>
                  </div>

                  <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto">
                    <ExpenseUseMonthSelect
                      value={rec.useDate}
                      anchorIso={rec.entryDate}
                      allowClear={false}
                      disabled={busy}
                      ariaLabel={`เลือกเดือนที่ใช้ของ ${rec.documentNo}`}
                      placeholder="เลือกเดือนที่ใช้"
                      onChange={(iso) => {
                        if (iso && !busy) {
                          void onAssignUseDate(rec.id, iso);
                        }
                      }}
                      className="h-9 min-h-[36px] min-w-[170px] border-slate-200 bg-white text-slate-700"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
}
