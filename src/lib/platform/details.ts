// รายละเอียดเบื้องหลัง "การ์ดสรุป" ทุกใบของหมวดแพลตฟอร์ม
// ใช้พารามิเตอร์เดียว ?detail=<kind>:<value>[:<label>] → เปิดป๊อปอัปแสดงออเดอร์จริงที่อยู่เบื้องหลังตัวเลขนั้น
// ออกแบบเป็นกลไกเดียวเพื่อไม่ให้แต่ละหน้าเขียนคิวรี/หน้าต่างของตัวเองซ้ำ

import { query } from "@/lib/db";
import { resolveRange, thaiDate } from "@/lib/platform/period";

export type DetailKind =
  | "customer"
  | "product"
  | "reason"
  | "initiator"
  | "province"
  | "district"
  | "status"
  | "kpi"
  | "statement";

export type DetailFilter = {
  from?: string;
  to?: string;
  shopId?: string;
  kind: DetailKind;
  value: string;
};

export type DetailOrderRow = {
  orderId: string;
  createTime: string;
  status: string;
  totalAmount: number;
  settlement: number | null;
  cancelReason: string | null;
  items: Array<{ name: string; quantity: number; price: number }>;
};

export type DetailStatementSummary = {
  day?: string;
  statementCount: number;
  revenue: number;
  fee: number;
  adjustment: number;
  settlement: number;
  feeItems: Array<{ label: string; amount: number }>;
  adjustments: Array<{ amount: number; count: number }>;
};

export type DetailView = {
  title: string;
  description: string;
  total: number;
  amount: number;
  settlement: number | null;
  rows: DetailOrderRow[];
  statement?: DetailStatementSummary;
};

/** ชื่อค่าธรรมเนียมจากคีย์ดิบของ TikTok Finance API (fee_tax_breakdown.fee) */
const FEE_LABELS: Record<string, string> = {
  platform_commission_amount: "ค่าคอมมิชชั่นแพลตฟอร์ม",
  transaction_fee_amount: "ค่าธรรมเนียมธุรกรรม",
  vn_fix_infrastructure_fee: "ค่าธรรมเนียมโครงสร้างพื้นฐาน",
  gmv_max_ad_fee_amount: "ค่าโฆษณา GMV Max",
  gmv_max_coupon_fee: "คูปอง GMV Max",
  brand_campaign_fee: "ค่าบริการแบรนด์ดัง/แฟลชเซล",
  brand_campaign_fee_tax: "ภาษีค่าบริการแบรนด์ดัง",
  seller_growth_fee_amount: "ค่าธรรมเนียมสนับสนุนการเติบโต",
  growth: "ค่าธรรมเนียมสนับสนุนการเติบโต",
  affiliate_commission_amount: "ค่าคอมมิชชั่นแอฟฟิลิเอต",
  affiliate_commission_amount_before_pit: "ค่าคอมมิชชั่นแอฟฟิลิเอต (ก่อน PIT)",
  affiliate_ads_commission_amount: "ค่าคอมมิชชั่นแอฟฟิลิเอตสำหรับโฆษณาร้านค้า",
  affiliate_ads_commission_tax_amount: "ภาษีค่าคอมมิชชั่นแอฟฟิลิเอตสำหรับโฆษณาร้านค้า",
  affiliate_partner_commission_amount: "ค่าคอมมิชชั่นพาร์ทเนอร์แอฟฟิลิเอต",
  smart_promotion_fee_amount: "ค่าบริการโปรโมชั่นอัจฉริยะ",
  tsp_commission_amount: "ค่าคอมมิชชั่นพาร์ทเนอร์ TikTok Shop",
  mall_service_fee_amount: "ค่าบริการมอลล์",
  fee_per_item_sold_amount: "ค่าธรรมเนียมต่อชิ้นที่ขายได้",
  flash_sales_service_fee_amount: "ค่าบริการแฟลชเซล",
  platform_special_service_fee_amount: "ค่าบริการพิเศษแพลตฟอร์ม",
  platform_semi_managed_commission_fee: "ค่าคอมมิชชั่นบริการกึ่งจัดการ",
  pre_order_service_fee_amount: "ค่าบริการพรีออเดอร์",
  store_gmv_growth_package_fee: "ค่าบริการแพ็กเกจเติบโต GMV",
  new_customer_growth_package_fee: "ค่าบริการแพ็กเกจลูกค้าใหม่",
  target_product_gmv_growth_package_fee: "ค่าบริการแพ็กเกจเติบโตสินค้าเป้าหมาย",
  brand_amplification_program_fee_tax: "ภาษีโปรแกรม Brand Amplification",
  buyer_fault_return_shipping_fee: "ค่าส่งคืนสินค้าความผิดของผู้ซื้อ",
  failed_delivery_shipping_fee: "ค่าส่งตีกลับ",
  refund_administration_fee_amount: "ค่าบริการคืนเงิน",
  shipping_fee_guarantee_service_fee: "ค่าบริการประกันค่าส่ง",
  seller_paylater_handling_fee_amount: "ค่าธรรมเนียม PayLater (ผู้ขาย)",
  seller_funded_user_spoint_service_fee: "ค่าบริการแต้มผู้ซื้อ (ผู้ขายออก)",
  cofunded_promotion_service_fee_amount: "ค่าบริการโปกรโมชั่นร่วมทุน",
  category_led_campaign_fee_amount: "ค่าบริการแคมเปญตามหมวด",
  category_led_campaign_fee_tax_amount: "ภาษีแคมเปญตามหมวด",
  bonus_cashback_service_fee_amount: "ค่าบริการโบนัสเงินคืน",
  credit_card_handling_fee_amount: "ค่าธรรมเนียมบัตรเครดิต",
  live_specials_fee_amount: "ค่าธรรมเนียมไลฟ์",
  dynamic_commission_amount: "ค่าคอมมิชชั่นไดนามิก",
  installation_service_fee: "ค่าบริการติดตั้ง",
  insurance_fee: "ค่าประกันภัย",
  referral_fee_amount: "ค่าธรรมเนียมแนะนำ",
  cofunded_creator_bonus_amount: "โบนัสครีเอเตอร์ร่วมทุน",
  campaign_period_fee_sp_amount: "ค่าธรรมเนียมแคมเปญ (SP)",
  campaign_period_fee_cfp_amount: "ค่าธรรมเนียมแคมเปญ (CFP)",
  campaign_period_fee_sp_tax_amount: "ภาษีแคมเปญ (SP)",
  campaign_period_fee_cfp_tax_amount: "ภาษีแคมเปญ (CFP)",
  shipping_insurance_fee_tax_amount: "ภาษีค่าประกันค่าส่ง",
};

const TAX_LABELS: Record<string, string> = {
  vat_amount: "VAT",
  gst_amount: "GST",
  sst_amount: "SST",
  pit_amount: "PIT",
  import_vat_amount: "VAT นำเข้า",
  customs_duty_amount: "ภาษีศุลกากร",
  sales_tax_referral_fee_amount: "ภาษีค่าธรรมเนียมแนะนำ",
};

const KIND_TITLE: Record<DetailKind, (value: string, label?: string) => string> = {
  customer: (_v, label) => `ลูกค้า ${label ?? ""}`.trim(),
  product: (_v, label) => `สินค้า ${label ?? "ที่เลือก"}`,
  reason: (value) => `ยกเลิกเพราะ “${value}”`,
  initiator: (value) =>
    `ยกเลิกโดย${value === "BUYER" ? "ผู้ซื้อ" : value === "SELLER" ? "ร้าน" : "ระบบ"}`,
  province: (value) => `จังหวัด ${value}`,
  district: (value) => `อำเภอ/เขต ${value}`,
  status: (value) => STATUS_TITLE[value] ?? value,
  kpi: (value) => KPI_TITLE[value] ?? value,
  statement: (value) => `statement ${value}`,
};

const STATUS_TITLE: Record<string, string> = {
  AWAITING_SHIPMENT: "ออเดอร์ที่รอจัดส่ง",
  AWAITING_COLLECTION: "ออเดอร์ที่รอขนรับ",
  IN_TRANSIT: "ออเดอร์ที่อยู่ระหว่างขนส่ง",
  CANCELLED: "ออเดอร์ที่ถูกยกเลิก",
};

const KPI_TITLE: Record<string, string> = {
  settlement: "ออเดอร์ที่มียอดโอนในงวดนี้",
  revenue: "ออเดอร์ที่มียอดขายในงวดนี้",
  orders: "ออเดอร์ทั้งหมดในงวดนี้",
  cancelled: "ออเดอร์ที่ถูกยกเลิกในงวดนี้",
};

const KIND_DESCRIPTION: Record<DetailKind, string> = {
  customer: "ออเดอร์ทั้งหมดของลูกค้าคนนี้ในช่วงที่เลือก",
  product: "ออเดอร์ที่มีสินค้าชิ้นนี้ในช่วงที่เลือก",
  reason: "ออเดอร์ที่ถูกยกเลิกด้วยเหตุผลนี้",
  initiator: "ออเดอร์ที่ถูกยกเลิกโดยฝ่ายนี้",
  province: "ออเดอร์ที่ส่งไปจังหวัดนี้",
  district: "ออเดอร์ที่ส่งไปอำเภอ/เขตนี้",
  status: "ออเดอร์ตามสถานะนี้ในช่วงที่เลือก",
  kpi: "ออเดอร์เบื้องหลังตัวเลขในการ์ด",
  statement: "ออเดอร์ที่อยู่ในใบ statement นี้",
};

/** แปลงค่า ?detail=... เป็นชนิด/ค่า/ป้ายชื่อ — คืน null เมื่อรูปแบบไม่ถูกต้อง */
export function parseDetail(raw?: string | null): { kind: DetailKind; value: string; label?: string } | null {
  if (!raw) return null;
  const parts = raw.split(":");
  const kind = parts[0] as DetailKind;
  const value = parts[1] ? decodeURIComponent(parts[1]) : "";
  const label = parts[2] ? decodeURIComponent(parts.slice(2).join(":")) : undefined;
  if (!(kind in KIND_TITLE) || !value) return null;
  return { kind, value, label };
}

/** สร้างค่า ?detail=... สำหรับวางบนลิงก์ */
export function detailParam(kind: DetailKind, value: string, label?: string): string {
  const base = `${kind}:${encodeURIComponent(value)}`;
  return label ? `${base}:${encodeURIComponent(label)}` : base;
}

/** ลิงก์กลับไปหน้าที่ไม่มีพารามิเตอร์ detail (ใช้เป็นปุ่มปิด) */
/** สร้างลิงก์ของหน้านี้พร้อมเติมพารามิเตอร์ detail (คงช่วงเวลา/ร้านเดิมไว้) */
export function hrefWithDetail(
  basePath: string,
  params: Record<string, string | string[] | undefined>,
  detail: string,
): string {
  const qs = new URLSearchParams();
  for (const [key, raw] of Object.entries(params)) {
    if (key === "detail") continue;
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value) qs.set(key, value);
  }
  qs.set("detail", detail);
  return `${basePath}?${qs.toString()}`;
}

export function hrefWithout(
  basePath: string,
  params: Record<string, string | string[] | undefined>,
  drop: string,
): string {
  const qs = new URLSearchParams();
  for (const [key, raw] of Object.entries(params)) {
    if (key === drop) continue;
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value) qs.set(key, value);
  }
  return qs.toString() ? `${basePath}?${qs.toString()}` : basePath;
}

function money(value: number): string {
  return `฿${value.toLocaleString("th-TH", { maximumFractionDigits: 0 })}`;
}

/**
 * ดึงออเดอร์เบื้องหลังการ์ด
 * ตัวกรองทุกแบบรวมอยู่ในฟังก์ชันเดียว เพื่อให้หน้าตาและความหมายของตัวเลขตรงกันทุกหน้า
 */
export async function buildDetail(
  parsed: { kind: DetailKind; value: string; label?: string },
  range: { from?: string; to?: string; shopId?: string; platform?: string },
  limit = 40,
): Promise<DetailView> {
  const platform = range.platform ?? "TikTok";
  let { startIso, endIso, fromDay, toDay } = resolveRange(range.from, range.to);
  const statementDay =
    parsed.kind === "statement" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.value)
      ? parsed.value
      : null;
  if (statementDay) {
    // statement รายวันอาจมีออเดอร์ที่สร้างไว้ก่อน/หลังวันนั้น — คัดเฉพาะ statement_id ของวันนี้
    startIso = "2000-01-01T00:00:00.000Z";
    endIso = "2100-01-01T00:00:00.000Z";
    fromDay = statementDay;
    toDay = statementDay;
  }
  const params: unknown[] = [platform, startIso, endIso];
  const where: string[] = [];

  const push = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  let statementDayIds: string[] | null = null;
  if (statementDay) {
    const stRows = range.shopId
      ? await query<{ statement_id: string }>(
          `SELECT s.statement_id FROM platform_statements s
            WHERE s.platform = $1 AND s.shop_id = $2
              AND (s.statement_time AT TIME ZONE 'Asia/Bangkok')::date = $3::date`,
          [platform, range.shopId, statementDay],
        )
      : await query<{ statement_id: string }>(
          `SELECT s.statement_id FROM platform_statements s
            WHERE s.platform = $1
              AND (s.statement_time AT TIME ZONE 'Asia/Bangkok')::date = $2::date`,
          [platform, statementDay],
        );
    statementDayIds = stRows.map((row) => row.statement_id);
  }

  switch (parsed.kind) {
    case "customer":
      where.push(`o.buyer_user_id = ${push(parsed.value)}`);
      break;
    case "reason":
      where.push(`o.cancel_reason = ${push(parsed.value)}`);
      break;
    case "initiator":
      where.push(`o.cancel_user = ${push(parsed.value)}`);
      break;
    case "province":
      where.push(`o.province = ${push(parsed.value)}`);
      break;
    case "district":
      where.push(`o.district = ${push(parsed.value)}`);
      break;
    case "status":
      where.push(`o.order_status = ${push(parsed.value)}`);
      break;
    case "kpi":
      if (parsed.value === "cancelled") where.push(`o.order_status = 'CANCELLED'`);
      if (parsed.value === "settlement") where.push(`f.settlement_amount IS NOT NULL`);
      if (parsed.value === "revenue") where.push(`f.revenue_amount IS NOT NULL`);
      break;
    case "product": {
      const holder = push(parsed.value);
      // platform_order_items ไม่มีคอลัมน์ sku — จับคู่ด้วยชื่อ SKU หรือชื่อสินค้า
      where.push(
        `EXISTS (SELECT 1 FROM platform_order_items i
                  WHERE i.platform = o.platform AND i.shop_id = o.shop_id AND i.order_id = o.order_id
                    AND (COALESCE(NULLIF(i.sku_name, ''), i.product_name) = ${holder}
                         OR i.product_name = ${holder}))`,
      );
      break;
    }
    case "statement":
      if (statementDay) {
        if (statementDayIds && statementDayIds.length > 0) {
          where.push(`f.statement_id = ANY(${push(statementDayIds)}::text[])`);
        } else {
          where.push("FALSE");
        }
      } else {
        where.push(`f.statement_id = ${push(parsed.value)}`);
      }
      break;
  }

  if (range.shopId) where.push(`o.shop_id = ${push(range.shopId)}`);

  const filterSql = where.length > 0 ? ` AND ${where.join(" AND ")}` : "";

  const totals = await query<{ total: string; amount: string; settlement: string | null }>(
    `SELECT count(*)::text AS total,
            COALESCE(sum(o.total_amount), 0)::text AS amount,
            sum(f.settlement_amount)::text AS settlement
       FROM platform_orders o
       LEFT JOIN platform_order_finance f
         ON f.platform = o.platform AND f.shop_id = o.shop_id AND f.order_id = o.order_id
      WHERE o.platform = $1 AND o.create_time >= $2::timestamptz AND o.create_time < $3::timestamptz${filterSql}`,
    params,
  );

  const rows = await query<{
    order_id: string;
    shop_id: string;
    create_time: string;
    order_status: string;
    total_amount: string;
    settlement_amount: string | null;
    cancel_reason: string | null;
  }>(
    `SELECT o.order_id, o.shop_id, o.create_time::text AS create_time, o.order_status,
            o.total_amount::text AS total_amount, f.settlement_amount::text AS settlement_amount,
            o.cancel_reason
       FROM platform_orders o
       LEFT JOIN platform_order_finance f
         ON f.platform = o.platform AND f.shop_id = o.shop_id AND f.order_id = o.order_id
      WHERE o.platform = $1 AND o.create_time >= $2::timestamptz AND o.create_time < $3::timestamptz${filterSql}
      ORDER BY o.create_time DESC
      LIMIT ${Math.max(1, Math.min(limit, 100))}`,
    params,
  );

  // ดึงรายการสินค้าของทุกออเดอร์ที่แสดงในครั้งเดียว (ไม่ยิงคิวรีต่อแถว)
  let itemsByOrder = new Map<string, Array<{ name: string; quantity: number; price: number }>>();
  if (rows.length > 0) {
    const ids = rows.map((row) => row.order_id);
    const items = await query<{
      order_id: string;
      name: string;
      quantity: string;
      price: string;
    }>(
      `SELECT order_id,
              COALESCE(NULLIF(sku_name, ''), product_name, 'ไม่ระบุ') AS name,
              quantity::text AS quantity,
              sale_price::text AS price
         FROM platform_order_items
        WHERE platform = $1 AND order_id = ANY($2::text[])
        ORDER BY order_id, quantity DESC`,
      [platform, ids],
    );
    itemsByOrder = items.reduce((map, item) => {
      const list = map.get(item.order_id) ?? [];
      list.push({
        name: item.name,
        quantity: Number(item.quantity ?? 0),
        price: Number(item.price ?? 0),
      });
      return map.set(item.order_id, list);
    }, new Map<string, Array<{ name: string; quantity: number; price: number }>>());
  }

  let statementSummary: DetailStatementSummary | undefined;
  if (parsed.kind === "statement") {
    const stParams: unknown[] = [platform];
    let stWhere = "s.platform = $1";
    if (range.shopId) {
      stParams.push(range.shopId);
      stWhere += ` AND s.shop_id = $${stParams.length}::text`;
    }
    if (statementDay) {
      stParams.push(statementDay);
      stWhere += ` AND (s.statement_time AT TIME ZONE 'Asia/Bangkok')::date = $${stParams.length}::date`;
    } else {
      stParams.push(parsed.value);
      stWhere += ` AND s.statement_id = $${stParams.length}::text`;
    }
    const sums = await query<{
      revenue: string;
      fee: string;
      adjustment: string;
      settlement: string;
      statement_count: string;
    }>(
      `SELECT COALESCE(SUM(s.revenue_amount), 0)::text AS revenue,
              COALESCE(SUM(s.fee_amount), 0)::text AS fee,
              COALESCE(SUM(s.adjustment_amount), 0)::text AS adjustment,
              COALESCE(SUM(s.settlement_amount), 0)::text AS settlement,
              COUNT(*)::int::text AS statement_count
         FROM platform_statements s
        WHERE ${stWhere}`,
      stParams,
    );
    const dayIdsRows = await query<{ statement_id: string }>(
      `SELECT s.statement_id FROM platform_statements s WHERE ${stWhere}`,
      stParams,
    );
    const dayIds = dayIdsRows.map((row) => row.statement_id);
    let feeRows: Array<{ key: string; amount: string }> = [];
    let taxRows: Array<{ key: string; amount: string }> = [];
    if (dayIds.length > 0) {
      const breakdownQuery = (bucket: "fee" | "tax") => {
        const fParams: unknown[] = [platform];
        let fWhere = "f.platform = $1";
        if (range.shopId) {
          fParams.push(range.shopId);
          fWhere += ` AND f.shop_id = $${fParams.length}::text`;
        }
        fParams.push(dayIds);
        fWhere += ` AND f.statement_id = ANY($${fParams.length}::text[])`;
        return query<{ key: string; amount: string }>(
          `SELECT e.key AS key, ROUND(COALESCE(SUM(e.value::numeric), 0), 2)::text AS amount
             FROM platform_order_finance f
             CROSS JOIN LATERAL jsonb_each_text(
               COALESCE(f.raw_json -> 'fee_tax_breakdown' -> '${bucket}', '{}'::jsonb)
             ) AS e(key, value)
            WHERE ${fWhere} AND e.value ~ '^-?[0-9]+([.][0-9]+)?$'
            GROUP BY 1
           HAVING SUM(e.value::numeric) <> 0
            ORDER BY SUM(e.value::numeric) ASC`,
          fParams,
        );
      };
      feeRows = await breakdownQuery("fee");
      taxRows = await breakdownQuery("tax");
    }
    const adjRows = await query<{ amount: string; count: string }>(
      `SELECT ROUND(s.adjustment_amount::numeric, 2)::text AS amount, COUNT(*)::int::text AS count
         FROM platform_statements s
        WHERE ${stWhere}
          AND s.adjustment_amount <> 0
        GROUP BY 1
        ORDER BY COUNT(*) DESC, 1 ASC
        LIMIT 20`,
      stParams,
    );
    statementSummary = {
      day: statementDay ?? undefined,
      statementCount: Number(sums[0]?.statement_count ?? 0),
      revenue: Number(sums[0]?.revenue ?? 0),
      fee: Number(sums[0]?.fee ?? 0),
      adjustment: Number(sums[0]?.adjustment ?? 0),
      settlement: Number(sums[0]?.settlement ?? 0),
      feeItems: [
        ...feeRows.map((row) => ({
          label: FEE_LABELS[row.key] ?? row.key,
          amount: Number(row.amount),
        })),
        ...taxRows.map((row) => ({
          label: `ภาษี: ${TAX_LABELS[row.key] ?? row.key}`,
          amount: Number(row.amount),
        })),
      ],
      adjustments: adjRows.map((row) => ({
        amount: Number(row.amount),
        count: Number(row.count),
      })),
    };
  }

  const title =
    parsed.kind === "statement" && statementDay
      ? `สรุปยอดโอนวันที่ ${thaiDate(statementDay)}`
      : KIND_TITLE[parsed.kind](parsed.value, parsed.label);

  return {
    title,
    description: statementSummary
      ? `รวม ${statementSummary.statementCount} statement ในวันเดียวกัน (เวลาไทย)`
      : `${KIND_DESCRIPTION[parsed.kind]} · ${thaiDate(fromDay)} ถึง ${thaiDate(toDay)}`,
    total: Number(totals[0]?.total ?? 0),
    amount: Number(totals[0]?.amount ?? 0),
    settlement: totals[0]?.settlement === null ? null : Number(totals[0]?.settlement ?? 0),
    statement: statementSummary,
    rows: rows.map((row) => ({
      orderId: row.order_id,
      createTime: row.create_time,
      status: row.order_status,
      totalAmount: Number(row.total_amount ?? 0),
      settlement: row.settlement_amount === null ? null : Number(row.settlement_amount),
      cancelReason: row.cancel_reason,
      items: itemsByOrder.get(row.order_id) ?? [],
    })),
  };
}

export { money as detailMoney };
