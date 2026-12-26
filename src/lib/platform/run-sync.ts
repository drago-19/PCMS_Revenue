import {
  getPlatformConfig,
  getShopCompany,
  listPlatformAccounts,
  TIKTOK_PLATFORM,
} from "./store";
import { getFreshTikTokAccount } from "./token-freshness";
import { query, runWithCompany } from "@/lib/db";
import {
  countStoredReturns,
  finishSyncRun,
  pruneStaleStatements,
  startSyncRun,
  syncOrders,
  syncReturns,
  syncStatements,
  type SyncContext,
} from "./sync";

export interface SyncStats {
  orders: number;
  statements: number;
  orderFinance: number;
}

export interface SyncWindow {
  from: number;
  to: number;
  kind: string;
  /** "update" (ค่าเริ่มต้น) = ดึงออเดอร์ที่สร้างหรือถูกแก้ในช่วงนั้น · "create" = ใช้ตอนดึงย้อน */
  mode?: "create" | "update";
  /** รอบถี่ ๆ เอาแค่ออเดอร์ — ข้ามการดึง statement (ซึ่งกินเวลาหลายวินาที) */
  skipStatements?: boolean;
  /** จำกัดเฉพาะร้านนี้ (ไม่ส่ง = ทุกร้านที่เชื่อมต่อ) */
  shopId?: string;
}

// statement ของ TikTok ออกช้ากว่าวันจริงได้หลายวัน จึงดึงย้อนกว้างกว่ารอบปกติ
const LIVE_STATEMENT_LOOKBACK_DAYS = 7;

/** ยังไม่ได้ตั้งค่าแอปหรือยังไม่มีร้านที่เชื่อม — เรียกซิงก์ไม่ได้ */
export class SyncUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncUnavailableError";
  }
}

/**
 * ร้านที่ต้องซิงก์ — ค่าเริ่มต้นคือทุกร้านที่เชื่อมต่อ (ไม่ใช่ร้านแรกเท่านั้น)
 * ส่ง shopId มาเมื่อต้องการซิงก์ร้านเดียว (เช่น กดดึงสดจากหน้าร้านนั้น)
 */
interface ShopFailure {
  accountKey: string;
  shopName: string;
  message: string;
}

async function buildContexts(onlyShopId?: string): Promise<{
  contexts: Array<{ ctx: SyncContext; shopName: string }>;
  failures: ShopFailure[];
}> {
  const config = await getPlatformConfig();
  if (!config.tiktok) {
    throw new SyncUnavailableError("ยังไม่ได้ตั้งค่าแอป TikTok");
  }

  const connected = (await listPlatformAccounts(TIKTOK_PLATFORM, "all")).filter(
    (row) => row.status === "connected",
  );
  // ร้านที่ถูกซ่อน = ผู้ใช้สั่งไม่ให้ระบบดึงข้อมูลอีก — ทั้งรอบอัตโนมัติและรอบดึงย้อน
  // ส่วนการซิงก์ร้านเดียวแบบเจาะจง (จากหน้าตั้งค่า) ก็ต้องเปิดร้านก่อนเช่นกัน
  const accounts = connected.filter(
    (row) => (!onlyShopId || row.accountKey === onlyShopId) && !row.hidden,
  );
  if (accounts.length === 0) {
    const hidden =
      onlyShopId && connected.some((row) => row.accountKey === onlyShopId && row.hidden);
    throw new SyncUnavailableError(
      hidden ? "ร้านนี้ถูกซ่อนอยู่ — เปิดร้านก่อนจึงจะซิงก์ได้" : "ยังไม่มีร้านที่เชื่อมต่อ",
    );
  }

  const contexts: Array<{ ctx: SyncContext; shopName: string }> = [];
  const failures: ShopFailure[] = [];
  for (const account of accounts) {
    // อ่าน token ไม่ได้ (เช่น คีย์ถอดรหัสเปลี่ยน) ต้องขึ้นเป็น "ร้านนี้ล้ม" ไม่ใช่ข้ามเงียบ ๆ
    let row: Awaited<ReturnType<typeof getFreshTikTokAccount>> = null;
    try {
      row = await getFreshTikTokAccount(account.accountKey);
    } catch (error) {
      failures.push({
        accountKey: account.accountKey,
        shopName: account.shopName ?? account.accountKey,
        message: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (!row?.accessToken || !row.shopCipher) {
      failures.push({
        accountKey: account.accountKey,
        shopName: account.shopName ?? account.accountKey,
        message: "อ่าน token ของร้านไม่ได้ (คีย์ถอดรหัสไม่ตรง) — ต้องเชื่อมร้านใหม่",
      });
      continue;
    }
    contexts.push({
      ctx: {
        config: config.tiktok,
        accessToken: row.accessToken,
        shopCipher: row.shopCipher,
        shopId: account.accountKey,
      },
      shopName: account.shopName ?? account.accountKey,
    });
  }
  if (contexts.length === 0) {
    throw new SyncUnavailableError(
      failures.length > 0 ? `อ่าน token ไม่ได้: ${failures.map((f) => f.shopName).join(", ")}` : "ไม่พบ token ของร้าน",
    );
  }

  return { contexts, failures };
}

/** ดึงออเดอร์ + เงินจาก TikTok ช่วงหนึ่ง แล้วบันทึกผลลง platform_sync_runs */
export async function runTikTokSync(
  window: SyncWindow,
): Promise<{ stats: SyncStats; shopName: string }> {
  const { contexts, failures: brokenShops } = await buildContexts(window.shopId);
  const failures: ShopFailure[] = [];
  const stats: SyncStats = { orders: 0, statements: 0, orderFinance: 0 };

  // วนทุกร้าน — ร้านหนึ่งล้มต้องไม่ทำให้ร้านอื่นหยุด
  for (const { ctx, shopName } of contexts) {
    const runId = await startSyncRun(
      TIKTOK_PLATFORM,
      window.kind,
      new Date(window.from * 1000),
      new Date(window.to * 1000),
    );

    try {
      const byUpdate = window.mode !== "create";
      // ร้านนี้อาจสังกัดบริษัทอื่น — เขียนข้อมูลลง schema ของบริษัทที่ร้านอยู่
      const shopCompany = await getShopCompany(ctx.shopId).catch(() => "dragon19" as const);
      const result = await runWithCompany(shopCompany, async () => {
        const orders = await syncOrders(
          ctx,
          window.from,
          window.to,
          byUpdate ? "update" : "create",
        );
        const statementFrom = byUpdate
          ? window.from - LIVE_STATEMENT_LOOKBACK_DAYS * 86400
          : window.from;
        const money = window.skipStatements
          ? { statements: 0, orderFinance: 0 }
          : await syncStatements(ctx, statementFrom, window.to);
        await finishSyncRun(runId, orders + money.statements + money.orderFinance, null);
        return { orders, money };
      });
      stats.orders += result.orders;
      stats.statements += result.money.statements;
      stats.orderFinance += result.money.orderFinance;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await finishSyncRun(runId, 0, message);
      failures.push({ accountKey: ctx.shopId, shopName, message });
    }
  }

  if (failures.length === contexts.length) {
    throw new Error(failures[0].message);
  }
  // ร้านที่อ่าน token ไม่ได้: บันทึกเป็นรอบที่ล้มในประวัติ + ติด last_error ให้หน้าตั้งค่าเห็น
  for (const broken of brokenShops) {
    const runId = await startSyncRun(
      TIKTOK_PLATFORM,
      window.kind,
      new Date(window.from * 1000),
      new Date(window.to * 1000),
    );
    await finishSyncRun(runId, 0, `${broken.shopName}: ${broken.message}`);
    await query(
      `UPDATE platform_accounts SET last_error = $3, updated_at = now()
        WHERE platform = $1 AND account_key = $2`,
      [TIKTOK_PLATFORM, broken.accountKey, broken.message],
    );
    failures.push(broken);
  }

  for (const failure of failures) {
    console.error(`[sync] ร้าน ${failure.shopName} ล้มเหลว: ${failure.message}`);
  }

  return {
    stats,
    shopName: contexts.length === 1 ? contexts[0].shopName : `${contexts.length} ร้าน`,
  };
}

/**
 * กวาด statement ที่ TikTok ไม่คืนแล้วย้อนถึงใบเก่าสุดของร้าน (ไม่ดึงรายการเงินต่อออเดอร์ — เบา)
 * รอบ 10 นาทีกวาดแค่ 7 วันล่าสุด ตัวนี้จึงกันยอดซ้ำค้างของ statement เก่าที่ถูกออกฉบับใหม่ย้อนหลัง
 */
export async function runStatementReconcile(): Promise<{ deleted: number; shops: number }> {
  const { contexts } = await buildContexts();
  let deleted = 0;
  let shops = 0;
  for (const { ctx, shopName } of contexts) {
    const shopCompany = await getShopCompany(ctx.shopId).catch(() => "dragon19" as const);
    try {
      const count = await runWithCompany(shopCompany, async () => {
        const rows = await query<{ first: string | null }>(
          `SELECT FLOOR(EXTRACT(EPOCH FROM MIN(statement_time)))::bigint::text AS first
             FROM platform_statements
            WHERE platform = $1 AND shop_id = $2`,
          [TIKTOK_PLATFORM, ctx.shopId],
        );
        const first = Number(rows[0]?.first ?? 0);
        const to = Math.floor(Date.now() / 1000) + 86400;
        const from = first > 0 ? first - 86400 : to - 400 * 86400;
        const result = await pruneStaleStatements(ctx, from, to);
        return result.deleted;
      });
      deleted += count;
      shops += 1;
      // ชื่อร้านมาจากฐานข้อมูล — ตัดอักขระขึ้นบรรทัดใหม่ก่อนพิมพ์กัน log เพี้ยน
      const safeName = shopName.replace(/[\r\n]+/g, " ");
      if (count > 0) {
        console.log(`[statement-reconcile] ${safeName}: ลบ statement เก่าที่ API ไม่คืนแล้ว ${count} ใบ`);
      }
    } catch (error) {
      console.error(
        `[statement-reconcile] ${shopName.replace(/[\r\n]+/g, " ")} ล้มเหลว`,
        error instanceof Error ? error.message : error,
      );
    }
  }
  return { deleted, shops };
}

// คำขอคืนสินค้าอาจค้างอยู่หลายวัน (ลูกค้ามีเวลา 10 วันในการส่งของกลับ)
// รอบแรกของร้านจึงดึงย้อนกว้างพอให้ครอบคำขอที่ค้างอยู่ แล้วรอบถัดไปดูแค่ที่เพิ่งเปลี่ยน
const FIRST_RETURNS_LOOKBACK_DAYS = 120;
const LIVE_RETURNS_LOOKBACK_DAYS = 7;

/** ดึงคำขอคืนสินค้าของร้านเดียว — ครั้งแรกดึงย้อน 120 วัน หลังจากนั้น 7 วันล่าสุด */
export async function runReturnsSync(shopId: string): Promise<number> {
  const { contexts, failures } = await buildContexts(shopId);
  if (contexts.length === 0) {
    throw new Error(failures[0]?.message ?? "ไม่พบ token ของร้าน");
  }
  const { ctx } = contexts[0];
  const shopCompany = await getShopCompany(ctx.shopId).catch(() => "dragon19" as const);
  const first = (await runWithCompany(shopCompany, () => countStoredReturns(shopId))) === 0;
  const now = Math.floor(Date.now() / 1000);
  const days = first ? FIRST_RETURNS_LOOKBACK_DAYS : LIVE_RETURNS_LOOKBACK_DAYS;
  return runWithCompany(shopCompany, () => syncReturns(ctx, now - days * 86400, now, first ? "create" : "update"));
}


