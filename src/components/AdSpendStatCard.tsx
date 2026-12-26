"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Megaphone } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AdSpendTransactionRow, MonthlyAdSpendRow } from "@/lib/ad-spend";
import { formatDate, formatTHB, formatThaiMonthYearShort, round2 } from "@/lib/format";

/** การ์ดสรุปค่าโฆษณา TikTok ที่จ่ายผ่าน GMV Pay — กดเพื่อเปิดป๊อปอัปดูรายเดือนและรายการหัก */
export function AdSpendStatCard({
  months,
  transactions,
  scopeLabel,
}: {
  months: MonthlyAdSpendRow[];
  transactions: AdSpendTransactionRow[];
  scopeLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [activeMonth, setActiveMonth] = useState<string | null>(null);

  const totalSpent = round2(months.reduce((sum, row) => sum + -row.netPayout, 0));
  const totalCount = months.reduce((sum, row) => sum + row.count, 0);
  const activeRow = activeMonth ? months.find((row) => row.month === activeMonth) ?? null : null;
  const activeTransactions = useMemo(() => {
    if (!activeMonth) return [];
    return transactions.filter((tx) => tx.paidDate.slice(0, 7) === activeMonth);
  }, [activeMonth, transactions]);

  function openDialog() {
    setActiveMonth(null);
    setOpen(true);
  }

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        onClick={openDialog}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openDialog();
          }
        }}
        aria-label={`ค่าโฆษณา TikTok (GMV Pay) — ${scopeLabel} — คลิกดูรายเดือนและรายการหัก`}
        className="stat tone-negative cursor-pointer rounded-2xl border border-border bg-card text-left text-card-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <div className="stat-top">
          <span className="stat-label">ค่าโฆษณา TikTok (GMV Pay)</span>
          <span className="stat-icon">
            <Megaphone size={19} aria-hidden="true" />
          </span>
        </div>
        <div className="stat-value">{formatTHB(totalSpent)}</div>
        <div className="stat-hint">
          {totalCount > 0
            ? `${totalCount.toLocaleString("th-TH")} รายการ · ${scopeLabel} · กดดูรายเดือน/รายการ`
            : `ยังไม่มีรายการหักใน${scopeLabel}นี้`}
        </div>
      </div>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setActiveMonth(null);
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto p-4 sm:max-w-[640px] sm:p-6">
          <DialogHeader className="pr-12 text-left">
            <DialogTitle className="text-base font-extrabold text-foreground sm:text-lg">
              {activeRow
                ? `รายการหักค่าโฆษณา TikTok (GMV Pay) — ${formatThaiMonthYearShort(activeRow.month)}`
                : "ค่าโฆษณา TikTok (จ่ายผ่าน GMV Pay) รายเดือน"}
            </DialogTitle>
            <DialogDescription className="text-[12.5px] leading-5 text-muted-foreground">
              {activeRow
                ? `${formatDate(activeRow.firstDate)}${activeRow.firstDate !== activeRow.lastDate ? ` – ${formatDate(activeRow.lastDate)}` : ""} · ${activeRow.count.toLocaleString("th-TH")} รายการ · รวม ${formatTHB(-activeRow.netPayout)} · ${scopeLabel}`
                : `ยอดที่ TikTok หักจากยอดโอนในไฟล์ Settlement เพื่อจ่ายค่าโฆษณาผ่าน GMV Pay · ${scopeLabel} · รวม ${formatTHB(totalSpent)} (${totalCount.toLocaleString("th-TH")} รายการ)`}
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-xl border border-border bg-muted/40 p-3 text-[12.5px] leading-5 text-muted-foreground">
            <p className="mb-1 font-bold text-foreground">แต่ละค่าหมายถึงอะไรและเท่าไหร่</p>
            <ul className="list-disc space-y-1 pl-4">
              <li>
                <strong className="font-semibold text-foreground">ค่าโฆษณา TikTok (จ่ายผ่าน GMV Pay) รวม</strong> ={" "}
                <span className="font-semibold text-rose-600">{formatTHB(totalSpent)}</span>{" "}
                — ยอดเงินที่ TikTok หักจากยอดโอนเพื่อจ่ายค่าโฆษณาผ่าน GMV Pay (ไม่ใช่ยอดขาย)
              </li>
              <li>
                <strong className="font-semibold text-foreground">จำนวนรายการ</strong> ={" "}
                <span className="font-semibold text-foreground">{totalCount.toLocaleString("th-TH")} รายการ</span>{" "}
                — จำนวนครั้งที่ถูกหักค่าโฆษณา (1 รายการ = 1 บรรทัดในไฟล์ TikTok Settlement)
              </li>
              {months.length > 0 ? (
                <li>
                  <strong className="font-semibold text-foreground">รายเดือน</strong> ={" "}
                  {months
                    .map(
                      (row) =>
                        `${formatThaiMonthYearShort(row.month)} ${formatTHB(-row.netPayout)} (${row.count.toLocaleString("th-TH")} รายการ)`,
                    )
                    .join(" · ")}
                </li>
              ) : null}
              <li>
                <strong className="font-semibold text-foreground">วันที่หัก</strong> = วันที่ TikTok หักค่าโฆษณาจากยอดโอน (ตามวันชำระเงินในไฟล์)
              </li>
              <li>
                <strong className="font-semibold text-foreground">เลขอ้างอิงรายการ</strong> = หมายเลขอ้างอิงธุรกรรมจากไฟล์ TikTok Settlement (ไม่ใช่เลขคำสั่งซื้อ)
              </li>
              <li>
                <strong className="font-semibold text-foreground">ยอดหัก (บาท)</strong> = จำนวนเงินที่ถูกหักค่าโฆษณาในรายการนั้น
              </li>
              <li>
                <strong className="font-semibold text-foreground">GMV Pay</strong> = วิธีชำระค่าโฆษณาบน TikTok ด้วยรายได้ส่วนหนึ่งจาก TikTok Shop — ชำระค่าโฆษณาที่สร้างใน Ads Manager หรือ Seller Center (คนละอย่างกับ GMV Max ที่เป็นแคมเปญโฆษณาอัตโนมัติ; รายการนี้ไม่ได้บอกว่าแคมเปญเป็นแบบไหน) — ไม่ใช่ค่าคอมมิชชั่น/ภาษี และไม่รวมค่าโฆษณา Facebook
              </li>
            </ul>
          </div>

          {activeRow ? (
            <>
              <button
                type="button"
                onClick={() => setActiveMonth(null)}
                className="inline-flex min-h-[40px] w-fit items-center gap-1 rounded-lg border border-border px-3 text-[12.5px] font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <ChevronLeft size={16} aria-hidden="true" />
                กลับไปดูรายเดือน
              </button>
              <Table variant="stack" containerClassName="overflow-x-auto">
                <TableHeader sticky={false}>
                  <TableRow>
                    <TableHead>วันที่หัก</TableHead>
                    <TableHead>เลขอ้างอิงรายการ</TableHead>
                    <TableHead className="num">ยอดหัก (บาท)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeTransactions.map((tx) => (
                    <TableRow key={tx.id}>
                      <TableCell data-label="วันที่หัก" className="whitespace-nowrap">
                        {formatDate(tx.paidDate)}
                      </TableCell>
                      <TableCell
                        data-label="เลขอ้างอิงรายการ"
                        className="max-w-[240px] break-all text-[12px] text-muted-foreground"
                      >
                        {tx.externalId || "-"}
                      </TableCell>
                      <TableCell
                        data-label="ยอดหัก (บาท)"
                        className="num font-semibold text-rose-600"
                      >
                        {formatTHB(-tx.payout)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell data-label="รวมทั้งเดือน" colSpan={2}>
                      รวมทั้งเดือน ({activeRow.count.toLocaleString("th-TH")} รายการ)
                    </TableCell>
                    <TableCell data-label="ยอดหักรวม" className="num">
                      {formatTHB(-activeRow.netPayout)}
                    </TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </>
          ) : months.length > 0 ? (
            <>
              <Table variant="stack" containerClassName="overflow-x-auto">
                <TableHeader sticky={false}>
                  <TableRow>
                    <TableHead>เดือนที่ถูกหัก</TableHead>
                    <TableHead className="num">จำนวนรายการ</TableHead>
                    <TableHead className="num">ค่าโฆษณา (หักจากยอดโอน)</TableHead>
                    <TableHead className="num">รายการ</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {months.map((row) => (
                    <TableRow key={row.month}>
                      <TableCell data-label="เดือนที่ถูกหัก">
                        <span className="block font-semibold text-foreground">
                          {formatThaiMonthYearShort(row.month)}
                        </span>
                        <span className="block text-[12px] text-muted-foreground">
                          {formatDate(row.firstDate)}
                          {row.firstDate !== row.lastDate ? ` – ${formatDate(row.lastDate)}` : ""}
                        </span>
                      </TableCell>
                      <TableCell data-label="จำนวนรายการ" className="num">
                        {row.count.toLocaleString("th-TH")}
                      </TableCell>
                      <TableCell
                        data-label="ค่าโฆษณา (หักจากยอดโอน)"
                        className="num font-bold text-rose-600"
                      >
                        {formatTHB(-row.netPayout)}
                      </TableCell>
                      <TableCell data-label="รายการ" className="num">
                        <button
                          type="button"
                          onClick={() => setActiveMonth(row.month)}
                          aria-label={`ดูรายการค่าโฆษณาเดือน ${formatThaiMonthYearShort(row.month)}`}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border px-3 text-[12.5px] font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                        >
                          ดูรายการ
                          <ChevronRight size={16} aria-hidden="true" />
                        </button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell data-label="รวมทุกเดือน">รวมทุกเดือน</TableCell>
                    <TableCell data-label="จำนวนรายการ" className="num">
                      {totalCount.toLocaleString("th-TH")}
                    </TableCell>
                    <TableCell data-label="ค่าโฆษณา (หักจากยอดโอน)" className="num">
                      {formatTHB(totalSpent)}
                    </TableCell>
                    <TableCell data-label="" />
                  </TableRow>
                </TableFooter>
              </Table>
              <p className="text-[12px] leading-5 text-muted-foreground">
                ที่มา: รายการ “การชำระเงินด้วย GMV สำหรับโฆษณา TikTok” ในไฟล์ TikTok Settlement ของร้านที่เลือก (ค่าโฆษณาที่จ่ายผ่าน GMV Pay) — ไม่ใช่ยอดขาย และไม่รวมค่าโฆษณา Facebook
              </p>
            </>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              ไม่มีรายการค่าโฆษณา TikTok (GMV Pay) ในขอบเขตนี้
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
