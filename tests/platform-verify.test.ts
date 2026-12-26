import assert from "node:assert/strict";
import test from "node:test";
import {
  compareIds,
  compareStatements,
  pageTotalsDiffer,
  sumStatements,
} from "../src/lib/platform/verify";

const stmt = (id: string, settlement: number) => ({
  id,
  revenue: 100,
  fee: -10,
  adjustment: 0,
  settlement,
});

test("platform-verify: statement ชุดตรงกันผ่าน และยอดรวมตรง", () => {
  const rows = [stmt("s1", 90), stmt("s2", 90)];
  const result = compareStatements(rows, rows.map((row) => ({ ...row })));
  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.stale, []);
  assert.equal(result.apiTotals.settlement, 180);
});

test("platform-verify: statement ซ้ำใน DB (API ไม่มีแล้ว) ต้องถูกจับเป็น stale", () => {
  // เคสจริง 13 ธ.ค. 69: API คืน 9 ใบ แต่ DB มีชุดเก่าค้างอีก 8 ใบ → ยอดโอนเป็น 2 เท่า
  const api = [stmt("live-1", 100)];
  const db = [stmt("live-1", 100), stmt("old-1", 100)];
  const result = compareStatements(api, db);
  assert.equal(result.ok, false);
  assert.deepEqual(result.stale, ["old-1"]);
  assert.equal(result.dbTotals.settlement, 200);
  assert.equal(result.apiTotals.settlement, 100);
});

test("platform-verify: statement ที่ยังไม่ซิงก์ถูกจับเป็น missing และตัวเลขต่างถูกจับเป็น mismatched", () => {
  const api = [stmt("s1", 90), stmt("s2", 90)];
  const db = [{ ...stmt("s1", 80) }, stmt("s3", 50)];
  const result = compareStatements(api, db);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["s2"]);
  assert.deepEqual(result.stale, ["s3"]);
  assert.equal(result.mismatched.length, 1);
  assert.equal(result.mismatched[0].field, "settlement");
  assert.equal(result.mismatched[0].api, 90);
  assert.equal(result.mismatched[0].db, 80);
});

test("platform-verify: เทียบ id ออเดอร์/สต็อก แยก missing/stale", () => {
  const result = compareIds(["a", "b"], ["b", "c"]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["a"]);
  assert.deepEqual(result.stale, ["c"]);
  assert.equal(compareIds(["a"], ["a"]).ok, true);
});

test("platform-verify: ยอดหน้าเว็บต่างจาก DB แม้แต่สตางค์เดียวต้องฟ้อง", () => {
  const page = { statements: 2, revenue: 200, fee: -20, adjustment: 0, settlement: 179.99 };
  const db = { statements: 2, revenue: 200, fee: -20, adjustment: 0, settlement: 180 };
  const diffs = pageTotalsDiffer(page, db);
  assert.equal(diffs.length, 1);
  assert.match(diffs[0], /settlement/);
  assert.equal(pageTotalsDiffer(db, { ...db }).length, 0);
});

test("platform-verify: sumStatements ปัดเศษสะสมเป็น 2 ตำแหน่ง", () => {
  const totals = sumStatements([
    { id: "a", revenue: 0.1, fee: -0.2, adjustment: 0, settlement: 0.1 },
    { id: "b", revenue: 0.2, fee: -0.1, adjustment: 0, settlement: 0.2 },
  ]);
  assert.equal(totals.count, 2);
  assert.equal(totals.revenue, 0.3);
  assert.equal(totals.fee, -0.3);
  assert.equal(totals.settlement, 0.3);
});
