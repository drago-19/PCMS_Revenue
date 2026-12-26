import { query, type Queryable } from "./db";
import { round2 } from "./format";

/**
 * รายการในไฟล์ TikTok Settlement ที่ TikTok หักจากยอดโอนเพื่อจ่ายค่าโฆษณาผ่าน GMV Pay
 * (ไม่ใช่ยอดขาย GMV — เป็นค่าบริการโฆษณา และแยกจากช่องทางอื่นเด็ดขาด)
 */
export const TIKTOK_GMV_AD_TRANSACTION_TYPE = "การชำระเงินด้วย GMV สำหรับโฆษณา TikTok";

export interface AdSpendRawRow {
  paidDate: string;
  payout: number;
}

export interface AdSpendTransactionRow {
  id: number;
  paidDate: string;
  externalId: string;
  /** ยอดที่หักจากยอดโอน (ติดลบ = ถูกหัก) */
  payout: number;
}

export interface MonthlyAdSpendRow {
  /** เดือนที่ถูกหัก รูปแบบ YYYY-MM (ตามวันชำระเงิน paid_date) */
  month: string;
  count: number;
  /** ยอดสุทธิที่ถูกหักจากยอดโอน (ติดลบ = ถูกหัก) */
  netPayout: number;
  firstDate: string;
  lastDate: string;
}

/** รวมรายการค่าโฆษณาเป็นรายเดือน เรียงเดือนล่าสุดขึ้นก่อน ข้ามแถวที่วันหรือยอดไม่ถูกต้อง */
export function groupMonthlyAdSpend(rows: AdSpendRawRow[]): MonthlyAdSpendRow[] {
  const byMonth = new Map<string, MonthlyAdSpendRow>();
  for (const row of rows) {
    const match = /^(\d{4}-\d{2})-\d{2}/.exec(row.paidDate ?? "");
    if (!match || !Number.isFinite(row.payout)) continue;
    const month = match[1];
    const current = byMonth.get(month);
    if (!current) {
      byMonth.set(month, {
        month,
        count: 1,
        netPayout: row.payout,
        firstDate: row.paidDate,
        lastDate: row.paidDate,
      });
      continue;
    }
    current.count += 1;
    current.netPayout += row.payout;
    if (row.paidDate < current.firstDate) current.firstDate = row.paidDate;
    if (row.paidDate > current.lastDate) current.lastDate = row.paidDate;
  }
  return [...byMonth.values()]
    .map((row) => ({ ...row, netPayout: round2(row.netPayout) }))
    .sort((a, b) => b.month.localeCompare(a.month));
}

export interface AdSpendQueryOptions {
  /** YYYY-MM / YYYY / YYYY-MM-DD ตามวันชำระเงิน */
  date?: string;
  /** ชื่อร้าน หรือ "all" / "รอผูกไฟล์ร้านค้า" / "อื่นๆ" */
  shop?: string;
  /** "all" หรือ "TikTok" — ช่องทางอื่นไม่มีรายการค่าโฆษณา GMV Pay */
  channel?: string;
}

/** รายการหักค่าโฆษณา TikTok (จ่ายผ่าน GMV Pay) ทีละรายการ จากไฟล์ Settlement ที่อัปโหลดแล้ว */
export async function listTikTokAdSpendTransactions(
  options: AdSpendQueryOptions = {},
  db?: Queryable,
): Promise<AdSpendTransactionRow[]> {
  const channel = (options.channel ?? "all").trim();
  if (channel !== "all" && channel !== "TikTok") return [];

  const clauses = [
    "t.channel = 'TikTok'",
    "t.is_order = 0",
    "t.transaction_type = $1",
  ];
  const params: unknown[] = [TIKTOK_GMV_AD_TRANSACTION_TYPE];

  const date = (options.date ?? "").trim();
  if (date) {
    if (/^\d{4}(-\d{2})?$/.test(date)) {
      clauses.push(`t.paid_date LIKE $${params.length + 1}`);
      params.push(`${date}-%`);
    } else {
      clauses.push(`t.paid_date = $${params.length + 1}`);
      params.push(date);
    }
  }

  const shop = (options.shop ?? "all").trim();
  if (shop && shop !== "all") {
    if (shop === "รอผูกไฟล์ร้านค้า" || shop === "อื่นๆ") {
      clauses.push(
        `(t.shop_name IS NULL OR t.shop_name = '' OR t.shop_name = 'อื่นๆ' OR t.shop_name = 'รอผูกไฟล์ร้านค้า')`,
      );
    } else {
      clauses.push(`t.shop_name = $${params.length + 1}`);
      params.push(shop);
    }
  }

  const rows = await query<{
    id: string;
    paid_date: string;
    external_id: string;
    payout: string;
  }>(
    `SELECT t.id, t.paid_date, COALESCE(t.external_id, '') AS external_id,
            COALESCE(t.payout, 0)::text AS payout
       FROM transactions t
      WHERE ${clauses.join(" AND ")}
      ORDER BY t.paid_date DESC, t.id DESC`,
    params,
    db,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    paidDate: row.paid_date,
    externalId: row.external_id,
    payout: Number(row.payout),
  }));
}

/** ค่าโฆษณา TikTok (จ่ายผ่าน GMV Pay) รายเดือน จากไฟล์ Settlement ที่อัปโหลดแล้ว */
export async function listTikTokMonthlyAdSpend(db?: Queryable): Promise<MonthlyAdSpendRow[]> {
  const rows = await listTikTokAdSpendTransactions({}, db);
  return groupMonthlyAdSpend(
    rows.map((row) => ({ paidDate: row.paidDate, payout: row.payout })),
  );
}
