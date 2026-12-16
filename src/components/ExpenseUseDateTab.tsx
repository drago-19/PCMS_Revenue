"use client";

import React, { useState } from "react";
import { CalendarIcon, Loader2Icon, PlusIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Card } from "@/components/ui/card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { ExpenseRecord } from "@/lib/expenses";
import { formatTHB } from "@/lib/format";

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
  const [openId, setOpenId] = useState<number | null>(null);

  return (
    <div className="flex flex-col gap-3">
      <Card className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-2xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs font-bold text-slate-800">
            บิลที่ยังไม่ได้กำหนดเดือนที่ใช้ ({records.length} ใบ)
          </span>
          <span className="text-[11px] leading-relaxed text-slate-500">
            กด &ldquo;เลือกวันที่ใช้&rdquo; ของแต่ละบิล —
            ระบบจะนับค่าใช้จ่ายของบิลนั้นเข้าเดือนของวันที่ใช้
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
            กำหนดวันที่ใช้ครบทุกบิลแล้ว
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
              return (
                <div
                  key={rec.id}
                  className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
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

                  <div className="flex shrink-0 items-center gap-2">
                    <Popover
                      open={openId === rec.id}
                      onOpenChange={(open) => setOpenId(open ? rec.id : null)}
                    >
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          aria-label={`เลือกวันที่ใช้ของ ${rec.documentNo}`}
                          className="h-9 gap-1.5 rounded-lg border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
                        >
                          {busy ? (
                            <Loader2Icon className="size-3.5 animate-spin" />
                          ) : (
                            <CalendarIcon className="size-3.5 text-[#fe2c55]" />
                          )}
                          เลือกวันที่ใช้
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-auto p-3">
                        <Calendar
                          selected={rec.entryDate}
                          defaultMonthIso={rec.entryDate}
                          showCounts={false}
                          onSelect={(iso) => {
                            setOpenId(null);
                            if (iso && !busy) {
                              void onAssignUseDate(rec.id, iso);
                            }
                          }}
                        />
                      </PopoverContent>
                    </Popover>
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
