"use client";

import React from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface TabSelectOption {
  value: string;
  label: string;
  count?: number | string;
}

interface TabSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: TabSelectOption[];
  ariaLabel: string;
  className?: string;
}

/**
 * dropdown เลือกแท็บสำหรับจอแคบ (< lg) — แทนแถวปุ่มกลม ๆ ที่ตัดบรรทัดเป็นหลายแถว
 * จอ lg ขึ้นไปใช้แถวปุ่มเดิม (ซ่อน dropdown)
 */
export function TabSelect({
  value,
  onValueChange,
  options,
  ariaLabel,
  className,
}: TabSelectProps) {
  return (
    <div className={cn("w-full lg:hidden", className)}>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger
          aria-label={ariaLabel}
          className="h-10 min-h-[40px] w-full rounded-xl border-border bg-card px-3 text-[12.5px] font-bold"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="bg-card">
          {options.map((o) => (
            <SelectItem
              key={o.value}
              value={o.value}
              className="text-[12.5px] font-semibold"
            >
              {o.label}
              {o.count !== undefined ? ` (${o.count})` : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
