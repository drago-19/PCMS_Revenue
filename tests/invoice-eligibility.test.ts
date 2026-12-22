import { test } from "node:test";
import assert from "node:assert/strict";
import { Pool, type PoolClient } from "pg";
import ExcelJS from "exceljs";
import { runWithCompany } from "../src/lib/db";
import {
  syncMonthlyInvoiceRegistry,
  importWorkbook,
} from "../src/lib/ingest/import-service";
import { deleteImport, deleteAllImports, getInvoiceNo } from "../src/lib/queries";
import { INVOICE_ELIGIBLE_SQL } from "../src/lib/invoice-eligibility";

// Integration test: รันกับ Postgres ในเครื่องใน schema ชั่วคราว (ไม่แตะข้อมูลจริง) แล้ว ROLLBACK ทิ้งเสมอ
const pool = new Pool(
  process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : {
        host: process.env.PGHOST ?? "127.0.0.1",
        port: Number(process.env.PGPORT ?? 5432),
        user: process.env.PGUSER ?? "postgres",
        password: process.env.PGPASSWORD ?? process.env.SUPABASE_POSTGRES_PASSWORD ?? "",
        database: process.env.PGDATABASE ?? "pcms_revenue",
        connectionTimeoutMillis: 3000,
      },
);

async function withTempSchema(fn: (c: PoolClient) => Promise<void>, t: { skip: (m: string) => void }) {
  let client: PoolClient;
  try {
    client = await pool.connect();
    const ok = await client.query("SELECT to_regclass('public.invoice_registry_audit') AS t");
    if (!ok.rows[0].t) {
      client.release();
      t.skip("schema ยังไม่ migrate (ไม่มี invoice_registry_audit) — ข้าม integration test");
      return;
    }
  } catch {
    t.skip("ไม่มี Postgres ในเครื่อง — ข้าม integration test");
    return;
  }
  try {
    await client.query("BEGIN");
    await client.query("CREATE SCHEMA test_invoice_lock");
    await client.query("SET LOCAL search_path TO test_invoice_lock");
    for (const table of ["transactions", "invoice_registry", "invoice_registry_audit", "oms_orders", "oms_order_items"]) {
      await client.query(`CREATE TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
    }
    await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
}

type Row = {
  id: string;
  channel: "TikTok" | "Shopee" | "Facebook" | "LINE" | "Other";
  type?: string;
  isOrder?: 0 | 1;
  link?: 0 | 1 | 2 | 3;
  income?: number;
  payout?: number;
  paid: string;
  importId?: number;
  pendingAcc?: boolean;
};

// link_priority เป็น GENERATED column จึงกำหนดผ่านคอลัมน์ต้นทาง:
// 0 = มี order_code (+ product_detail) หรือเป็นชดเชยแพลตฟอร์มที่เป็นบวก · 1 = แถว OMS ที่มี order_code แต่ไม่มีสินค้า · 2 = ไม่มี order_code · 3 = Facebook ไม่มีราคาสินค้า
async function seed(c: PoolClient, rows: Row[]) {
  for (const r of rows) {
    const link = r.link ?? 0;
    const isOrder = r.isOrder ?? 1;
    const type = r.type ?? (r.channel === "TikTok" ? "คำสั่งซื้อ" : "คำสั่งซื้อ (OMS)");
    const productPrice = link === 3 ? 0 : 100;
    const orderCode = link === 2 ? null : `OC-${r.id}`;
    const omsOrderUid = isOrder === 1 && orderCode ? `UID-${r.id}` : null;
    if (omsOrderUid && (r.channel === "Facebook" || r.channel === "LINE")) {
      await c.query(
        `INSERT INTO oms_orders (order_uid, order_code, channel, created_date, paid_date, sales_amount, profit_amount, import_id, accounting_import_id, updated_at)
         VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, now())
         ON CONFLICT (order_uid) DO UPDATE SET accounting_import_id = EXCLUDED.accounting_import_id`,
        [
          omsOrderUid,
          orderCode,
          r.channel,
          r.paid,
          r.income ?? 100,
          r.payout ?? 90,
          r.importId ?? 1,
          r.pendingAcc ? null : (r.importId ?? 1),
        ],
      );
    }
    await c.query(
      `INSERT INTO transactions (import_id, external_id, transaction_type, is_order, created_date, paid_date, currency,
         income, fee_total, adjustment, payout, checks_json, warnings_json, normalized_json, channel,
         order_code, oms_order_uid, product_detail, created_at)
       VALUES ($1, $2, $3, $11, $4, $4, 'THB', $5, 0, 0, $6, '[]', '[]', $7::jsonb, $8, $9, $12, $10, now())`,
      [
        r.importId ?? 1,
        r.id,
        type,
        r.paid,
        r.income ?? 100,
        r.payout ?? 90,
        JSON.stringify({ fields: { productAfterDiscount: productPrice, productBeforeDiscount: productPrice } }),
        r.channel,
        orderCode,
        link === 0 ? "SKU · item × 1" : null,
        isOrder,
        omsOrderUid,
      ],
    );
  }
}

async function registry(c: PoolClient) {
  const rows = (
    await c.query(
      `SELECT order_id, invoice_no, status FROM invoice_registry WHERE seq IS NOT NULL
       ORDER BY yymm,
                CASE channel WHEN 'TikTok' THEN 1 WHEN 'Shopee' THEN 2 WHEN 'Facebook' THEN 3 WHEN 'Lazada' THEN 4 WHEN 'LINE' THEN 5 WHEN 'Other' THEN 6 ELSE 7 END,
                seq`,
    )
  ).rows;
  return rows.map((r) => `${r.order_id}=${r.invoice_no}${r.status === "void" ? "(void)" : ""}`);
}

test("ออกเลขครั้งแรก: เฉพาะบิลขายปกติ แยกลำดับเลข 00001 ตามแต่ละแพลตฟอร์ม และเดือนใหม่เริ่ม 00001", async (t) => {
  await withTempSchema(async (c) => {
    await seed(c, [
      { id: "FB1", channel: "Facebook", paid: "2026-10-01" },
      { id: "SP1", channel: "Shopee", paid: "2026-10-02" },
      { id: "TT2", channel: "TikTok", paid: "2026-10-05" },
      { id: "TT1", channel: "TikTok", paid: "2026-10-03" },
      { id: "TT_OMS", channel: "TikTok", type: "คำสั่งซื้อ (OMS)", link: 1, paid: "2026-10-01" },
      { id: "TT_UNLINKED", channel: "TikTok", link: 2, paid: "2026-10-01" },
      { id: "TT_REFUND", channel: "TikTok", income: -50, payout: -50, paid: "2026-10-01" },
      { id: "SP_RETURN", channel: "Shopee", payout: 0, paid: "2026-10-01" },
      { id: "FB_EXCHANGE", channel: "Facebook", link: 3, paid: "2026-10-01" },
      { id: "FB_CANCEL", channel: "Facebook", income: 0, payout: 0, paid: "2026-10-01" },
      { id: "TT_SEP", channel: "TikTok", paid: "2026-09-30" },
    ]);
    await syncMonthlyInvoiceRegistry(c);
    // แบบใหม่: ทุกเลขอยู่ในชุดของ "เดือนที่ออกเลข" เดียวกัน ลำดับต่อเนื่องแยกตามแพลตฟอร์ม
    assert.deepEqual(await registry(c), [
      "TT_SEP=TT2609/00001",
      `TT1=TT${YM}/00001`,
      `TT2=TT${YM}/00002`,
      `SP1=SP${YM}/00001`,
      `FB1=FB${YM}/00001`,
    ]);
    const audit = await c.query(`SELECT COUNT(*)::int AS n FROM invoice_registry_audit WHERE action = 'assign'`);
    assert.equal(audit.rows[0].n, 5);
  }, t);
});

test("ออเดอร์ใหม่ที่วันชำระก่อนหน้า → เรียงเข้าแหน่งตามวันชำระ (ใบที่ยังไม่พิมพ์)", async (t) => {
  await withTempSchema(async (c) => {
    await seed(c, [
      { id: "A", channel: "TikTok", paid: "2026-10-05" },
      { id: "B", channel: "Shopee", paid: "2026-10-06" },
    ]);
    await syncMonthlyInvoiceRegistry(c);
    await c.query(`UPDATE transactions SET income = 150, payout = 140, import_id = 2 WHERE external_id = 'A'`);
    await seed(c, [{ id: "C", channel: "TikTok", paid: "2026-10-01", importId: 2 }]);
    await syncMonthlyInvoiceRegistry(c, 2);
    assert.deepEqual(await registry(c), [
      `C=TT${YM}/00001`,
      `A=TT${YM}/00002`,
      `B=SP${YM}/00001`,
    ]);
  }, t);
});

test("คืนเงิน/ตีกลับภายหลัง → void เก็บเลขไว้ ไม่นำกลับมาใช้ · กลับมาปกติ → ใช้เลขเดิม", async (t) => {
  await withTempSchema(async (c) => {
    await seed(c, [
      { id: "A", channel: "TikTok", paid: "2026-10-01" },
      { id: "B", channel: "TikTok", paid: "2026-10-02" },
    ]);
    await syncMonthlyInvoiceRegistry(c);
    await c.query(`UPDATE transactions SET income = -10, payout = -10, import_id = 2 WHERE external_id = 'A'`);
    await seed(c, [{ id: "N", channel: "Facebook", paid: "2026-10-03", importId: 2 }]);
    await syncMonthlyInvoiceRegistry(c, 2);
    assert.deepEqual(await registry(c), [
      `B=TT${YM}/00001`,
      `A=TT${YM}/00002(void)`,
      `N=FB${YM}/00001`,
    ]);
    await c.query(`UPDATE transactions SET income = 100, payout = 90, import_id = 3 WHERE external_id = 'A'`);
    await syncMonthlyInvoiceRegistry(c, 3);
    assert.deepEqual(await registry(c), [
      `A=TT${YM}/00001`,
      `B=TT${YM}/00002`,
      `N=FB${YM}/00001`,
    ]);
    const actions = (await c.query(`SELECT action FROM invoice_registry_audit WHERE order_id = 'A' ORDER BY id`)).rows;
    assert.deepEqual(actions.map((r) => r.action), ["assign", "void", "renumber", "unvoid", "renumber"]);
  }, t);
});

test("TikTok ที่ไฟล์ครบทีหลัง (link 2 → 0) ได้เลขตามวันชำระ ไม่ถูกต่อท้าย", async (t) => {
  await withTempSchema(async (c) => {
    await seed(c, [
      { id: "X", channel: "TikTok", link: 2, paid: "2026-10-01" },
      { id: "Y", channel: "TikTok", paid: "2026-10-02" },
    ]);
    await syncMonthlyInvoiceRegistry(c);
    await c.query(`UPDATE transactions SET order_code = 'OC-X', product_detail = 'SKU · item × 1', import_id = 2 WHERE external_id = 'X'`);
    await syncMonthlyInvoiceRegistry(c, 2);
    assert.deepEqual(await registry(c), [`X=TT${YM}/00001`, `Y=TT${YM}/00002`]);
  }, t);
});

test("ใบที่พิมพ์แล้วคงเลขเดิม · ใบที่ยังไม่พิมพ์เรียงต่อเนื่องตามวันชำระ", async (t) => {
  await withTempSchema(async (c) => {
    await seed(c, [
      { id: "P", channel: "TikTok", paid: "2026-10-01" },
      { id: "X", channel: "TikTok", paid: "2026-10-02" },
      { id: "Y", channel: "TikTok", paid: "2026-10-03" },
    ]);
    await syncMonthlyInvoiceRegistry(c);
    // พิมพ์ใบ P ไปแล้ว → เลข 00001 ล็อกห้ามขยับ
    await c.query(`UPDATE invoice_registry SET printed_at = now() WHERE order_id = 'P'`);
    // ไฟล์ออเดอร์วันก่อนหน้าเข้ามาทีหลัง
    await seed(c, [{ id: "Z", channel: "TikTok", paid: "2026-10-01", importId: 2 }]);
    await syncMonthlyInvoiceRegistry(c, 2);
    // Z (10-01) แทรกก่อน X (10-02) และ Y (10-03) โดยเริ่มต่อจากเลขที่พิมพ์แล้ว (00001)
    assert.deepEqual(await registry(c), [
      `P=TT${YM}/00001`,
      `Z=TT${YM}/00002`,
      `X=TT${YM}/00003`,
      `Y=TT${YM}/00004`,
    ]);
  }, t);
});

test("วันที่พิมพ์ไปบางส่วนแล้วมีไฟล์วันถัดมาเข้ามา → ใบที่เหลือเติมช่องว่างก่อนเลขที่พิมพ์แล้ว (ไม่ถูกดันข้ามวัน)", async (t) => {
  await withTempSchema(async (c) => {
    await seed(c, [
      { id: "A", channel: "TikTok", paid: "2026-10-01" },
      { id: "B", channel: "TikTok", paid: "2026-10-01" },
      { id: "C", channel: "TikTok", paid: "2026-10-02" },
      { id: "D", channel: "TikTok", paid: "2026-10-02" },
      { id: "E", channel: "TikTok", paid: "2026-10-03" },
    ]);
    await syncMonthlyInvoiceRegistry(c);
    // พิมพ์ไปแล้วบางส่วน: A=1 (10-01), C=3 D=4 (10-02) → เหลือ B=2 (10-01) ยังไม่พิมพ์
    await c.query(`UPDATE invoice_registry SET printed_at = now() WHERE order_id IN ('A', 'C', 'D')`);
    // ไฟล์วันถัดมา (10-04) เข้ามาทีหลัง
    await seed(c, [{ id: "F", channel: "TikTok", paid: "2026-10-04", importId: 2 }]);
    await syncMonthlyInvoiceRegistry(c, 2);
    // B ต้องได้เลข 2 (ช่องว่างก่อนเลขที่พิมพ์แล้ว) ไม่ถูกดันไปหลัง D=4; E=5, F=6 ต่อเนื่อง
    assert.deepEqual(await registry(c), [
      `A=TT${YM}/00001`,
      `B=TT${YM}/00002`,
      `C=TT${YM}/00003`,
      `D=TT${YM}/00004`,
      `E=TT${YM}/00005`,
      `F=TT${YM}/00006`,
    ]);
  }, t);
});

test("H1: sync แบบระบุ importId แตะเฉพาะออเดอร์ของไฟล์นั้น", async (t) => {
  await withTempSchema(async (c) => {
    await seed(c, [
      { id: "OLD", channel: "TikTok", paid: "2026-10-01", importId: 1 },
      { id: "NEW", channel: "TikTok", paid: "2026-10-02", importId: 2 },
    ]);
    await syncMonthlyInvoiceRegistry(c, 2);
    assert.deepEqual(await registry(c), [`NEW=TT${YM}/00001`]);
  }, t);
});

test("UNIQUE (yymm, channel, seq) กันเลขซ้ำในเดือนและช่องทางเดียวกัน แต่คนละช่องทางใช้ seq เดียวกันได้", async (t) => {
  await withTempSchema(async (c) => {
    await c.query(`INSERT INTO invoice_registry (order_id, invoice_no, yymm, channel, seq) VALUES ('P', 'SEQ/2610/00001', '2610', 'TikTok', 1)`);
    await c.query(`INSERT INTO invoice_registry (order_id, invoice_no, yymm, channel, seq) VALUES ('P_SP', 'SEQ/SHOPEE/2610/00001', '2610', 'Shopee', 1)`);
    await c.query("SAVEPOINT dup");
    await assert.rejects(
      c.query(`INSERT INTO invoice_registry (order_id, invoice_no, yymm, channel, seq) VALUES ('Q', 'SEQ/2610/00001b', '2610', 'TikTok', 1)`),
    );
    await c.query("ROLLBACK TO SAVEPOINT dup");
  }, t);
});

test("INVOICE_ELIGIBLE_SQL แยกเงื่อนไขตามช่องทาง (ห้ามเหมารวม Shopee/Facebook) และรองรับ LINE, Other, ชดเชยแพลตฟอร์ม", () => {
  assert.match(INVOICE_ELIGIBLE_SQL, /t\.channel = 'TikTok'.*t\.link_priority = 0/);
  assert.match(INVOICE_ELIGIBLE_SQL, /t\.channel = 'Shopee'/);
  assert.match(INVOICE_ELIGIBLE_SQL, /t\.channel = 'Facebook'/);
  assert.match(INVOICE_ELIGIBLE_SQL, /t\.channel = 'LINE'/);
  assert.match(INVOICE_ELIGIBLE_SQL, /t\.channel = 'Other'/);
  assert.match(INVOICE_ELIGIBLE_SQL, /การชดเชยจากแพลตฟอร์ม/);
  assert.match(INVOICE_ELIGIBLE_SQL, /เงินชดเชยด้านโลจิสติกส์/);
  assert.match(INVOICE_ELIGIBLE_SQL, /ค่าชดเชยความพึงพอใจ/);
  assert.doesNotMatch(INVOICE_ELIGIBLE_SQL, /IN \('Shopee', 'Facebook'\)/);
});

test("LINE OA, Other และ ชดเชยจากแพลตฟอร์ม (การชดเชยจากแพลตฟอร์ม + เงินชดเชยด้านโลจิสติกส์) ได้รับเลขใบกำกับภาษีครบแยกตามแพลตฟอร์ม", async (t) => {
  await withTempSchema(async (c) => {
    await seed(c, [
      { id: "TT_NORM", channel: "TikTok", paid: "2026-10-01" },
      { id: "COMP_1", channel: "TikTok", isOrder: 0, type: "การชดเชยจากแพลตฟอร์ม", income: 0, payout: 50, link: 2, paid: "2026-10-02" },
      { id: "COMP_2", channel: "TikTok", isOrder: 0, type: "เงินชดเชยด้านโลจิสติกส์", income: 0, payout: 120, link: 2, paid: "2026-10-03" },
      { id: "COMP_3", channel: "TikTok", isOrder: 0, type: "ค่าชดเชยความพึงพอใจ", income: 0, payout: 38, link: 2, paid: "2026-10-03" },
      { id: "COMP_NEG", channel: "TikTok", isOrder: 0, type: "การชดเชยจากแพลตฟอร์ม", income: 0, payout: -20, link: 2, paid: "2026-10-03" },
      { id: "LINE_1", channel: "LINE", paid: "2026-10-04" },
      { id: "LINE_PENDING", channel: "LINE", paid: "2026-10-04", pendingAcc: true },
      { id: "FB_PENDING", channel: "Facebook", paid: "2026-10-04", pendingAcc: true },
      { id: "OTHER_1", channel: "Other", paid: "2026-10-05" },
    ]);
    await syncMonthlyInvoiceRegistry(c);
    assert.deepEqual(await registry(c), [
      `TT_NORM=TT${YM}/00001`,
      `COMP_1=TT${YM}/00002`,
      `COMP_2=TT${YM}/00003`,
      `COMP_3=TT${YM}/00004`,
      `LINE_1=LN${YM}/00001`,
      `OTHER_1=OT${YM}/00001`,
    ]);
  }, t);
});

test("ห้ามมีโค้ดลบ/เรียงเลขที่ใบกำกับฯ ใหม่ (เลขล็อก)", async () => {
  const fs = await import("node:fs");
  for (const file of ["src/lib/ingest/import-service.ts", "src/lib/settings.ts", "src/lib/db.ts", "src/lib/queries.ts"]) {
    const src = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(src, /DELETE FROM invoice_registry/, `${file} ห้ามลบทะเบียนเลข`);
    assert.doesNotMatch(src, /__TMP_SEQ__/, `${file} ห้ามเรียงเลขใหม่`);
  }
});

test("TikTok ที่ยังไม่มีไฟล์รายได้: บิลไม่มียอดเงิน และยังนับเป็นบิลในหมวดขายปกติ", async () => {
  const fs = await import("node:fs");
  const { PENDING_TIKTOK_BILL_SQL } = await import("../src/lib/invoice-eligibility");
  // แถว OMS ของ TikTok คือแถวที่ยังไม่มีไฟล์ Settlement (พอมีไฟล์แล้วแถวนี้ถูกแทนที่ด้วยยอดจริง)
  assert.match(PENDING_TIKTOK_BILL_SQL, /channel = 'TikTok'/);
  assert.match(PENDING_TIKTOK_BILL_SQL, /transaction_type = 'คำสั่งซื้อ \(OMS\)'/);

  // การนำเข้า: ต้องไม่ตั้งยอดให้แถวนี้ (เดิม payout = sales_amount - shipping_fee_seller ทำให้ยอดโอนรายวันเกินจริง)
  const importService = fs.readFileSync("src/lib/ingest/import-service.ts", "utf8");
  assert.match(importService, /const isPendingTikTokSettlement = channel === "TikTok";/);
  assert.match(
    importService,
    /if \(channel === "TikTok"\) \{\s*payout = 0;/,
    "แถว TikTok ที่ยังไม่มี Settlement ต้องไม่มียอดเงิน",
  );

  // ชั้นแสดงผล: ต้องไม่คำนวณยอดแทน (income + feeTotal) ให้แถวนี้
  const queries = fs.readFileSync("src/lib/queries.ts", "utf8");
  assert.match(queries, /const isPendingTikTokSettlement =/);
  assert.match(queries, /resolvedChannel !== "Lazada" &&\s*!isPendingTikTokSettlement/);

  // หมวดบิลขายปกติยังต้องนับบิลที่ไม่มีเงิน (ไม่งั้นชิป "รอไฟล์รายได้" กลายเป็น 0)
  assert.match(queries, /normal: `\(\(t\.is_order = 1 AND t\.income > 0 AND t\.payout > 0\) OR \$\{BILLABLE_COMPENSATION_SQL\} OR \$\{PENDING_TIKTOK_BILL_SQL\}\)`/);

  // คำสั่ง "คืนยอดจากไฟล์บัญชี" (ตอนลบไฟล์) ต้องไม่เขียนยอดกลับให้แถว TikTok
  // เดิม WHERE กว้างเกิน: ลบไฟล์ใดก็ตั้ง income/payout ให้แถว OMS ทุกแถว → ยอด 1 พ.ย. เด้งกลับมา 7,921
  const restoreBlocks = queries.match(/COALESCE\(NULLIF\(t\.channel, ''\), 'TikTok'\) <> 'TikTok'/g) ?? [];
  assert.ok(
    restoreBlocks.length >= 1,
    "ต้องมีเงื่อนไขกันไม่ให้เขียนยอดกลับให้แถว TikTok ตอนคืนยอดจากไฟล์บัญชี",
  );
  assert.match(
    importService,
    /COALESCE\(NULLIF\(t\.channel, ''\), 'TikTok'\) <> 'TikTok'\s+AND o\.order_uid = ANY/,
    "คำสั่งคืนยอดใน import-service ต้องข้ามแถว TikTok",
  );
});

// เลขใบกำกับใช้รหัสช่องทาง TT/SP/FB/LZ/LN/OT + เดือนของ "วันชำระ" ของบิล (2026-10 = 2610)
// ระบบเดิมออกแบบให้ชุดเลขของเดือนเริ่มจากบิลวันแรกของเดือนนั้น
const YM = "2610";

async function makeXlsxBuffer(rows: (string | number | null)[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test("End-to-End importWorkbook: นำเข้าไฟล์ Excel จริง → อัปเดตใบเดิมใช้เลขเดิม · ใบใหม่รันต่อท้าย · ลบไฟล์แล้วนำเข้าใหม่ได้เลขเดิม", async (t) => {
  let checkClient: PoolClient;
  try {
    checkClient = await pool.connect();
    const res = await checkClient.query("SELECT COUNT(*)::int AS cnt FROM seeheng.transactions");
    checkClient.release();
    if (res.rows[0].cnt > 0) {
      t.skip("seeheng มีข้อมูลอยู่แล้ว — ข้าม E2E importWorkbook");
      return;
    }
  } catch {
    t.skip("ไม่มี Postgres ในเครื่อง — ข้าม integration test");
    return;
  }

  await runWithCompany("seeheng", async () => {
    try {
      // ล้างตารางใน seeheng ก่อนเริ่มเทสต์
      const cl = await pool.connect();
      try {
        await cl.query(
          "TRUNCATE seeheng.imports, seeheng.transactions, seeheng.oms_orders, seeheng.oms_order_items, seeheng.products, seeheng.daily_summaries, seeheng.sku_summaries, seeheng.invoice_registry, seeheng.invoice_registry_audit RESTART IDENTITY CASCADE",
        );
      } finally {
        cl.release();
      }

      // รอบที่ 1: นำเข้า 3 ไฟล์ครบชุด (ออเดอร์ Shipnity + สินค้า Shipnity + TikTok Settlement)
      // มีออเดอร์ TT_A (TikTok, 2026-10-05) และ SP_B (Shopee, 2026-10-06)
      const omsOrders1 = await makeXlsxBuffer([
        [
          "เลขที่ออเดอร์",
          "ช่องทางติดต่อ",
          "ชื่อลูกค้า",
          "เบอร์โทร",
          "ขนส่ง",
          "เลขพัสดุ",
          "วันที่สร้าง",
          "วันที่โอนเงิน",
          "วันที่พิมพ์",
          "เลขที่บน Marketplace",
          "ค่าส่งที่เก็บลูกค้า",
          "ค่าส่งที่ร้านจ่าย",
          "ส่วนลดรวม",
          "จำนวนรวม",
          "ยอดขาย",
          "กำไร",
        ],
        [
          "ORD-TT-A",
          "TikTok",
          "ลูกค้า A",
          "0811111111",
          "Flash",
          "TH0001",
          "2026-10-05",
          "2026-10-05",
          "2026-10-05",
          "580000000000000001",
          "0",
          "0",
          "0",
          "1",
          "300",
          "270",
        ],
        [
          "ORD-SP-B",
          "Shopee",
          "ลูกค้า B",
          "0822222222",
          "J&T",
          "TH0002",
          "2026-10-06",
          "2026-10-06",
          "2026-10-06",
          "261006SP0001",
          "0",
          "20",
          "0",
          "1",
          "500",
          "480",
        ],
      ]);

      const omsItems1 = await makeXlsxBuffer([
        [
          "เลขที่ออเดอร์",
          "ช่องทางติดต่อ",
          "รหัสสินค้า",
          "ชื่อสินค้า",
          "ราคา",
          "จำนวน",
          "ยอดขายออเดอร์",
          "วันที่โอนเงิน",
          "วันที่สร้าง",
          "เลขพัสดุ",
        ],
        ["ORD-TT-A", "TikTok", "SKU-01", "เสื้อยืด A", "300", "1", "300", "2026-10-05", "2026-10-05", "TH0001"],
        ["ORD-SP-B", "Shopee", "SKU-02", "กางเกง B", "500", "1", "500", "2026-10-06", "2026-10-06", "TH0002"],
      ]);

      const settlement1 = await makeXlsxBuffer([
        [
          "หมายเลขคำสั่งซื้อ/การปรับ",
          "ประเภทธุรกรรม",
          "เวลาที่สร้างคำสั่งซื้อ",
          "เวลาที่ชำระคำสั่งซื้อ",
          "สกุลเงิน",
          "ยอดการชำระเงินทั้งหมด",
          "รายได้ทั้งหมด",
          "ยอดรวมค่าสินค้าหลังหักส่วนลดจากผู้ขาย",
          "ยอดรวมค่าสินค้าก่อนหักส่วนลด",
          "ส่วนลดจากร้านค้า",
          "ค่าธรรมเนียมทั้งหมด",
          "ค่าธรรมเนียมคำสั่งซื้อ",
          "ค่าคอมมิชชั่น TikTok Shop",
          "ยอดรวมค่าจัดส่งที่ร้านค้าจ่ายจริง",
          "หมายเลขคำสั่งซื้อที่เกี่ยวข้อง",
          "รายละเอียดสินค้าที่ขายได้",
        ],
        [
          "580000000000000001",
          "คำสั่งซื้อ",
          "2026/10/05",
          "2026/10/05",
          "THB",
          "270",
          "300",
          "300",
          "300",
          "0",
          "-30",
          "-30",
          "0",
          "0",
          "580000000000000001",
          "SKU-01 * 1",
        ],
      ]);

      await importWorkbook({ filename: "oms_orders_1.xlsx", buffer: omsOrders1 });
      await importWorkbook({ filename: "oms_items_1.xlsx", buffer: omsItems1 });
      // ณ จุดนี้: SP_B (Shopee) มี 2 ไฟล์ครบแล้ว จึงได้เลข SP<เดือนที่ออกเลข>/00001 ทันที!
      // ส่วน TT_A (TikTok) ยังรอไฟล์ที่ 3 (Settlement) จึงยังไม่ได้เลข (null)
      assert.equal(await getInvoiceNo("261006SP0001"), `SP${YM}/00001`);
      assert.equal(await getInvoiceNo("580000000000000001"), null);

      await importWorkbook({ filename: "settlement_1.xlsx", buffer: settlement1 });

      // พอไฟล์ที่ 3 (Settlement) ของ TikTok เข้ามา:
      // SP_B ยังล็อกเลขเดิม SEQ/SHOPEE/2610/00001 ห้ามขยับ! และ TT_A ได้เลข 00001 ของ TikTok แยกกัน (SEQ/2610/00001)
      assert.equal(await getInvoiceNo("261006SP0001"), `SP${YM}/00001`);
      assert.equal(await getInvoiceNo("580000000000000001"), `TT${YM}/00001`);

      // รอบที่ 2: นำเข้าไฟล์ใหม่ที่:
      // 1) อัปเดตยอดเงินของออเดอร์เดิม TT_A (580000000000000001) จาก 270 -> 285
      // 2) เพิ่มออเดอร์ใหม่ TT_NEW (580000000000000002) ที่มีวันที่ย้อนหลัง 2026-10-01 (ก่อน TT_A และ SP_B!)
      const omsOrders2 = await makeXlsxBuffer([
        [
          "เลขที่ออเดอร์",
          "ช่องทางติดต่อ",
          "ชื่อลูกค้า",
          "เบอร์โทร",
          "ขนส่ง",
          "เลขพัสดุ",
          "วันที่สร้าง",
          "วันที่โอนเงิน",
          "วันที่พิมพ์",
          "เลขที่บน Marketplace",
          "ค่าส่งที่เก็บลูกค้า",
          "ค่าส่งที่ร้านจ่าย",
          "ส่วนลดรวม",
          "จำนวนรวม",
          "ยอดขาย",
          "กำไร",
        ],
        [
          "ORD-TT-NEW",
          "TikTok",
          "ลูกค้าใหม่",
          "0833333333",
          "Flash",
          "TH0003",
          "2026-10-01",
          "2026-10-01",
          "2026-10-01",
          "580000000000000002",
          "0",
          "0",
          "0",
          "1",
          "400",
          "360",
        ],
      ]);

      const omsItems2 = await makeXlsxBuffer([
        [
          "เลขที่ออเดอร์",
          "ช่องทางติดต่อ",
          "รหัสสินค้า",
          "ชื่อสินค้า",
          "ราคา",
          "จำนวน",
          "ยอดขายออเดอร์",
          "วันที่โอนเงิน",
          "วันที่สร้าง",
          "เลขพัสดุ",
        ],
        ["ORD-TT-NEW", "TikTok", "SKU-01", "เสื้อยืด A", "400", "1", "400", "2026-10-01", "2026-10-01", "TH0003"],
      ]);

      const settlement2 = await makeXlsxBuffer([
        [
          "หมายเลขคำสั่งซื้อ/การปรับ",
          "ประเภทธุรกรรม",
          "เวลาที่สร้างคำสั่งซื้อ",
          "เวลาที่ชำระคำสั่งซื้อ",
          "สกุลเงิน",
          "ยอดการชำระเงินทั้งหมด",
          "รายได้ทั้งหมด",
          "ยอดรวมค่าสินค้าหลังหักส่วนลดจากผู้ขาย",
          "ยอดรวมค่าสินค้าก่อนหักส่วนลด",
          "ส่วนลดจากร้านค้า",
          "ค่าธรรมเนียมทั้งหมด",
          "ค่าธรรมเนียมคำสั่งซื้อ",
          "ค่าคอมมิชชั่น TikTok Shop",
          "ยอดรวมค่าจัดส่งที่ร้านค้าจ่ายจริง",
          "หมายเลขคำสั่งซื้อที่เกี่ยวข้อง",
          "รายละเอียดสินค้าที่ขายได้",
        ],
        [
          "580000000000000001",
          "คำสั่งซื้อ",
          "2026/10/05",
          "2026/10/05",
          "THB",
          "285",
          "300",
          "300",
          "300",
          "0",
          "-15",
          "-15",
          "0",
          "0",
          "580000000000000001",
          "SKU-01 * 1",
        ],
        [
          "580000000000000002",
          "คำสั่งซื้อ",
          "2026/10/01",
          "2026/10/01",
          "THB",
          "360",
          "400",
          "400",
          "400",
          "0",
          "-40",
          "-40",
          "0",
          "0",
          "580000000000000002",
          "SKU-01 * 1",
        ],
      ]);

      await importWorkbook({ filename: "oms_orders_2.xlsx", buffer: omsOrders2 });
      await importWorkbook({ filename: "oms_items_2.xlsx", buffer: omsItems2 });
      const impSettlement2 = await importWorkbook({ filename: "settlement_2.xlsx", buffer: settlement2 });

      // พิสูจน์:
      // 1) SP_B ยังเป็น SP2610/00001 (ช่องทาง Shopee แยกชุดเลข)
      // 2) ใบที่ยังไม่พิมพ์ของ TikTok เรียงตามวันชำระ: TT_NEW (10-01) = 00001, TT_A (10-05) = 00002
      assert.equal(await getInvoiceNo("261006SP0001"), `SP${YM}/00001`, "ชุดเลข Shopee ต้องไม่ปนกับ TikTok");
      assert.equal(await getInvoiceNo("580000000000000002"), `TT${YM}/00001`, "TT_NEW (วันชำระก่อนหน้า) ต้องเรียงเข้าแหน่งตามวันชำระ");
      assert.equal(await getInvoiceNo("580000000000000001"), `TT${YM}/00002`, "TT_A ต้องเลื่อนตามลำดับวันชำระ (ยังไม่พิมพ์)");

      // ตรวจสอบ audit trail ของ TT_A: assign ครั้งแรก แล้ว renumber ตอนเรียงใหม่ (ไม่ void/unvoid)
      const clAudit = await pool.connect();
      try {
        const auditRows = await clAudit.query(
          "SELECT action FROM seeheng.invoice_registry_audit WHERE order_id = '580000000000000001' ORDER BY id",
        );
        assert.deepEqual(
          auditRows.rows.map((r) => r.action),
          ["assign", "renumber"],
          "การอัปเดตไฟล์ Settlement ของออเดอร์เดิมต้องไม่ทำให้เกิด void/unvoid ชั่วคราว",
        );
      } finally {
        clAudit.release();
      }

      // พิสูจน์: เมื่อลบไฟล์ settlement_2.xlsx ออก → ใบที่หายไปต้องถูก void (getInvoiceNo คืน null) แต่เลขยังเก็บใน invoice_registry + มี audit 'void'
      await deleteImport(impSettlement2.importId);
      assert.equal(await getInvoiceNo("580000000000000002"), null, "หลังลบไฟล์ เลขที่ถูก void ต้องไม่แสดงเป็น active");
      const clVoid = await pool.connect();
      try {
        const voidAudit = await clVoid.query(
          "SELECT action, reason FROM seeheng.invoice_registry_audit WHERE order_id = '580000000000000002' ORDER BY id",
        );
        assert.deepEqual(
          voidAudit.rows.map((r) => r.action),
          ["assign", "void", "renumber"],
          "การลบไฟล์นำเข้าต้องบันทึก audit 'void' และเรียงเลขที่ยังไม่พิมพ์ใหม่",
        );
      } finally {
        clVoid.release();
      }
    } finally {
      const cl = await pool.connect();
      try {
        await cl.query(
          "TRUNCATE seeheng.imports, seeheng.transactions, seeheng.oms_orders, seeheng.oms_order_items, seeheng.products, seeheng.daily_summaries, seeheng.sku_summaries, seeheng.invoice_registry, seeheng.invoice_registry_audit RESTART IDENTITY CASCADE",
        );
      } finally {
        cl.release();
      }
    }
  });
});

import {
  formatAnimatedNumberFrame,
  parseAnimatedValueString,
} from "../src/components/AnimatedValueText";
import { buildInvoice } from "../src/lib/invoice";
import type { TransactionRow } from "../src/lib/queries";

test("buildInvoice จัดรูปแบบรายการชดเชยแพลตฟอร์มและชดเชยโลจิสติกส์อย่างเป็นทางการ (ไม่แสดง #ออเดอร์ภายใน และแยกเลขคำสั่งซื้ออ้างอิงชัดเจน)", () => {
  const mockCompRow: TransactionRow = {
    id: 1,
    importId: 1,
    externalId: "7701672071202719508",
    transactionType: "การชดเชยจากแพลตฟอร์ม",
    isOrder: false,
    createdDate: "2026-10-28",
    paidDate: "2026-10-29",
    currency: "THB",
    income: 0,
    feeTotal: 0,
    adjustment: 29,
    payout: 29,
    relatedOrderId: "586752541731686138",
    productDetail: "SKU1 · กางเกงบาเรลทหาร ชมพู (Free size) × 1; SKU2 · เสื้อยืด เลดี้ แทรมป์ × 1",
    weightEstimated: null,
    weightCharged: null,
    checks: { incomeDiff: 0, feeDiff: 0, payoutDiff: 0 },
    warnings: [],
    normalized: {
      externalId: "7701672071202719508",
      transactionType: "การชดเชยจากแพลตฟอร์ม",
      isOrder: false,
      createdAt: "2026-10-28",
      paidAt: "2026-10-29",
      currency: "THB",
      sourceRows: 1,
      firstRow: 2,
      rowIndexes: [2],
      fields: {
        payout: 29,
        adjustment: 29,
        relatedOrderId: "586752541731686138",
      },
      mappedFields: [],
      feeGroups: {},
      unknownValues: [],
      checks: { incomeDiff: 0, feeDiff: 0, payoutDiff: 0 },
      warnings: [],
      raw: {},
    },
    createdAt: "2026-10-29T00:00:00Z",
    channel: "TikTok",
    orderCode: "QP11",
    invoiceNo: "SEQ/2610/06218",
  };

  const inv = buildInvoice(mockCompRow);
  assert.equal(inv.isPlatformCompensation, true);
  assert.equal(inv.relatedOrderId, "586752541731686138");
  assert.equal(inv.receiptTotal, 29);
  assert.equal(inv.items.length, 1);
  const item = inv.items[0]!;
  assert.equal(item.isCompensation, true);
  assert.equal(item.compensationType, "การชดเชยจากแพลตฟอร์ม");
  assert.equal(item.referenceOrderId, "586752541731686138");
  assert.equal(item.referenceItemsSummary, null);
  assert.equal(item.name, "การชดเชยจากแพลตฟอร์ม (คำสั่งซื้อ #586752541731686138)");
  assert.doesNotMatch(item.name ?? "", /#QP11/, "ห้ามแสดงรหัสภายใน #QP11 บนชื่อรายการใบกำกับภาษี");
  assert.doesNotMatch(item.name ?? "", /กางเกงบาเรล/, "ห้ามแสดงรายการสินค้ายาวบนใบกำกับภาษีชดเชย");
});

test("parseAnimatedValueString และ formatAnimatedNumberFrame รองรับตัวเลขการเงิน จำนวนบิล เปอร์เซ็นต์ และข้ามวันที่", () => {
  const thb = parseAnimatedValueString("฿15,483,318.26");
  assert.ok(thb);
  assert.equal(thb.prefix, "฿");
  assert.equal(thb.targetNumber, 15483318.26);
  assert.equal(thb.decimals, 2);
  assert.equal(thb.useGrouping, true);
  assert.equal(thb.suffix, "");
  assert.equal(formatAnimatedNumberFrame(0, thb), "฿0.00");
  assert.equal(formatAnimatedNumberFrame(15483318.26, thb), "฿15,483,318.26");

  const negThb = parseAnimatedValueString("-฿47,703.72");
  assert.ok(negThb);
  assert.equal(negThb.prefix, "-฿");
  assert.equal(negThb.targetNumber, 47703.72);
  assert.equal(formatAnimatedNumberFrame(0, negThb), "-฿0.00");
  assert.equal(formatAnimatedNumberFrame(47703.72, negThb), "-฿47,703.72");

  const compactM = parseAnimatedValueString("฿15.5M");
  assert.ok(compactM);
  assert.equal(compactM.prefix, "฿");
  assert.equal(compactM.targetNumber, 15.5);
  assert.equal(compactM.decimals, 1);
  assert.equal(compactM.suffix, "M");
  assert.equal(formatAnimatedNumberFrame(0, compactM), "฿0.0M");
  assert.equal(formatAnimatedNumberFrame(15.5, compactM), "฿15.5M");

  const countBills = parseAnimatedValueString("38,268 ใบ");
  assert.ok(countBills);
  assert.equal(countBills.prefix, "");
  assert.equal(countBills.targetNumber, 38268);
  assert.equal(countBills.decimals, 0);
  assert.equal(countBills.suffix, " ใบ");
  assert.equal(formatAnimatedNumberFrame(0, countBills), "0 ใบ");
  assert.equal(formatAnimatedNumberFrame(38268, countBills), "38,268 ใบ");

  // วันที่ต้องไม่ถูกแปลงเป็นตัวเลขวิ่ง
  assert.equal(parseAnimatedValueString("04/11/2026"), null);
  assert.equal(parseAnimatedValueString("2026-11-04"), null);
  assert.equal(parseAnimatedValueString("ปกติทุกไฟล์"), null);
});

test.after(async () => {
  await pool.end();
});
