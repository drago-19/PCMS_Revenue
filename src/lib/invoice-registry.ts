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
 * - ใบที่ยังไม่พิมพ์เรียงตามวันชำระ (ใบ void ต่อท้าย) โดยเริ่มจากเลขถัดจากเลขสูงสุดของใบที่พิมพ์แล้ว
 *   ที่วันชำระก่อนหน้าสุดของใบยังไม่พิมพ์ (ไม่มีก็เริ่ม 1) แล้วข้ามเลขที่ใบพิมพ์แล้วใช้อยู่ —
 *   เติมช่องว่างให้ต่อเนื่อง และไม่ไปแตะเลขของใบที่พิมพ์แล้ว
 *   (ถ้าเริ่มจากเลขสูงสุดที่พิมพ์แล้วเสมอ ใบวันก่อนที่พิมพ์ไปบางส่วนจะถูกดันไปต่อหลังวันถัดไป)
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
    `WITH printed AS (
       SELECT r.order_id,
              COALESCE(NULLIF(r.channel, ''), 'TikTok') AS channel,
              r.seq,
              MIN(COALESCE(NULLIF(t.paid_date, ''), NULLIF(t.created_date, ''))) AS sort_date
         FROM invoice_registry r
         LEFT JOIN transactions t
           ON t.external_id = r.order_id
        WHERE r.yymm = $1 AND r.seq IS NOT NULL AND r.printed_at IS NOT NULL
        GROUP BY r.order_id, r.channel, r.seq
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
     bounds AS (
       SELECT u.channel, MIN(u.sort_date) AS first_date, COUNT(*) AS cnt
         FROM unprinted u
        GROUP BY u.channel
     ),
     starts AS (
       SELECT b.channel,
              b.cnt,
              COALESCE(MAX(p.seq) FILTER (
                WHERE p.sort_date IS NOT NULL AND b.first_date IS NOT NULL AND p.sort_date < b.first_date
              ), 0) + 1 AS start_seq,
              COUNT(p.seq) AS printed_cnt
         FROM bounds b
         LEFT JOIN printed p ON p.channel = b.channel
        GROUP BY b.channel, b.cnt
     ),
     free_nums AS (
       SELECT s.channel,
              g.seq,
              ROW_NUMBER() OVER (PARTITION BY s.channel ORDER BY g.seq) AS rn
         FROM starts s
         CROSS JOIN LATERAL generate_series(s.start_seq, s.start_seq + s.cnt + s.printed_cnt) AS g(seq)
        WHERE NOT EXISTS (
          SELECT 1 FROM printed p WHERE p.channel = s.channel AND p.seq = g.seq
        )
     ),
     numbered AS (
       SELECT u.order_id,
              u.channel,
              u.yymm,
              f.seq AS new_seq
         FROM (
           SELECT uu.*,
                  ROW_NUMBER() OVER (
                    PARTITION BY uu.channel
                    ORDER BY (uu.status = 'void'), uu.sort_date ASC NULLS LAST, uu.order_id ASC
                  ) AS rn
             FROM unprinted uu
         ) u
         JOIN free_nums f ON f.channel = u.channel AND f.rn = u.rn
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
