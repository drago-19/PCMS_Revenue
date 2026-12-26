// ตรวจว่า "ข้อมูลในฐานข้อมูลตรงกับ TikTok API" และ "ยอดที่หน้าเว็บคำนวณตรงกับฐานข้อมูล"
// ใช้ได้ทุกครั้งที่สงสัย หรือหลังแก้โค้ดซิงก์ — ตรวจครบทุกบริษัท ทุกร้านที่เชื่อมต่อ (ไม่ซ่อน)
//
// ตัวอย่าง:
//   pnpm verify:platform
//   pnpm verify:platform --orders-days=30
//   pnpm verify:platform --from=2026-01-01 --to=2026-12-25
//
// ผลลัพธ์: รายงานทีละร้าน บอก missing/stale/ยอดต่าง และ exit code 1 ถ้ามีร้านไหนไม่ตรง

import { query, runWithCompany } from "../src/lib/db";
import {
  getShopCompany,
  getPlatformConfig,
  listPlatformAccounts,
  TIKTOK_PLATFORM,
  type PlatformAccountPublic,
} from "../src/lib/platform/store";
import { getFreshTikTokAccount } from "../src/lib/platform/token-freshness";
import { callTikTokApi, listStatements, searchOrders, type TikTokAppConfig, type TikTokStatement } from "../src/lib/platform/tiktok";
import { getTikTokStatements } from "../src/lib/platform/statements";
import { resolveRange } from "../src/lib/platform/period";
import {
  compareIds,
  compareStatements,
  pageTotalsDiffer,
  sumStatements,
  type StatementSnapshot,
} from "../src/lib/platform/verify";

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix));
  return hit?.slice(prefix.length);
}

function unix(iso: string): number {
  return Math.floor(new Date(iso).getTime() / 1000);
}

function num(value: string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toSnapshot(statement: TikTokStatement): StatementSnapshot {
  return {
    id: statement.id,
    revenue: num(statement.revenueAmount),
    fee: num(statement.feeAmount),
    adjustment: num(statement.adjustmentAmount),
    settlement: num(statement.settlementAmount),
  };
}

async function fetchAllStatements(
  config: TikTokAppConfig,
  creds: { accessToken: string; shopCipher: string },
  fromUnix: number,
  toUnix: number,
): Promise<TikTokStatement[]> {
  const all: TikTokStatement[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  for (let page = 0; page < 100; page += 1) {
    const response = await listStatements({
      config,
      accessToken: creds.accessToken,
      shopCipher: creds.shopCipher,
      fromUnix,
      toUnix,
      pageSize: 100,
      pageToken,
    });
    all.push(...response.statements);
    if (!response.nextPageToken || seen.has(response.nextPageToken)) break;
    seen.add(response.nextPageToken);
    pageToken = response.nextPageToken;
  }
  return all;
}

async function fetchApiSkuIds(
  config: TikTokAppConfig,
  creds: { accessToken: string; shopCipher: string },
): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 100; page += 1) {
    const response = await callTikTokApi<{
      products?: Array<{ skus?: Array<{ id?: string }> }>;
      next_page_token?: string;
    }>({
      config,
      accessToken: creds.accessToken,
      path: "/product/202309/products/search",
      method: "POST",
      query: {
        shop_cipher: creds.shopCipher,
        page_size: "100",
        ...(pageToken ? { page_token: pageToken } : {}),
      },
      body: { page_size: 100, ...(pageToken ? { page_token: pageToken } : {}) },
    });
    for (const product of response.products ?? []) {
      for (const sku of product.skus ?? []) {
        if (sku.id) ids.push(sku.id);
      }
    }
    if (!response.next_page_token) break;
    pageToken = response.next_page_token;
  }
  return ids;
}

async function fetchApiOrderIds(
  config: TikTokAppConfig,
  creds: { accessToken: string; shopCipher: string },
  fromUnix: number,
  toUnix: number,
): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < 500; page += 1) {
    const response = await searchOrders({
      config,
      accessToken: creds.accessToken,
      shopCipher: creds.shopCipher,
      timeGe: fromUnix,
      timeLt: toUnix,
      timeField: "create",
      pageSize: 100,
      pageToken,
    });
    for (const order of response.orders) {
      if (order.id) ids.push(order.id);
    }
    if (!response.nextPageToken || seen.has(response.nextPageToken)) break;
    seen.add(response.nextPageToken);
    pageToken = response.nextPageToken;
  }
  return ids;
}

// ค่าที่มาจาก API/ฐานข้อมูลอาจมีอักขระขึ้นบรรทัดใหม่ — ตัดก่อนพิมพ์กัน log เพี้ยน
function safe(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

function shortList(ids: string[], limit = 5): string {
  if (ids.length === 0) return "";
  const head = ids.slice(0, limit).map(safe).join(", ");
  return ids.length > limit ? `${head} … +${ids.length - limit}` : head;
}

async function verifyShop(
  account: PlatformAccountPublic,
  config: TikTokAppConfig,
  fromDay: string,
  toDay: string,
  ordersDays: number,
): Promise<boolean> {
  const shopId = account.accountKey;
  const shopName = safe(account.shopName ?? shopId);
  const label = `${shopName} (${shopId})`;
  console.log(`\n=== ${label} ===`);

  const accountRow = await getFreshTikTokAccount(shopId);
  if (!accountRow?.accessToken || !accountRow.shopCipher) {
    console.log("✗ อ่าน token ไม่ได้ — ตรวจไม่ได้ (ต้องเชื่อมร้านใหม่)");
    return false;
  }
  const creds = { accessToken: accountRow.accessToken, shopCipher: accountRow.shopCipher };
  const range = resolveRange(fromDay, toDay);
  const fromUnix = unix(range.startIso);
  const toUnix = unix(range.endIso);

  let ok = true;

  // 1) statement: API ↔ ฐานข้อมูล
  const apiStatements = await fetchAllStatements(config, creds, fromUnix, toUnix);
  const dbStatements = await query<{
    statement_id: string;
    revenue_amount: string;
    fee_amount: string;
    adjustment_amount: string;
    settlement_amount: string;
  }>(
    `SELECT statement_id, revenue_amount::text, fee_amount::text, adjustment_amount::text, settlement_amount::text
       FROM platform_statements
      WHERE platform = $1 AND shop_id = $2
        AND statement_time >= $3::timestamptz AND statement_time < $4::timestamptz`,
    [TIKTOK_PLATFORM, shopId, range.startIso, range.endIso],
  );
  const dbSnapshots: StatementSnapshot[] = dbStatements.map((row) => ({
    id: row.statement_id,
    revenue: num(row.revenue_amount),
    fee: num(row.fee_amount),
    adjustment: num(row.adjustment_amount),
    settlement: num(row.settlement_amount),
  }));
  const stmtCompare = compareStatements(apiStatements.map(toSnapshot), dbSnapshots);
  console.log(
    `statement ${range.fromDay} → ${range.toDay}: API ${stmtCompare.apiTotals.count} ใบ · DB ${stmtCompare.dbTotals.count} ใบ` +
      ` · ยอดโอน API ${stmtCompare.apiTotals.settlement.toFixed(2)} · DB ${stmtCompare.dbTotals.settlement.toFixed(2)}`,
  );
  if (stmtCompare.missing.length > 0) {
    ok = false;
    console.log(`  ✗ ขาดในฐานข้อมูล ${stmtCompare.missing.length} ใบ: ${shortList(stmtCompare.missing)}`);
  }
  if (stmtCompare.stale.length > 0) {
    ok = false;
    console.log(`  ✗ เกินในฐานข้อมูล (API ไม่มีแล้ว) ${stmtCompare.stale.length} ใบ: ${shortList(stmtCompare.stale)}`);
  }
  if (stmtCompare.mismatched.length > 0) {
    ok = false;
    for (const row of stmtCompare.mismatched.slice(0, 10)) {
      console.log(`  ✗ ${row.id} ${row.field}: API ${row.api} ≠ DB ${row.db}`);
    }
    if (stmtCompare.mismatched.length > 10) {
      console.log(`  … อีก ${stmtCompare.mismatched.length - 10} รายการ`);
    }
  }
  if (stmtCompare.ok) console.log("  ✓ statement ตรงกับ API");

  // 2) หน้า /platform/statements คำนวณตรงกับฐานข้อมูล
  const pageResult = await getTikTokStatements({ shopId, from: range.fromDay, to: range.toDay });
  const pageDiffs = pageTotalsDiffer(
    {
      statements: pageResult.totals.statements,
      revenue: pageResult.totals.revenue,
      fee: pageResult.totals.fee,
      adjustment: pageResult.totals.adjustment,
      settlement: pageResult.totals.settlement,
    },
    (() => {
      const totals = sumStatements(dbSnapshots);
      return {
        statements: totals.count,
        revenue: totals.revenue,
        fee: totals.fee,
        adjustment: totals.adjustment,
        settlement: totals.settlement,
      };
    })(),
  );
  const uniqueDays = new Set(pageResult.rows.map((row) => row.statementId)).size;
  if (pageDiffs.length > 0) {
    ok = false;
    for (const diff of pageDiffs) console.log(`  ✗ หน้าเว็บไม่ตรง DB — ${diff}`);
  } else if (uniqueDays !== pageResult.rows.length) {
    ok = false;
    console.log("  ✗ หน้าเว็บมีวันซ้ำ (ต้องวันละ 1 แถว)");
  } else {
    console.log(`  ✓ หน้าเว็บ ${pageResult.rows.length} วัน ตรงกับ DB (${pageResult.totals.statements} ใบ · ${pageResult.totals.settlement.toFixed(2)} บาท)`);
  }

  // 3) เงินต่อออเดอร์: ห้ามมีคีย์ซ้ำ / ห้ามมีแถวที่ statement ไม่มีอยู่
  const financeDup = await query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM (
       SELECT f.statement_id, f.order_id, f.transaction_type
         FROM platform_order_finance f
         JOIN platform_statements s
           ON s.platform = f.platform AND s.shop_id = f.shop_id AND s.statement_id = f.statement_id
        WHERE f.platform = $1 AND f.shop_id = $2
          AND s.statement_time >= $3::timestamptz AND s.statement_time < $4::timestamptz
        GROUP BY 1, 2, 3 HAVING COUNT(*) > 1
     ) t`,
    [TIKTOK_PLATFORM, shopId, range.startIso, range.endIso],
  );
  const financeOrphan = await query<{ n: number }>(
    `SELECT COUNT(*)::int AS n
       FROM platform_order_finance f
      WHERE f.platform = $1 AND f.shop_id = $2
        AND NOT EXISTS (
          SELECT 1 FROM platform_statements s
           WHERE s.platform = f.platform AND s.shop_id = f.shop_id AND s.statement_id = f.statement_id
        )`,
    [TIKTOK_PLATFORM, shopId],
  );
  const dupCount = Number(financeDup[0]?.n ?? 0);
  const orphanCount = Number(financeOrphan[0]?.n ?? 0);
  if (dupCount > 0 || orphanCount > 0) {
    ok = false;
    console.log(`  ✗ รายการเงินต่อออเดอร์: คีย์ซ้ำ ${dupCount} กลุ่ม · แถวไม่มี statement ${orphanCount} แถว`);
  } else {
    console.log("  ✓ รายการเงินต่อออเดอร์ไม่มีคีย์ซ้ำ/แถวกำพร้า");
  }

  // 4) stock: API ↔ ฐานข้อมูล
  const apiSkus = await fetchApiSkuIds(config, creds);
  const dbSkus = await query<{ sku_id: string }>(
    `SELECT sku_id FROM platform_stock WHERE platform = $1 AND shop_id = $2`,
    [TIKTOK_PLATFORM, shopId],
  );
  const skuCompare = compareIds(apiSkus, dbSkus.map((row) => row.sku_id));
  console.log(`stock: API ${apiSkus.length} SKU · DB ${dbSkus.length} SKU`);
  if (skuCompare.missing.length > 0) console.log(`  ✗ ขาดใน DB ${skuCompare.missing.length}: ${shortList(skuCompare.missing)}`);
  if (skuCompare.stale.length > 0) console.log(`  ✗ เกินใน DB ${skuCompare.stale.length}: ${shortList(skuCompare.stale)}`);
  if (skuCompare.ok) console.log("  ✓ stock ตรงกับ API");
  else ok = false;

  // 5) ออเดอร์: ตรวจช่วงล่าสุด (ค่าเริ่มต้น 7 วัน) เพราะทั้งปียาว
  if (ordersDays > 0) {
    const now = Math.floor(Date.now() / 1000);
    const from = now - ordersDays * 86400;
    const apiOrderIds = await fetchApiOrderIds(config, creds, from, now);
    const dbOrders = await query<{ order_id: string }>(
      `SELECT order_id FROM platform_orders
        WHERE platform = $1 AND shop_id = $2
          AND create_time >= to_timestamp($3) AND create_time < to_timestamp($4)`,
      [TIKTOK_PLATFORM, shopId, from, now],
    );
    const orderCompare = compareIds(apiOrderIds, dbOrders.map((row) => row.order_id));
    console.log(`ออเดอร์ ${ordersDays} วันล่าสุด: API ${apiOrderIds.length} · DB ${dbOrders.length}`);
    if (orderCompare.missing.length > 0) {
      console.log(`  ✗ ขาดใน DB ${orderCompare.missing.length}: ${shortList(orderCompare.missing)}`);
    }
    if (orderCompare.stale.length > 0) {
      console.log(`  ✗ เกินใน DB ${orderCompare.stale.length}: ${shortList(orderCompare.stale)}`);
    }
    if (orderCompare.ok) console.log("  ✓ ออเดอร์ตรงกับ API");
    else ok = false;
  }

  return ok;
}

async function main() {
  const config = await getPlatformConfig();
  if (!config.tiktok) throw new Error("ยังไม่ได้ตั้งค่าแอป TikTok");

  const accounts = (await listPlatformAccounts(TIKTOK_PLATFORM, "all")).filter(
    (row) => row.status === "connected",
  );
  if (accounts.length === 0) throw new Error("ยังไม่มีร้าน TikTok ที่เชื่อมต่อ");

  const toDay = argValue("to") ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
  const ordersDays = Math.max(0, Number(argValue("orders-days") ?? 7));
  console.log(`ตรวจ TikTok API ↔ ฐานข้อมูล ↔ หน้าเว็บ · ${accounts.length} ร้าน · ถึง ${toDay} · ออเดอร์ ${ordersDays} วันล่าสุด`);

  let allOk = true;
  for (const account of accounts) {
    if (account.hidden) {
      console.log(`\n=== ${safe(account.shopName ?? account.accountKey)} — ซ่อนอยู่ ข้าม ===`);
      continue;
    }
    const company = await getShopCompany(account.accountKey).catch(() => "dragon19" as const);
    const fromDay =
      argValue("from") ??
      (await runWithCompany(company, async () => {
        // เริ่มที่วันของ statement เก่าสุดในฐานข้อมูล (เวลาไทย) — วันก่อนหน้านั้นอยู่นอกขอบเขตที่ระบบเก็บ
        const rows = await query<{ first: string | null }>(
          `SELECT (MIN(statement_time) AT TIME ZONE 'Asia/Bangkok')::date::text AS first
             FROM platform_statements
            WHERE platform = $1 AND shop_id = $2`,
          [TIKTOK_PLATFORM, account.accountKey],
        );
        return rows[0]?.first ?? "2026-01-01";
      }));
    try {
      const ok = await runWithCompany(company, () =>
        verifyShop(account, config.tiktok as TikTokAppConfig, fromDay, toDay, ordersDays),
      );
      if (!ok) allOk = false;
    } catch (error) {
      allOk = false;
      console.log(`✗ ตรวจร้านนี้ไม่สำเร็จ: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  console.log(allOk ? "\n✓ ทุกร้านตรงกันทั้งหมด" : "\n✗ พบข้อมูลไม่ตรง — ดูรายการ ✗ ด้านบน");
  if (!allOk) process.exitCode = 1;
  process.exit();
}

main().catch((error) => {
  console.error("ตรวจไม่สำเร็จ:", error instanceof Error ? error.message : error);
  process.exit(1);
});
