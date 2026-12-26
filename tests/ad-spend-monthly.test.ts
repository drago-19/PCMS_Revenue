import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  TIKTOK_GMV_AD_TRANSACTION_TYPE,
  groupMonthlyAdSpend,
  listTikTokAdSpendTransactions,
  listTikTokMonthlyAdSpend,
} from "../src/lib/ad-spend";
import { query } from "../src/lib/db";

test("ad-spend: groupMonthlyAdSpend sums per month, keeps newest month first, skips invalid rows", () => {
  const rows = groupMonthlyAdSpend([
    { paidDate: "2026-11-17", payout: -100 },
    { paidDate: "2026-11-30", payout: -50.5 },
    { paidDate: "2026-12-01", payout: -181.9 },
    { paidDate: "2026-12-22", payout: -18.1 },
    { paidDate: "unknown", payout: -999 },
    { paidDate: "2026-12-05", payout: Number.NaN },
  ]);

  assert.deepEqual(rows, [
    {
      month: "2026-12",
      count: 2,
      netPayout: -200,
      firstDate: "2026-12-01",
      lastDate: "2026-12-22",
    },
    {
      month: "2026-11",
      count: 2,
      netPayout: -150.5,
      firstDate: "2026-11-17",
      lastDate: "2026-11-30",
    },
  ]);
});

test("ad-spend: counts only the TikTok GMV Pay ad payment rows (not GMV sales or other channels)", async () => {
  assert.equal(
    TIKTOK_GMV_AD_TRANSACTION_TYPE,
    "การชำระเงินด้วย GMV สำหรับโฆษณา TikTok",
  );

  const source = fs.readFileSync(
    path.resolve(process.cwd(), "src/lib/ad-spend.ts"),
    "utf8",
  );
  assert.match(source, /t\.channel = 'TikTok'/);
  assert.match(source, /t\.is_order = 0/);
  assert.match(source, /t\.transaction_type = \$1/);

  const rows = await listTikTokMonthlyAdSpend();
  for (const row of rows) {
    assert.match(row.month, /^\d{4}-\d{2}$/);
    assert.ok(row.count >= 1, `เดือน ${row.month} ต้องมีรายการอย่างน้อย 1`);
    assert.ok(row.netPayout <= 0, `เดือน ${row.month} เป็นยอดหักจากยอดโอน`);
    assert.ok(row.firstDate <= row.lastDate);
  }
  const sorted = [...rows].sort((a, b) => b.month.localeCompare(a.month));
  assert.deepEqual(
    rows.map((row) => row.month),
    sorted.map((row) => row.month),
  );

  const dbTotal = await query<{ total: number }>(
    `SELECT count(*)::int AS total
       FROM transactions
      WHERE channel = 'TikTok'
        AND is_order = 0
        AND transaction_type = $1`,
    [TIKTOK_GMV_AD_TRANSACTION_TYPE],
  );
  assert.equal(
    rows.reduce((sum, row) => sum + row.count, 0),
    dbTotal[0]?.total ?? 0,
  );
});

test("ad-spend: detail transactions match the monthly groups and are deductions", async () => {
  const txs = await listTikTokAdSpendTransactions();
  const grouped = groupMonthlyAdSpend(
    txs.map((tx) => ({ paidDate: tx.paidDate, payout: tx.payout })),
  );
  const monthly = await listTikTokMonthlyAdSpend();
  assert.deepEqual(grouped, monthly);

  for (const tx of txs) {
    assert.match(tx.paidDate, /^\d{4}-\d{2}-\d{2}/);
    assert.ok(tx.payout <= 0, `รายการ ${tx.id} ต้องเป็นยอดหัก`);
  }
  for (const row of grouped) {
    const inMonth = txs.filter((tx) => tx.paidDate.slice(0, 7) === row.month);
    assert.equal(row.count, inMonth.length);
    const rounded = Math.round((inMonth.reduce((sum, tx) => sum + tx.payout, 0) + Number.EPSILON) * 100) / 100;
    assert.equal(row.netPayout, rounded);
  }
});

test("ad-spend: filters by shop, date and channel match live rows", async () => {
  const all = await listTikTokAdSpendTransactions();
  const kissiCount = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM transactions
      WHERE transaction_type = $1 AND shop_name = 'Kissi Studio'`,
    [TIKTOK_GMV_AD_TRANSACTION_TYPE],
  );
  const kissi = await listTikTokAdSpendTransactions({ shop: "Kissi Studio" });
  assert.equal(kissi.length, kissiCount[0]?.n ?? 0);
  assert.ok(
    kissi.reduce((sum, tx) => sum + tx.payout, 0) <=
      all.reduce((sum, tx) => sum + tx.payout, 0) + 0.001,
  );

  const dec = await listTikTokAdSpendTransactions({ date: "2026-12" });
  assert.equal(
    dec.length,
    all.filter((tx) => tx.paidDate.startsWith("2026-12")).length,
  );
  assert.equal((await listTikTokAdSpendTransactions({ channel: "Shopee" })).length, 0);
  assert.equal((await listTikTokAdSpendTransactions({ channel: "all" })).length, all.length);
});
