// ซิงก์ข้อมูล TikTok ลงฐานข้อมูลเรา (ตาราง platform_* เท่านั้น — ไม่แตะข้อมูลบิลเดิม)
//
// ทุกฟังก์ชันเขียนแบบ bulk upsert เป็นชุด (chunk) ตามกฎห้ามเขียนทีละแถว
// และออกแบบให้เรียกซ้ำได้ (idempotent) เพื่อให้ backfill / รอบรายวันใช้โค้ดเดียวกัน

import { query } from "@/lib/db";
import {
  listStatementTransactions,
  listStatements,
  searchOrders,
  searchPackages,
  searchReturns,
  type TikTokAppConfig,
  type TikTokOrder,
  type TikTokPackage,
  type TikTokReturn,
  type TikTokStatement,
  type TikTokStatementTransaction,
} from "@/lib/platform/tiktok";

const PLATFORM = "TikTok";
const CHUNK = 200;

function toTimestamp(unixSeconds: number | null | undefined): Date | null {
  if (!unixSeconds || unixSeconds <= 0) return null;
  return new Date(unixSeconds * 1000);
}

function num(value: string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function runChunks<T>(rows: T[], write: (chunk: T[]) => Promise<void>): Promise<void> {
  for (let index = 0; index < rows.length; index += CHUNK) {
    await write(rows.slice(index, index + CHUNK));
  }
}

export async function upsertStatements(shopId: string, statements: TikTokStatement[]): Promise<number> {
  if (statements.length === 0) return 0;

  await runChunks(statements, async (chunk) => {
    const values: unknown[] = [];
    const tuples = chunk.map((statement, rowIndex) => {
      const base = rowIndex * 10;
      values.push(
        PLATFORM,
        shopId,
        statement.id,
        toTimestamp(statement.statementTime),
        num(statement.settlementAmount),
        num(statement.revenueAmount),
        num(statement.feeAmount),
        num(statement.adjustmentAmount),
        statement.currency,
        statement.paymentStatus,
      );
      return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10})`;
    });

    await query(
      `INSERT INTO platform_statements (
         platform, shop_id, statement_id, statement_time, settlement_amount,
         revenue_amount, fee_amount, adjustment_amount, currency, payment_status
       ) VALUES ${tuples.join(",")}
       ON CONFLICT (platform, shop_id, statement_id) DO UPDATE SET
         statement_time = EXCLUDED.statement_time,
         settlement_amount = EXCLUDED.settlement_amount,
         revenue_amount = EXCLUDED.revenue_amount,
         fee_amount = EXCLUDED.fee_amount,
         adjustment_amount = EXCLUDED.adjustment_amount,
         currency = EXCLUDED.currency,
         payment_status = EXCLUDED.payment_status,
         updated_at = now()`,
      values,
    );
  });

  return statements.length;
}

export async function upsertOrders(shopId: string, orders: TikTokOrder[]): Promise<number> {
  if (orders.length === 0) return 0;

  await runChunks(orders, async (chunk) => {
    const values: unknown[] = [];
    const tuples = chunk.map((order, rowIndex) => {
      const base = rowIndex * 24;
      values.push(
        PLATFORM,
        shopId,
        order.id,
        order.status,
        toTimestamp(order.createTime),
        toTimestamp(order.paidTime),
        toTimestamp(order.shippedTime),
        toTimestamp(order.deliveredTime),
        toTimestamp(order.cancelledTime),
        order.cancelReason,
        order.cancelUser,
        order.currency,
        order.totalAmount === null ? null : num(order.totalAmount),
        order.trackingNumber,
        order.shippingProvider,
        JSON.stringify(order.raw ?? {}),
        order.buyerUserId,
        order.recipientName,
        order.recipientPhone,
        order.province,
        order.district,
        order.postalCode,
        order.orderType,
        toTimestamp(order.releaseDate),
      );
      const placeholders = Array.from({ length: 24 }, (_, index) => `$${base + index + 1}`);
      return `(${placeholders.join(",")})`;
    });

    await query(
      `INSERT INTO platform_orders (
         platform, shop_id, order_id, order_status, create_time, paid_time, shipped_time,
         delivered_time, cancelled_time, cancel_reason, cancel_user, currency, total_amount,
         tracking_number, shipping_provider, raw_json, buyer_user_id, recipient_name,
         recipient_phone, province, district, postal_code, order_type, release_date
       ) VALUES ${tuples.join(",")}
       ON CONFLICT (platform, shop_id, order_id) DO UPDATE SET
         order_status = EXCLUDED.order_status,
         paid_time = EXCLUDED.paid_time,
         shipped_time = EXCLUDED.shipped_time,
         delivered_time = EXCLUDED.delivered_time,
         cancelled_time = EXCLUDED.cancelled_time,
         cancel_reason = EXCLUDED.cancel_reason,
         cancel_user = EXCLUDED.cancel_user,
         total_amount = EXCLUDED.total_amount,
         tracking_number = EXCLUDED.tracking_number,
         shipping_provider = EXCLUDED.shipping_provider,
         raw_json = EXCLUDED.raw_json,
         -- TikTok ส่ง order_type/release_date มาเฉพาะบาง endpoint — ห้ามล้างค่าที่มีอยู่ด้วย NULL
         order_type = COALESCE(EXCLUDED.order_type, platform_orders.order_type),
         release_date = COALESCE(EXCLUDED.release_date, platform_orders.release_date),
         -- ออเดอร์ที่ยังไม่จ่ายเงินไม่มีที่อยู่ส่งมา — ห้ามเขียนทับค่าที่เคยได้ด้วยค่าว่าง
         buyer_user_id = COALESCE(EXCLUDED.buyer_user_id, platform_orders.buyer_user_id),
         recipient_name = COALESCE(EXCLUDED.recipient_name, platform_orders.recipient_name),
         recipient_phone = COALESCE(EXCLUDED.recipient_phone, platform_orders.recipient_phone),
         province = COALESCE(EXCLUDED.province, platform_orders.province),
         district = COALESCE(EXCLUDED.district, platform_orders.district),
         postal_code = COALESCE(EXCLUDED.postal_code, platform_orders.postal_code),
         updated_at = now()`,
      values,
    );

    const items = chunk.flatMap((order) =>
      order.items.map((item) => ({ orderId: order.id, item })),
    );
    if (items.length > 0) {
      const itemValues: unknown[] = [];
      const itemTuples = items.map((entry, rowIndex) => {
        const base = rowIndex * 11;
        itemValues.push(
          PLATFORM,
          shopId,
          entry.orderId,
          entry.item.lineItemId || `${entry.orderId}-${rowIndex}`,
          entry.item.skuId,
          entry.item.productName,
          entry.item.skuName,
          entry.item.imageUrl,
          entry.item.quantity,
          entry.item.salePrice === null ? null : num(entry.item.salePrice),
          entry.item.currency,
        );
        return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11})`;
      });

      await query(
        `INSERT INTO platform_order_items (
           platform, shop_id, order_id, line_item_id, sku_id, product_name, sku_name,
           image_url, quantity, sale_price, currency
         ) VALUES ${itemTuples.join(",")}
         ON CONFLICT (platform, shop_id, order_id, line_item_id) DO UPDATE SET
           sku_id = EXCLUDED.sku_id,
           product_name = EXCLUDED.product_name,
           sku_name = EXCLUDED.sku_name,
           image_url = COALESCE(NULLIF(EXCLUDED.image_url, ''), platform_order_items.image_url),
           quantity = EXCLUDED.quantity,
           sale_price = EXCLUDED.sale_price,
           currency = EXCLUDED.currency,
           updated_at = now()`,
        itemValues,
      );

      // รูปสินค้าบางออเดอร์มาไม่ครบในรอบนั้น — เติมจาก raw_json ที่เก็บไว้แล้ว
      await query(
        `UPDATE platform_order_items i
            SET image_url = src.url
           FROM (
             SELECT o.shop_id, o.order_id, elem->>'id' AS line_item_id,
                    NULLIF(btrim(elem->>'sku_image'), '') AS url
               FROM platform_orders o,
                    jsonb_array_elements(COALESCE(o.raw_json->'line_items', '[]'::jsonb)) elem
              WHERE o.shop_id = $1 AND o.order_id = ANY($2::text[])
           ) src
          WHERE i.shop_id = src.shop_id
            AND i.order_id = src.order_id
            AND i.line_item_id = src.line_item_id
            AND src.url IS NOT NULL
            AND (i.image_url IS NULL OR btrim(i.image_url) = '')`,
        [shopId, chunk.map((order) => order.id)],
      );
    }
  });

  return orders.length;
}

/** บันทึกคำขอคืนสินค้า + รายการสินค้าในคำขอ (เขียนเป็นชุด ไม่วนคิวรีต่อแถว) */
export async function upsertReturns(shopId: string, returns: TikTokReturn[]): Promise<number> {
  if (returns.length === 0) return 0;

  await runChunks(returns, async (chunk) => {
    const values: unknown[] = [];
    const tuples = chunk.map((entry, rowIndex) => {
      const base = rowIndex * 14;
      values.push(
        PLATFORM,
        shopId,
        entry.id,
        entry.orderId,
        entry.returnType,
        entry.status,
        entry.reason,
        entry.reasonText,
        entry.trackingNumber,
        entry.providerName,
        entry.refundTotal === null ? null : num(entry.refundTotal),
        toTimestamp(entry.createTime),
        toTimestamp(entry.updateTime),
        JSON.stringify(entry.raw ?? {}),
      );
      const placeholders = Array.from({ length: 14 }, (_, index) => `$${base + index + 1}`);
      return `(${placeholders.join(",")})`;
    });

    await query(
      `INSERT INTO platform_returns (
         platform, shop_id, return_id, order_id, return_type, return_status,
         return_reason, return_reason_text, return_tracking_number, return_provider_name,
         refund_total, create_time, update_time, raw_json
       ) VALUES ${tuples.join(",")}
       ON CONFLICT (platform, shop_id, return_id) DO UPDATE SET
         order_id = EXCLUDED.order_id,
         return_type = EXCLUDED.return_type,
         return_status = EXCLUDED.return_status,
         return_reason = EXCLUDED.return_reason,
         return_reason_text = EXCLUDED.return_reason_text,
         return_tracking_number = COALESCE(EXCLUDED.return_tracking_number, platform_returns.return_tracking_number),
         return_provider_name = COALESCE(EXCLUDED.return_provider_name, platform_returns.return_provider_name),
         refund_total = EXCLUDED.refund_total,
         create_time = EXCLUDED.create_time,
         update_time = EXCLUDED.update_time,
         raw_json = EXCLUDED.raw_json,
         updated_at = now()`,
      values,
    );

    const items = chunk.flatMap((entry) => entry.items.map((item) => ({ returnId: entry.id, item })));
    if (items.length > 0) {
      const itemValues: unknown[] = [];
      const itemTuples = items.map((entry, rowIndex) => {
        const base = rowIndex * 10;
        itemValues.push(
          PLATFORM,
          shopId,
          entry.returnId,
          entry.item.lineItemId,
          entry.item.orderLineItemId,
          entry.item.skuId,
          entry.item.sellerSku,
          entry.item.productName,
          entry.item.quantity,
          entry.item.refundAmount === null ? null : num(entry.item.refundAmount),
        );
        const placeholders = Array.from({ length: 10 }, (_, index) => `$${base + index + 1}`);
        return `(${placeholders.join(",")})`;
      });

      await query(
        `INSERT INTO platform_return_items (
           platform, shop_id, return_id, return_line_item_id, order_line_item_id,
           sku_id, seller_sku, product_name, quantity, refund_amount
         ) VALUES ${itemTuples.join(",")}
         ON CONFLICT (platform, shop_id, return_id, return_line_item_id) DO UPDATE SET
           order_line_item_id = EXCLUDED.order_line_item_id,
           sku_id = EXCLUDED.sku_id,
           seller_sku = EXCLUDED.seller_sku,
           product_name = EXCLUDED.product_name,
           quantity = EXCLUDED.quantity,
           refund_amount = EXCLUDED.refund_amount,
           updated_at = now()`,
        itemValues,
      );
    }
  });

  return returns.length;
}

/** จำนวนคำขอคืนที่เก็บไว้แล้ว — ใช้ตัดสินว่าจะดึงย้อนครั้งแรกหรือดึงเฉพาะที่เปลี่ยน */
export async function countStoredReturns(shopId: string): Promise<number> {
  const rows = await query<{ total: string }>(
    `SELECT count(*)::text AS total FROM platform_returns WHERE platform = $1 AND shop_id = $2`,
    [PLATFORM, shopId],
  );
  return Number(rows[0]?.total ?? 0);
}

/** ดึงคำขอคืนสินค้าตามช่วงเวลา (ไล่ทุกหน้า) */
export async function syncReturns(
  ctx: SyncContext,
  fromUnix: number,
  toUnix: number,
  timeField: "create" | "update" = "update",
): Promise<number> {
  let pageToken: string | undefined;
  let written = 0;
  let pages = 0;
  const seen = new Set<string>();

  while (pages < 500) {
    const page = await searchReturns({
      config: ctx.config,
      accessToken: ctx.accessToken,
      shopCipher: ctx.shopCipher,
      timeGe: fromUnix,
      timeLt: toUnix,
      timeField,
      pageToken,
      pageSize: 50,
    });
    written += await upsertReturns(ctx.shopId, page.returns);
    pages += 1;

    const next = page.nextPageToken ?? undefined;
    if (!next || seen.has(next)) break;
    seen.add(next);
    pageToken = next;
  }

  return written;
}

export async function upsertPackages(shopId: string, packages: TikTokPackage[]): Promise<number> {
  if (packages.length === 0) return 0;

  await runChunks(packages, async (chunk) => {
    const values: unknown[] = [];
    const tuples = chunk.map((pkg, rowIndex) => {
      const base = rowIndex * 9;
      values.push(
        PLATFORM,
        shopId,
        pkg.id,
        pkg.status,
        toTimestamp(pkg.createTime),
        toTimestamp(pkg.updateTime),
        pkg.trackingNumber,
        pkg.shippingProvider,
        pkg.orderIds,
      );
      return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9})`;
    });

    await query(
      `INSERT INTO platform_packages (
         platform, shop_id, package_id, status, create_time, update_time,
         tracking_number, shipping_provider, order_ids
       ) VALUES ${tuples.join(",")}
       ON CONFLICT (platform, shop_id, package_id) DO UPDATE SET
         status = EXCLUDED.status,
         update_time = EXCLUDED.update_time,
         tracking_number = EXCLUDED.tracking_number,
         shipping_provider = EXCLUDED.shipping_provider,
         order_ids = EXCLUDED.order_ids,
         updated_at = now()`,
      values,
    );
  });

  return packages.length;
}

export async function upsertOrderFinance(
  shopId: string,
  transactions: TikTokStatementTransaction[],
): Promise<number> {
  // API อาจคืน transaction เดิมซ้ำในชุดเดียว/หลายหน้า — เก็บตัวหลังสุดต่อคีย์ ไม่ให้ ON CONFLICT ชนกัน
  const deduped = new Map<string, TikTokStatementTransaction>();
  for (const transaction of transactions) {
    if (!transaction.orderId) continue;
    deduped.set(
      `${transaction.statementId}\u0000${transaction.orderId}\u0000${transaction.type}`,
      transaction,
    );
  }
  const withOrder = [...deduped.values()];
  if (withOrder.length === 0) return 0;

  await runChunks(withOrder, async (chunk) => {
    const values: unknown[] = [];
    const tuples = chunk.map((transaction, rowIndex) => {
      const base = rowIndex * 12;
      values.push(
        PLATFORM,
        shopId,
        transaction.statementId,
        transaction.orderId,
        transaction.type,
        toTimestamp(transaction.orderCreateTime),
        num(transaction.settlementAmount),
        num(transaction.revenueAmount),
        num(transaction.feeAndTaxAmount),
        num(transaction.shippingCostAmount),
        transaction.currency,
        JSON.stringify(transaction.raw ?? {}),
      );
      return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12})`;
    });

    await query(
      `INSERT INTO platform_order_finance (
         platform, shop_id, statement_id, order_id, transaction_type, order_create_time,
         settlement_amount, revenue_amount, fee_and_tax_amount, shipping_cost_amount,
         currency, raw_json
       ) VALUES ${tuples.join(",")}
       ON CONFLICT (platform, shop_id, statement_id, order_id, transaction_type) DO UPDATE SET
         order_create_time = EXCLUDED.order_create_time,
         settlement_amount = EXCLUDED.settlement_amount,
         revenue_amount = EXCLUDED.revenue_amount,
         fee_and_tax_amount = EXCLUDED.fee_and_tax_amount,
         shipping_cost_amount = EXCLUDED.shipping_cost_amount,
         currency = EXCLUDED.currency,
         raw_json = EXCLUDED.raw_json,
         updated_at = now()`,
      values,
    );
  });

  return withOrder.length;
}

export interface SyncContext {
  config: TikTokAppConfig;
  accessToken: string;
  shopCipher: string;
  shopId: string;
}

export interface SyncResult {
  statements: number;
  orderFinance: number;
  orders: number;
  packages: number;
}

/** ไล่ทุกหน้าของรายการ statement ในช่วงเวลา — complete = ดึงจนจบ ไม่ได้หยุดเพราะหน้าซ้ำ/ครบเพดาน */
async function fetchAllStatements(
  ctx: SyncContext,
  fromUnix: number,
  toUnix: number,
): Promise<{ statements: TikTokStatement[]; complete: boolean }> {
  const statements: TikTokStatement[] = [];
  let pageToken: string | undefined;
  const seenPages = new Set<string>();
  for (let page = 0; page < 100; page += 1) {
    const response = await listStatements({
      config: ctx.config,
      accessToken: ctx.accessToken,
      shopCipher: ctx.shopCipher,
      fromUnix,
      toUnix,
      pageToken,
      pageSize: 100,
    });
    statements.push(...response.statements);
    const next = response.nextPageToken ?? undefined;
    if (!next) return { statements, complete: true };
    if (seenPages.has(next)) break;
    seenPages.add(next);
    pageToken = next;
  }
  return { statements, complete: false };
}

/** ลบ statement ในช่วงเวลาที่ API ไม่คืนแล้ว + รายการเงินของ statement นั้น (กันยอดซ้ำ) */
async function deleteStaleStatements(
  shopId: string,
  fromUnix: number,
  toUnix: number,
  liveIds: string[],
): Promise<string[]> {
  const staleRows = await query<{ statement_id: string }>(
    `SELECT statement_id FROM platform_statements
      WHERE platform = $1 AND shop_id = $2
        AND statement_time >= to_timestamp($3) AND statement_time < to_timestamp($4)
        AND NOT (statement_id = ANY($5::text[]))`,
    [PLATFORM, shopId, fromUnix, toUnix, liveIds],
  );
  if (staleRows.length === 0) return [];
  const staleIds = staleRows.map((row) => row.statement_id);
  await query(
    `DELETE FROM platform_order_finance
      WHERE platform = $1 AND shop_id = $2 AND statement_id = ANY($3::text[])`,
    [PLATFORM, shopId, staleIds],
  );
  await query(
    `DELETE FROM platform_statements
      WHERE platform = $1 AND shop_id = $2 AND statement_id = ANY($3::text[])`,
    [PLATFORM, shopId, staleIds],
  );
  return staleIds;
}

/**
 * กวาด statement เก่าที่ TikTok ไม่คืนแล้วทั้งช่วงย้อนหลัง โดยไม่ดึงรายการเงินต่อออเดอร์ (เบา)
 * รอบซิงก์ปกติกวาดเฉพาะช่วง 7 วันล่าสุด — ตัวนี้กันยอดซ้ำค้างของ statement ที่ถูกออกฉบับใหม่ย้อนหลัง
 */
export async function pruneStaleStatements(
  ctx: SyncContext,
  fromUnix: number,
  toUnix: number,
): Promise<{ deleted: number }> {
  const { statements, complete } = await fetchAllStatements(ctx, fromUnix, toUnix);
  if (!complete || statements.length === 0) return { deleted: 0 };
  const liveIds = statements.map((statement) => statement.id).filter(Boolean);
  if (liveIds.length === 0) return { deleted: 0 };
  const deleted = await deleteStaleStatements(ctx.shopId, fromUnix, toUnix, liveIds);
  return { deleted: deleted.length };
}

/** ดึง statement + รายการเงินต่อออเดอร์ในช่วงเวลา (ช่วงไม่ควรเกิน ~1 เดือนต่อครั้ง) */
export async function syncStatements(ctx: SyncContext, fromUnix: number, toUnix: number): Promise<{ statements: number; orderFinance: number }> {
  // ไล่ทุกหน้าของรายการ statement (API คืนครั้งละไม่เกิน 100 ใบ)
  const { statements: allStatements, complete: listComplete } = await fetchAllStatements(ctx, fromUnix, toUnix);

  const statements = await upsertStatements(ctx.shopId, allStatements);

  // API คืน statement ชุดใหม่/ไม่คืนชุดเก่าแล้ว — ลบ statement เก่าใน window ที่ดึงครบ
  // ไม่งั้นยอดรายวันจะรวม statement เก่าและใหม่ซ้อนกัน (เห็นยอดซ้ำ 2 เท่า)
  const liveIds = allStatements.map((s) => s.id).filter(Boolean);
  if (listComplete && liveIds.length > 0) {
    await deleteStaleStatements(ctx.shopId, fromUnix, toUnix, liveIds);
  }

  let orderFinance = 0;
  let nextStatementIndex = 0;

  // ดึงรายการเงินของ statement พร้อมกันไม่เกิน 3 คำขอ (คุมไม่ให้ชน rate limit TikTok)
  const syncStatementFinance = async (statement: TikTokStatement) => {
    let pageToken: string | undefined;
    const seen = new Set<string>();
    let pages = 0;
    let transactionsComplete = false;
    const collected: TikTokStatementTransaction[] = [];

    // กันวนไม่จบ: หยุดเมื่อ token หน้าถัดไปซ้ำ หรือครบ 500 หน้า
    while (pages < 500) {
      const page = await listStatementTransactions({
        config: ctx.config,
        accessToken: ctx.accessToken,
        shopCipher: ctx.shopCipher,
        statementId: statement.id,
        pageToken,
        pageSize: 100,
      });
      collected.push(...page.transactions);
      pages += 1;

      const next = page.nextPageToken ?? undefined;
      if (!next) {
        transactionsComplete = true;
        break;
      }
      if (seen.has(next)) break;
      seen.add(next);
      pageToken = next;
    }

    const written = await upsertOrderFinance(ctx.shopId, collected);

    // ดึงรายการเงินของ statement ครบทุกหน้าแล้ว — ลบรายการเก่าที่ API ไม่คืนแล้ว
    // (กันยอดบิล/ค่าธรรมเนียมของ statement นั้นค้างหรือซ้ำเมื่อ API แก้รายการ)
    if (transactionsComplete) {
      const live = new Map<string, TikTokStatementTransaction>();
      for (const transaction of collected) {
        if (!transaction.orderId) continue;
        live.set(`${transaction.orderId}\u0000${transaction.type}`, transaction);
      }
      const liveOrders = [...live.values()].map((transaction) => transaction.orderId);
      const liveTypes = [...live.values()].map((transaction) => transaction.type);
      await query(
        `DELETE FROM platform_order_finance f
          WHERE f.platform = $1 AND f.shop_id = $2 AND f.statement_id = $3
            AND NOT EXISTS (
              SELECT 1 FROM unnest($4::text[], $5::text[]) AS k(order_id, transaction_type)
               WHERE k.order_id = f.order_id AND k.transaction_type = f.transaction_type
            )`,
        [PLATFORM, ctx.shopId, statement.id, liveOrders, liveTypes],
      );
    }

    return written;
  };

  const worker = async () => {
    for (;;) {
      const index = nextStatementIndex;
      nextStatementIndex += 1;
      const statement = allStatements[index];
      if (!statement) return;
      orderFinance += await syncStatementFinance(statement);
    }
  };

  await Promise.all(Array.from({ length: Math.min(3, allStatements.length) }, () => worker()));

  return { statements, orderFinance };
}

/**
 * ดึงออเดอร์ตามช่วงเวลา (ไล่ทุกหน้า)
 * timeField = "update" จะได้ออเดอร์ที่เพิ่งถูกแก้ไขรวมถึงที่สร้างใหม่ — ใช้กับรอบดึงสด
 */
export async function syncOrders(
  ctx: SyncContext,
  fromUnix: number,
  toUnix: number,
  timeField: "create" | "update" = "create",
): Promise<number> {
  let pageToken: string | undefined;
  let written = 0;
  let pages = 0;
  const seen = new Set<string>();

  while (pages < 500) {
    const page = await searchOrders({
      config: ctx.config,
      accessToken: ctx.accessToken,
      shopCipher: ctx.shopCipher,
      timeGe: fromUnix,
      timeLt: toUnix,
      timeField,
      pageToken,
      pageSize: 100,
    });
    written += await upsertOrders(ctx.shopId, page.orders);
    pages += 1;

    const next = page.nextPageToken ?? undefined;
    if (!next || seen.has(next)) break;
    seen.add(next);
    pageToken = next;
  }

  return written;
}

/** ดึงพัสดุตามช่วงเวลาที่สร้าง (ไล่ทุกหน้า) */
export async function syncPackages(ctx: SyncContext, fromUnix: number, toUnix: number): Promise<number> {
  let pageToken: string | undefined;
  let written = 0;
  let pages = 0;
  let listComplete = false;
  const seen = new Set<string>();
  const liveIds: string[] = [];

  while (pages < 500) {
    const page = await searchPackages({
      config: ctx.config,
      accessToken: ctx.accessToken,
      shopCipher: ctx.shopCipher,
      createTimeGe: fromUnix,
      createTimeLt: toUnix,
      pageToken,
      pageSize: 50,
    });
    liveIds.push(...page.packages.map((pkg) => pkg.id).filter(Boolean));
    written += await upsertPackages(ctx.shopId, page.packages);
    pages += 1;

    const next = page.nextPageToken ?? undefined;
    if (!next) {
      listComplete = true;
      break;
    }
    if (seen.has(next)) break;
    seen.add(next);
    pageToken = next;
  }

  // ดึงพัสดุครบทุกหน้าแล้ว — ลบพัสดุในช่วงเวลาที่ API ไม่คืนแล้ว
  if (listComplete && liveIds.length > 0) {
    await query(
      `DELETE FROM platform_packages
        WHERE platform = $1 AND shop_id = $2
          AND create_time >= to_timestamp($3) AND create_time < to_timestamp($4)
          AND NOT (package_id = ANY($5::text[]))`,
      [PLATFORM, ctx.shopId, fromUnix, toUnix, liveIds],
    );
  }

  return written;
}

export async function startSyncRun(platform: string, kind: string, from: Date, to: Date): Promise<number> {
  const rows = await query<{ id: string }>(
    `INSERT INTO platform_sync_runs (platform, kind, range_from, range_to, status)
     VALUES ($1, $2, $3, $4, 'running') RETURNING id::text AS id`,
    [platform, kind, from, to],
  );
  return Number(rows[0]?.id ?? 0);
}

export async function finishSyncRun(
  id: number,
  rowsWritten: number,
  error: string | null,
): Promise<void> {
  await query(
    `UPDATE platform_sync_runs
     SET rows_written = $2, status = $3, error = $4, finished_at = now()
     WHERE id = $1`,
    [id, rowsWritten, error ? "failed" : "done", error ? error.slice(0, 500) : null],
  );
}
