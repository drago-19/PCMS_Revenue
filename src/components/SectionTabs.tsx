"use client";

import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SectionTabOption {
  value: string;
  label: string;
  count?: number | string;
  icon?: LucideIcon;
  description?: string;
}

/**
 * แท็บหลักแบบการ์ดใหญ่ — ใช้เป็นชั้นนำทางแรกของแต่ละหน้า
 * มือถือแสดง 2 คอลัมน์ / แท็บเล็ต 3 / เดสก์ท็อปเรียงแถวเดียว
 */
export function PrimaryTabGrid({
  value,
  onValueChange,
  options,
  ariaLabel,
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: SectionTabOption[];
  ariaLabel: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "no-print grid grid-cols-2 gap-2 sm:grid-cols-3",
        options.length > 5 ? "lg:grid-cols-6" : "lg:grid-cols-5",
      )}
    >
      {options.map((option) => {
        const Icon = option.icon;
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "flex min-h-[80px] w-full flex-col items-start gap-2 rounded-2xl border p-3 text-left transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
              options.length % 2 === 1 && "last:col-span-2 sm:last:col-span-1",
              active
                ? "border-sky-600 bg-sky-600 text-white shadow-sm"
                : "border-border bg-card text-foreground hover:border-sky-300 hover:bg-sky-50/60",
            )}
          >
            <span className="flex w-full items-center justify-between gap-2">
              {Icon && (
                <span
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-lg",
                    active
                      ? "bg-white/15 text-white"
                      : "bg-sky-50 text-sky-700",
                  )}
                >
                  <Icon className="size-4" />
                </span>
              )}
              {option.count !== undefined && (
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none",
                    active
                      ? "bg-white/20 text-white"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  {option.count}
                </span>
              )}
            </span>
            <span className="flex w-full min-w-0 flex-col gap-0.5">
              <span className="text-[13px] leading-tight font-bold">
                {option.label}
              </span>
              {option.description && (
                <span
                  className={cn(
                    "text-[11px] leading-snug",
                    active ? "text-white/80" : "text-muted-foreground",
                  )}
                >
                  {option.description}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * แท็บย่อยของแต่ละหมวด — การ์ดขนาดกลางแบบตาราง
 * ใช้ต่อจาก PrimaryTabGrid เพื่อไล่จากแท็บใหญ่ไปแท็บย่อย
 */
export function SectionTabs({
  value,
  onValueChange,
  options,
  ariaLabel,
  gridClassName = "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5",
  accent = "sky",
  className,
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: SectionTabOption[];
  ariaLabel: string;
  gridClassName?: string;
  accent?: "sky" | "rose";
  className?: string;
}) {
  const activeClass =
    accent === "rose"
      ? "border-[#fe2c55] bg-[#fe2c55] text-white shadow-xs"
      : "border-sky-600 bg-sky-600 text-white shadow-xs";
  const hoverClass =
    accent === "rose"
      ? "hover:border-rose-300 hover:bg-rose-50/60"
      : "hover:border-sky-300 hover:bg-sky-50/60";

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn("no-print grid gap-1.5", gridClassName, className)}
    >
      {options.map((option) => {
        const Icon = option.icon;
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            title={option.description || option.label}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "flex min-h-[44px] w-full items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-[11.5px] leading-tight font-bold transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 sm:text-[12px]",
              options.length % 2 === 1 && "last:col-span-2 sm:last:col-span-1",
              active
                ? activeClass
                : cn("border-border bg-background text-foreground", hoverClass),
            )}
          >
            {Icon && <Icon className="hidden size-3.5 shrink-0 sm:block" />}
            <span className="min-w-0 flex-1">{option.label}</span>
            {option.count !== undefined && (
              <span
                className={cn(
                  "shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none",
                  active
                    ? "bg-white/20 text-white"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
