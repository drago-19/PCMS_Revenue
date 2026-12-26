import assert from "node:assert/strict";
import test from "node:test";
import { listBills } from "../src/lib/queries";

test("bills: settlement summary reconciles order bills and non-order settlement items to actual net transfer", async () => {
  const result = await listBills({
    category: "normal",
    linkStatus: "all",
    channel: "all",
    shop: "all",
    status: "all",
    shipping: "all",
    sort: "latest",
    page: 1,
    pageSize: 10,
  });
  const settlement = result.settlementSummary;
  assert.ok(settlement, "ต้องมี settlementSummary สำหรับมุมมองเริ่มต้น");

  // บิลคำสั่งซื้อทุกรายการ = บิลขายปกติ + คืนเงิน/ตีกลับ + ยกเลิก/0 + เปลี่ยนสินค้าไม่มีราคา
  assert.equal(
    settlement.normalOrderPayout +
      settlement.refundPayout +
      settlement.zeroPayout +
      settlement.noPricePayout,
    settlement.orderPayout,
  );
  // เงินเข้าบัญชีจริง = คำสั่งซื้อทุกสถานะ + รายการนอกคำสั่งซื้อ (รวมค่าโฆษณา GMV/ชดเชย)
  assert.equal(
    settlement.orderPayout + settlement.otherPayout,
    settlement.netPayout,
  );
  // รายการนอกคำสั่งซื้อต้องตรงกับยอดรวมที่แจกแจงรายประเภท
  const breakdownPayout = Math.round(
    ((result.periodNetSummary.nonOrderBreakdown ?? []).reduce(
      (sum, item) => sum + item.payout,
      0,
    ) +
      Number.EPSILON) *
      100,
  ) / 100;
  assert.equal(breakdownPayout, settlement.otherPayout);
  // ต้องไม่เท่ากับยอดบิลขายปกติ (ค่าโฆษณาถูกหักออกแล้ว)
  assert.ok(settlement.netPayout < settlement.normalOrderPayout);
});

test("bills: per-shop settlement summary includes that shop's GMV Pay ad deductions", async () => {
  const result = await listBills({
    category: "normal",
    linkStatus: "all",
    channel: "all",
    shop: "Kissi Studio",
    status: "all",
    shipping: "all",
    sort: "latest",
    page: 1,
    pageSize: 10,
  });
  const settlement = result.settlementSummary;
  assert.ok(settlement, "ต้องมี settlementSummary เมื่อเลือก��้าน");
  assert.equal(
    settlement.orderPayout + settlement.otherPayout,
    settlement.netPayout,
  );
  assert.ok(settlement.otherPayout < 0, "ร้าน Kissi Studio ต้องมีรายการหักนอกบิล (ค่าโฆษณา GMV ฯลฯ)");
  assert.ok(settlement.netPayout < settlement.orderPayout);
});
