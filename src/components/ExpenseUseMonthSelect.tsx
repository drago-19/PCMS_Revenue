"use client";

import { CalendarIcon } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { formatThaiMonthYearShort } from "@/lib/format";
import { cn } from "@/lib/utils";

const NO_MONTH_VALUE = "__none__";

export interface UseMonthOption {
  value: string;
  label: string;
}

/** ตัวเลือกเดือนที่ใช้ (YYYY-MM-01) — ครอบเดือนของ anchor ปีก่อน 2 ปี ถึงปีถัดไป */
export function buildUseMonthOptions(
  anchorIso: string,
  currentValue: string,
): UseMonthOption[] {
  const anchorMatch = /^(\d{4})-(\d{2})/.exec(
    currentValue || anchorIso || new Date().toISOString(),
  );
  const anchorYear = anchorMatch
    ? Number(anchorMatch[1])
    : new Date().getFullYear();
  const nowYear = new Date().getFullYear();
  const topYear = Math.max(anchorYear, nowYear) + 1;
  const bottomYear = Math.min(anchorYear, nowYear) - 2;
  const options: UseMonthOption[] = [];
  for (let y = topYear; y >= bottomYear; y--) {
    for (let m = 12; m >= 1; m--) {
      const ym = `${y}-${String(m).padStart(2, "0")}`;
      options.push({
        value: `${ym}-01`,
        label: formatThaiMonthYearShort(ym),
      });
    }
  }
  return options;
}

export function normalizeUseMonthValue(value: string): string {
  const match = /^(\d{4})-(\d{2})/.exec(value ?? "");
  return match ? `${match[1]}-${match[2]}-01` : "";
}

interface ExpenseUseMonthSelectProps {
  id?: string;
  value: string;
  anchorIso?: string;
  onChange: (nextUseDateIso: string) => void;
  allowClear?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  prefixLabel?: string;
  className?: string;
}

export function ExpenseUseMonthSelect({
  id,
  value,
  anchorIso = "",
  onChange,
  allowClear = true,
  disabled = false,
  ariaLabel = "เลือกเดือนที่ใช้",
  placeholder = "ยังไม่กำหนด",
  prefixLabel,
  className,
}: ExpenseUseMonthSelectProps) {
  const normalized = normalizeUseMonthValue(value);
  const options = buildUseMonthOptions(anchorIso, normalized);
  const currentOption = options.find((opt) => opt.value === normalized);
  const displayLabel = normalized
    ? (currentOption?.label ?? formatThaiMonthYearShort(normalized))
    : placeholder;

  return (
    <Select
      value={normalized || NO_MONTH_VALUE}
      onValueChange={(val) =>
        onChange(val === NO_MONTH_VALUE ? "" : val)
      }
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        className={cn(
          "h-10 min-h-[40px] w-full gap-1.5 rounded-[10px] border-input bg-card px-3 text-xs font-semibold shadow-2xs",
          className,
        )}
      >
        <CalendarIcon className="size-3.5 shrink-0 text-[#fe2c55]" />
        <span
          className={cn(
            "truncate",
            normalized ? "font-bold" : "font-medium text-muted-foreground",
          )}
        >
          {prefixLabel ? `${prefixLabel}: ` : ""}
          {displayLabel}
        </span>
      </SelectTrigger>
      <SelectContent position="popper" className="max-h-[280px]">
        {allowClear && (
          <SelectItem value={NO_MONTH_VALUE}>{placeholder}</SelectItem>
        )}
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value}>
            {opt.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
