import assert from "node:assert/strict";
import test from "node:test";
import { buildDetail } from "../src/lib/platform/details";
import { getTikTokStatements } from "../src/lib/platform/statements";

const SHOP = "7495390224773123065";

test("platform-statements: groups statements once per Bangkok day and totals match", async () => {
  const result = await getTikTokStatements({ shopId: SHOP });
  assert.ok(result.rows.length > 0, "ต้องมีแถวรายวัน");
  const days = result.rows.map((row) => row.statementId);
  assert.equal(new Set(days).size, days.length, "ต้องมีวันละ 1 แถวไม่ซ้ำ");
  for (let i = 1; i < days.length; i += 1) {
    assert.ok(days[i - 1] > days[i], "เรียงวันล่าสุดก่อน");
  }
  for (const row of result.rows) {
    assert.match(row.statementId, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(row.statementCount >= 1);
  }
  const sumStatements = result.rows.reduce((sum, row) => sum + row.statementCount, 0);
  assert.equal(result.totals.statements, sumStatements);
});

test("platform-statements: แบ่งหน้าละ 10 วัน — ยอดรวมยังเป็นของทั้งช่วง และไม่ซ้ำ/ไม่ขาดข้ามหน้า", async () => {
  const all = await getTikTokStatements({ shopId: SHOP });
  const first = await getTikTokStatements({ shopId: SHOP, page: 1, pageSize: 10 });
  assert.equal(first.totalDays, all.rows.length, "totalDays ต้องเท่าจำนวนวันทั้งหมด");
  assert.equal(first.rows.length, Math.min(10, all.rows.length));
  assert.deepEqual(first.rows.map((r) => r.statementId), all.rows.slice(0, 10).map((r) => r.statementId));
  assert.deepEqual(first.totals, all.totals, "ยอดรวมต้องเท่าทั้งช่วง ไม่ใช่แค่หน้าที่แสดง");

  const second = await getTikTokStatements({ shopId: SHOP, page: 2, pageSize: 10 });
  assert.deepEqual(second.rows.map((r) => r.statementId), all.rows.slice(10, 20).map((r) => r.statementId));
  assert.equal(second.page, 2);
  assert.deepEqual(second.totals, all.totals);

  // เกินหน้าสุดท้าย → ถูกบีบมาหน้าสุดท้าย ไม่ใช่ตารางว่าง
  const overflow = await getTikTokStatements({ shopId: SHOP, page: 9999, pageSize: 10 });
  const lastPage = Math.max(1, Math.ceil(all.rows.length / 10));
  assert.equal(overflow.page, lastPage);
  assert.ok(overflow.rows.length > 0);
  assert.deepEqual(overflow.rows.map((r) => r.statementId), all.rows.slice((lastPage - 1) * 10).map((r) => r.statementId));
});

test("platform-statements: day detail breaks down fees, adjustments and sales orders", async () => {
  const result = await getTikTokStatements({ shopId: SHOP });
  const day = result.rows[0];
  assert.ok(day, "ต้องมีวันอย่างน้อย 1 วัน");

  const detail = await buildDetail(
    { kind: "statement", value: day.statementId },
    { shopId: SHOP, platform: "TikTok" },
  );
  const summary = detail.statement;
  assert.ok(summary, "ต้องมีสรุป statement รายวัน");
  assert.equal(summary.statementCount, day.statementCount);
  assert.equal(summary.revenue, day.revenue);
  assert.equal(summary.fee, day.fee);
  assert.equal(summary.adjustment, day.adjustment);
  assert.equal(summary.settlement, day.settlement);

  const feeSum = Math.round(summary.feeItems.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
  assert.ok(Math.abs(feeSum - summary.fee) <= 0.01, "ผลรวมรายการค่าธรรมเนียมต้องเท่ากับค่าธรรมเนียมรวม");
  const adjSum =
    Math.round(summary.adjustments.reduce((sum, item) => sum + item.amount * item.count, 0) * 100) / 100;
  assert.ok(Math.abs(adjSum - summary.adjustment) <= 0.01, "ผลรวมรายการหักต้องเท่ากับ adjustment");
  assert.ok(detail.rows.length > 0, "ต้องมีรายการขาย/ออเดอร์ให้กดดูได้");
});
