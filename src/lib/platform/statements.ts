// รายการ statement (ใบสรุปยอดโอนรายวัน) ของ TikTok ที่เก็บไว้แล้ว — สรุปเป็นวันละ 1 แถว (เวลาไทย)
import { query } from "@/lib/db";
import { resolveRange } from "@/lib/platform/period";

export interface StatementRow {
  /** key ของแถว/ลิงก์รายละเอียด: วัน รูปแบบ YYYY-MM-DD (เวลาไทย) */
  statementId: string;
  time: string | null;
  /** จำนวน statement ย่อยที่รวมอยู่ในวันนี้ */
  statementCount: number;
  revenue: number;
  fee: number;
  adjustment: number;
  settlement: number;
  paymentStatus: string | null;
  orderCount: number;
}

export interface TikTokStatements {
  range: { from: string; to: string };
  totals: {
    statements: number;
    revenue: number;
    fee: number;
    adjustment: number;
    settlement: number;
    orders: number;
  };
  rows: StatementRow[];
}

export interface StatementParams {
  from?: string | null;
  to?: string | null;
  shopId?: string | null;
  platform?: string;
}

function toNumber(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function getTikTokStatements(params: StatementParams): Promise<TikTokStatements> {
  const platform = params.platform ?? "TikTok";
  const range = resolveRange(params.from ?? undefined, params.to ?? undefined);
  const from = range.fromDay;
  const to = range.toDay;
  const start = new Date(range.startIso);
  const end = new Date(range.endIso);

  const base = params.shopId
    ? [platform, start.toISOString(), end.toISOString(), params.shopId]
    : [platform, start.toISOString(), end.toISOString()];
  const shopClause = params.shopId ? " AND s.shop_id = $4::text" : "";

  const rows = await query<{
    day: string;
    revenue_amount: string;
    fee_amount: string;
    adjustment_amount: string;
    settlement_amount: string;
    payment_status: string | null;
    statement_count: string;
    order_count: string;
  }>(
    `WITH filtered AS (
       SELECT s.statement_id, s.shop_id, s.statement_time,
              s.revenue_amount, s.fee_amount, s.adjustment_amount, s.settlement_amount, s.payment_status
         FROM platform_statements s
        WHERE s.platform = $1
          AND s.statement_time >= $2::timestamptz
          AND s.statement_time < $3::timestamptz${shopClause}
     ),
     daily AS (
       SELECT (s.statement_time AT TIME ZONE 'Asia/Bangkok')::date::text AS day,
              SUM(s.revenue_amount)::numeric(14,2)::text AS revenue_amount,
              SUM(s.fee_amount)::numeric(14,2)::text AS fee_amount,
              SUM(s.adjustment_amount)::numeric(14,2)::text AS adjustment_amount,
              SUM(s.settlement_amount)::numeric(14,2)::text AS settlement_amount,
              COUNT(*)::int::text AS statement_count,
              BOOL_OR(COALESCE(s.payment_status, '') = 'ACCUMULATING') AS accumulating
         FROM filtered s
        GROUP BY 1
     ),
     orders AS (
       SELECT (s.statement_time AT TIME ZONE 'Asia/Bangkok')::date::text AS day,
              COUNT(DISTINCT f.order_id)::int::text AS order_count
         FROM filtered s
         JOIN platform_order_finance f
           ON f.platform = $1 AND f.shop_id = s.shop_id AND f.statement_id = s.statement_id
        GROUP BY 1
     )
     SELECT d.day,
            d.revenue_amount,
            d.fee_amount,
            d.adjustment_amount,
            d.settlement_amount,
            CASE WHEN d.accumulating THEN 'ACCUMULATING' ELSE 'SETTLED' END AS payment_status,
            d.statement_count,
            COALESCE(o.order_count, '0') AS order_count
       FROM daily d
       LEFT JOIN orders o ON o.day = d.day
      ORDER BY d.day DESC
      LIMIT 400`,
    base,
  );

  const mapped: StatementRow[] = rows.map((row) => ({
    statementId: row.day,
    time: row.day,
    statementCount: toNumber(row.statement_count),
    revenue: toNumber(row.revenue_amount),
    fee: toNumber(row.fee_amount),
    adjustment: toNumber(row.adjustment_amount),
    settlement: toNumber(row.settlement_amount),
    paymentStatus: row.payment_status,
    orderCount: toNumber(row.order_count),
  }));

  const totals = mapped.reduce(
    (acc, row) => ({
      statements: acc.statements + row.statementCount,
      revenue: acc.revenue + row.revenue,
      fee: acc.fee + row.fee,
      adjustment: acc.adjustment + row.adjustment,
      settlement: acc.settlement + row.settlement,
      orders: acc.orders + row.orderCount,
    }),
    { statements: 0, revenue: 0, fee: 0, adjustment: 0, settlement: 0, orders: 0 },
  );

  return { range: { from, to }, totals, rows: mapped };
}
