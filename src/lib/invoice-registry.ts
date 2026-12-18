import { query, queryOne, type Queryable } from "./db";

/** รหัสนำหน้าเลขที่ใบกำกับฯ แยกตามช่องทาง — ใช้ทั้งตอนออกเลขและตอนจัดเรียงใหม่ */
export const INVOICE_CHANNEL_PREFIXES: Record<string, string> = {
  TikTok: "TT",
  Shopee: "SP",
  Facebook: "FB",
  Lazada: "LZ",
  LINE: "LN",
  Other: "OT",
};

export type RenumberUnprintedResult = {
  renumbered: number;
  voided: number;
  skippedPrinted: number;
};

/**
 * จัดเรียงเลขที่ใบกำกับฯ ของเดือนหนึ่งใหม่ตามวันชำระ (paid_date) ต่อช่องทาง
 * - ใบที่พิมพ์แล้ว (printed_at ไม่ว่าง) คงเลขเดิมทุกตัว — เลขที่ขึ้นกระดาษแล้วเลื่อนไม่ได้
 * - ใบที่ยังไม่พิมพ์เรียงตามวันชำระ (ใบ void ต่อท้าย) เริ่มต่อจากเลขสูงสุดที่พิมพ์แล้วของช่องทางนั้น
 *   จึงต่อเนื่องกันไม่เว้นช่องว่าง และไม่ชนกับเลขที่พิมพ์ไปแล้ว
 * ต้องเรียกภายใน transaction เดียวกับที่ออก/void เลข (มี advisory lock ของ syncMonthlyInvoiceRegistry ครอบอยู่แล้ว)
 */
export async function renumberUnprintedInvoices(
  client: Queryable,
  yymm: string,
  importId?: number,
): Promise<RenumberUnprintedResult> {
  await query("SELECT 1 FROM invoice_registry WHERE yymm = $1 FOR UPDATE", [yymm], client);

  const beforeRows = await query<{ order_id: string; invoice_no: string }>(
    `SELECT order_id, invoice_no
       FROM invoice_registry
      WHERE yymm = $1 AND seq IS NOT NULL AND printed_at IS NULL`,
    [yymm],
    client,
  );
  const beforeByOrder = new Map(beforeRows.map((row) => [row.order_id, row.invoice_no]));

  // พักเลขเดิมเป็นค่าลบ/ชื่อชั่วคราวก่อน: seq และ invoice_no มี unique จึงเขียนทับตรง ๆ ไม่ได้
  await query(
    `UPDATE invoice_registry
        SET seq = -seq - 1,
            invoice_no = 'TMP/' || order_id
      WHERE yymm = $1 AND seq IS NOT NULL AND printed_at IS NULL`,
    [yymm],
    client,
  );

  const updated = await query<{ order_id: string; invoice_no: string }>(
    `WITH printed_max AS (
       SELECT COALESCE(NULLIF(channel, ''), 'TikTok') AS channel, MAX(seq) AS max_seq
         FROM invoice_registry
        WHERE yymm = $1 AND seq IS NOT NULL AND printed_at IS NOT NULL
        GROUP BY 1
     ),
     unprinted AS (
       SELECT r.order_id,
              COALESCE(NULLIF(r.channel, ''), 'TikTok') AS channel,
              r.yymm,
              r.status,
              MIN(COALESCE(NULLIF(t.paid_date, ''), NULLIF(t.created_date, ''))) AS sort_date
         FROM invoice_registry r
         LEFT JOIN transactions t
           ON t.external_id = r.order_id
        WHERE r.yymm = $1 AND r.seq IS NOT NULL AND r.printed_at IS NULL
        GROUP BY r.order_id, r.channel, r.yymm, r.status
     ),
     numbered AS (
       SELECT u.order_id,
              u.channel,
              u.yymm,
              COALESCE(pm.max_seq, 0) + ROW_NUMBER() OVER (
                PARTITION BY u.channel
                ORDER BY (u.status = 'void'), u.sort_date ASC NULLS LAST, u.order_id ASC
              ) AS new_seq
         FROM unprinted u
         LEFT JOIN printed_max pm ON pm.channel = u.channel
     )
     UPDATE invoice_registry r
        SET seq = n.new_seq,
            invoice_no = COALESCE(NULLIF($2::jsonb ->> n.channel, ''), 'TT')
              || r.yymm || '/' || LPAD(n.new_seq::text, GREATEST(5, LENGTH(n.new_seq::text)), '0')
       FROM numbered n
      WHERE r.order_id = n.order_id
     RETURNING r.order_id, r.invoice_no`,
    [yymm, JSON.stringify(INVOICE_CHANNEL_PREFIXES)],
    client,
  );

  const changed = updated.filter((row) => beforeByOrder.get(row.order_id) !== row.invoice_no);
  if (changed.length > 0) {
    await query(
      `INSERT INTO invoice_registry_audit (order_id, invoice_no, previous_invoice_no, action, reason, import_id)
       SELECT o.order_id, o.invoice_no, o.previous_invoice_no, 'renumber',
              'จัดเรียงเลขใหม่ตามวันชำระ (เฉพาะใบที่ยังไม่พิมพ์)',
              $4::int
         FROM unnest($1::text[], $2::text[], $3::text[])
           AS o(order_id, invoice_no, previous_invoice_no)`,
      [
        changed.map((row) => row.order_id),
        changed.map((row) => row.invoice_no),
        changed.map((row) => beforeByOrder.get(row.order_id) ?? ""),
        importId ?? null,
      ],
      client,
    );
  }

  const [voidedRow, printedRow] = await Promise.all([
    queryOne<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM invoice_registry
        WHERE yymm = $1 AND seq IS NOT NULL AND status = 'void'`,
      [yymm],
      client,
    ),
    queryOne<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM invoice_registry
        WHERE yymm = $1 AND printed_at IS NOT NULL`,
      [yymm],
      client,
    ),
  ]);

  return {
    renumbered: changed.length,
    voided: Number(voidedRow?.c ?? 0),
    skippedPrinted: Number(printedRow?.c ?? 0),
  };
}
