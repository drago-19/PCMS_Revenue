import { runReturnsSync, runStatementReconcile, runTikTokSync } from "./run-sync";
import { refreshDailySummary } from "./daily-summary";
import { runShopeeSync, syncShopeeStock } from "./shopee-sync";
import { shopeeNowSeconds } from "./shopee";
import { syncStock } from "./stock";
import { syncStaleShipnityAccounts } from "@/lib/shipnity/sync";
import { listPlatformAccounts, SHOPEE_PLATFORM, TIKTOK_PLATFORM } from "./store";
import { tikTokNowSeconds } from "./tiktok";
import { reconcileCentralStock } from "@/lib/stock/central";
import { pushPoolToListings } from "@/lib/stock/push";

// รอบออเดอร์ทุก 60 วินาที — ตั้งแต่ 18 พ.ย. 2026 webhook ของ TikTok ทำงานแล้ว
// (log prod: [webhook] เข้ามา ORDER_STATUS_CHANGE) รอบนี้จึงเป็นตัวสำรองตอน event หาย
// ลดจาก 10 วิ → 60 วิ ประหยัดคำขอค้นออเดอร์ ~6 เท่า โดยความสดจริงมาจาก webhook
const INTERVAL_MS = Number(process.env.PLATFORM_SYNC_INTERVAL_MS ?? 60 * 1000);
// Shopee ทุกรอบ (60 วิ) — ยังไม่มี webhook ที่ลงทะเบียน จึงใช้รอบเดียวกับออเดอร์
const SHOPEE_EVERY_TICKS = Math.max(1, Number(process.env.PLATFORM_SHOPEE_EVERY_TICKS ?? 1));
const FIRST_DELAY_MS = 15 * 1000;
// ดึงย้อน 10 นาที = 10 รอบที่รอบ 60 วิ ก่อนหลุดหน้าต่าง — ชดเชยรอบที่ห่างขึ้น
// (webhook ยังเป็นตัวหลักที่แจ้งทันที; รอบนี้ไว้ตามสถานะที่ event อาจหลุด)
const LOOKBACK_MINUTES = Number(process.env.PLATFORM_SYNC_LOOKBACK_MINUTES ?? 10);
const LOOKBACK_HOURS = LOOKBACK_MINUTES / 60;
// statement ออกวันละครั้ง และการดึง 7 วันใช้ ~14 วิ — จึงดึงทุก 10 นาที ไม่ใช่ทุกรอบ
const STATEMENT_EVERY_TICKS = Math.max(1, Math.round((10 * 60 * 1000) / INTERVAL_MS));
// สต็อก: ดึงทั้งแคตตาล็อกใช้แค่ 2 คำขอต่อร้าน จึงตั้งรอบสั้น (60 วินาที) แยกจากออเดอร์
// รอบเต็มใช้เป็นตัวไล่เก็บ (reconcile) — ตั้งห่างไว้ เพราะเส้นทางหลักคือ webhook + หน้าจอ
// ดึงไล่เก็บทุก 15 วินาที (2 คำขอต่อร้านต่อรอบ) — TikTok ไม่มี webhook แจ้งตอนสต็อกเปลี่ยน
// การแก้ที่ฝั่ง TikTok (หรือยอดที่ระบบเขียนไปแล้วมีคนแก้ต่อ) จึงเห็นภายใน ~15 วินาที
const STOCK_INTERVAL_MS = Number(process.env.PLATFORM_STOCK_INTERVAL_MS ?? 15 * 1000);
// คำขอคืนสินค้าเปลี่ยนไม่บ่อยแต่ต้องเห็นเร็ว (ของถูกเปิดขายทันทีที่ plataform ปิดออเดอร์)
const RETURNS_INTERVAL_MS = Number(process.env.PLATFORM_RETURNS_INTERVAL_MS ?? 10 * 60 * 1000);
// สรุปรายวันเป็นข้อมูลสรุป — คํานวณทุก 15 นาทีก็พอ
const SUMMARY_EVERY_TICKS = Math.max(1, Math.round((15 * 60 * 1000) / INTERVAL_MS));
// กวาด statement เก่าที่ TikTok ไม่คืนแล้วทั้งปี (ไม่ดึงรายการเงิน — เบา)
// รอบปกติกวาดแค่ 7 วันล่าสุด — ตัวนี้กันยอดซ้ำค้างของ statement เก่าที่ถูกออกฉบับใหม่ย้อนหลัง
const STATEMENT_RECONCILE_INTERVAL_MS = Number(
  process.env.PLATFORM_STATEMENT_RECONCILE_INTERVAL_MS ?? 6 * 60 * 60 * 1000,
);
// ออเดอร์ Shipnity (หน้าแพ็ค /orders): ดึงกองเปิดทั้งหมดทุกรอบ (12+ หน้า/ร้าน) —
// วัดจริงแล้วรอบ 2 นาทีทำให้ Shipnity จำกัดการเรียก (429) จึงตั้ง 5 นาที เท่ากับเกณฑ์ข้อมูลเก่าใน sync.ts
const SHIPNITY_INTERVAL_MS = Number(process.env.SHIPNITY_SYNC_INTERVAL_MS ?? 5 * 60 * 1000);
let tickCount = 0;

let started = false;
let running = false;
let stockRunning = false;
let returnsRunning = false;
let shipnityRunning = false;
let reconcileRunning = false;
// บันทึกครั้งเดียวว่าเขียนยอดลงประกาศถูกปิดอยู่ — ไม่ให้ log ท่วมทุกรอบ 15 วินาที
let pushDisabledLogged = false;

/**
 * ตัวตั้งเวลาซิงก์ TikTok อยู่ใน process ของแอปเอง (ไม่ต้องพึ่ง Task Scheduler ของเครื่อง)
 * แต่ละรอบดึงย้อนช่วงสั้น ๆ แล้วเขียนลงฐานข้อมูลทีละหน้าอยู่แล้ว
 */
export function startScheduledSync(): void {
  if (started) return;
  started = true;

  const tick = async () => {
    if (running) {
      console.log("[scheduled-sync] รอบก่อนยังไม่จบ — ข้ามรอบนี้");
      return;
    }
    running = true;
    tickCount += 1;
    const withStatements = tickCount === 1 || tickCount % STATEMENT_EVERY_TICKS === 0;
    const to = tikTokNowSeconds();
    const from = to - LOOKBACK_HOURS * 3600;
    try {
      const { stats } = await runTikTokSync({ from, to, kind: "scheduled", skipStatements: !withStatements });
      console.log(
        withStatements
          ? `[scheduled-sync] ออเดอร์ ${stats.orders} · statement ${stats.statements} · เงินต่อออเดอร์ ${stats.orderFinance}`
          : `[scheduled-sync] ออเดอร์ ${stats.orders} · เว้น statement รอบนี้`,
      );

      // ร้านที่ถูกซ่อน = ผู้ใช้สั่งไม่ให้ดึงข้อมูลอีก (token ยังอยู่ เปิดกลับได้ที่หน้าตั้งค่า)
      const accounts = (await listPlatformAccounts(TIKTOK_PLATFORM, "all")).filter((a) => !a.hidden);

      // สรุปรายวัน: ทุก 15 นาที
      if (tickCount % SUMMARY_EVERY_TICKS === 0) {
        for (const account of accounts) {
          try {
            await refreshDailySummary(account.accountKey);
          } catch (error) {
            console.error(
              "[scheduled-sync] สรุปรายวันล้มเหลว",
              error instanceof Error ? error.message : error,
            );
          }
        }
      }
    } catch (error) {
      console.error(
        "[scheduled-sync] ล้มเหลว",
        error instanceof Error ? error.message : error,
      );
    }

    try {
      if (tickCount % SHOPEE_EVERY_TICKS !== 0) return void 0;
      const shopeeAccounts = await listPlatformAccounts(SHOPEE_PLATFORM, "all");
      const connectedShopee = shopeeAccounts.filter((a) => a.status === "connected" && !a.hidden);
      const shopeeTo = shopeeNowSeconds();
      const shopeeFrom = shopeeTo - LOOKBACK_HOURS * 3600;
      for (const account of connectedShopee) {
        try {
          const { stats } = await runShopeeSync({
            from: shopeeFrom,
            to: shopeeTo,
            kind: "scheduled",
            shopId: account.accountKey,
          });
          if (stats.orders > 0 || stats.orderFinance > 0) {
            console.log(
              `[scheduled-sync:shopee] ${account.accountKey} · ออเดอร์ ${stats.orders} · เงิน ${stats.orderFinance}`,
            );
          }
        } catch (err) {
          console.error(
            "[scheduled-sync:shopee] ล้มเหลว",
            account.accountKey,
            err instanceof Error ? err.message : err,
          );
        }
      }
    } finally {
      running = false;
    }
  };

  // สต็อกมีรอบของตัวเอง — สั้นกว่าออเดอร์ เพราะราคาถูก (2 คำขอ) และคนดูสต็อกต้องการค่าล่าสุด
  const stockTick = async () => {
    if (stockRunning) return;
    stockRunning = true;
    try {
      const accounts = (await listPlatformAccounts(TIKTOK_PLATFORM, "all")).filter((a) => !a.hidden);
      for (const account of accounts) {
        try {
          const result = await syncStock(account.accountKey);
          if (result.error) {
            console.error("[stock-sync] ล้มเหลว", account.accountKey, result.error);
          } else if (result.changed > 0) {
            console.log(
              `[stock-sync] ${account.accountKey} · ${result.skus} SKU · เปลี่ยน ${result.changed} รายการ`,
            );
          }
        } catch (error) {
          console.error(
            "[stock-sync] ล้มเหลว",
            error instanceof Error ? error.message : error,
          );
        }
      }

      const shopeeAccounts = await listPlatformAccounts(SHOPEE_PLATFORM, "all");
      for (const account of shopeeAccounts.filter((a) => a.status === "connected" && !a.hidden)) {
        try {
          const result = await syncShopeeStock(account.accountKey);
          if (result.changed > 0) {
            console.log(
              `[stock-sync:shopee] ${account.accountKey} · ${result.skus} SKU · เปลี่ยน ${result.changed} รายการ`,
            );
          }
        } catch (error) {
          console.error(
            "[stock-sync:shopee] ล้มเหลว",
            account.accountKey,
            error instanceof Error ? error.message : error,
          );
        }
      }
      // หักยอดขายเข้าสต็อกกลางจากออเดอร์ที่เพิ่งดึงมา — เรียกซ้ำได้ทุกนาทีโดยไม่หักซ้ำ
      try {
        const central = await reconcileCentralStock({ hours: 72 });
        const touched = central.tiktok + central.shopee + central.facebook;
        if (touched > 0) {
          console.log(
            `[central-stock] ปรับยอดจากออเดอร์ · tiktok ${central.tiktok} · shopee ${central.shopee} · facebook ${central.facebook}`,
          );
          // ยอดกลางเปลี่ยน → ดันยอดใหม่ขึ้นประกาศทุกร้านที่ผูก (ยอดตรงแล้วจะข้าม)
          // สต็อกกลางเป็นเจ้าของยอด: ออเดอร์ที่ขายบน TikTok หักยอดกลางแล้วต้องปรับประกาศของร้านที่ผูกอยู่ให้ตามกัน
          const pushed = await pushPoolToListings();
          if (pushed.disabled) {
            if (!pushDisabledLogged) {
              pushDisabledLogged = true;
              console.log("[central-stock] ไม่ดันยอดขึ้นประกาศ — ปิดด้วย STOCK_PUSH_ENABLED=0");
            }
          } else if (pushed.pushed > 0 || pushed.failed > 0 || pushed.blocked > 0) {
            console.log(
              `[central-stock] ดันยอดขึ้นประกาศ · สำเร็จ ${pushed.pushed} (${pushed.shops} ร้าน) · ข้าม ${pushed.skipped} · รอธงร้านจริง ${pushed.blocked} · ล้มเหลว ${pushed.failed}`,
            );
          }
        }
      } catch (error) {
        console.error(
          "[central-stock] หักยอดออเดอร์เข้าสต็อกกลางไม่สำเร็จ",
          error instanceof Error ? error.message : error,
        );
      }

    } finally {
      stockRunning = false;
    }
  };

  // คำขอคืนสินค้า: รอบแรกคือดึงย้อน แล้วหลังจากนั้นดูเฉพาะที่เปลี่ยน
  const returnsTick = async () => {
    if (returnsRunning) return;
    returnsRunning = true;
    try {
      const accounts = await listPlatformAccounts(TIKTOK_PLATFORM, "all");
      for (const account of accounts.filter((a) => a.status === "connected" && !a.hidden)) {
        try {
          const written = await runReturnsSync(account.accountKey);
          if (written > 0) {
            console.log(`[returns-sync] ${account.accountKey} · ${written} คำขอ`);
          }
        } catch (error) {
          console.error(
            "[returns-sync] ล้มเหลว",
            account.accountKey,
            error instanceof Error ? error.message : error,
          );
        }
      }
    } finally {
      returnsRunning = false;
    }
  };

  // ออเดอร์ Shipnity: ตัวเดิมเริ่มเฉพาะตอนเปิดหน้า /orders และหายทุกครั้งที่รีสตาร์ท
  // ทำให้ข้อมูลค้างจนกว่าจะกด “ดึงใหม่เลย” — ตัวนี้ทำงานตลอดตั้งแต่สตาร์ทเซิร์ฟเวอร์
  const shipnityTick = async () => {
    if (shipnityRunning) return;
    shipnityRunning = true;
    try {
      await syncStaleShipnityAccounts();
    } catch (error) {
      console.error(
        "[shipnity-sync] ล้มเหลว",
        error instanceof Error ? error.message : error,
      );
    } finally {
      shipnityRunning = false;
    }
  };

  const reconcileTick = async () => {
    if (reconcileRunning) return;
    reconcileRunning = true;
    try {
      const result = await runStatementReconcile();
      if (result.deleted > 0) {
        console.log(
          `[statement-reconcile] ลบ statement ที่ API ไม่คืนแล้ว ${result.deleted} ใบ · ${result.shops} ร้าน`,
        );
      }
    } catch (error) {
      console.error(
        "[statement-reconcile] ล้มเหลว",
        error instanceof Error ? error.message : error,
      );
    } finally {
      reconcileRunning = false;
    }
  };

  setTimeout(tick, FIRST_DELAY_MS).unref();
  setInterval(tick, INTERVAL_MS).unref();
  setTimeout(stockTick, FIRST_DELAY_MS + 5000).unref();
  setInterval(stockTick, STOCK_INTERVAL_MS).unref();
  setTimeout(returnsTick, FIRST_DELAY_MS + 10000).unref();
  setInterval(returnsTick, RETURNS_INTERVAL_MS).unref();
  setTimeout(shipnityTick, FIRST_DELAY_MS + 15000).unref();
  setInterval(shipnityTick, SHIPNITY_INTERVAL_MS).unref();
  setTimeout(reconcileTick, FIRST_DELAY_MS + 20000).unref();
  setInterval(reconcileTick, STATEMENT_RECONCILE_INTERVAL_MS).unref();
  console.log(
    `[scheduled-sync] ออเดอร์ทุก ${Math.round(INTERVAL_MS / 1000)} วิ (ดึงย้อน ${LOOKBACK_MINUTES} นาที) · statement ทุก ${
      STATEMENT_EVERY_TICKS * Math.round(INTERVAL_MS / 1000)
    } วิ · สต็อกทุก ${Math.round(STOCK_INTERVAL_MS / 1000)} วิ · คืนสินค้าทุก ${Math.round(
      RETURNS_INTERVAL_MS / 1000,
    )} วิ · shipnity ทุก ${Math.round(SHIPNITY_INTERVAL_MS / 1000)} วิ · กวาด statement เก่าทุก ${Math.round(
      STATEMENT_RECONCILE_INTERVAL_MS / 3600000,
    )} ชม. · ยิงพร้อมกันไม่เกิน ${
      process.env.TIKTOK_MAX_CONCURRENCY ?? 3
    } คำขอ`,
  );
}
