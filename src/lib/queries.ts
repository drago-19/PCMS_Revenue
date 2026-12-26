import {
  getActiveCompanyId,
  query,
  queryOne,
  withTransaction,
  type Queryable,
} from "./db";
import { decompressFileBlob } from "./file-blob";
import { formatInvoiceNoWithPrefix, type SellerInfo } from "./seller";
import {
  BILLABLE_COMPENSATION_SQL,
  BILLABLE_ORDER_OR_COMPENSATION_SQL,
  EXCLUDE_PENDING_SHOPEE_BILL_SQL,
  INVOICE_ELIGIBLE_SQL,
  PENDING_TIKTOK_BILL_SQL,
  isCompensationTransactionType,
} from "./invoice-eligibility";
import { renumberUnprintedInvoices } from "./invoice-registry";
import { getDocumentSettings } from "./settings";
import {
  readInputSheets,
  type IngestWarning,
  type MappingEntry,
  type NormalizedTransaction,
  type Primitive,
  type ReportSummary,
  type TransactionChecks,
  type UnknownColumn,
} from "./ingest/parse";
import type { Reconciliation } from "./ingest/import-service";
import { invoiceYymm, type ImportMonth } from "./import-month";

export interface ImportSpreadsheetSheet {
  name: string;
  headerRowIndex: number;
  headers: string[];
  rows: (string | number | null)[][];
  totalRows: number;
}

export interface ImportSpreadsheetData {
  importId: number;
  filename: string;
  fileType: string;
  sourceMode: "original_file" | "database_reconstructed";
  hasOriginalFile: boolean;
  sheets: ImportSpreadsheetSheet[];
}

const IMPORT_META_COLS = `
  id, filename, file_hash, file_size, imported_at, source, file_type,
  sheet_name, header_row, period_start, period_end, timezone, currency,
  header_signature, status, row_count, transaction_count, order_count,
  warnings_json, mapping_json, unknown_columns_json, report_json, reconciliation_json,
  COALESCE(is_accounting, 0) AS is_accounting
`;

export interface ImportRow {
  id: number;
  filename: string;
  fileSize: number;
  importedAt: string;
  source: string;
  fileType: string;
  isAccounting?: boolean;
  sheetName: string | null;
  headerRow: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  timezone: string | null;
  currency: string | null;
  headerSignature: string | null;
  status: string;
  rowCount: number;
  transactionCount: number;
  orderCount: number;
  warnings: IngestWarning[];
  mapping: MappingEntry[];
  unknownColumns: UnknownColumn[];
  report: ReportSummary;
  reconciliation: Reconciliation;
}

export interface OmsLineItem {
  skuCode: string;
  productName: string;
  unitPrice: number;
  quantity: number;
}

export interface TransactionRow {
  id: number;
  importId: number;
  externalId: string;
  transactionType: string;
  isOrder: boolean;
  createdDate: string;
  paidDate: string;
  currency: string;
  income: number;
  feeTotal: number;
  adjustment: number;
  payout: number;
  productDetail: string | null;
  weightEstimated: number | null;
  weightCharged: number | null;
  checks: TransactionChecks;
  warnings: IngestWarning[];
  normalized: NormalizedTransaction;
  createdAt: string;
  invoiceNo: string | null;
  importFilename?: string;
  importImportedAt?: string;
  channel: string;
  relatedOrderId?: string | null;
  orderCode: string | null;
  omsOrderUid?: string | null;
  shopName?: string | null;
  buyerName?: string | null;
  buyerTaxId?: string | null;
  buyerAddress?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  postalCode?: string | null;
  province?: string | null;
  trackingNo?: string | null;
  courier?: string | null;
  discountCode?: string | null;
  discountTotal?: number;
  shippingFeeCustomer?: number;
  shippingFeeSeller?: number;
  marketplaceOrderRaw?: string | null;
  omsNote?: string | null;
  isNoProductPriceOrder?: boolean;
  isCompensationBill?: boolean;
  omsItems?: OmsLineItem[];
  omsItemsSalesAmount?: number | null;
  omsItemsListTotal?: number | null;
  lineComparisonStatus?: "matched" | "amount_diff" | "orders_only" | "shipnity_only";
  lineSalesDiff?: number;
  sellerSettings?: SellerInfo;
}

export type OrderLinkStatus = "linked" | "unlinked" | "oms_only" | "missing_items";

export type BillLinkStatusKey =
  | "all"
  | "linked"
  | "unlinked"
  | "oms_only"
  | "missing_items"
  | "compensation"
  | "no_price"
  | "all_fb"
  | "shopee_negative"
  | "shopee_zero"
  | "line_mismatch"
  | "line_pending_acc";

export function getOrderLinkStatus(row: TransactionRow): OrderLinkStatus {
  if (isCompensationTransactionType(row.transactionType) && row.payout > 0) {
    return "linked";
  }
  const hasOmsCode = Boolean(row.orderCode && row.orderCode.trim() !== "");
  if (!hasOmsCode) {
    return "unlinked";
  }
  const ch = row.channel || "TikTok";
  const hasRealProductDetail = Boolean(
    row.productDetail &&
      row.productDetail.trim() !== "" &&
      row.productDetail.trim() !== "/" &&
      (ch === "Lazada" || row.productDetail.includes("·")),
  );
  const hasItems = Boolean(
    hasRealProductDetail || (row.omsItems && row.omsItems.length > 0),
  );
  if (row.transactionType === "คำสั่งซื้อ (OMS)") {
    if (
      (ch === "Shopee" ||
        ch === "Facebook" ||
        ch === "Lazada" ||
        ch === "LINE" ||
        ch === "Other") &&
      hasItems
    ) {
      return "linked";
    }
    return ch === "TikTok" || ch === "LINE" ? "oms_only" : "missing_items";
  }
  return hasItems ? "linked" : "missing_items";
}

export interface BillLinkCounts {
  all: number;
  linked: number;
  unlinked: number;
  omsOnly: number;
  missingItems: number;
  compensation: number;
  noPrice: number;
  allWithNoPrice: number;
  shopeeNormal: number;
  shopeeNegative: number;
  shopeeZero: number;
  lineMatched?: number;
  lineMismatch?: number;
  linePendingAcc?: number;
  missingOmsCreatedDates: string[];
}

export interface DailyBatchRow {
  date: string;
  orderCount: number;
  transactionCount: number;
  orderPayout: number;
  orderIncome: number;
  orderFees: number;
  otherCount: number;
  otherPayout: number;
  totalPayout: number;
  adjustment: number;
}

export interface DailyBatch {
  date: string;
  summary: DailyBatchRow;
  orders: TransactionRow[];
  others: TransactionRow[];
}

export type BillCategoryKey = "normal" | "refund_fee" | "zero";

export interface BillCategoryCounts {
  normal: number;
  refundFee: number;
  zero: number;
  refundFeePayout: number;
}

export interface NonOrderTransactionBreakdownItem {
  transactionType: string;
  count: number;
  payout: number;
}

/** สรุปยอดโอนจริงจากรายการทั้งหมด (คำสั่งซื้อ + รายการนอกคำสั่งซื้อ) สำหรับหมวดบิลขายปกติ */
export interface SettlementSummary {
  netPayout: number;
  orderPayout: number;
  otherPayout: number;
  otherCount: number;
  normalOrderPayout: number;
  normalOrderCount: number;
  compensationPayout: number;
  compensationCount: number;
  refundPayout: number;
  refundCount: number;
  zeroPayout: number;
  zeroCount: number;
  noPricePayout: number;
  noPriceCount: number;
}

export interface BillListResult {
  rows: TransactionRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  category: BillCategoryKey;
  shipping: BillShippingFilterKey;
  categoryCounts: BillCategoryCounts;
  summary: {
    income: number;
    fees: number;
    payout: number;
    count: number;
    shippingPositive: number;
    shippingNegative: number;
    shippingNet: number;
  };
  periodNetSummary: {
    orderCount: number;
    orderIncome: number;
    orderFees: number;
    orderPayout: number;
    otherCount: number;
    otherPayout: number;
    totalPayout: number;
    compensationCount?: number;
    compensationPayout?: number;
    otherDeductionCount?: number;
    otherDeductionPayout?: number;
    nonOrderBreakdown?: NonOrderTransactionBreakdownItem[];
  };
  /** มีค่าเมื่อไม่มีตัวกรองที่ตัดรายการนอกบิลออก (status/q/createdDate/linkStatus/shipping เป็นค่าเริ่มต้น) */
  settlementSummary?: SettlementSummary;
  dateScope: {
    minPaidDate: string | null;
    maxPaidDate: string | null;
    distinctDates: number;
  };
  channelCounts: Record<string, number>;
  linkCounts: BillLinkCounts;
  shopCounts: Record<string, number>;
  activeShop: string;
}

export interface ShopSummaryStat {
  shopName: string;
  orderCount: number;
  totalPayout: number;
  totalIncome: number;
  totalFees: number;
}

export interface ChannelSummaryStat {
  channel: string;
  orderCount: number;
  totalIncome: number;
  totalFees: number;
  totalPayout: number;
  normalCount: number;
  normalIncome: number;
  normalFees: number;
  normalPayout: number;
  refundCount: number;
  refundIncome: number;
  refundFees: number;
  refundPayout: number;
  zeroCount: number;
  compensationCount: number;
  compensationPayout: number;
}

export interface OverallStats {
  importCount: number;
  orderCount: number;
  totalPayout: number;
  totalIncome: number;
  totalFees: number;
  latestPaidDate: string | null;
  shopSummaries?: ShopSummaryStat[];
  channelSummaries?: ChannelSummaryStat[];
  nonOrderBreakdown?: NonOrderTransactionBreakdownItem[];
  activeShop?: string;
}

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

const REPORT_FALLBACK: ReportSummary = {
  found: false,
  sheetName: null,
  periodStart: null,
  periodEnd: null,
  timezone: null,
  currency: null,
  totals: {},
  raw: [],
};

function mapImport(row: Record<string, unknown>): ImportRow {
  return {
    id: Number(row.id),
    filename: String(row.filename ?? ""),
    fileSize: Number(row.file_size ?? 0),
    importedAt: String(row.imported_at ?? ""),
    source: String(row.source ?? "upload"),
    fileType: row.file_type ? String(row.file_type) : "settlement",
    isAccounting: Number(row.is_accounting ?? 0) === 1,
    sheetName: row.sheet_name ? String(row.sheet_name) : null,
    headerRow:
      row.header_row === null || row.header_row === undefined
        ? null
        : Number(row.header_row),
    periodStart: row.period_start ? String(row.period_start) : null,
    periodEnd: row.period_end ? String(row.period_end) : null,
    timezone: row.timezone ? String(row.timezone) : null,
    currency: row.currency ? String(row.currency) : null,
    headerSignature: row.header_signature ? String(row.header_signature) : null,
    status: String(row.status ?? "ok"),
    rowCount: Number(row.row_count ?? 0),
    transactionCount: Number(row.transaction_count ?? 0),
    orderCount: Number(row.order_count ?? 0),
    warnings: parseJson<IngestWarning[]>(row.warnings_json, []),
    // mapping_json ของไฟล์เก่าบางไฟล์มีค่า null ปนอยู่ (import 654 "facebook 1069.xlsx" มี 1 รายการ)
    // ถ้าปล่อยไว้ หน้า /import/[id] จะ throw "Cannot read properties of null (reading 'fieldKey')"
    // และกดลบไฟล์นั้นไม่สำเร็จ — กรองเฉพาะรายการที่มีจริงตั้งแต่ตอนอ่าน
    mapping: parseJson<(MappingEntry | null)[]>(row.mapping_json, []).filter(
      (entry): entry is MappingEntry => Boolean(entry),
    ),
    unknownColumns: parseJson<UnknownColumn[]>(row.unknown_columns_json, []),
    report: parseJson<ReportSummary>(row.report_json, REPORT_FALLBACK),
    reconciliation: parseJson<Reconciliation>(row.reconciliation_json, {
      matched: null,
      orderCheckFailures: 0,
      metrics: [],
      reportAvailable: false,
    }),
  };
}

export function mapTransaction(
  row: Record<string, unknown>,
  optionsOrIndex?: { keepRaw?: boolean } | number,
): TransactionRow {
  const keepRaw =
    typeof optionsOrIndex === "object" && optionsOrIndex !== null
      ? Boolean(optionsOrIndex.keepRaw)
      : false;
  const parsedNorm = parseJson<NormalizedTransaction>(row.normalized_json, {
    externalId: String(row.external_id ?? ""),
    transactionType: String(row.transaction_type ?? ""),
    isOrder: Number(row.is_order ?? 0) === 1,
    createdAt: String(row.created_date ?? ""),
    paidAt: String(row.paid_date ?? ""),
    currency: String(row.currency ?? "THB"),
    fields: {},
    mappedFields: [],
    feeGroups: {},
    unknownValues: [],
    checks: { incomeDiff: 0, feeDiff: 0, payoutDiff: 0 },
    warnings: [],
    raw: {},
    sourceRows: 1,
    firstRow: 0,
    rowIndexes: [],
  });
  const rawContactChannel =
    parsedNorm.raw?.["ช่องทางติดต่อ"] ?? parsedNorm.raw?.["ช่องทาง"];
  const normalized: NormalizedTransaction = keepRaw
    ? parsedNorm
    : {
        ...parsedNorm,
        mappedFields: [],
        rowIndexes: [],
        raw: rawContactChannel
          ? { ช่องทางติดต่อ: rawContactChannel }
          : {},
      };
  const txType = String(row.transaction_type ?? "");
  const txIncome = Number(row.income ?? 0);
  const txPayout = Number(row.payout ?? 0);
  const resolvedTxChannel =
    // channel จาก DB เป็นหลักเสมอ — non-OMS rows อาจเป็น 'Shopee' จากไฟล์รายได้ Shopee (Strict Platform Isolation)
    row.channel
      ? String(row.channel)
      : "TikTok";
  const isNoProductPriceOrder =
    Number(row.is_order ?? 0) === 1 &&
    resolvedTxChannel === "Facebook" &&
    Number(normalized.fields.productAfterDiscount ?? 0) <= 0 &&
    Number(normalized.fields.productBeforeDiscount ?? 0) <= 0;
  const isCompensationBill =
    Number(row.is_order ?? 0) === 0 &&
    isCompensationTransactionType(txType) &&
    txPayout > 0;
  const isZeroRevenueSettlement =
    !isCompensationBill &&
    Number(row.is_order ?? 0) === 1 &&
    ((txType !== "คำสั่งซื้อ (OMS)" && txIncome <= 0 && txPayout <= 0) ||
      isNoProductPriceOrder);
  return {
    id: Number(row.id),
    importId: Number(row.import_id),
    externalId: String(row.external_id ?? ""),
    transactionType: txType,
    isOrder: Number(row.is_order ?? 0) === 1,
    createdDate: String(row.created_date ?? ""),
    paidDate: String(row.paid_date ?? ""),
    currency: String(row.currency ?? "THB"),
    income: txIncome,
    feeTotal: Number(row.fee_total ?? 0),
    adjustment: Number(row.adjustment ?? 0),
    payout: txPayout,
    productDetail: row.product_detail ? String(row.product_detail) : null,
    weightEstimated:
      row.weight_estimated === null || row.weight_estimated === undefined
        ? null
        : Number(row.weight_estimated),
    weightCharged:
      row.weight_charged === null || row.weight_charged === undefined
        ? null
        : Number(row.weight_charged),
    checks: parseJson<TransactionChecks>(row.checks_json, {
      incomeDiff: 0,
      feeDiff: 0,
      payoutDiff: 0,
    }),
    warnings: parseJson<IngestWarning[]>(row.warnings_json, []),
    normalized,
    createdAt: String(row.created_at ?? ""),
    invoiceNo:
      !isZeroRevenueSettlement && row.invoice_no ? String(row.invoice_no) : null,
    importFilename: row.import_filename ? String(row.import_filename) : undefined,
    importImportedAt: row.import_imported_at ? String(row.import_imported_at) : undefined,
    channel: resolvedTxChannel,
    relatedOrderId: row.related_order_id
      ? String(row.related_order_id)
      : normalized.fields.relatedOrderId
        ? String(normalized.fields.relatedOrderId)
        : null,
    isCompensationBill,
    isNoProductPriceOrder,
    orderCode: row.order_code ? String(row.order_code) : null,
    shopName: row.shop_name ? String(row.shop_name) : null,
    omsOrderUid: row.oms_order_uid ? String(row.oms_order_uid) : null,
    buyerName: row.buyer_name ? String(row.buyer_name) : null,
    buyerTaxId: row.buyer_tax_id ? String(row.buyer_tax_id) : null,
    buyerAddress: row.buyer_address ? String(row.buyer_address) : null,
  };
}

async function enrichTransactionsWithOms(
  txRows: TransactionRow[],
  db?: Queryable,
): Promise<TransactionRow[]> {
  if (txRows.length === 0) return [];
  const orderUids = [
    ...new Set(
      txRows
        .map((r) => r.omsOrderUid)
        .filter((uid): uid is string => Boolean(uid)),
    ),
  ];
  const fallbackCodes = [
    ...new Set(
      txRows
        .filter((r) => !r.omsOrderUid && r.orderCode)
        .map((r) => r.orderCode)
        .filter((code): code is string => Boolean(code)),
    ),
  ];
  if (orderUids.length === 0 && fallbackCodes.length === 0) {
    const sellerSettings = await getDocumentSettings(db);
    return txRows.map((tx) => ({
      ...tx,
      invoiceNo: formatInvoiceNoWithPrefix(
        tx.invoiceNo,
        sellerSettings.invoicePrefix,
        tx.paidDate || tx.createdDate,
        tx.channel,
        sellerSettings.channelInvoicePrefixes,
      ),
      sellerSettings,
    }));
  }

  const [sellerSettings, orderMetaRows, itemRows] = await Promise.all([
    getDocumentSettings(db),
    query<Record<string, unknown>>(
      `SELECT * FROM oms_orders
       WHERE ($1::text[] IS NOT NULL AND order_uid = ANY($1::text[]))
          OR ($2::text[] IS NOT NULL AND order_code = ANY($2::text[]))`,
      [
        orderUids.length > 0 ? orderUids : null,
        fallbackCodes.length > 0 ? fallbackCodes : null,
      ],
      db,
    ),
    query<Record<string, unknown>>(
      `SELECT * FROM oms_order_items
       WHERE ($1::text[] IS NOT NULL AND order_uid = ANY($1::text[]))
          OR ($2::text[] IS NOT NULL AND order_code = ANY($2::text[]))
       ORDER BY order_uid ASC, line_no ASC`,
      [
        orderUids.length > 0 ? orderUids : null,
        fallbackCodes.length > 0 ? fallbackCodes : null,
      ],
      db,
    ),
  ]);

  const orderByUid = new Map<string, Record<string, unknown>>();
  const orderByCode = new Map<string, Record<string, unknown>>();
  for (const o of orderMetaRows) {
    if (o.order_uid) orderByUid.set(String(o.order_uid), o);
    if (o.order_code) {
      const code = String(o.order_code);
      const ch = String(o.channel || "TikTok");
      const ym = String(o.paid_date || o.created_date || "").slice(0, 7);
      if (ym) {
        orderByCode.set(`${ch}|${ym}|${code}`, o);
        orderByCode.set(`*|${ym}|${code}`, o);
      } else {
        orderByCode.set(`${ch}||${code}`, o);
        orderByCode.set(`*||${code}`, o);
      }
    }
  }

  type ItemBucket = {
    items: OmsLineItem[];
    address: string | null;
    postalCode: string | null;
    phone: string | null;
    name: string | null;
    trackingNo: string | null;
    courier: string | null;
    note: string | null;
    orderSalesAmount: number | null;
    listTotal: number;
  };
  const itemByUid = new Map<string, ItemBucket>();
  const itemByCode = new Map<string, ItemBucket>();

  for (const it of itemRows) {
    const uid = it.order_uid ? String(it.order_uid) : "";
    const code = String(it.order_code);
    const ch = String(it.channel || "TikTok");
    const ym = String(it.paid_date || it.created_date || "").slice(0, 7);
    const codeKey = ym ? `${ch}|${ym}|${code}` : `${ch}||${code}`;
    const wildcardCodeKey = ym ? `*|${ym}|${code}` : `*||${code}`;
    const key = uid || codeKey;
    const targetMap = uid ? itemByUid : itemByCode;
    let entry = targetMap.get(key);
    if (!entry) {
      entry = {
        items: [],
        address: null,
        postalCode: null,
        phone: null,
        name: null,
        trackingNo: null,
        courier: null,
        note: null,
        orderSalesAmount: null,
        listTotal: 0,
      };
      targetMap.set(key, entry);
      if (uid) {
        if (!itemByCode.has(codeKey)) itemByCode.set(codeKey, entry);
        if (!itemByCode.has(wildcardCodeKey)) itemByCode.set(wildcardCodeKey, entry);
      } else if (!itemByCode.has(wildcardCodeKey)) {
        itemByCode.set(wildcardCodeKey, entry);
      }
    }
    const unitPrice = Number(it.unit_price ?? 0);
    const quantity = Number(it.quantity ?? 1);
    entry.items.push({
      skuCode: String(it.sku_code ?? ""),
      productName: String(it.product_name ?? ""),
      unitPrice,
      quantity,
    });
    entry.listTotal = round2(entry.listTotal + unitPrice * quantity);
    if (it.order_sales_amount !== null && it.order_sales_amount !== undefined) {
      const salesNum = round2(Number(it.order_sales_amount));
      if (salesNum > 0 || entry.orderSalesAmount === null) {
        entry.orderSalesAmount =
          entry.orderSalesAmount !== null
            ? Math.max(entry.orderSalesAmount, salesNum)
            : salesNum;
      }
    }
    if (!entry.address && it.customer_address) entry.address = String(it.customer_address);
    if (!entry.postalCode && it.postal_code) entry.postalCode = String(it.postal_code);
    if (!entry.phone && it.customer_phone) entry.phone = String(it.customer_phone);
    if (!entry.name && it.customer_name) entry.name = String(it.customer_name);
    if (!entry.trackingNo && it.tracking_no) entry.trackingNo = String(it.tracking_no);
    if (!entry.courier && it.courier) entry.courier = String(it.courier);
    if (!entry.note && it.note && String(it.note).trim() !== "-") entry.note = String(it.note).trim();
  }

  return txRows.map((tx) => {
    if (!tx.omsOrderUid && !tx.orderCode) {
      const formattedInvoiceNo = formatInvoiceNoWithPrefix(
        tx.invoiceNo,
        sellerSettings.invoicePrefix,
        tx.paidDate || tx.createdDate,
        tx.channel,
        sellerSettings.channelInvoicePrefixes,
      );
      return { ...tx, invoiceNo: formattedInvoiceNo, sellerSettings };
    }
    const txCh = String(tx.channel || "TikTok");
    const txYm = String(tx.paidDate || tx.createdDate || "").slice(0, 7);
    const o =
      (tx.omsOrderUid ? orderByUid.get(tx.omsOrderUid) : undefined) ??
      (tx.orderCode
        ? orderByCode.get(`${txCh}|${txYm}|${tx.orderCode}`) ??
          orderByCode.get(`*|${txYm}|${tx.orderCode}`) ??
          orderByCode.get(`${txCh}||${tx.orderCode}`) ??
          orderByCode.get(`*||${tx.orderCode}`)
        : undefined);
    const it =
      (tx.omsOrderUid ? itemByUid.get(tx.omsOrderUid) : undefined) ??
      (tx.orderCode
        ? itemByCode.get(`${txCh}|${txYm}|${tx.orderCode}`) ??
          itemByCode.get(`*|${txYm}|${tx.orderCode}`) ??
          itemByCode.get(`${txCh}||${tx.orderCode}`) ??
          itemByCode.get(`*||${tx.orderCode}`)
        : undefined);
    const resolvedChannel =
      // non-OMS rows (ไฟล์รายได้ TikTok/Shopee) ใช้ channel จากแถว DB ตรงๆ
      tx.transactionType !== "คำสั่งซื้อ (OMS)"
        ? tx.channel
          ? tx.channel
          : "TikTok"
        : o?.channel
          ? String(o.channel)
          : tx.channel;
    const isPendingAccountingForTax =
      (resolvedChannel === "LINE" || resolvedChannel === "Facebook") &&
      (o?.accounting_import_id === null || o?.accounting_import_id === undefined);
    const formattedInvoiceNo = isPendingAccountingForTax
      ? null
      : formatInvoiceNoWithPrefix(
          tx.invoiceNo,
          sellerSettings.invoicePrefix,
          tx.paidDate || tx.createdDate,
          resolvedChannel,
          sellerSettings.channelInvoicePrefixes,
        );
    const shipCust =
      o?.shipping_fee_customer !== undefined
        ? Number(o.shipping_fee_customer)
        : Number(tx.normalized.fields.shippingCustomerFee ?? 0);
    const shipSellerAbs =
      o?.shipping_fee_seller !== undefined
        ? Math.abs(Number(o.shipping_fee_seller))
        : Math.abs(Number(tx.feeTotal ?? 0));
    // TikTok ที่ยังไม่มีไฟล์รายได้: เงินยังไม่เกิด — ห้ามคำนวณยอดให้เอง (ผู้ใช้ยืนยัน 27 พ.ย. 2026)
    const isPendingTikTokSettlement =
      tx.transactionType === "คำสั่งซื้อ (OMS)" && resolvedChannel === "TikTok";
    const effectiveFeeTotal =
      tx.transactionType === "คำสั่งซื้อ (OMS)" &&
      resolvedChannel !== "Lazada" &&
      !isPendingTikTokSettlement
        ? shipSellerAbs > 0
          ? -shipSellerAbs
          : Number(tx.feeTotal ?? 0)
        : Number(tx.feeTotal ?? 0);
    // Platform Isolation & Exact Values Display (AGENTS.md Rule 3 & 4):
    // - TikTok Settlement: uses tx.payout directly from TikTok Settlement
    // - TikTok OMS placeholder (ยังไม่มี Settlement): 0 — ไม่คำนวณยอดแทนไฟล์
    // - Shopee & Facebook: uses cash received: sales_amount - shipping_fee_seller (income + effectiveFeeTotal).
    //   Shipnity stock profit and COGS are computed for internal reference.
    const isShipnityChannel =
      tx.transactionType === "คำสั่งซื้อ (OMS)" && resolvedChannel !== "Lazada" && resolvedChannel !== "TikTok" && resolvedChannel !== "Lazada";
    const effectivePayout =
      tx.transactionType === "คำสั่งซื้อ (OMS)" &&
      resolvedChannel !== "Lazada" &&
      !isPendingTikTokSettlement
        ? resolvedChannel === "Lazada" ? Number(tx.payout ?? 0) : Math.round((Number(tx.income ?? 0) + effectiveFeeTotal) * 100) / 100
        : Number(tx.payout ?? 0);
    const shipnityStockProfit =
      isShipnityChannel && o?.profit_amount !== undefined && o?.profit_amount !== null
        ? Number(o.profit_amount)
        : effectivePayout;
    const cogsAmount =
      isShipnityChannel
        ? Math.max(
            0,
            Math.round(
              (Number(tx.income ?? 0) + effectiveFeeTotal - shipnityStockProfit) * 100,
            ) / 100,
          )
        : 0;
    const enrichedNormalized =
      tx.transactionType === "คำสั่งซื้อ (OMS)" &&
      resolvedChannel !== "Lazada" &&
      !isPendingTikTokSettlement
        ? {
            ...tx.normalized,
            fields: {
              ...tx.normalized.fields,
              incomeTotal: Number(tx.income ?? 0),
              customerPayment:
                resolvedChannel === "LINE" || resolvedChannel === "Facebook"
                  ? Number(tx.income ?? 0)
                  : Number(tx.normalized.fields.customerPayment ?? 0) > 0
                    ? Number(tx.normalized.fields.customerPayment)
                    : Number(tx.income ?? 0),
              shippingCustomerFee: shipCust,
              feeTotal: effectiveFeeTotal,
              shippingTotal: effectiveFeeTotal,
              shippingSellerTotal: effectiveFeeTotal,
              shippingActual: effectiveFeeTotal,
              shippingActualFee: effectiveFeeTotal,
              payout: effectivePayout,
              cogs: cogsAmount,
              shipnityProfit: shipnityStockProfit,
            },
            feeGroups:
              shipSellerAbs > 0 || shipCust > 0
                ? {
                    ...tx.normalized.feeGroups,
                    shipping: {
                      total: effectiveFeeTotal,
                      children: {
                        ...(shipSellerAbs > 0
                          ? { shippingActual: effectiveFeeTotal }
                          : {}),
                        ...(shipCust > 0
                          ? { shippingCustomerFee: shipCust }
                          : {}),
                      },
                    },
                  }
                : {},
          }
        : tx.normalized;
    return {
      ...tx,
      feeTotal: effectiveFeeTotal,
      payout: effectivePayout,
      normalized: enrichedNormalized,
      invoiceNo: formattedInvoiceNo,
      sellerSettings,
      channel: resolvedChannel,
      shopName: tx.shopName ?? (o?.shop_name ? String(o.shop_name) : null),
      customerName: (o?.customer_name ? String(o.customer_name) : null) ?? it?.name ?? null,
      customerPhone: (o?.customer_phone ? String(o.customer_phone) : null) ?? it?.phone ?? null,
      customerAddress: it?.address ?? null,
      postalCode: it?.postalCode ?? null,
      province: o?.province && o.province !== "Unknown" ? String(o.province) : null,
      trackingNo: (o?.tracking_no ? String(o.tracking_no) : null) ?? it?.trackingNo ?? null,
      courier: (o?.courier ? String(o.courier) : null) ?? it?.courier ?? null,
      discountCode:
        o?.discount_code && String(o.discount_code) !== "-"
          ? String(o.discount_code)
          : null,
      discountTotal: o?.discount_total !== undefined ? Number(o.discount_total) : undefined,
      shippingFeeCustomer:
        o?.shipping_fee_customer !== undefined ? Number(o.shipping_fee_customer) : undefined,
      shippingFeeSeller:
        o?.shipping_fee_seller !== undefined ? Number(o.shipping_fee_seller) : undefined,
      marketplaceOrderRaw:
        o?.marketplace_order_raw && String(o.marketplace_order_raw) !== "-"
          ? String(o.marketplace_order_raw)
          : null,
      omsNote:
        (o?.note && String(o.note).trim() !== "-" ? String(o.note).trim() : null) ??
        it?.note ??
        null,
      omsItems:
        it && it.items.length > 0
          ? it.items
          : (resolvedChannel === "LINE" || resolvedChannel === "Facebook") &&
              o?.accounting_import_id !== null &&
              o?.accounting_import_id !== undefined &&
              Number(tx.income ?? 0) > 0
            ? (() => {
                const fallbackQty = Math.max(
                  1,
                  Math.round(Number(o?.total_qty ?? 1) || 1),
                );
                const netItemsAmount = round2(
                  Math.max(0, Number(tx.income ?? 0) - Math.max(0, shipCust)),
                );
                const fallbackUnitPrice = round2(netItemsAmount / fallbackQty);
                const noteStr = o?.note ? String(o.note).trim() : "";
                const fallbackProductName =
                  noteStr && noteStr.includes("เปลี่ยนไซส์")
                    ? noteStr
                    : "สินค้าโล๊ะสต๊อก";
                return [
                  {
                    skuCode: "CLEARANCE",
                    productName: fallbackProductName,
                    unitPrice: fallbackUnitPrice,
                    quantity: fallbackQty,
                  },
                ];
              })()
            : [],
      omsItemsSalesAmount: it ? it.orderSalesAmount : null,
      omsItemsListTotal: it ? it.listTotal : null,
      lineComparisonStatus:
        resolvedChannel === "LINE" || resolvedChannel === "Facebook"
          ? o?.accounting_import_id !== null && o?.accounting_import_id !== undefined
            ? it && it.items.length > 0
              ? it.orderSalesAmount !== null &&
                Math.abs(round2(Number(tx.income ?? 0) - it.orderSalesAmount)) >= 0.01
                ? "amount_diff"
                : "matched"
              : "orders_only"
            : "shipnity_only"
          : undefined,
      lineSalesDiff:
        (resolvedChannel === "LINE" || resolvedChannel === "Facebook") &&
        o?.accounting_import_id !== null &&
        o?.accounting_import_id !== undefined &&
        it &&
        it.items.length > 0 &&
        it.orderSalesAmount !== null
          ? round2(Number(tx.income ?? 0) - it.orderSalesAmount)
          : 0,
    };
  });
}

export async function listImports(
  limit = 100,
  db?: Queryable,
): Promise<ImportRow[]> {
  const rows = await query<Record<string, unknown>>(
    `SELECT ${IMPORT_META_COLS} FROM imports ORDER BY id DESC LIMIT $1`,
    [limit],
    db,
  );
  return rows.map(mapImport);
}

export async function listImportsPaged(
  options: { page?: number; pageSize?: number; date?: string } = {},
  db?: Queryable,
): Promise<{
  rows: ImportRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  totals: {
    /** ผลรวม order_count ของไฟล์ — นับซ้ำได้ (ไฟล์สินค้ากับไฟล์ออเดอร์เป็นออเดอร์ชุดเดียวกัน) */
    orderCount: number;
    /** จำนวนบิลจริง (ออเดอร์ไม่ซ้ำ) ของไฟล์ที่ตรงเงื่อนไข — ใช้แสดงบนหน้าประวัติ */
    billCount: number;
    latestPaidDate: string | null;
  };
}> {
  const pageSize = Math.min(200, Math.max(10, options.pageSize ?? 20));
  const rawPage = Math.max(1, options.page ?? 1);
  const date = (options.date ?? "").trim().slice(0, 32);

  const clauses: string[] = [];
  const params: unknown[] = [];
  const isMonthFilter = /^\d{4}-\d{2}$/.test(date);
  const isYearFilter = /^\d{4}$/.test(date);
  const isDayFilter = /^\d{4}-\d{2}-\d{2}$/.test(date);

  if (date) {

    if (isDayFilter) {
      clauses.push(
        `((period_start IS NOT NULL AND period_end IS NOT NULL AND period_start <= $1 AND period_end >= $1) OR period_start = $1 OR period_end = $1)`,
      );
      params.push(date);
    } else if (isMonthFilter) {
      const mStart = `${date}-01`;
      const mEnd = `${date}-31`;
      clauses.push(
        `((period_start IS NOT NULL AND period_end IS NOT NULL AND period_start <= $1 AND period_end >= $2) OR period_start LIKE $3 OR period_end LIKE $3)`,
      );
      params.push(mEnd, mStart, `${date}-%`);
    } else if (isYearFilter) {
      const yStart = `${date}-01-01`;
      const yEnd = `${date}-12-31`;
      clauses.push(
        `((period_start IS NOT NULL AND period_end IS NOT NULL AND period_start <= $1 AND period_end >= $2) OR period_start LIKE $3 OR period_end LIKE $3)`,
      );
      params.push(yEnd, yStart, `${date}-%`);
    } else {
      const safeDate = escapeLikePattern(date);
      clauses.push(
        `(period_start LIKE $1 ESCAPE '\\' OR period_end LIKE $1 ESCAPE '\\' OR filename ILIKE $1 ESCAPE '\\')`,
      );
      params.push(`%${safeDate}%`);
    }
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const aggRow = await queryOne<Record<string, unknown>>(
    `SELECT
       COUNT(*) AS c,
       COALESCE(SUM(order_count), 0) AS order_count,
       MAX(COALESCE(NULLIF(period_end, ''), NULLIF(period_start, ''))) AS latest_paid_date
     FROM imports ${where}`,
    params,
    db,
  );
  const total = Number(aggRow?.c ?? 0);
  // จำนวนบิลจริงของช่วงที่กรอง: นับออเดอร์ไม่ซ้ำที่วันชำระตรงกับช่วงนั้น
  // (เดิมบวก order_count ของทุกไฟล์ → ไฟล์ออเดอร์กับไฟล์สินค้าเป็นชุดเดียวกัน ทำให้นับซ้ำ)
  const billParams: unknown[] = [...params];
  let billDateClause = "";
  if (date) {
    if (isDayFilter) {
      billDateClause = `AND t.paid_date = $${billParams.length + 1}`;
      billParams.push(date);
    } else if (isMonthFilter || isYearFilter) {
      billDateClause = `AND t.paid_date LIKE $${billParams.length + 1}`;
      billParams.push(`${date}-%`);
    }
  }
  const billRow = await queryOne<Record<string, unknown>>(
    `SELECT COUNT(DISTINCT t.external_id) AS c
       FROM transactions t
      WHERE t.is_order = 1
        AND t.import_id IN (SELECT id FROM imports ${where})
        ${billDateClause}`,
    billParams,
    db,
  );
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(rawPage, pageCount);
  const rows = await query<Record<string, unknown>>(
    `SELECT ${IMPORT_META_COLS} FROM imports ${where} ORDER BY id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
    db,
  );
  return {
    rows: rows.map(mapImport),
    total,
    page,
    pageSize,
    pageCount,
    totals: {
      orderCount: Number(aggRow?.order_count ?? 0),
      billCount: Number(billRow?.c ?? 0),
      latestPaidDate: aggRow?.latest_paid_date
        ? String(aggRow.latest_paid_date)
        : null,
    },
  };
}

export async function getImport(
  id: number,
  db?: Queryable,
): Promise<ImportRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT ${IMPORT_META_COLS} FROM imports WHERE id = $1`,
    [id],
    db,
  );
  return row ? mapImport(row) : null;
}

export async function listDuplicateOrderTransactionsForImport(
  importId: number,
  db?: Queryable,
): Promise<TransactionRow[]> {
  const rows = await query<Record<string, unknown>>(
    `SELECT t.*, r.invoice_no, i.filename AS import_filename, i.imported_at AS import_imported_at
     FROM transactions t
     LEFT JOIN invoice_registry r ON r.order_id = t.external_id AND r.status = 'active'
     LEFT JOIN imports i ON i.id = t.import_id
     WHERE t.import_id = $1
       AND COALESCE((t.normalized_json->>'sourceRows')::int, 1) > 1
     ORDER BY t.paid_date DESC, t.external_id ASC`,
    [importId],
    db,
  );
  return enrichTransactionsWithOms(rows.map(mapTransaction), db);
}

export async function getLatestImport(db?: Queryable): Promise<ImportRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT ${IMPORT_META_COLS} FROM imports ORDER BY id DESC LIMIT 1`,
    [],
    db,
  );
  return row ? mapImport(row) : null;
}

function primitiveToCell(val: Primitive | undefined): string | number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : String(val);
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === "boolean") return val ? "TRUE" : "FALSE";
  const str = String(val);
  return str.length > 0 ? str : null;
}

export async function getImportFileBlob(
  id: number,
  db?: Queryable,
): Promise<{ filename: string; fileType: string; buffer: Buffer | null } | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT filename, file_type, file_blob FROM imports WHERE id = $1`,
    [id],
    db,
  );
  if (!row) return null;
  const buffer = decompressFileBlob(row.file_blob);
  return {
    filename: String(row.filename ?? `import_${id}.xlsx`),
    fileType: row.file_type ? String(row.file_type) : "settlement",
    buffer: buffer && buffer.length > 0 ? buffer : null,
  };
}

export async function getImportSpreadsheetData(
  id: number,
  db?: Queryable,
): Promise<ImportSpreadsheetData | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT ${IMPORT_META_COLS}, file_blob FROM imports WHERE id = $1`,
    [id],
    db,
  );
  if (!row) return null;
  const importRow = mapImport(row);
  const buffer = decompressFileBlob(row.file_blob);

  if (buffer && buffer.length > 0) {
    try {
      const parsedSheets = await readInputSheets(buffer);
      if (parsedSheets.length > 0) {
        const sheets: ImportSpreadsheetSheet[] = parsedSheets.map((s, idx) => {
          const isPrimary =
            s.name === importRow.sheetName ||
            (idx === 0 && !parsedSheets.some((ps) => ps.name === importRow.sheetName));
          const headerRowIdx =
            isPrimary && importRow.headerRow && importRow.headerRow >= 1
              ? Math.min(importRow.headerRow - 1, Math.max(0, s.rows.length - 1))
              : 0;

          let maxCols = 0;
          for (const r of s.rows) {
            if (r.length > maxCols) maxCols = r.length;
          }
          maxCols = Math.max(maxCols, 1);

          const rawHeaderRow = s.rows[headerRowIdx] ?? [];
          const headers = Array.from({ length: maxCols }, (_, colIdx) => {
            const val = rawHeaderRow[colIdx];
            return val !== null && val !== undefined && String(val).trim() !== ""
              ? String(val).trim()
              : "";
          });

          const normalizedRows: (string | number | null)[][] = s.rows.map((r) =>
            Array.from({ length: maxCols }, (_, colIdx) => primitiveToCell(r[colIdx])),
          );

          return {
            name: s.name || `Sheet${idx + 1}`,
            headerRowIndex: headerRowIdx,
            headers,
            rows: normalizedRows,
            totalRows: normalizedRows.length,
          };
        });

        return {
          importId: importRow.id,
          filename: importRow.filename,
          fileType: importRow.fileType,
          sourceMode: "original_file",
          hasOriginalFile: true,
          sheets,
        };
      }
    } catch {
      // Fallback to database reconstruction below
    }
  }

  // Fallback reconstruction from database tables (for files imported before file_blob was stored)
  const sheets: ImportSpreadsheetSheet[] = [];

  if (importRow.fileType === "oms_orders") {
    const orderRows = await query<Record<string, unknown>>(
      `SELECT * FROM oms_orders WHERE import_id = $1 ORDER BY order_code ASC`,
      [id],
      db,
    );
    const colDefs: { key: string; header: string; get: (r: Record<string, unknown>) => string | number | null }[] = [
      { key: "orderCode", header: "เลขที่ออเดอร์", get: (r) => String(r.order_code ?? "") },
      { key: "customerName", header: "ชื่อ", get: (r) => (r.customer_name ? String(r.customer_name) : null) },
      { key: "customerPhone", header: "เบอร์โทร", get: (r) => (r.customer_phone ? String(r.customer_phone) : null) },
      { key: "channel", header: "ช่องทางติดต่อ", get: (r) => (r.channel ? String(r.channel) : null) },
      { key: "contactName", header: "ชื่อตามช่องทางติดต่อ", get: (r) => (r.contact_name ? String(r.contact_name) : null) },
      { key: "courier", header: "ขนส่ง", get: (r) => (r.courier ? String(r.courier) : null) },
      { key: "shippingFeeCustomer", header: "ค่าส่งที่เก็บลูกค้า", get: (r) => Number(r.shipping_fee_customer ?? 0) },
      { key: "province", header: "จังหวัด", get: (r) => (r.province ? String(r.province) : null) },
      { key: "bank", header: "ธนาคาร", get: (r) => (r.bank ? String(r.bank) : null) },
      { key: "trackingNo", header: "เลขพัสดุ", get: (r) => (r.tracking_no ? String(r.tracking_no) : null) },
      { key: "shippingFeeSeller", header: "ค่าส่งที่ร้านจ่าย", get: (r) => Number(r.shipping_fee_seller ?? 0) },
      { key: "note", header: "หมายเหตุ", get: (r) => (r.note ? String(r.note) : null) },
      { key: "createdBy", header: "สร้างโดย", get: (r) => (r.created_by ? String(r.created_by) : null) },
      { key: "createdDate", header: "วันที่สร้าง", get: (r) => (r.created_date ? String(r.created_date) : null) },
      { key: "paidDate", header: "วันที่โอนเงิน", get: (r) => (r.paid_date ? String(r.paid_date) : null) },
      { key: "printedDate", header: "วันที่พิมพ์", get: (r) => (r.printed_date ? String(r.printed_date) : null) },
      { key: "marketplaceOrderId", header: "เลขที่บน Marketplace", get: (r) => (r.marketplace_order_raw ? String(r.marketplace_order_raw) : null) },
      { key: "discountCode", header: "รหัสส่วนลด", get: (r) => (r.discount_code ? String(r.discount_code) : null) },
      { key: "discountTotal", header: "ส่วนลดรวม", get: (r) => Number(r.discount_total ?? 0) },
      { key: "totalQty", header: "จำนวนรวม", get: (r) => Number(r.total_qty ?? 0) },
      { key: "salesAmount", header: "ยอดขาย", get: (r) => Number(r.sales_amount ?? 0) },
      { key: "profitAmount", header: "กำไร", get: (r) => Number(r.profit_amount ?? 0) },
    ];

    const defByKey = new Map(colDefs.map((d) => [d.key, d]));
    const activeCols =
      importRow.mapping.length > 0
        ? importRow.mapping.map((m) => {
            const matched = m.fieldKey ? defByKey.get(m.fieldKey) : undefined;
            return {
              header: m.header || matched?.header || "",
              get: matched ? matched.get : () => null,
            };
          })
        : colDefs.map((d) => ({ header: d.header, get: d.get }));

    const headers = activeCols.map((c) => c.header);
    const dataRows: (string | number | null)[][] = [
      headers,
      ...orderRows.map((r) => activeCols.map((c) => c.get(r))),
    ];

    sheets.push({
      name: importRow.sheetName || "Orders",
      headerRowIndex: 0,
      headers,
      rows: dataRows,
      totalRows: dataRows.length,
    });
  } else if (importRow.fileType === "oms_items") {
    const itemRows = await query<Record<string, unknown>>(
      `SELECT * FROM oms_order_items WHERE import_id = $1 ORDER BY id ASC`,
      [id],
      db,
    );
    const colDefs: { key: string; header: string; get: (r: Record<string, unknown>) => string | number | null }[] = [
      { key: "skuCode", header: "รหัสสินค้า", get: (r) => String(r.sku_code ?? "") },
      { key: "productName", header: "สินค้า", get: (r) => String(r.product_name ?? "") },
      { key: "unitPrice", header: "ราคา", get: (r) => Number(r.unit_price ?? 0) },
      { key: "quantity", header: "จำนวน", get: (r) => Number(r.quantity ?? 1) },
      { key: "orderCode", header: "เลขที่ออเดอร์", get: (r) => String(r.order_code ?? "") },
      { key: "orderSalesAmount", header: "ยอดขายออเดอร์", get: (r) => Number(r.order_sales_amount ?? 0) },
      { key: "shippingFeeCustomer", header: "ค่าส่งที่เก็บลูกค้า", get: (r) => Number(r.shipping_fee_customer ?? 0) },
      { key: "senderName", header: "ผู้ส่ง", get: (r) => (r.sender_name ? String(r.sender_name) : null) },
      { key: "customerName", header: "ชื่อ", get: (r) => (r.customer_name ? String(r.customer_name) : null) },
      { key: "customerAddress", header: "ที่อยู่", get: (r) => (r.customer_address ? String(r.customer_address) : null) },
      { key: "postalCode", header: "รหัสไปรษณีย์", get: (r) => (r.postal_code ? String(r.postal_code) : null) },
      { key: "customerPhone", header: "เบอร์โทร", get: (r) => (r.customer_phone ? String(r.customer_phone) : null) },
      { key: "paidDate", header: "วันที่โอนเงิน", get: (r) => (r.paid_date ? String(r.paid_date) : null) },
      { key: "createdBy", header: "สร้างโดย", get: () => null },
      { key: "courier", header: "ขนส่ง", get: (r) => (r.courier ? String(r.courier) : null) },
      { key: "channel", header: "ช่องทางติดต่อ", get: (r) => (r.channel ? String(r.channel) : null) },
      { key: "bank", header: "ธนาคารที่โอนเงิน", get: (r) => (r.bank ? String(r.bank) : null) },
      { key: "note", header: "หมายเหตุ", get: (r) => (r.note ? String(r.note) : null) },
      { key: "trackingNo", header: "เลขพัสดุ", get: (r) => (r.tracking_no ? String(r.tracking_no) : null) },
      { key: "createdDate", header: "วันที่สร้าง", get: (r) => (r.created_date ? String(r.created_date) : null) },
    ];

    const defByKey = new Map(colDefs.map((d) => [d.key, d]));
    const activeCols =
      importRow.mapping.length > 0
        ? importRow.mapping.map((m) => {
            const matched = m.fieldKey ? defByKey.get(m.fieldKey) : undefined;
            return {
              header: m.header || matched?.header || "",
              get: matched ? matched.get : () => null,
            };
          })
        : colDefs.map((d) => ({ header: d.header, get: d.get }));

    const headers = activeCols.map((c) => c.header);
    const dataRows: (string | number | null)[][] = [
      headers,
      ...itemRows.map((r) => activeCols.map((c) => c.get(r))),
    ];

    sheets.push({
      name: importRow.sheetName || "Items",
      headerRowIndex: 0,
      headers,
      rows: dataRows,
      totalRows: dataRows.length,
    });
  } else {
    const txRows = await query<Record<string, unknown>>(
      `SELECT * FROM transactions
       WHERE import_id = $1 AND transaction_type <> 'คำสั่งซื้อ (OMS)'
       ORDER BY id ASC`,
      [id],
      db,
    );
    const mappedTx = txRows.map((r) => mapTransaction(r, { keepRaw: true }));
    const activeMapping =
      importRow.mapping.length > 0
        ? importRow.mapping
        : [
            { col: 0, header: "หมายเลขคำสั่งซื้อ/การปรับ", fieldKey: "orderId", label: "หมายเลขคำสั่งซื้อ", kind: "id" as const, confidence: "exact" as const, nonEmpty: mappedTx.length },
            { col: 1, header: "ประเภทธุรกรรม", fieldKey: "transactionType", label: "ประเภทธุรกรรม", kind: "text" as const, confidence: "exact" as const, nonEmpty: mappedTx.length },
            { col: 2, header: "เวลาที่สร้างคำสั่งซื้อ", fieldKey: "createdAt", label: "เวลาที่สร้างคำสั่งซื้อ", kind: "date" as const, confidence: "exact" as const, nonEmpty: mappedTx.length },
            { col: 3, header: "เวลาที่ชำระคำสั่งซื้อ", fieldKey: "paidAt", label: "เวลาที่ชำระคำสั่งซื้อ", kind: "date" as const, confidence: "exact" as const, nonEmpty: mappedTx.length },
            { col: 4, header: "สกุลเงิน", fieldKey: "currency", label: "สกุลเงิน", kind: "text" as const, confidence: "exact" as const, nonEmpty: mappedTx.length },
            { col: 5, header: "ยอดการชำระเงินทั้งหมด", fieldKey: "payout", label: "ยอดการชำระเงินทั้งหมด", kind: "money" as const, confidence: "exact" as const, nonEmpty: mappedTx.length },
            { col: 6, header: "รายได้ทั้งหมด", fieldKey: "incomeTotal", label: "รายได้ทั้งหมด", kind: "money" as const, confidence: "exact" as const, nonEmpty: mappedTx.length },
            { col: 7, header: "ค่าธรรมเนียมทั้งหมด", fieldKey: "feeTotal", label: "ค่าธรรมเนียมทั้งหมด", kind: "money" as const, confidence: "exact" as const, nonEmpty: mappedTx.length },
            { col: 8, header: "จำนวนการปรับยอด", fieldKey: "adjustment", label: "จำนวนการปรับยอด", kind: "money" as const, confidence: "exact" as const, nonEmpty: mappedTx.length },
          ];

    const headers = activeMapping.map((m) => m.header || m.label || "");
    const getTxCell = (tx: TransactionRow, fieldKey: string | null, header: string): string | number | null => {
      if (tx.normalized.raw && header && header in tx.normalized.raw) {
        return tx.normalized.raw[header] ?? null;
      }
      if (!fieldKey) return null;
      if (fieldKey === "orderId") return tx.externalId;
      if (fieldKey === "transactionType") return tx.transactionType;
      if (fieldKey === "createdAt") return tx.createdDate;
      if (fieldKey === "paidAt") return tx.paidDate;
      if (fieldKey === "currency") return tx.currency;
      if (fieldKey === "payout") return tx.payout;
      if (fieldKey === "incomeTotal") return tx.income;
      if (fieldKey === "feeTotal") return tx.feeTotal;
      if (fieldKey === "adjustment") return tx.adjustment;
      const val = tx.normalized.fields[fieldKey];
      if (val !== undefined) return val;
      return 0;
    };

    const detailRows: (string | number | null)[][] = [
      headers,
      ...mappedTx.map((tx) =>
        activeMapping.map((m) => getTxCell(tx, m.fieldKey, m.header)),
      ),
    ];

    sheets.push({
      name: importRow.sheetName || "Order details",
      headerRowIndex: 0,
      headers,
      rows: detailRows,
      totalRows: detailRows.length,
    });

    if (importRow.report.found && importRow.report.raw.length > 0) {
      const reportHeaders = ["รายการสรุป", "จำนวนเงิน / รายละเอียด"];
      const reportRows: (string | number | null)[][] = [
        reportHeaders,
        ...importRow.report.raw.map((r) => [r.label, r.value]),
      ];
      sheets.push({
        name: importRow.report.sheetName || "Reports",
        headerRowIndex: 0,
        headers: reportHeaders,
        rows: reportRows,
        totalRows: reportRows.length,
      });
    }
  }

  return {
    importId: importRow.id,
    filename: importRow.filename,
    fileType: importRow.fileType,
    sourceMode: "database_reconstructed",
    hasOriginalFile: false,
    sheets,
  };
}

export async function deleteImport(id: number, db?: Queryable): Promise<boolean> {
  const runDelete = async (target: Queryable) => {
    const affectedDateRows = await query<{ paid_date: string }>(
      `SELECT DISTINCT paid_date FROM transactions WHERE import_id = $1 AND paid_date <> '' AND paid_date <> 'unknown'
       UNION
       SELECT DISTINCT paid_date FROM oms_orders WHERE (import_id = $1 OR accounting_import_id = $1) AND paid_date <> '' AND paid_date <> 'unknown'`,
      [id],
      target,
    );
    const affectedDates = affectedDateRows.map((r) => String(r.paid_date)).filter(Boolean);

    const affectedSkuRows = await query<{ sku_code: string }>(
      `SELECT DISTINCT sku_code FROM oms_order_items WHERE import_id = $1`,
      [id],
      target,
    );
    const affectedSkus = affectedSkuRows.map((r) => String(r.sku_code)).filter(Boolean);

    const affectedOrderRows = await query<{ external_id: string }>(
      `SELECT external_id FROM transactions WHERE import_id = $1 AND is_order = 1
       UNION
       SELECT t.external_id
       FROM transactions t
       JOIN oms_orders o ON o.order_uid = t.oms_order_uid
       WHERE o.accounting_import_id = $1 AND t.is_order = 1`,
      [id],
      target,
    );
    const affectedOrderIds = affectedOrderRows
      .map((r) => String(r.external_id))
      .filter(Boolean);

    // หากไฟล์ที่ถูกลบเป็นไฟล์สรุปจากฝ่ายบัญชี ที่เคยอัปเดตทับลงบนออเดอร์ Shipnity เดิม:
    // ล้างค่า accounting_import_id และคืนค่ายอดขายจากไฟล์สินค้า Shipnity (oms_order_items.order_sales_amount) โดยไม่ลบออเดอร์ Shipnity ทิ้ง
    await query(
      `UPDATE oms_orders o
       SET accounting_import_id = NULL,
           accounting_sales_amount = NULL,
           sales_amount = COALESCE(
             (SELECT MAX(i.order_sales_amount) FROM oms_order_items i WHERE i.order_uid = o.order_uid AND i.order_sales_amount > 0),
             o.sales_amount
           ),
           import_id = CASE
             WHEN o.import_id = $1 THEN COALESCE(
               (SELECT MAX(i.import_id) FROM oms_order_items i WHERE i.order_uid = o.order_uid AND i.import_id <> $1),
               (SELECT MAX(imp.id) FROM imports imp WHERE imp.file_type = 'oms_orders' AND COALESCE(imp.is_accounting, 0) = 0 AND imp.id <> $1),
               o.import_id
             )
             ELSE o.import_id
           END,
           updated_at = now()
       WHERE o.accounting_import_id = $1
         AND EXISTS (
           SELECT 1 FROM oms_order_items i WHERE i.order_uid = o.order_uid AND i.import_id <> $1
         )`,
      [id],
      target,
    );

    // อัปเดตยอดใน transactions ของออเดอร์ที่ถูกคืนค่าจากไฟล์บัญชีให้ตรงกับ sales_amount ของ Shipnity (#20: sync both columns and normalized_json)
    // ห้ามแตะแถว TikTok: ยอดของ TikTok มาจากไฟล์ Settlement เท่านั้น (แถว OMS ที่ยังรอไฟล์ต้องเป็น 0)
    // เดิม WHERE กว้างเกิน — ลบไฟล์ใดก็เขียนยอดกลับให้แถว OMS ทุกแถว รวมถึง TikTok
    await query(
      `UPDATE transactions t
       SET income = o.sales_amount,
           payout = ROUND((o.sales_amount - ABS(COALESCE(o.shipping_fee_seller, 0)))::numeric, 2),
           import_id = CASE WHEN t.import_id = $1 THEN o.import_id ELSE t.import_id END,
           normalized_json = CASE
             WHEN t.normalized_json IS NOT NULL AND jsonb_typeof(t.normalized_json) = 'object' THEN
               jsonb_set(
                 jsonb_set(
                   jsonb_set(
                     jsonb_set(
                       jsonb_set(
                         t.normalized_json,
                         '{fields,incomeTotal}',
                         to_jsonb(ROUND(o.sales_amount::numeric, 2)),
                         true
                       ),
                       '{fields,customerPayment}',
                       to_jsonb(ROUND(o.sales_amount::numeric, 2)),
                       true
                     ),
                     '{fields,productAfterDiscount}',
                     to_jsonb(ROUND(GREATEST(0, o.sales_amount - COALESCE(o.shipping_fee_customer, 0))::numeric, 2)),
                     true
                   ),
                   '{fields,productBeforeDiscount}',
                   to_jsonb(ROUND((GREATEST(0, o.sales_amount - COALESCE(o.shipping_fee_customer, 0)) + ABS(COALESCE(o.discount_total, 0)))::numeric, 2)),
                   true
                 ),
                 '{fields,payout}',
                 to_jsonb(ROUND((o.sales_amount - ABS(COALESCE(o.shipping_fee_seller, 0)))::numeric, 2)),
                 true
               )
             ELSE t.normalized_json
           END
       FROM oms_orders o
       WHERE t.oms_order_uid = o.order_uid
         AND t.transaction_type = 'คำสั่งซื้อ (OMS)'
         AND COALESCE(NULLIF(t.channel, ''), 'TikTok') <> 'TikTok'
         AND o.accounting_import_id IS NULL
         AND o.import_id <> $1`,
      [id],
      target,
    );

    // Guard #14: หากลบไฟล์ Settlement ให้ปลดล็อก matched_external_id ของ oms_orders ที่จับคู่กับบิลในไฟล์นี้เพื่อให้บิลชั่วคราว OMS กลับคืนมา
    await query(
      `UPDATE oms_orders o
       SET matched_external_id = NULL,
           updated_at = now()
       WHERE o.matched_external_id IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM transactions t
           WHERE t.external_id = o.matched_external_id
             AND t.import_id = $1
         )`,
      [id],
      target,
    );

    // Guard #14: หาก oms_orders เคยถูกผูกกับ oms_order_items จากไฟล์อื่นแต่ import_id เป็น $1 ให้ย้าย import_id ไปยังไฟล์ที่ยังมีอยู่แทนการลบทิ้งถ้าเป็นไฟล์สินค้า
    const importMeta = await queryOne<{ file_type: string | null }>(
      "SELECT file_type FROM imports WHERE id = $1",
      [id],
      target,
    );
    if (importMeta?.file_type === "oms_items") {
      await query(
        `UPDATE oms_orders o
         SET import_id = (
           SELECT MAX(imp.id) FROM imports imp WHERE imp.file_type = 'oms_orders' AND imp.id <> $1
         )
         WHERE o.import_id = $1
           AND EXISTS (SELECT 1 FROM imports imp WHERE imp.file_type = 'oms_orders' AND imp.id <> $1)`,
        [id],
        target,
      );
    }

    await query("DELETE FROM oms_orders WHERE import_id = $1", [id], target);
    await query("DELETE FROM oms_order_items WHERE import_id = $1", [id], target);
    await query("DELETE FROM transactions WHERE import_id = $1", [id], target);

    const result = await query<{ id: number }>(
      "DELETE FROM imports WHERE id = $1 RETURNING id",
      [id],
      target,
    );
    if (result.length === 0) return false;

    if (importMeta?.file_type === "settlement") {
      const { reconcileAndSyncThreeFiles } = await import("./ingest/import-service");
      await reconcileAndSyncThreeFiles(target, 0, new Date().toISOString());
    }

    await query(
      `DELETE FROM products p
       WHERE NOT EXISTS (
         SELECT 1 FROM oms_order_items i WHERE i.sku_code = p.sku_code
       )
       AND (p.is_manual IS NOT TRUE)
       AND p.cost_price = 0 AND p.initial_stock = 0 AND p.stock_in = 0
       AND ($1::text[] IS NULL OR p.sku_code = ANY($1::text[]))`,
       [affectedSkus.length > 0 ? affectedSkus : null],
       target,
    );

    const remainingImports = await queryOne<{ c: string | number }>(
      "SELECT COUNT(*) AS c FROM imports",
      [],
      target,
    );
    if (Number(remainingImports?.c ?? 0) === 0) {
      await query("DELETE FROM transactions", [], target);
      await query("DELETE FROM oms_orders", [], target);
      await query("DELETE FROM oms_order_items", [], target);
      await query("DELETE FROM products WHERE (is_manual IS NOT TRUE)", [], target);
      await query("DELETE FROM daily_summaries", [], target);
      await query("DELETE FROM sku_summaries", [], target);
    } else {
      if (affectedDates.length > 0) {
        await query(
          "DELETE FROM daily_summaries WHERE paid_date = ANY($1::text[])",
          [affectedDates],
          target,
        );
        await query(
          `INSERT INTO daily_summaries (
             paid_date, transaction_count, order_count, order_payout, order_income,
             order_fees, other_count, other_payout, total_payout, adjustment,
             tiktok_count, shopee_count, facebook_count, lazada_count, line_count, other_channel_count, compensation_count,
             linked_count, oms_only_count, unlinked_count, mismatch_count,
             shipping_positive, shipping_negative, updated_at
           )
           SELECT
             paid_date,
             COUNT(*)::int,
             SUM(CASE WHEN is_order = 1 THEN 1 ELSE 0 END)::int,
             ROUND(SUM(CASE WHEN is_order = 1 THEN payout ELSE 0 END)::numeric, 2),
             ROUND(SUM(CASE WHEN is_order = 1 THEN income ELSE 0 END)::numeric, 2),
             ROUND(SUM(CASE WHEN is_order = 1 THEN fee_total ELSE 0 END)::numeric, 2),
             SUM(CASE WHEN is_order = 0 THEN 1 ELSE 0 END)::int,
             ROUND(SUM(CASE WHEN is_order = 0 THEN payout ELSE 0 END)::numeric, 2),
             ROUND(SUM(payout)::numeric, 2),
             ROUND(SUM(adjustment)::numeric, 2),
             SUM(CASE WHEN is_order = 1 AND channel = 'TikTok' THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 1 AND channel = 'Shopee' THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 1 AND channel = 'Facebook' THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 1 AND channel = 'Lazada' THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 1 AND channel = 'LINE' THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 1 AND channel = 'Other' THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 0 AND transaction_type IN ('การชดเชยจากแพลตฟอร์ม', 'เงินชดเชยด้านโลจิสติกส์', 'ค่าชดเชยความพึงพอใจ') AND payout > 0 THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 1 AND link_priority = 0 THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 1 AND link_priority = 1 THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 1 AND link_priority = 2 THEN 1 ELSE 0 END)::int,
             SUM(CASE WHEN is_order = 1 AND (
               ABS(COALESCE((checks_json->>'incomeDiff')::numeric, 0)) >= 0.01
               OR ABS(COALESCE((checks_json->>'feeDiff')::numeric, 0)) >= 0.01
               OR ABS(COALESCE((checks_json->>'payoutDiff')::numeric, 0)) >= 0.01
             ) THEN 1 ELSE 0 END)::int,
             ROUND(COALESCE(SUM(shipping_positive), 0)::numeric, 2),
             ROUND(COALESCE(SUM(shipping_negative), 0)::numeric, 2),
             now()
           FROM transactions
           WHERE paid_date = ANY($1::text[])
             AND channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
           GROUP BY paid_date`,
          [affectedDates],
          target,
        );
      }
      if (affectedSkus.length > 0) {
        await query(
          "DELETE FROM sku_summaries WHERE sku_code = ANY($1::text[])",
          [affectedSkus],
          target,
        );
        await query(
          `WITH target_orders AS (
             SELECT DISTINCT COALESCE(NULLIF(order_uid, ''), order_code) AS ord_key
             FROM oms_order_items
             WHERE sku_code = ANY($1::text[])
           ),
           order_lines AS (
             SELECT
               i.*,
               COALESCE(NULLIF(i.order_uid, ''), i.order_code) AS ord_key,
               SUM(i.unit_price * i.quantity) OVER (PARTITION BY COALESCE(NULLIF(i.order_uid, ''), i.order_code)) AS order_gross_sum,
               COUNT(*) OVER (PARTITION BY COALESCE(NULLIF(i.order_uid, ''), i.order_code)) AS order_line_cnt
             FROM oms_order_items i
             JOIN target_orders to_ord ON COALESCE(NULLIF(i.order_uid, ''), i.order_code) = to_ord.ord_key
             WHERE COALESCE(NULLIF(i.channel, ''), 'TikTok') IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
           )
           INSERT INTO sku_summaries (
             sku_code, product_name, total_qty, order_count, gross_amount,
             net_sales_amount, tiktok_qty, shopee_qty, facebook_qty, lazada_qty, line_qty, other_qty, updated_at
           )
           SELECT
             i.sku_code,
             MAX(i.product_name),
             COALESCE(SUM(i.quantity), 0)::int,
             COUNT(DISTINCT i.ord_key)::int,
             ROUND(COALESCE(SUM(i.unit_price * i.quantity), 0)::numeric, 2),
             ROUND(COALESCE(SUM(
               CASE
                 WHEN i.order_gross_sum > 0 THEN i.order_sales_amount * (i.unit_price * i.quantity) / i.order_gross_sum
                 WHEN i.order_line_cnt > 0 THEN i.order_sales_amount / i.order_line_cnt
                 ELSE i.order_sales_amount
               END
             ), 0)::numeric, 2),
             COALESCE(SUM(CASE WHEN COALESCE(NULLIF(i.channel, ''), 'TikTok') = 'TikTok' THEN i.quantity ELSE 0 END), 0)::int,
             COALESCE(SUM(CASE WHEN i.channel = 'Shopee' THEN i.quantity ELSE 0 END), 0)::int,
             COALESCE(SUM(CASE WHEN i.channel = 'Facebook' THEN i.quantity ELSE 0 END), 0)::int,
             COALESCE(SUM(CASE WHEN i.channel = 'Lazada' THEN i.quantity ELSE 0 END), 0)::int,
             COALESCE(SUM(CASE WHEN i.channel = 'LINE' THEN i.quantity ELSE 0 END), 0)::int,
             COALESCE(SUM(CASE WHEN i.channel = 'Other' THEN i.quantity ELSE 0 END), 0)::int,
             now()
           FROM order_lines i
           WHERE i.sku_code = ANY($1::text[])
           GROUP BY i.sku_code`,
          [affectedSkus],
          target,
        );
      }
    }

    // เลขที่ใบกำกับฯ ล็อกแล้ว: ลบไฟล์นำเข้า → void (ไม่ลบ) เพื่อให้นำเข้าใหม่แล้วได้เลขเดิมกลับมา
    await query(
      `WITH upd AS (
         UPDATE invoice_registry r
         SET status = 'void', voided_at = now(), void_reason = 'ลบไฟล์นำเข้า'
         WHERE r.status = 'active'
           AND NOT EXISTS (
             SELECT 1 FROM transactions t
             WHERE t.external_id = r.order_id
               AND ${BILLABLE_ORDER_OR_COMPENSATION_SQL}
               AND (${INVOICE_ELIGIBLE_SQL})
           )
           AND ($1::text[] IS NULL OR r.order_id = ANY($1::text[]))
         RETURNING r.order_id, r.invoice_no, r.void_reason
       )
       INSERT INTO invoice_registry_audit (order_id, invoice_no, action, reason, import_id)
       SELECT order_id, invoice_no, 'void', void_reason, $2::int FROM upd`,
      [affectedOrderIds.length > 0 ? affectedOrderIds : null, id],
      target,
    );

    if (Number(remainingImports?.c ?? 0) === 0) {
      await query(
        `WITH upd AS (
           UPDATE invoice_registry SET status = 'void', voided_at = now(), void_reason = 'ลบไฟล์นำเข้าทั้งหมด'
           WHERE status = 'active'
           RETURNING order_id, invoice_no, void_reason
         )
         INSERT INTO invoice_registry_audit (order_id, invoice_no, action, reason, import_id)
         SELECT order_id, invoice_no, 'void', void_reason, $1::int FROM upd`,
        [id],
        target,
      );
    }

    await renumberMonthsForOrders(
      target,
      affectedOrderIds.length > 0 ? affectedOrderIds : null,
      id,
    );

    clearDailyBatchesCache();
    return true;
  };

  if (db) {
    return runDelete(db);
  }
  return withTransaction((client) => runDelete(client));
}

export async function deleteAllImports(db?: Queryable): Promise<number> {
  const runClear = async (target: Queryable) => {
    const deleted = await query<{ id: number }>(
      "DELETE FROM imports RETURNING id",
      [],
      target,
    );
    await query("DELETE FROM transactions", [], target);
    await query("DELETE FROM oms_orders", [], target);
    await query("DELETE FROM oms_order_items", [], target);
    await query("DELETE FROM products", [], target);
    await query("DELETE FROM daily_summaries", [], target);
    await query("DELETE FROM sku_summaries", [], target);
    // เลขที่ใบกำกับฯ ล็อกแล้ว (อ้างอิงทางภาษี) — ไม่ลบทะเบียน แค่ void ทั้งหมด + บันทึก audit
    await query(
      `WITH upd AS (
         UPDATE invoice_registry SET status = 'void', voided_at = now(), void_reason = 'ล้างข้อมูลนำเข้าทั้งหมด'
         WHERE status = 'active'
         RETURNING order_id, invoice_no, void_reason
       )
       INSERT INTO invoice_registry_audit (order_id, invoice_no, action, reason)
       SELECT order_id, invoice_no, 'void', void_reason FROM upd`,
      [],
      target,
    );
    await renumberMonthsForOrders(target, null);
    clearDailyBatchesCache();
    return deleted.length;
  };
  if (db) return runClear(db);
  return withTransaction((client) => runClear(client));
}

export type ImportFileForMonth = {
  id: number;
  filename: string;
  periodStart: string | null;
  periodEnd: string | null;
  importedAt: string;
  transactionCount: number;
  orderCount: number;
};

/**
 * ไฟล์นำเข้าที่มีข้อมูลของเดือนนั้น — ใช้ช่วงวันที่ในไฟล์ (period_start/period_end) ก่อน
 * ไฟล์ที่ไม่มีช่วงวันที่ (เช่นไฟล์สินค้า) ตัดสินจากเดือนที่อัปโหลดแทน
 * ไฟล์ที่คร่อมสองเดือนจะติดมาทั้งสองเดือน — ลบแล้วข้อมูลของอีกเดือนในไฟล์เดียวกันหายไปด้วย
 */
export async function listImportFilesForMonth(
  month: ImportMonth,
  db?: Queryable,
): Promise<ImportFileForMonth[]> {
  return query<ImportFileForMonth>(
    `SELECT i.id,
            i.filename,
            i.period_start AS "periodStart",
            i.period_end AS "periodEnd",
            i.imported_at::text AS "importedAt",
            i.transaction_count AS "transactionCount",
            i.order_count AS "orderCount"
       FROM imports i
      WHERE (
              COALESCE(i.period_start, i.period_end) IS NOT NULL
              AND COALESCE(i.period_start, i.period_end) <= $2
              AND COALESCE(i.period_end, i.period_start) >= $1
            )
         OR (
              i.period_start IS NULL
              AND i.period_end IS NULL
              AND to_char(i.imported_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM') = $3
            )
      ORDER BY COALESCE(i.period_start, i.imported_at::text), i.id`,
    [month.start, month.end, month.key],
    db,
  );
}

/**
 * ลบข้อมูลของทั้งเดือนใน transaction เดียว — แถวทั้งหมดลบด้วยคำสั่งชุดเดียว แล้วคำนวณ
 * daily_summaries/sku_summaries ใหม่ครั้งเดียว (ลบทีละไฟล์ผ่าน deleteImport คือคำนวณสรุปซ้ำ
 * 90 รอบ ใช้เวลา ~20 นาทีต่อเดือน)
 * ไม่ลบ invoice_registry: เลขที่ออกไปแล้วต้องอยู่ต่อ และนำเข้าใหม่จะได้เลขเดิมคืน
 */
export async function deleteImportsForMonth(
  month: ImportMonth,
): Promise<{ files: number; deleted: number[]; remaining: number }> {
  const files = await listImportFilesForMonth(month);
  if (files.length === 0) {
    return { files: 0, deleted: [], remaining: 0 };
  }
  const ids = files.map((file) => file.id);

  await withTransaction(async (client) => {
    // เก็บวันที่/SKU/ออเดอร์ที่กระทบไว้ก่อนลบ เพื่อคำนวณสรุปยอดใหม่ทีเดียว
    const dates = await query<{ paid_date: string }>(
      `SELECT DISTINCT paid_date FROM transactions
        WHERE import_id = ANY($1::int[]) AND paid_date <> ''`,
      [ids],
      client,
    );
    const skus = await query<{ sku_code: string }>(
      `SELECT DISTINCT sku_code FROM oms_order_items
        WHERE import_id = ANY($1::int[]) AND sku_code <> ''`,
      [ids],
      client,
    );
    const orders = await query<{ external_id: string }>(
      `SELECT DISTINCT external_id FROM transactions WHERE import_id = ANY($1::int[])`,
      [ids],
      client,
    );
    const affectedDates = dates.map((row) => row.paid_date);
    const affectedSkus = skus.map((row) => row.sku_code);
    const affectedOrderIds = orders.map((row) => row.external_id);

    await query("DELETE FROM transactions WHERE import_id = ANY($1::int[])", [ids], client);
    await query("DELETE FROM oms_order_items WHERE import_id = ANY($1::int[])", [ids], client);
    await query("DELETE FROM oms_orders WHERE import_id = ANY($1::int[])", [ids], client);
    // file_blob ของไฟล์ต้นฉบับหายไปพร้อมแถวนี้
    await query("DELETE FROM imports WHERE id = ANY($1::int[])", [ids], client);

    if (affectedDates.length > 0) {
      await query(
        "DELETE FROM daily_summaries WHERE paid_date = ANY($1::text[])",
        [affectedDates],
        client,
      );
      await query(
        `INSERT INTO daily_summaries (
           paid_date, transaction_count, order_count, order_payout, order_income,
           order_fees, other_count, other_payout, total_payout, adjustment,
           tiktok_count, shopee_count, facebook_count, lazada_count, line_count, other_channel_count, compensation_count,
           linked_count, oms_only_count, unlinked_count, mismatch_count,
           shipping_positive, shipping_negative, updated_at
         )
         SELECT
           paid_date,
           COUNT(*)::int,
           SUM(CASE WHEN is_order = 1 THEN 1 ELSE 0 END)::int,
           ROUND(SUM(CASE WHEN is_order = 1 THEN payout ELSE 0 END)::numeric, 2),
           ROUND(SUM(CASE WHEN is_order = 1 THEN income ELSE 0 END)::numeric, 2),
           ROUND(SUM(CASE WHEN is_order = 1 THEN fee_total ELSE 0 END)::numeric, 2),
           SUM(CASE WHEN is_order = 0 THEN 1 ELSE 0 END)::int,
           ROUND(SUM(CASE WHEN is_order = 0 THEN payout ELSE 0 END)::numeric, 2),
           ROUND(SUM(payout)::numeric, 2),
           ROUND(SUM(adjustment)::numeric, 2),
           SUM(CASE WHEN is_order = 1 AND channel = 'TikTok' THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 1 AND channel = 'Shopee' THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 1 AND channel = 'Facebook' THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 1 AND channel = 'Lazada' THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 1 AND channel = 'LINE' THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 1 AND channel = 'Other' THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 0 AND transaction_type IN ('การชดเชยจากแพลตฟอร์ม', 'เงินชดเชยด้านโลจิสติกส์', 'ค่าชดเชยความพึงพอใจ') AND payout > 0 THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 1 AND link_priority = 0 THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 1 AND link_priority = 1 THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 1 AND link_priority = 2 THEN 1 ELSE 0 END)::int,
           SUM(CASE WHEN is_order = 1 AND (
             ABS(COALESCE((checks_json->>'incomeDiff')::numeric, 0)) >= 0.01
             OR ABS(COALESCE((checks_json->>'feeDiff')::numeric, 0)) >= 0.01
             OR ABS(COALESCE((checks_json->>'payoutDiff')::numeric, 0)) >= 0.01
           ) THEN 1 ELSE 0 END)::int,
           ROUND(COALESCE(SUM(shipping_positive), 0)::numeric, 2),
           ROUND(COALESCE(SUM(shipping_negative), 0)::numeric, 2),
           now()
         FROM transactions
         WHERE paid_date = ANY($1::text[])
           AND channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
         GROUP BY paid_date`,
        [affectedDates],
        client,
      );
    }

    if (affectedSkus.length > 0) {
      await query(
        "DELETE FROM sku_summaries WHERE sku_code = ANY($1::text[])",
        [affectedSkus],
        client,
      );
      await query(
        `WITH target_orders AS (
           SELECT DISTINCT COALESCE(NULLIF(order_uid, ''), order_code) AS ord_key
           FROM oms_order_items
           WHERE sku_code = ANY($1::text[])
         ),
         order_lines AS (
           SELECT
             i.*,
             COALESCE(NULLIF(i.order_uid, ''), i.order_code) AS ord_key,
             SUM(i.unit_price * i.quantity) OVER (PARTITION BY COALESCE(NULLIF(i.order_uid, ''), i.order_code)) AS order_gross_sum,
             COUNT(*) OVER (PARTITION BY COALESCE(NULLIF(i.order_uid, ''), i.order_code)) AS order_line_cnt
           FROM oms_order_items i
           JOIN target_orders to_ord ON COALESCE(NULLIF(i.order_uid, ''), i.order_code) = to_ord.ord_key
           WHERE COALESCE(NULLIF(i.channel, ''), 'TikTok') IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
         )
         INSERT INTO sku_summaries (
           sku_code, product_name, total_qty, order_count, gross_amount,
           net_sales_amount, tiktok_qty, shopee_qty, facebook_qty, lazada_qty, line_qty, other_qty, updated_at
         )
         SELECT
           i.sku_code,
           MAX(i.product_name),
           COALESCE(SUM(i.quantity), 0)::int,
           COUNT(DISTINCT i.ord_key)::int,
           ROUND(COALESCE(SUM(i.unit_price * i.quantity), 0)::numeric, 2),
           ROUND(COALESCE(SUM(
             CASE
               WHEN i.order_gross_sum > 0 THEN i.order_sales_amount * (i.unit_price * i.quantity) / i.order_gross_sum
               WHEN i.order_line_cnt > 0 THEN i.order_sales_amount / i.order_line_cnt
               ELSE i.order_sales_amount
             END
           ), 0)::numeric, 2),
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(i.channel, ''), 'TikTok') = 'TikTok' THEN i.quantity ELSE 0 END), 0)::int,
           COALESCE(SUM(CASE WHEN i.channel = 'Shopee' THEN i.quantity ELSE 0 END), 0)::int,
           COALESCE(SUM(CASE WHEN i.channel = 'Facebook' THEN i.quantity ELSE 0 END), 0)::int,
           COALESCE(SUM(CASE WHEN i.channel = 'Lazada' THEN i.quantity ELSE 0 END), 0)::int,
           COALESCE(SUM(CASE WHEN i.channel = 'LINE' THEN i.quantity ELSE 0 END), 0)::int,
           COALESCE(SUM(CASE WHEN i.channel = 'Other' THEN i.quantity ELSE 0 END), 0)::int,
           now()
         FROM order_lines i
         WHERE i.sku_code = ANY($1::text[])
         GROUP BY i.sku_code`,
        [affectedSkus],
        client,
      );
    }

    // สินค้าที่ไม่เหลือรายการในออเดอร์แล้ว (ไม่แตะสินค้าที่สร้างมือ)
    await query(
      `DELETE FROM products p
        WHERE p.is_manual IS NOT TRUE
          AND NOT EXISTS (
            SELECT 1 FROM oms_order_items i WHERE i.sku_code = p.sku_code
          )`,
      [],
      client,
    );

    // เลขที่ใบกำกับฯ ล็อกแล้ว: void ไม่ลบ เพื่อให้นำเข้าใหม่ได้เลขเดิมกลับมา
    await query(
      `WITH upd AS (
         UPDATE invoice_registry r
         SET status = 'void', voided_at = now(), void_reason = 'ลบไฟล์นำเข้า'
         WHERE r.status = 'active'
           AND NOT EXISTS (
             SELECT 1 FROM transactions t
             WHERE t.external_id = r.order_id
               AND ${BILLABLE_ORDER_OR_COMPENSATION_SQL}
               AND (${INVOICE_ELIGIBLE_SQL})
           )
           AND ($1::text[] IS NULL OR r.order_id = ANY($1::text[]))
         RETURNING r.order_id, r.invoice_no, r.void_reason
       )
       INSERT INTO invoice_registry_audit (order_id, invoice_no, action, reason, import_id)
       SELECT order_id, invoice_no, 'void', void_reason, NULL FROM upd`,
      [affectedOrderIds.length > 0 ? affectedOrderIds : null],
      client,
    );
    await renumberMonthsForOrders(
      client,
      affectedOrderIds.length > 0 ? affectedOrderIds : null,
    );
  });

  return { files: files.length, deleted: ids, remaining: 0 };
}

/** บันทึกว่าเลขใบกำกับฯ ขึ้นกระดาษแล้ว — ตั้งครั้งแรกครั้งเดียว ไม่ทับเวลาที่มีอยู่ */
export async function markInvoicesPrinted(orderIds: string[]): Promise<number> {
  const rows = await query<{ order_id: string }>(
    `UPDATE invoice_registry
        SET printed_at = now()
      WHERE order_id = ANY($1::text[])
        AND printed_at IS NULL
      RETURNING order_id`,
    [orderIds],
  );
  return rows.length;
}

/** จัดเรียงเลข месяцаสําหรับใบที่ยังไม่พิมพ์ของเดือนที่มีออเดอร์ אלו (null = ทุกเดือน) */
async function renumberMonthsForOrders(
  client: Queryable,
  orderIds: string[] | null,
  importId?: number,
): Promise<void> {
  const rows = await query<{ yymm: string }>(
    `SELECT DISTINCT yymm FROM invoice_registry
      WHERE yymm IS NOT NULL
        AND ($1::text[] IS NULL OR order_id = ANY($1::text[]))`,
    [orderIds && orderIds.length > 0 ? orderIds : null],
    client,
  );
  for (const row of rows) {
    if (row.yymm) await renumberUnprintedInvoices(client, row.yymm, importId);
  }
}

export type MonthRenumberResult = {
  ok: true;
  renumbered: number;
  voided: number;
  skippedPrinted: number;
};

/**
 * จัดเรียงเลขใบกำกับฯ ของทั้งเดือนใหม่ตาม "เวลาที่ชำระคำสั่งซื้อ" (paid_date)
 * ใบที่พิมพ์แล้วคงเลขเดิม · ใบที่ยังไม่พิมพ์เรียงใหม่ต่อจากเลขสูงสุดที่พิมพ์แล้ว (ดู renumberUnprintedInvoices)
 */
export async function renumberInvoiceMonth(
  month: ImportMonth,
): Promise<MonthRenumberResult> {
  const yymm = invoiceYymm(month);
  return withTransaction(async (client) => {
    const result = await renumberUnprintedInvoices(client, yymm);
    return { ok: true as const, ...result };
  });
}

const globalForDailyBatchesCache = globalThis as unknown as {
  __pcmsDailyBatchesCache?: Record<
    string,
    { rows: DailyBatchRow[]; cachedAtMs: number }
  >;
};

const DAILY_BATCHES_CACHE_TTL_MS = 30_000;

export function clearDailyBatchesCache(): void {
  globalForDailyBatchesCache.__pcmsDailyBatchesCache = {};
}

export async function listDailyBatches(
  limit = 30,
  options?: { shop?: string },
  db?: Queryable,
): Promise<DailyBatchRow[]> {
  const activeShop = (options?.shop ?? "all").trim();
  const canUseCache = !db && (!activeShop || activeShop === "all");
  let cacheKey = "";
  if (canUseCache) {
    const companyId = await getActiveCompanyId();
    cacheKey = `${companyId}:all:${limit}`;
    const hit = globalForDailyBatchesCache.__pcmsDailyBatchesCache?.[cacheKey];
    if (hit && Date.now() - hit.cachedAtMs < DAILY_BATCHES_CACHE_TTL_MS) {
      return hit.rows;
    }
  }

  if (activeShop && activeShop !== "all") {
    const isUnlinked = activeShop === "รอผูกไฟล์ร้านค้า" || activeShop === "อื่นๆ";
    const shopBatches = isUnlinked
      ? await query<Record<string, unknown>>(
          `SELECT
             paid_date AS date,
             COUNT(*)::int AS transaction_count,
             SUM(CASE WHEN is_order = 1 THEN 1 ELSE 0 END)::int AS order_count,
             ROUND(SUM(CASE WHEN is_order = 1 THEN payout ELSE 0 END)::numeric, 2) AS order_payout,
             ROUND(SUM(CASE WHEN is_order = 1 THEN income ELSE 0 END)::numeric, 2) AS order_income,
             ROUND(SUM(CASE WHEN is_order = 1 THEN fee_total ELSE 0 END)::numeric, 2) AS order_fees,
             SUM(CASE WHEN is_order = 0 THEN 1 ELSE 0 END)::int AS other_count,
             ROUND(SUM(CASE WHEN is_order = 0 THEN payout ELSE 0 END)::numeric, 2) AS other_payout,
             ROUND(SUM(payout)::numeric, 2) AS total_payout,
             ROUND(SUM(adjustment)::numeric, 2) AS adjustment
           FROM transactions
           WHERE (shop_name IS NULL OR shop_name = '' OR shop_name = 'อื่นๆ' OR shop_name = 'รอผูกไฟล์ร้านค้า') AND paid_date <> '' AND paid_date <> 'unknown'
           GROUP BY paid_date
           ORDER BY paid_date DESC
           LIMIT $1`,
          [limit],
          db,
        )
      : await query<Record<string, unknown>>(
          `SELECT
             paid_date AS date,
             COUNT(*)::int AS transaction_count,
             SUM(CASE WHEN is_order = 1 THEN 1 ELSE 0 END)::int AS order_count,
             ROUND(SUM(CASE WHEN is_order = 1 THEN payout ELSE 0 END)::numeric, 2) AS order_payout,
             ROUND(SUM(CASE WHEN is_order = 1 THEN income ELSE 0 END)::numeric, 2) AS order_income,
             ROUND(SUM(CASE WHEN is_order = 1 THEN fee_total ELSE 0 END)::numeric, 2) AS order_fees,
             SUM(CASE WHEN is_order = 0 THEN 1 ELSE 0 END)::int AS other_count,
             ROUND(SUM(CASE WHEN is_order = 0 THEN payout ELSE 0 END)::numeric, 2) AS other_payout,
             ROUND(SUM(payout)::numeric, 2) AS total_payout,
             ROUND(SUM(adjustment)::numeric, 2) AS adjustment
           FROM transactions
           WHERE shop_name = $1 AND paid_date <> '' AND paid_date <> 'unknown'
           GROUP BY paid_date
           ORDER BY paid_date DESC
           LIMIT $2`,
          [activeShop, limit],
          db,
        );
    return shopBatches.map((row) => ({
      date: String(row.date),
      transactionCount: Number(row.transaction_count ?? 0),
      orderCount: Number(row.order_count ?? 0),
      orderPayout: Number(row.order_payout ?? 0),
      orderIncome: Number(row.order_income ?? 0),
      orderFees: Number(row.order_fees ?? 0),
      otherCount: Number(row.other_count ?? 0),
      otherPayout: Number(row.other_payout ?? 0),
      totalPayout: Number(row.total_payout ?? 0),
      adjustment: Number(row.adjustment ?? 0),
    }));
  }

  const precomputed = await query<Record<string, unknown>>(
    `SELECT
       paid_date AS date,
       transaction_count,
       order_count,
       order_payout,
       order_income,
       order_fees,
       other_count,
       other_payout,
       total_payout,
       adjustment
     FROM daily_summaries
     ORDER BY paid_date DESC
     LIMIT $1`,
    [limit],
    db,
  );
  if (precomputed.length > 0) {
    const mapped = precomputed.map((row) => ({
      date: String(row.date),
      transactionCount: Number(row.transaction_count ?? 0),
      orderCount: Number(row.order_count ?? 0),
      orderPayout: Number(row.order_payout ?? 0),
      orderIncome: Number(row.order_income ?? 0),
      orderFees: Number(row.order_fees ?? 0),
      otherCount: Number(row.other_count ?? 0),
      otherPayout: Number(row.other_payout ?? 0),
      totalPayout: Number(row.total_payout ?? 0),
      adjustment: Number(row.adjustment ?? 0),
    }));
    if (canUseCache && cacheKey) {
      if (!globalForDailyBatchesCache.__pcmsDailyBatchesCache) {
        globalForDailyBatchesCache.__pcmsDailyBatchesCache = {};
      }
      globalForDailyBatchesCache.__pcmsDailyBatchesCache[cacheKey] = {
        rows: mapped,
        cachedAtMs: Date.now(),
      };
    }
    return mapped;
  }

  const rows = await query<Record<string, unknown>>(
    `SELECT
      paid_date AS date,
      COUNT(*) AS transaction_count,
      SUM(CASE WHEN is_order = 1 THEN 1 ELSE 0 END) AS order_count,
      ROUND(SUM(CASE WHEN is_order = 1 THEN payout ELSE 0 END)::numeric, 2) AS order_payout,
      ROUND(SUM(CASE WHEN is_order = 1 THEN income ELSE 0 END)::numeric, 2) AS order_income,
      ROUND(SUM(CASE WHEN is_order = 1 THEN fee_total ELSE 0 END)::numeric, 2) AS order_fees,
      SUM(CASE WHEN is_order = 0 THEN 1 ELSE 0 END) AS other_count,
      ROUND(SUM(CASE WHEN is_order = 0 THEN payout ELSE 0 END)::numeric, 2) AS other_payout,
      ROUND(SUM(payout)::numeric, 2) AS total_payout,
      ROUND(SUM(adjustment)::numeric, 2) AS adjustment
    FROM transactions
    WHERE paid_date <> '' AND paid_date <> 'unknown'
    GROUP BY paid_date
    ORDER BY paid_date DESC
    LIMIT $1`,
    [limit],
    db,
  );
  const mappedFallback = rows.map((row) => ({
    date: String(row.date),
    transactionCount: Number(row.transaction_count ?? 0),
    orderCount: Number(row.order_count ?? 0),
    orderPayout: Number(row.order_payout ?? 0),
    orderIncome: Number(row.order_income ?? 0),
    orderFees: Number(row.order_fees ?? 0),
    otherCount: Number(row.other_count ?? 0),
    otherPayout: Number(row.other_payout ?? 0),
    totalPayout: Number(row.total_payout ?? 0),
    adjustment: Number(row.adjustment ?? 0),
  }));
  if (canUseCache && cacheKey) {
    if (!globalForDailyBatchesCache.__pcmsDailyBatchesCache) {
      globalForDailyBatchesCache.__pcmsDailyBatchesCache = {};
    }
    globalForDailyBatchesCache.__pcmsDailyBatchesCache[cacheKey] = {
      rows: mappedFallback,
      cachedAtMs: Date.now(),
    };
  }
  return mappedFallback;
}

export function escapeLikePattern(raw: string): string {
  return raw
    .trim()
    .slice(0, 120)
    .replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export type DailyBatchSortKey =
  | "date_desc"
  | "date_asc"
  | "payout_desc"
  | "payout_asc"
  | "income_desc"
  | "income_asc"
  | "fees_desc"
  | "fees_asc"
  | "orders_desc"
  | "orders_asc";

const DAILY_BATCH_SORT_SQL: Record<DailyBatchSortKey, string> = {
  date_desc: "paid_date DESC",
  date_asc: "paid_date ASC",
  payout_desc: "order_payout DESC, paid_date DESC",
  payout_asc: "order_payout ASC, paid_date DESC",
  income_desc: "order_income DESC, paid_date DESC",
  income_asc: "order_income ASC, paid_date DESC",
  fees_desc: "ABS(order_fees) DESC, paid_date DESC",
  fees_asc: "ABS(order_fees) ASC, paid_date DESC",
  orders_desc: "order_count DESC, paid_date DESC",
  orders_asc: "order_count ASC, paid_date DESC",
};

export async function listDailyBatchesPaged(
  options: {
    page?: number;
    pageSize?: number;
    q?: string;
    sort?: DailyBatchSortKey;
  } = {},
  db?: Queryable,
): Promise<{
  rows: DailyBatchRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  totals: {
    orderCount: number;
    orderIncome: number;
    orderFees: number;
    orderPayout: number;
    totalPayout: number;
  };
}> {
  const pageSize = Math.min(200, Math.max(10, options.pageSize ?? 20));
  const rawPage = Math.max(1, options.page ?? 1);
  const rawQ = (options.q ?? "").trim();
  const isMonthFilter = /^\d{4}-\d{2}$/.test(rawQ);
  const isYearFilter = /^\d{4}$/.test(rawQ);
  const isDayFilter = /^\d{4}-\d{2}-\d{2}$/.test(rawQ);
  const q = escapeLikePattern(rawQ);
  const sortKey: DailyBatchSortKey =
    options.sort && options.sort in DAILY_BATCH_SORT_SQL
      ? options.sort
      : "date_desc";
  const orderBySql = DAILY_BATCH_SORT_SQL[sortKey];

  const summaryCountRow = await queryOne<{ c: string | number }>(
    "SELECT COUNT(*) AS c FROM daily_summaries",
    [],
    db,
  );
  if (Number(summaryCountRow?.c ?? 0) > 0) {
    const sParams: unknown[] = [];
    let sWhere = "";
    if (rawQ) {
      if (isDayFilter) {
        sWhere = "WHERE paid_date = $1";
        sParams.push(rawQ);
      } else if (isMonthFilter || isYearFilter) {
        sWhere = "WHERE paid_date LIKE $1";
        sParams.push(`${rawQ}-%`);
      } else {
        sWhere = "WHERE paid_date LIKE $1 ESCAPE '\\'";
        sParams.push(`%${q}%`);
      }
    }
    const aggRow = await queryOne<Record<string, unknown>>(
      `SELECT
         COUNT(*) AS c,
         COALESCE(SUM(order_count), 0) AS order_count,
         ROUND(COALESCE(SUM(order_income), 0)::numeric, 2) AS order_income,
         ROUND(COALESCE(SUM(order_fees), 0)::numeric, 2) AS order_fees,
         ROUND(COALESCE(SUM(order_payout), 0)::numeric, 2) AS order_payout,
         ROUND(COALESCE(SUM(total_payout), 0)::numeric, 2) AS total_payout
       FROM daily_summaries ${sWhere}`,
      sParams,
      db,
    );
    const total = Number(aggRow?.c ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(rawPage, pageCount);
    const rows = await query<Record<string, unknown>>(
      `SELECT
         paid_date AS date,
         transaction_count,
         order_count,
         order_payout,
         order_income,
         order_fees,
         other_count,
         other_payout,
         total_payout,
         adjustment
       FROM daily_summaries
       ${sWhere}
       ORDER BY ${orderBySql}
       LIMIT $${sParams.length + 1} OFFSET $${sParams.length + 2}`,
      [...sParams, pageSize, (page - 1) * pageSize],
      db,
    );
    return {
      rows: rows.map((row) => ({
        date: String(row.date),
        transactionCount: Number(row.transaction_count ?? 0),
        orderCount: Number(row.order_count ?? 0),
        orderPayout: Number(row.order_payout ?? 0),
        orderIncome: Number(row.order_income ?? 0),
        orderFees: Number(row.order_fees ?? 0),
        otherCount: Number(row.other_count ?? 0),
        otherPayout: Number(row.other_payout ?? 0),
        totalPayout: Number(row.total_payout ?? 0),
        adjustment: Number(row.adjustment ?? 0),
      })),
      total,
      page,
      pageSize,
      pageCount,
      totals: {
        orderCount: Number(aggRow?.order_count ?? 0),
        orderIncome: Number(aggRow?.order_income ?? 0),
        orderFees: Number(aggRow?.order_fees ?? 0),
        orderPayout: Number(aggRow?.order_payout ?? 0),
        totalPayout: Number(aggRow?.total_payout ?? 0),
      },
    };
  }

  const params: unknown[] = [];
  let dateFilter = "paid_date <> '' AND paid_date <> 'unknown'";
  if (rawQ) {
    if (isDayFilter) {
      dateFilter += ` AND paid_date = $${params.length + 1}`;
      params.push(rawQ);
    } else if (isMonthFilter || isYearFilter) {
      dateFilter += ` AND paid_date LIKE $${params.length + 1}`;
      params.push(`${rawQ}-%`);
    } else {
      dateFilter += ` AND paid_date LIKE $${params.length + 1} ESCAPE '\\'`;
      params.push(`%${q}%`);
    }
  }

  const aggRow = await queryOne<Record<string, unknown>>(
    `SELECT
       COUNT(DISTINCT paid_date) AS c,
       COALESCE(SUM(CASE WHEN is_order = 1 THEN 1 ELSE 0 END), 0) AS order_count,
       ROUND(COALESCE(SUM(CASE WHEN is_order = 1 THEN income ELSE 0 END), 0)::numeric, 2) AS order_income,
       ROUND(COALESCE(SUM(CASE WHEN is_order = 1 THEN fee_total ELSE 0 END), 0)::numeric, 2) AS order_fees,
       ROUND(COALESCE(SUM(CASE WHEN is_order = 1 THEN payout ELSE 0 END), 0)::numeric, 2) AS order_payout,
       ROUND(COALESCE(SUM(payout), 0)::numeric, 2) AS total_payout
     FROM transactions WHERE ${dateFilter}`,
    params,
    db,
  );
  const total = Number(aggRow?.c ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(rawPage, pageCount);

  const rows = await query<Record<string, unknown>>(
    `SELECT
      paid_date AS date,
      COUNT(*) AS transaction_count,
      SUM(CASE WHEN is_order = 1 THEN 1 ELSE 0 END) AS order_count,
      ROUND(SUM(CASE WHEN is_order = 1 THEN payout ELSE 0 END)::numeric, 2) AS order_payout,
      ROUND(SUM(CASE WHEN is_order = 1 THEN income ELSE 0 END)::numeric, 2) AS order_income,
      ROUND(SUM(CASE WHEN is_order = 1 THEN fee_total ELSE 0 END)::numeric, 2) AS order_fees,
      SUM(CASE WHEN is_order = 0 THEN 1 ELSE 0 END) AS other_count,
      ROUND(SUM(CASE WHEN is_order = 0 THEN payout ELSE 0 END)::numeric, 2) AS other_payout,
      ROUND(SUM(payout)::numeric, 2) AS total_payout,
      ROUND(SUM(adjustment)::numeric, 2) AS adjustment
    FROM transactions
    WHERE ${dateFilter}
    GROUP BY paid_date
    ORDER BY ${orderBySql}
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
    db,
  );

  return {
    rows: rows.map((row) => ({
      date: String(row.date),
      transactionCount: Number(row.transaction_count ?? 0),
      orderCount: Number(row.order_count ?? 0),
      orderPayout: Number(row.order_payout ?? 0),
      orderIncome: Number(row.order_income ?? 0),
      orderFees: Number(row.order_fees ?? 0),
      otherCount: Number(row.other_count ?? 0),
      otherPayout: Number(row.other_payout ?? 0),
      totalPayout: Number(row.total_payout ?? 0),
      adjustment: Number(row.adjustment ?? 0),
    })),
    total,
    page,
    pageSize,
    pageCount,
    totals: {
      orderCount: Number(aggRow?.order_count ?? 0),
      orderIncome: Number(aggRow?.order_income ?? 0),
      orderFees: Number(aggRow?.order_fees ?? 0),
      orderPayout: Number(aggRow?.order_payout ?? 0),
      totalPayout: Number(aggRow?.total_payout ?? 0),
    },
  };
}

const ORDER_LINK_PRIORITY_SQL = `t.link_priority`;

export async function getDailyBatch(
  date: string,
  db?: Queryable,
): Promise<DailyBatch | null> {
  const isMonth = /^\d{4}-\d{2}$/.test(date);
  const dateWhere = isMonth ? "paid_date LIKE $1 || '-%'" : "paid_date = $1";
  const txDateWhere = isMonth ? "t.paid_date LIKE $1 || '-%'" : "t.paid_date = $1";

  let summaryRow = await queryOne<Record<string, unknown>>(
    `SELECT
       COALESCE(SUM(transaction_count), 0) AS transaction_count,
       COALESCE(SUM(order_count), 0) AS order_count,
       ROUND(COALESCE(SUM(order_payout), 0)::numeric, 2) AS order_payout,
       ROUND(COALESCE(SUM(order_income), 0)::numeric, 2) AS order_income,
       ROUND(COALESCE(SUM(order_fees), 0)::numeric, 2) AS order_fees,
       COALESCE(SUM(other_count), 0) AS other_count,
       ROUND(COALESCE(SUM(other_payout), 0)::numeric, 2) AS other_payout,
       ROUND(COALESCE(SUM(total_payout), 0)::numeric, 2) AS total_payout,
       ROUND(COALESCE(SUM(adjustment), 0)::numeric, 2) AS adjustment
     FROM daily_summaries
     WHERE ${dateWhere}`,
    [date],
    db,
  );
  if (!summaryRow || Number(summaryRow.transaction_count ?? 0) === 0) {
    summaryRow = await queryOne<Record<string, unknown>>(
      `SELECT
        COUNT(*) AS transaction_count,
        SUM(CASE WHEN is_order = 1 THEN 1 ELSE 0 END) AS order_count,
        ROUND(SUM(CASE WHEN is_order = 1 THEN payout ELSE 0 END)::numeric, 2) AS order_payout,
        ROUND(SUM(CASE WHEN is_order = 1 THEN income ELSE 0 END)::numeric, 2) AS order_income,
        ROUND(SUM(CASE WHEN is_order = 1 THEN fee_total ELSE 0 END)::numeric, 2) AS order_fees,
        SUM(CASE WHEN is_order = 0 THEN 1 ELSE 0 END) AS other_count,
        ROUND(SUM(CASE WHEN is_order = 0 THEN payout ELSE 0 END)::numeric, 2) AS other_payout,
        ROUND(SUM(payout)::numeric, 2) AS total_payout,
        ROUND(SUM(adjustment)::numeric, 2) AS adjustment
      FROM transactions
      WHERE ${dateWhere}
        AND channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')`,
      [date],
      db,
    );
  }
  if (!summaryRow || Number(summaryRow.transaction_count ?? 0) === 0) return null;

  const rows = await query<Record<string, unknown>>(
    `SELECT t.*, r.invoice_no, i.filename AS import_filename, i.imported_at AS import_imported_at
     FROM transactions t
     LEFT JOIN invoice_registry r ON r.order_id = t.external_id AND r.status = 'active'
     LEFT JOIN imports i ON i.id = t.import_id
     WHERE ${txDateWhere}
       AND t.channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
     ORDER BY t.is_order DESC, t.paid_date DESC, ${ORDER_LINK_PRIORITY_SQL} ASC, t.external_id ASC`,
    [date],
    db,
  );
  const transactions = await enrichTransactionsWithOms(rows.map(mapTransaction), db);

  return {
    date,
    summary: {
      date,
      transactionCount: Number(summaryRow.transaction_count ?? 0),
      orderCount: Number(summaryRow.order_count ?? 0),
      orderPayout: Number(summaryRow.order_payout ?? 0),
      orderIncome: Number(summaryRow.order_income ?? 0),
      orderFees: Number(summaryRow.order_fees ?? 0),
      otherCount: Number(summaryRow.other_count ?? 0),
      otherPayout: Number(summaryRow.other_payout ?? 0),
      totalPayout: Number(summaryRow.total_payout ?? 0),
      adjustment: Number(summaryRow.adjustment ?? 0),
    },
    orders: transactions.filter((transaction) => transaction.isOrder),
    others: transactions.filter((transaction) => !transaction.isOrder),
  };
}

export interface DailyBatchPagedResult {
  date: string;
  summary: DailyBatchRow;
  category: BillCategoryKey;
  categoryCounts: BillCategoryCounts;
  categorySummary: {
    count: number;
    income: number;
    fees: number;
    payout: number;
  };
  orders: TransactionRow[];
  others: TransactionRow[];
  totalOrders: number;
  page: number;
  pageSize: number;
  orderPageCount: number;
}

export async function getDailyBatchPaged(
  options: {
    date: string;
    page?: number;
    pageSize?: number;
    sort?: BillSortKey;
    category?: BillCategoryKey;
  },
  db?: Queryable,
): Promise<DailyBatchPagedResult | null> {
  const { date } = options;
  const pageSize = Math.min(200, Math.max(10, options.pageSize ?? 20));
  const rawPage = Math.max(1, options.page ?? 1);
  const sortKey: BillSortKey =
    options.sort && options.sort in BILL_SORT_SQL ? options.sort : "latest";
  const orderBySql = BILL_SORT_SQL[sortKey];
  const category: BillCategoryKey =
    options.category && options.category in BILL_CATEGORY_SQL
      ? options.category
      : "normal";

  let summaryRow = await queryOne<Record<string, unknown>>(
    `SELECT
       COALESCE(SUM(transaction_count), 0) AS transaction_count,
       COALESCE(SUM(order_count), 0) AS order_count,
       ROUND(COALESCE(SUM(order_payout), 0)::numeric, 2) AS order_payout,
       ROUND(COALESCE(SUM(order_income), 0)::numeric, 2) AS order_income,
       ROUND(COALESCE(SUM(order_fees), 0)::numeric, 2) AS order_fees,
       COALESCE(SUM(other_count), 0) AS other_count,
       ROUND(COALESCE(SUM(other_payout), 0)::numeric, 2) AS other_payout,
       ROUND(COALESCE(SUM(total_payout), 0)::numeric, 2) AS total_payout,
       ROUND(COALESCE(SUM(adjustment), 0)::numeric, 2) AS adjustment
     FROM daily_summaries
     WHERE paid_date = $1`,
    [date],
    db,
  );
  if (!summaryRow || Number(summaryRow.transaction_count ?? 0) === 0) {
    summaryRow = await queryOne<Record<string, unknown>>(
      `SELECT
        COUNT(*) AS transaction_count,
        SUM(CASE WHEN is_order = 1 THEN 1 ELSE 0 END) AS order_count,
        ROUND(SUM(CASE WHEN is_order = 1 THEN payout ELSE 0 END)::numeric, 2) AS order_payout,
        ROUND(SUM(CASE WHEN is_order = 1 THEN income ELSE 0 END)::numeric, 2) AS order_income,
        ROUND(SUM(CASE WHEN is_order = 1 THEN fee_total ELSE 0 END)::numeric, 2) AS order_fees,
        SUM(CASE WHEN is_order = 0 THEN 1 ELSE 0 END) AS other_count,
        ROUND(SUM(CASE WHEN is_order = 0 THEN payout ELSE 0 END)::numeric, 2) AS other_payout,
        ROUND(SUM(payout)::numeric, 2) AS total_payout,
        ROUND(SUM(adjustment)::numeric, 2) AS adjustment
      FROM transactions
      WHERE paid_date = $1
        AND channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')`,
      [date],
      db,
    );
  }
  if (!summaryRow || Number(summaryRow.transaction_count ?? 0) === 0) return null;

  const nonPosRow = await queryOne<Record<string, unknown>>(
    `SELECT
       COUNT(*) AS non_pos_all,
       ROUND(COALESCE(SUM(t.income), 0)::numeric, 2) AS non_pos_income,
       ROUND(COALESCE(SUM(t.fee_total), 0)::numeric, 2) AS non_pos_fees,
       ROUND(COALESCE(SUM(t.payout), 0)::numeric, 2) AS non_pos_payout,
       SUM(CASE WHEN (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS refund_fee_count,
       ROUND(COALESCE(SUM(CASE WHEN (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN t.income ELSE 0 END), 0)::numeric, 2) AS refund_fee_income,
       ROUND(COALESCE(SUM(CASE WHEN (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN t.fee_total ELSE 0 END), 0)::numeric, 2) AS refund_fee_fees,
       ROUND(COALESCE(SUM(CASE WHEN (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN t.payout ELSE 0 END), 0)::numeric, 2) AS refund_fee_payout,
       SUM(CASE WHEN NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS zero_count
     FROM transactions t
     WHERE t.paid_date = $1
       AND t.is_order = 1
       AND t.channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
       AND (t.income <= 0 OR t.payout <= 0)`,
    [date],
    db,
  );

  const allOrdersCount = Number(summaryRow.order_count ?? 0);
  const nonPosAll = Number(nonPosRow?.non_pos_all ?? 0);
  const refundFeeCount = Number(nonPosRow?.refund_fee_count ?? 0);
  const zeroCount = Number(nonPosRow?.zero_count ?? 0);
  const normalCount = Math.max(0, allOrdersCount - nonPosAll);
  const refundFeeIncome = Number(nonPosRow?.refund_fee_income ?? 0);
  const refundFeeFees = Number(nonPosRow?.refund_fee_fees ?? 0);
  const refundFeePayout = Number(nonPosRow?.refund_fee_payout ?? 0);

  const categoryCounts: BillCategoryCounts = {
    normal: normalCount,
    refundFee: refundFeeCount,
    zero: zeroCount,
    refundFeePayout,
  };

  const categorySummary =
    category === "refund_fee"
      ? {
          count: refundFeeCount,
          income: refundFeeIncome,
          fees: refundFeeFees,
          payout: refundFeePayout,
        }
      : category === "zero"
        ? {
            count: zeroCount,
            income: 0,
            fees: 0,
            payout: 0,
          }
        : {
            count: normalCount,
            income: Number(
              (
                Number(summaryRow.order_income ?? 0) -
                Number(nonPosRow?.non_pos_income ?? 0)
              ).toFixed(2),
            ),
            fees: Number(
              (
                Number(summaryRow.order_fees ?? 0) -
                Number(nonPosRow?.non_pos_fees ?? 0)
              ).toFixed(2),
            ),
            payout: Number(
              (
                Number(summaryRow.order_payout ?? 0) -
                Number(nonPosRow?.non_pos_payout ?? 0)
              ).toFixed(2),
            ),
          };

  const totalOrders = categorySummary.count;
  const otherCount = Number(summaryRow.other_count ?? 0);
  const orderPageCount = Math.max(1, Math.ceil(totalOrders / pageSize));
  const page = Math.min(rawPage, orderPageCount);

  const [orderRows, otherRows] = await Promise.all([
    query<Record<string, unknown>>(
      `WITH page_ids AS (
         SELECT t.id
         FROM transactions t
         WHERE t.paid_date = $1
           AND t.is_order = 1
           AND t.channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
           AND ${BILL_CATEGORY_SQL[category]}
         ORDER BY ${orderBySql}
         LIMIT $2 OFFSET $3
       )
       SELECT t.*, r.invoice_no, i.filename AS import_filename, i.imported_at AS import_imported_at
       FROM page_ids p
       JOIN transactions t ON t.id = p.id
       LEFT JOIN invoice_registry r ON r.order_id = t.external_id AND r.status = 'active'
       LEFT JOIN imports i ON i.id = t.import_id
       ORDER BY ${orderBySql}`,
      [date, pageSize, (page - 1) * pageSize],
      db,
    ),
    otherCount > 0
      ? query<Record<string, unknown>>(
          `SELECT t.*, r.invoice_no, i.filename AS import_filename, i.imported_at AS import_imported_at
           FROM transactions t
           LEFT JOIN invoice_registry r ON r.order_id = t.external_id AND r.status = 'active'
           LEFT JOIN imports i ON i.id = t.import_id
           WHERE t.paid_date = $1
             AND t.is_order = 0
             AND t.channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
           ORDER BY t.external_id ASC`,
          [date],
          db,
        )
      : Promise.resolve([]),
  ]);

  const [orders, others] = await Promise.all([
    enrichTransactionsWithOms(orderRows.map(mapTransaction), db),
    otherRows.length > 0
      ? enrichTransactionsWithOms(otherRows.map(mapTransaction), db)
      : Promise.resolve([]),
  ]);

  return {
    date,
    summary: {
      date,
      transactionCount: Number(summaryRow.transaction_count ?? 0),
      orderCount: allOrdersCount,
      orderPayout: Number(summaryRow.order_payout ?? 0),
      orderIncome: Number(summaryRow.order_income ?? 0),
      orderFees: Number(summaryRow.order_fees ?? 0),
      otherCount,
      otherPayout: Number(summaryRow.other_payout ?? 0),
      totalPayout: Number(summaryRow.total_payout ?? 0),
      adjustment: Number(summaryRow.adjustment ?? 0),
    },
    category,
    categoryCounts,
    categorySummary,
    orders,
    others,
    totalOrders,
    page,
    pageSize,
    orderPageCount,
  };
}

export interface BulkInvoicesBatchResult {
  date: string;
  billableTotalCount: number;
  tiktokOrdersCount: number;
  shopeeOrdersCount: number;
  facebookOrdersCount: number;
  lazadaOrdersCount: number;
  lineOrdersCount: number;
  otherOrdersCount: number;
  compensationOrdersCount: number;
  channelFilteredCount: number;
  linkedOrdersCount: number;
  unlinkedOrdersCount: number;
  effectiveLinkFilter: "linked" | "all" | "unlinked";
  totalFilteredCount: number;
  batchSize: 100 | 200 | 500;
  batchCount: number;
  currentBatch: number;
  batchStartIdx: number;
  batchEndIdx: number;
  missingOmsDates: string[];
  orders: TransactionRow[];
}

export async function getBulkInvoicesBatch(
  options: {
    date: string;
    channelFilter?: "all" | "TikTok" | "Shopee" | "Facebook" | "Lazada" | "LINE" | "Other" | "Compensation";
    rawLink?: string;
    batch?: number;
    batchSize?: 100 | 200 | 500;
  },
  db?: Queryable,
): Promise<BulkInvoicesBatchResult | null> {
  const { date } = options;
  const channelFilter = options.channelFilter ?? "all";
  const rawLink = options.rawLink ?? "linked";
  const batchSize: 100 | 200 | 500 = options.batchSize ?? 200;
  const isMonth = /^\d{4}-\d{2}$/.test(date);
  if (isMonth) {
    return getMonthlyInvoicesBatchKeyset({ date, channelFilter, batch: options.batch, batchSize }, db);
  }
  const txDateWhere = isMonth ? "t.paid_date LIKE $1" : "t.paid_date = $1";
  const dateParam = isMonth ? `${date}-%` : date;

  // ออกใบกำกับภาษีเฉพาะ "บิลขายปกติ" และ "ชดเชยจากแพลตฟอร์ม/โลจิสติกส์ที่เป็นบวก" — แยกเงื่อนไขตามช่องทาง
  const billableClause = `(${INVOICE_ELIGIBLE_SQL})`;
  const isLinkedSql = `(${ORDER_LINK_PRIORITY_SQL} = 0)`;
  const chMatchSql =
    channelFilter === "Shopee"
      ? `t.channel = 'Shopee'`
      : channelFilter === "Facebook"
        ? `t.channel = 'Facebook'`
        : channelFilter === "Lazada"
          ? `t.channel = 'Lazada'`
          : channelFilter === "LINE"
            ? `t.channel = 'LINE'`
            : channelFilter === "Other"
              ? `t.channel = 'Other'`
              : channelFilter === "Compensation"
                ? `${BILLABLE_COMPENSATION_SQL}`
                : channelFilter === "TikTok"
                  ? `t.channel = 'TikTok'`
                  : `TRUE`;

  const countsRow = await queryOne<Record<string, unknown>>(
    `SELECT
       COUNT(*) AS billable_total,
       SUM(CASE WHEN t.channel = 'TikTok' THEN 1 ELSE 0 END) AS tiktok_count,
       SUM(CASE WHEN t.channel = 'Shopee' THEN 1 ELSE 0 END) AS shopee_count,
       SUM(CASE WHEN t.channel = 'Facebook' THEN 1 ELSE 0 END) AS facebook_count,
       SUM(CASE WHEN t.channel = 'Lazada' THEN 1 ELSE 0 END) AS lazada_count,
       SUM(CASE WHEN t.channel = 'LINE' THEN 1 ELSE 0 END) AS line_count,
       SUM(CASE WHEN t.channel = 'Other' THEN 1 ELSE 0 END) AS other_count,
       SUM(CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN 1 ELSE 0 END) AS compensation_count,
       SUM(CASE WHEN ${chMatchSql} THEN 1 ELSE 0 END) AS channel_filtered_count,
       SUM(CASE WHEN (${chMatchSql}) AND ${isLinkedSql} THEN 1 ELSE 0 END) AS linked_count,
       SUM(CASE WHEN (${chMatchSql}) AND NOT ${isLinkedSql} THEN 1 ELSE 0 END) AS unlinked_count
     FROM transactions t
     WHERE ${txDateWhere}
       AND ${BILLABLE_ORDER_OR_COMPENSATION_SQL}
       AND t.channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
       AND ${billableClause}`,
    [dateParam],
    db,
  );

  const billableTotalCount = Number(countsRow?.billable_total ?? 0);
  if (billableTotalCount === 0) return null;

  const tiktokOrdersCount = Number(countsRow?.tiktok_count ?? 0);
  const shopeeOrdersCount = Number(countsRow?.shopee_count ?? 0);
  const facebookOrdersCount = Number(countsRow?.facebook_count ?? 0);
  const lazadaOrdersCount = Number(countsRow?.lazada_count ?? 0);
  const lineOrdersCount = Number(countsRow?.line_count ?? 0);
  const otherOrdersCount = Number(countsRow?.other_count ?? 0);
  const compensationOrdersCount = Number(countsRow?.compensation_count ?? 0);
  const channelFilteredCount = Number(countsRow?.channel_filtered_count ?? 0);
  const linkedOrdersCount = Number(countsRow?.linked_count ?? 0);
  const unlinkedOrdersCount = Number(countsRow?.unlinked_count ?? 0);

  const effectiveLinkFilter: "linked" | "all" | "unlinked" =
    rawLink === "all"
      ? "all"
      : rawLink === "unlinked"
        ? "unlinked"
        : linkedOrdersCount > 0
          ? "linked"
          : "all";

  const totalFilteredCount =
    effectiveLinkFilter === "linked"
      ? linkedOrdersCount
      : effectiveLinkFilter === "unlinked"
        ? unlinkedOrdersCount
        : channelFilteredCount;

  const batchCount = Math.max(1, Math.ceil(totalFilteredCount / batchSize));
  const rawBatch = Number(options.batch ?? 1);
  const currentBatch =
    Number.isFinite(rawBatch) && rawBatch >= 1
      ? Math.min(Math.floor(rawBatch), batchCount)
      : 1;
  const batchStartIdx = (currentBatch - 1) * batchSize;
  const batchEndIdx = Math.min(totalFilteredCount, batchStartIdx + batchSize);

  const linkClause =
    effectiveLinkFilter === "linked"
      ? `AND ${isLinkedSql}`
      : effectiveLinkFilter === "unlinked"
        ? `AND NOT ${isLinkedSql}`
        : "";

  const [rows, missingDateRows] = await Promise.all([
    totalFilteredCount > 0
      ? query<Record<string, unknown>>(
          // เรียงตามเลขที่ใบกำกับฯ จากน้อยไปมาก เพื่อให้ "ชุดที่ N" ตรงกับลำดับเลขที่เอกสารที่รันต่อเนื่อง
          `WITH page_ids AS (
             SELECT t.id FROM transactions t
             LEFT JOIN invoice_registry r ON r.order_id = t.external_id AND r.status = 'active'
             WHERE ${txDateWhere}
               AND ${BILLABLE_ORDER_OR_COMPENSATION_SQL}
               AND t.channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
               AND ${billableClause}
               AND (${chMatchSql})
               ${linkClause}
             ORDER BY CASE COALESCE(r.channel, t.channel) WHEN 'TikTok' THEN 1 WHEN 'Shopee' THEN 2 WHEN 'Facebook' THEN 3 WHEN 'Lazada' THEN 4 WHEN 'LINE' THEN 5 WHEN 'Other' THEN 6 ELSE 7 END ASC,
                      r.yymm ASC NULLS LAST, r.seq ASC NULLS LAST, t.paid_date ASC, t.external_id ASC
             LIMIT $2 OFFSET $3
           )
           SELECT t.*, r.invoice_no, i.filename AS import_filename, i.imported_at AS import_imported_at
           FROM page_ids p
           JOIN transactions t ON t.id = p.id
           LEFT JOIN invoice_registry r ON r.order_id = t.external_id AND r.status = 'active'
           LEFT JOIN imports i ON i.id = t.import_id
           ORDER BY CASE COALESCE(r.channel, t.channel) WHEN 'TikTok' THEN 1 WHEN 'Shopee' THEN 2 WHEN 'Facebook' THEN 3 WHEN 'Lazada' THEN 4 WHEN 'LINE' THEN 5 WHEN 'Other' THEN 6 ELSE 7 END ASC,
                    r.yymm ASC NULLS LAST, r.seq ASC NULLS LAST, t.paid_date ASC, t.external_id ASC`,
          [dateParam, batchSize, batchStartIdx],
          db,
        )
      : Promise.resolve([]),
    unlinkedOrdersCount > 0
      ? query<{ created_date: string }>(
          `SELECT DISTINCT t.created_date
           FROM transactions t
           WHERE ${txDateWhere}
             AND ${BILLABLE_ORDER_OR_COMPENSATION_SQL}
             AND t.channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
             AND ${billableClause}
             AND (${chMatchSql})
             AND NOT ${isLinkedSql}
             AND t.created_date <> ''
             AND t.created_date <> 'unknown'
           ORDER BY t.created_date DESC
           LIMIT 4`,
          [dateParam],
          db,
        )
      : Promise.resolve([]),
  ]);

  const orders = await enrichTransactionsWithOms(rows.map(mapTransaction), db);

  return {
    date,
    billableTotalCount,
    tiktokOrdersCount,
    shopeeOrdersCount,
    facebookOrdersCount,
    lazadaOrdersCount,
    lineOrdersCount,
    otherOrdersCount,
    compensationOrdersCount,
    channelFilteredCount,
    linkedOrdersCount,
    unlinkedOrdersCount,
    effectiveLinkFilter,
    totalFilteredCount,
    batchSize,
    batchCount,
    currentBatch,
    batchStartIdx,
    batchEndIdx,
    missingOmsDates: missingDateRows.map((r) => String(r.created_date)),
    orders,
  };
}

/**
 * หน้าพิมพ์รวม "ทั้งเดือน": อ่านจากทะเบียนเลขที่ใบกำกับฯ (status = 'active') แบบ Keyset ตาม seq — ไม่ใช้ OFFSET
 * - นับจำนวนจาก invoice_registry อย่างเดียว (index-only scan บน ix_invoice_registry_*)
 * - หา seq เริ่มต้นของชุด N ด้วย ROW_NUMBER บนคอลัมน์ seq ล้วน แล้วดึง LIMIT batchSize จาก seq นั้น
 */
async function getMonthlyInvoicesBatchKeyset(
  options: {
    date: string;
    channelFilter: "all" | "TikTok" | "Shopee" | "Facebook" | "Lazada" | "LINE" | "Other" | "Compensation";
    batch?: number;
    batchSize: 100 | 200 | 500;
  },
  db?: Queryable,
): Promise<BulkInvoicesBatchResult | null> {
  const { date, channelFilter, batchSize } = options;
  const yymm = `${date.slice(2, 4)}${date.slice(5, 7)}`;
  const channelWhere =
    channelFilter === "TikTok"
      ? `AND r.channel = 'TikTok'`
      : channelFilter === "Shopee"
        ? `AND r.channel = 'Shopee'`
        : channelFilter === "Facebook"
          ? `AND r.channel = 'Facebook'`
          : channelFilter === "Lazada"
            ? `AND r.channel = 'Lazada'`
            : channelFilter === "LINE"
              ? `AND r.channel = 'LINE'`
              : channelFilter === "Other"
                ? `AND r.channel = 'Other'`
                : channelFilter === "Compensation"
                  ? `AND EXISTS (SELECT 1 FROM transactions t WHERE t.external_id = r.order_id AND ${BILLABLE_COMPENSATION_SQL})`
                  : "";

  const [countsRow, dsCompRow] = await Promise.all([
    queryOne<Record<string, unknown>>(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE r.channel = 'TikTok') AS tiktok_count,
              COUNT(*) FILTER (WHERE r.channel = 'Shopee') AS shopee_count,
              COUNT(*) FILTER (WHERE r.channel = 'Facebook') AS facebook_count,
              COUNT(*) FILTER (WHERE r.channel = 'Lazada') AS lazada_count,
              COUNT(*) FILTER (WHERE r.channel = 'LINE') AS line_count,
              COUNT(*) FILTER (WHERE r.channel = 'Other') AS other_count
       FROM invoice_registry r
       WHERE r.yymm = $1 AND r.status = 'active'`,
      [yymm],
      db,
    ),
    queryOne<{ comp_count: string | number }>(
      `SELECT COALESCE(SUM(compensation_count), 0) AS comp_count
       FROM daily_summaries
       WHERE paid_date LIKE $1`,
      [`${date}-%`],
      db,
    ),
  ]);
  const billableTotalCount = Number(countsRow?.total ?? 0);
  if (billableTotalCount === 0) return null;
  const tiktokOrdersCount = Number(countsRow?.tiktok_count ?? 0);
  const shopeeOrdersCount = Number(countsRow?.shopee_count ?? 0);
  const facebookOrdersCount = Number(countsRow?.facebook_count ?? 0);
  const lazadaOrdersCount = Number(countsRow?.lazada_count ?? 0);
  const lineOrdersCount = Number(countsRow?.line_count ?? 0);
  const otherOrdersCount = Number(countsRow?.other_count ?? 0);
  const compensationOrdersCount = Number(dsCompRow?.comp_count ?? 0);
  const channelFilteredCount =
    channelFilter === "TikTok"
      ? tiktokOrdersCount
      : channelFilter === "Shopee"
        ? shopeeOrdersCount
        : channelFilter === "Facebook"
          ? facebookOrdersCount
          : channelFilter === "Lazada"
            ? lazadaOrdersCount
            : channelFilter === "LINE"
              ? lineOrdersCount
              : channelFilter === "Other"
                ? otherOrdersCount
                : channelFilter === "Compensation"
                  ? compensationOrdersCount
                  : billableTotalCount;

  const batchCount = Math.max(1, Math.ceil(channelFilteredCount / batchSize));
  const rawBatch = Number(options.batch ?? 1);
  const currentBatch =
    Number.isFinite(rawBatch) && rawBatch >= 1 ? Math.min(Math.floor(rawBatch), batchCount) : 1;
  const batchStartIdx = (currentBatch - 1) * batchSize;
  const batchEndIdx = Math.min(channelFilteredCount, batchStartIdx + batchSize);

  const chRankExpr = `CASE r.channel WHEN 'TikTok' THEN 1 WHEN 'Shopee' THEN 2 WHEN 'Facebook' THEN 3 WHEN 'Lazada' THEN 4 WHEN 'LINE' THEN 5 WHEN 'Other' THEN 6 ELSE 7 END`;
  const rows =
    channelFilteredCount > 0
      ? await query<Record<string, unknown>>(
          `WITH start_seq AS (
             SELECT x.ch_rank, x.seq FROM (
               SELECT ${chRankExpr} AS ch_rank, r.seq,
                      ROW_NUMBER() OVER (ORDER BY ${chRankExpr} ASC, r.seq ASC) AS rn
               FROM invoice_registry r
               WHERE r.yymm = $1 AND r.status = 'active' ${channelWhere}
             ) x
             WHERE x.rn = $2
           ),
           page AS (
             SELECT r.order_id, r.seq, ${chRankExpr} AS ch_rank
             FROM invoice_registry r
             WHERE r.yymm = $1 AND r.status = 'active' ${channelWhere}
               AND (
                 ${chRankExpr} > (SELECT ch_rank FROM start_seq)
                 OR (${chRankExpr} = (SELECT ch_rank FROM start_seq) AND r.seq >= (SELECT seq FROM start_seq))
               )
             ORDER BY ch_rank ASC, r.seq ASC
             LIMIT $3
           )
           SELECT t.*, r.invoice_no, i.filename AS import_filename, i.imported_at AS import_imported_at
           FROM page p
           JOIN invoice_registry r ON r.order_id = p.order_id
           JOIN transactions t ON t.external_id = p.order_id AND ${BILLABLE_ORDER_OR_COMPENSATION_SQL}
           LEFT JOIN imports i ON i.id = t.import_id
           ORDER BY p.ch_rank ASC, p.seq ASC`,
          [yymm, batchStartIdx + 1, batchSize],
          db,
        )
      : [];

  const orders = await enrichTransactionsWithOms(rows.map(mapTransaction), db);

  return {
    date,
    billableTotalCount,
    tiktokOrdersCount,
    shopeeOrdersCount,
    facebookOrdersCount,
    lazadaOrdersCount,
    lineOrdersCount,
    otherOrdersCount,
    compensationOrdersCount,
    channelFilteredCount,
    linkedOrdersCount: channelFilteredCount,
    unlinkedOrdersCount: 0,
    effectiveLinkFilter: "linked",
    totalFilteredCount: channelFilteredCount,
    batchSize,
    batchCount,
    currentBatch,
    batchStartIdx,
    batchEndIdx,
    missingOmsDates: [],
    orders,
  };
}

export type BillSortKey =
  | "latest"
  | "oldest"
  | "payout_desc"
  | "payout_asc"
  | "income_desc"
  | "income_asc"
  | "fee_desc"
  | "fee_asc"
  | "shipping_desc"
  | "shipping_asc";

export type BillShippingFilterKey = "all" | "profit" | "even" | "loss" | "diff";

export const BILL_SHIPPING_SQL: Record<BillShippingFilterKey, string> = {
  all: "TRUE",
  profit: "(t.shipping_positive + t.shipping_negative) > 0",
  even: "ROUND((t.shipping_positive + t.shipping_negative)::numeric, 2) = 0 AND (t.shipping_positive > 0 OR t.shipping_negative < 0)",
  loss: "(t.shipping_positive + t.shipping_negative) < 0",
  diff: "ROUND((t.shipping_positive + t.shipping_negative)::numeric, 2) <> 0",
};

const BILL_SORT_SQL: Record<BillSortKey, string> = {
  latest: `t.paid_date DESC, ${ORDER_LINK_PRIORITY_SQL} ASC, t.external_id DESC`,
  oldest: `t.paid_date ASC, ${ORDER_LINK_PRIORITY_SQL} ASC, t.external_id ASC`,
  payout_desc: `t.payout DESC, t.paid_date DESC, t.external_id DESC`,
  payout_asc: `t.payout ASC, t.paid_date DESC, t.external_id DESC`,
  income_desc: `t.income DESC, t.paid_date DESC, t.external_id DESC`,
  income_asc: `t.income ASC, t.paid_date DESC, t.external_id DESC`,
  fee_desc: `ABS(t.fee_total) DESC, t.paid_date DESC, t.external_id DESC`,
  fee_asc: `ABS(t.fee_total) ASC, t.paid_date DESC, t.external_id DESC`,
  shipping_desc: `(t.shipping_positive + t.shipping_negative) DESC, t.paid_date DESC, t.external_id DESC`,
  shipping_asc: `(t.shipping_positive + t.shipping_negative) ASC, t.paid_date DESC, t.external_id DESC`,
};

const BILL_CATEGORY_SQL: Record<BillCategoryKey, string> = {
  // บิล TikTok ที่ยังรอไฟล์รายได้ไม่มียอดเงิน แต่ยังนับเป็นบิลขายปกติ (ขายแล้ว รอเงินโอน)
  normal: `((t.is_order = 1 AND t.income > 0 AND t.payout > 0) OR ${BILLABLE_COMPENSATION_SQL} OR ${PENDING_TIKTOK_BILL_SQL})`,
  refund_fee: `t.is_order = 1 AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) AND ${ORDER_LINK_PRIORITY_SQL} <> 3`,
  zero: `t.is_order = 1 AND NOT ${PENDING_TIKTOK_BILL_SQL} AND (NOT (t.income > 0 AND t.payout > 0) AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0))) AND ${ORDER_LINK_PRIORITY_SQL} <> 3`,
};

export async function listBills(
  options: {
    date?: string;
    createdDate?: string;
    q?: string;
    channel?: string;
    shop?: string;
    status?: "all" | "ok" | "mismatch";
    linkStatus?: BillLinkStatusKey;
    category?: BillCategoryKey;
    shipping?: BillShippingFilterKey;
    sort?: BillSortKey;
    page?: number;
    pageSize?: number;
  } = {},
  db?: Queryable,
): Promise<BillListResult> {
  const date = (options.date ?? "").trim().slice(0, 32);
  const createdDate = (options.createdDate ?? "").trim().slice(0, 32);
  const q = escapeLikePattern(options.q ?? "");
  const channel = (options.channel ?? "all").trim().slice(0, 32);
  const activeShop = (options.shop ?? "all").trim().slice(0, 64);
  const status = options.status ?? "all";
  const linkStatus = options.linkStatus ?? "all";
  const shipping: BillShippingFilterKey =
    options.shipping && options.shipping in BILL_SHIPPING_SQL
      ? options.shipping
      : "all";
  const category: BillCategoryKey =
    options.category && options.category in BILL_CATEGORY_SQL
      ? options.category
      : "normal";
  const sortKey: BillSortKey =
    options.sort && options.sort in BILL_SORT_SQL ? options.sort : "latest";
  const orderBySql = BILL_SORT_SQL[sortKey];
  const pageSize = Math.min(500, Math.max(10, options.pageSize ?? 20));
  const page = Math.max(1, options.page ?? 1);
  const baseClausesWithoutShop = [
    BILLABLE_ORDER_OR_COMPENSATION_SQL,
    // Shopee 3-file flow: ออเดอร์ Shopee ที่ยังไม่มีไฟล์รายได้ Shopee ไม่นับเป็นบิล
    EXCLUDE_PENDING_SHOPEE_BILL_SQL,
    "t.channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')",
  ];
  const baseParamsWithoutShop: unknown[] = [];
  const isMonthFilter = /^\d{4}-\d{2}$/.test(date);
  const isYearFilter = /^\d{4}$/.test(date);

  if (date) {
    if (isMonthFilter || isYearFilter) {
      baseClausesWithoutShop.push(`t.paid_date LIKE $${baseParamsWithoutShop.length + 1}`);
      baseParamsWithoutShop.push(`${date}-%`);
    } else {
      baseClausesWithoutShop.push(`t.paid_date = $${baseParamsWithoutShop.length + 1}`);
      baseParamsWithoutShop.push(date);
    }
  }
  if (createdDate) {
    const isCreatedMonthFilter = /^\d{4}-\d{2}$/.test(createdDate);
    const isCreatedYearFilter = /^\d{4}$/.test(createdDate);
    if (isCreatedMonthFilter || isCreatedYearFilter) {
      baseClausesWithoutShop.push(
        `COALESCE(NULLIF(t.created_date, ''), t.paid_date) LIKE $${baseParamsWithoutShop.length + 1}`,
      );
      baseParamsWithoutShop.push(`${createdDate}-%`);
    } else {
      baseClausesWithoutShop.push(
        `COALESCE(NULLIF(t.created_date, ''), t.paid_date) = $${baseParamsWithoutShop.length + 1}`,
      );
      baseParamsWithoutShop.push(createdDate);
    }
  }
  if (q) {
    baseClausesWithoutShop.push(
      `(t.external_id || ' ' || COALESCE(t.order_code, '') || ' ' || COALESCE(t.product_detail, '')) ILIKE $${baseParamsWithoutShop.length + 1} ESCAPE '\\'`,
    );
    baseParamsWithoutShop.push(`%${q}%`);
  }
  if (status === "ok") {
    baseClausesWithoutShop.push(
      `ABS(COALESCE((t.checks_json->>'incomeDiff')::numeric, 0)) < 0.01 AND ABS(COALESCE((t.checks_json->>'feeDiff')::numeric, 0)) < 0.01 AND ABS(COALESCE((t.checks_json->>'payoutDiff')::numeric, 0)) < 0.01`,
    );
  } else if (status === "mismatch") {
    baseClausesWithoutShop.push(
      `(ABS(COALESCE((t.checks_json->>'incomeDiff')::numeric, 0)) >= 0.01 OR ABS(COALESCE((t.checks_json->>'feeDiff')::numeric, 0)) >= 0.01 OR ABS(COALESCE((t.checks_json->>'payoutDiff')::numeric, 0)) >= 0.01)`,
    );
  }

  const baseClauses = [...baseClausesWithoutShop];
  const baseParams = [...baseParamsWithoutShop];
  if (activeShop && activeShop !== "all") {
    if (activeShop === "รอผูกไฟล์ร้านค้า" || activeShop === "อื่นๆ") {
      baseClauses.push(
        `(t.shop_name IS NULL OR t.shop_name = '' OR t.shop_name = 'อื่นๆ' OR t.shop_name = 'รอผูกไฟล์ร้านค้า')`,
      );
    } else {
      baseClauses.push(`t.shop_name = $${baseParams.length + 1}`);
      baseParams.push(activeShop);
    }
  }

  const baseWhere = baseClauses.join(" AND ");
  const clausesWithoutLinkAndCat = [...baseClauses];
  const paramsWithoutLink = [...baseParams];
  if (
    channel === "TikTok" ||
    channel === "Shopee" ||
    channel === "Facebook" ||
    channel === "Lazada" ||
    channel === "LINE" ||
    channel === "Other"
  ) {
    clausesWithoutLinkAndCat.push(
      `t.channel = $${paramsWithoutLink.length + 1}`,
    );
    paramsWithoutLink.push(channel);
  }
  const whereWithoutLinkAndCat = clausesWithoutLinkAndCat.join(" AND ");

  const chMatchSql =
    channel === "Shopee"
      ? "t.channel = 'Shopee'"
      : channel === "Facebook"
        ? "t.channel = 'Facebook'"
        : channel === "Lazada" ? "t.channel = 'Lazada'" : channel === "LINE"
          ? "t.channel = 'LINE'"
          : channel === "Other"
            ? "t.channel = 'Other'"
            : channel === "TikTok"
              ? "t.channel = 'TikTok'"
              : "TRUE";

  const LINE_HAS_ACC_SQL = `EXISTS (
    SELECT 1 FROM oms_orders oa
    WHERE oa.order_uid = t.oms_order_uid AND oa.accounting_import_id IS NOT NULL
  )`;

  const LINE_PENDING_ACC_SQL = `(t.channel IN ('LINE', 'Facebook') AND ${ORDER_LINK_PRIORITY_SQL} <> 3 AND NOT ${LINE_HAS_ACC_SQL})`;

  const LINE_MISMATCH_SQL = `(t.channel IN ('LINE', 'Facebook') AND ${LINE_HAS_ACC_SQL} AND ${ORDER_LINK_PRIORITY_SQL} = 0 AND EXISTS (
    SELECT 1 FROM oms_order_items oi
    WHERE oi.order_uid = t.oms_order_uid
    GROUP BY oi.order_uid
    HAVING ABS(t.income - MAX(oi.order_sales_amount)) >= 0.01
  ))`;

  const LINE_ORDERS_ONLY_SQL = `(t.channel IN ('LINE', 'Facebook') AND ${ORDER_LINK_PRIORITY_SQL} <> 3 AND ${LINE_HAS_ACC_SQL} AND (${ORDER_LINK_PRIORITY_SQL} = 1 OR COALESCE(t.product_detail, '') LIKE 'CLEARANCE · %'))`;

  const linkConditionSql =
    linkStatus === "no_price"
      ? `${ORDER_LINK_PRIORITY_SQL} = 3`
      : linkStatus === "all_fb"
        ? "TRUE"
        : linkStatus === "compensation"
          ? BILLABLE_COMPENSATION_SQL
          : linkStatus === "shopee_negative"
            ? `t.channel = 'Shopee' AND t.payout < 0`
            : linkStatus === "shopee_zero"
              ? `t.channel = 'Shopee' AND t.payout = 0`
              : linkStatus === "line_mismatch"
                ? LINE_MISMATCH_SQL
                : linkStatus === "line_pending_acc"
                  ? LINE_PENDING_ACC_SQL
                  : linkStatus === "linked"
                    ? channel === "Shopee"
                      ? `${ORDER_LINK_PRIORITY_SQL} = 0 AND t.payout > 0`
                      : channel === "LINE" || channel === "Facebook"
                        ? `${ORDER_LINK_PRIORITY_SQL} = 0 AND ${LINE_HAS_ACC_SQL} AND NOT ${LINE_MISMATCH_SQL} AND NOT ${LINE_ORDERS_ONLY_SQL}`
                        : `${ORDER_LINK_PRIORITY_SQL} = 0`
                    : linkStatus === "oms_only"
                      ? channel === "LINE" || channel === "Facebook"
                        ? LINE_ORDERS_ONLY_SQL
                        : `${ORDER_LINK_PRIORITY_SQL} = 1`
                      : linkStatus === "unlinked"
                        ? `${ORDER_LINK_PRIORITY_SQL} = 2`
                        : linkStatus === "missing_items"
                          ? `${ORDER_LINK_PRIORITY_SQL} = 4`
                          : q || category === "refund_fee"
                            ? "TRUE"
                            : `${ORDER_LINK_PRIORITY_SQL} <> 3`;

  const dsParams: unknown[] = [];
  let dsWhere = "";
  if (date) {
    if (isMonthFilter || isYearFilter) {
      dsWhere = "WHERE paid_date LIKE $1";
      dsParams.push(`${date}-%`);
    } else {
      dsWhere = "WHERE paid_date = $1";
      dsParams.push(date);
    }
  }

  // Breakdown of non-order transactions (is_order = 0: platform/logistics compensations vs GMV ad deductions & adjustments)
  const nonOrderClauses: string[] = ["t.is_order = 0"];
  const nonOrderParams: unknown[] = [];
  if (date) {
    if (isMonthFilter || isYearFilter) {
      nonOrderClauses.push(`t.paid_date LIKE $${nonOrderParams.length + 1}`);
      nonOrderParams.push(`${date}-%`);
    } else {
      nonOrderClauses.push(`t.paid_date = $${nonOrderParams.length + 1}`);
      nonOrderParams.push(date);
    }
  }
  if (activeShop && activeShop !== "all") {
    if (activeShop === "รอผูกไฟล์ร้านค้า" || activeShop === "อื่นๆ") {
      nonOrderClauses.push(
        `(t.shop_name IS NULL OR t.shop_name = '' OR t.shop_name = 'อื่นๆ' OR t.shop_name = 'รอผูกไฟล์ร้านค้า')`,
      );
    } else {
      nonOrderClauses.push(`t.shop_name = $${nonOrderParams.length + 1}`);
      nonOrderParams.push(activeShop);
    }
  }
  const VALID_CHANNELS = ["TikTok", "Shopee", "Facebook", "Lazada", "LINE", "Other"];
  const channelFilterActive = channel !== "all" && VALID_CHANNELS.includes(channel);
  if (channelFilterActive) {
    nonOrderClauses.push(`t.channel = $${nonOrderParams.length + 1}`);
    nonOrderParams.push(channel);
  }

  const showSettlementTotals =
    category === "normal" &&
    linkStatus === "all" &&
    status === "all" &&
    shipping === "all" &&
    !q &&
    !createdDate;
  const settlementClauses: string[] = [
    "t.channel IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')",
  ];
  const settlementParams: unknown[] = [];
  if (date) {
    if (isMonthFilter || isYearFilter) {
      settlementClauses.push(`t.paid_date LIKE $${settlementParams.length + 1}`);
      settlementParams.push(`${date}-%`);
    } else {
      settlementClauses.push(`t.paid_date = $${settlementParams.length + 1}`);
      settlementParams.push(date);
    }
  }
  if (activeShop && activeShop !== "all") {
    if (activeShop === "รอผูกไฟล์ร้านค้า" || activeShop === "อื่นๆ") {
      settlementClauses.push(
        `(t.shop_name IS NULL OR t.shop_name = '' OR t.shop_name = 'อื่นๆ' OR t.shop_name = 'รอผูกไฟล์ร้านค้า')`,
      );
    } else {
      settlementClauses.push(`t.shop_name = $${settlementParams.length + 1}`);
      settlementParams.push(activeShop);
    }
  }
  if (channelFilterActive) {
    settlementClauses.push(`t.channel = $${settlementParams.length + 1}`);
    settlementParams.push(channel);
  }
  const settlementWhere = settlementClauses.join(" AND ");

  // Run daily_summaries, non-positive covering index scan, no-price exchange order scan, and nonOrderRows in parallel.
  // Importantly, nonPosRow and noPriceRow query baseWhere (across all channels) so channel counts
  // are never zeroed out when a single channel tab is selected.
  const [dsRow, nonPosRow, noPriceRow, nonOrderRows, settlementRow] = await Promise.all([
    queryOne<Record<string, unknown>>(
      `SELECT
         COALESCE(SUM(order_count), 0) AS order_count,
         COALESCE(SUM(order_count), 0) AS all_count,
         COALESCE(SUM(linked_count), 0) AS linked_count,
         COALESCE(SUM(oms_only_count), 0) AS oms_only_count,
         COALESCE(SUM(unlinked_count), 0) AS unlinked_count,
         ROUND(COALESCE(SUM(order_income), 0)::numeric, 2) AS order_income,
         ROUND(COALESCE(SUM(order_fees), 0)::numeric, 2) AS order_fees,
         ROUND(COALESCE(SUM(order_payout), 0)::numeric, 2) AS order_payout,
         ROUND(COALESCE(SUM(shipping_positive), 0)::numeric, 2) AS shipping_positive,
         ROUND(COALESCE(SUM(shipping_negative), 0)::numeric, 2) AS shipping_negative,
         COALESCE(SUM(other_count), 0) AS other_count,
         ROUND(COALESCE(SUM(other_payout), 0)::numeric, 2) AS other_payout,
         ROUND(COALESCE(SUM(total_payout), 0)::numeric, 2) AS total_payout,
         COALESCE(SUM(tiktok_count), 0) AS tiktok_count,
         COALESCE(SUM(shopee_count), 0) AS shopee_count,
         COALESCE(SUM(facebook_count), 0) AS facebook_count,
         COALESCE(SUM(lazada_count), 0) AS lazada_count,
         COALESCE(SUM(line_count), 0) AS line_count,
         COALESCE(SUM(other_channel_count), 0) AS other_channel_count,
         COALESCE(SUM(compensation_count), 0) AS compensation_count,
         MIN(paid_date) AS min_paid_date,
         MAX(paid_date) AS max_paid_date,
         COUNT(*) AS distinct_dates
       FROM daily_summaries
       ${dsWhere}`,
      dsParams,
      db,
    ),
    queryOne<Record<string, unknown>>(
      `SELECT
         COUNT(*) AS non_pos_all_channels,
         SUM(CASE WHEN ${chMatchSql} THEN 1 ELSE 0 END) AS non_pos_all,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.income ELSE 0 END), 0)::numeric, 2) AS non_pos_income,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.fee_total ELSE 0 END), 0)::numeric, 2) AS non_pos_fees,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.payout ELSE 0 END), 0)::numeric, 2) AS non_pos_payout,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.shipping_positive ELSE 0 END), 0)::numeric, 2) AS non_pos_shipping_positive,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.shipping_negative ELSE 0 END), 0)::numeric, 2) AS non_pos_shipping_negative,
         SUM(CASE WHEN t.channel = 'TikTok' THEN 1 ELSE 0 END) AS non_pos_tiktok,
         SUM(CASE WHEN t.channel = 'Shopee' THEN 1 ELSE 0 END) AS non_pos_shopee,
         SUM(CASE WHEN t.channel = 'Facebook' THEN 1 ELSE 0 END) AS non_pos_fb,
         SUM(CASE WHEN t.channel = 'Lazada' THEN 1 ELSE 0 END) AS non_pos_lazada,
         SUM(CASE WHEN t.channel = 'LINE' THEN 1 ELSE 0 END) AS non_pos_line,
         SUM(CASE WHEN t.channel = 'Other' THEN 1 ELSE 0 END) AS non_pos_other,
         SUM(CASE WHEN (${chMatchSql}) AND ${ORDER_LINK_PRIORITY_SQL} = 0 THEN 1 ELSE 0 END) AS non_pos_linked,
         SUM(CASE WHEN (${chMatchSql}) AND ${ORDER_LINK_PRIORITY_SQL} = 1 THEN 1 ELSE 0 END) AS non_pos_oms_only,
         SUM(CASE WHEN (${chMatchSql}) AND ${ORDER_LINK_PRIORITY_SQL} = 2 THEN 1 ELSE 0 END) AS non_pos_unlinked,
         SUM(CASE WHEN (${chMatchSql}) AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS refund_fee_count,
         ROUND(COALESCE(SUM(CASE WHEN (${chMatchSql}) AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN t.payout ELSE 0 END), 0)::numeric, 2) AS refund_fee_payout,
         SUM(CASE WHEN (${chMatchSql}) AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS zero_count,
         SUM(CASE WHEN (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS refund_fee_all_channels,
         SUM(CASE WHEN t.channel = 'TikTok' AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS refund_fee_tiktok,
         SUM(CASE WHEN t.channel = 'Shopee' AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS refund_fee_shopee,
         SUM(CASE WHEN t.channel = 'Facebook' AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS refund_fee_fb,
         SUM(CASE WHEN t.channel = 'Lazada' AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS refund_fee_lazada,
         SUM(CASE WHEN t.channel = 'LINE' AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS refund_fee_line,
         SUM(CASE WHEN t.channel = 'Other' AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS refund_fee_other,
         SUM(CASE WHEN NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS zero_all_channels,
         SUM(CASE WHEN t.channel = 'TikTok' AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS zero_tiktok,
         SUM(CASE WHEN t.channel = 'Shopee' AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS zero_shopee,
         SUM(CASE WHEN t.channel = 'Facebook' AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS zero_fb,
         SUM(CASE WHEN t.channel = 'Lazada' AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS zero_lazada,
         SUM(CASE WHEN t.channel = 'LINE' AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS zero_line,
         SUM(CASE WHEN t.channel = 'Other' AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) THEN 1 ELSE 0 END) AS zero_other
       FROM transactions t
       WHERE ${baseWhere}
         AND t.is_order = 1
         AND (t.income <= 0 OR t.payout <= 0)
         AND ${ORDER_LINK_PRIORITY_SQL} <> 3
         -- บิล TikTok ที่ยังรอไฟล์รายได้ไม่มียอดเงิน แต่ยังเป็นบิล: ห้ามถูกนับเป็น "ยอดไม่เป็นบวก" แล้วถูกหักออกจากจำนวนบิล
         AND NOT ${PENDING_TIKTOK_BILL_SQL}`,
      baseParams,
      db,
    ),
    queryOne<Record<string, unknown>>(
      `SELECT
         COUNT(*) AS no_price_all_channels,
         SUM(CASE WHEN ${chMatchSql} THEN 1 ELSE 0 END) AS no_price_all,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.income ELSE 0 END), 0)::numeric, 2) AS no_price_income,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.fee_total ELSE 0 END), 0)::numeric, 2) AS no_price_fees,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.payout ELSE 0 END), 0)::numeric, 2) AS no_price_payout,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.shipping_positive ELSE 0 END), 0)::numeric, 2) AS no_price_shipping_positive,
         ROUND(COALESCE(SUM(CASE WHEN ${chMatchSql} THEN t.shipping_negative ELSE 0 END), 0)::numeric, 2) AS no_price_shipping_negative,
         SUM(CASE WHEN t.channel = 'Facebook' THEN 1 ELSE 0 END) AS no_price_fb
       FROM transactions t
       WHERE ${baseWhere}
         AND t.income > 0
         AND ${ORDER_LINK_PRIORITY_SQL} = 3`,
      baseParams,
      db,
    ),
    query<Record<string, unknown>>(
      `SELECT t.transaction_type, COUNT(*)::int AS cnt, ROUND(SUM(t.payout)::numeric, 2) AS sum_payout, ROUND(SUM(t.fee_total)::numeric, 2) AS sum_fees
       FROM transactions t
       WHERE ${nonOrderClauses.join(" AND ")}
       GROUP BY t.transaction_type
       ORDER BY sum_payout DESC`,
      nonOrderParams,
      db,
    ),
    showSettlementTotals
      ? queryOne<Record<string, unknown>>(
          `SELECT
             ROUND(COALESCE(SUM(t.payout), 0)::numeric, 2) AS net_payout,
             ROUND(COALESCE(SUM(CASE WHEN t.is_order = 1 THEN t.payout ELSE 0 END), 0)::numeric, 2) AS order_payout,
             ROUND(COALESCE(SUM(CASE WHEN t.is_order = 0 THEN t.payout ELSE 0 END), 0)::numeric, 2) AS other_payout,
             ROUND(COALESCE(SUM(CASE WHEN t.is_order = 1 AND t.income > 0 AND t.payout > 0 AND t.link_priority <> 3 THEN t.payout ELSE 0 END), 0)::numeric, 2) AS normal_order_payout,
             COUNT(*) FILTER (WHERE t.is_order = 1 AND t.income > 0 AND t.payout > 0 AND t.link_priority <> 3)::int AS normal_order_count,
             ROUND(COALESCE(SUM(CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN t.payout ELSE 0 END), 0)::numeric, 2) AS compensation_payout,
             COUNT(*) FILTER (WHERE ${BILLABLE_COMPENSATION_SQL})::int AS compensation_count,
             ROUND(COALESCE(SUM(CASE WHEN t.is_order = 1 AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) AND t.link_priority <> 3 THEN t.payout ELSE 0 END), 0)::numeric, 2) AS refund_payout,
             COUNT(*) FILTER (WHERE t.is_order = 1 AND (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) AND t.link_priority <> 3)::int AS refund_count,
             ROUND(COALESCE(SUM(CASE WHEN t.is_order = 1 AND NOT ${PENDING_TIKTOK_BILL_SQL} AND NOT (t.income > 0 AND t.payout > 0) AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) AND t.link_priority <> 3 THEN t.payout ELSE 0 END), 0)::numeric, 2) AS zero_payout,
             COUNT(*) FILTER (WHERE t.is_order = 1 AND NOT ${PENDING_TIKTOK_BILL_SQL} AND NOT (t.income > 0 AND t.payout > 0) AND NOT (t.income < 0 OR t.payout < 0 OR (t.income <= 0 AND t.fee_total < 0)) AND t.link_priority <> 3)::int AS zero_count,
             ROUND(COALESCE(SUM(CASE WHEN t.is_order = 1 AND t.link_priority = 3 THEN t.payout ELSE 0 END), 0)::numeric, 2) AS no_price_payout,
             COUNT(*) FILTER (WHERE t.is_order = 1 AND t.link_priority = 3)::int AS no_price_count
           FROM transactions t
           WHERE ${settlementWhere}`,
          settlementParams,
          db,
        )
      : Promise.resolve(null),
  ]);

  const nonOrderBreakdown: NonOrderTransactionBreakdownItem[] = nonOrderRows.map((r) => ({
    transactionType: String(r.transaction_type ?? ""),
    count: Number(r.cnt ?? 0),
    payout: Number(r.sum_payout ?? 0),
  }));
  let compensationCountFromBreakdown = 0;
  let compensationPayoutFromBreakdown = 0;
  let compensationFeesFromBreakdown = 0;
  let otherDeductionCountFromBreakdown = 0;
  let otherDeductionPayoutFromBreakdown = 0;
  for (let idx = 0; idx < nonOrderBreakdown.length; idx++) {
    const item = nonOrderBreakdown[idx]!;
    const rawRow = nonOrderRows[idx];
    const itemFees = Number(rawRow?.sum_fees ?? 0);
    if (isCompensationTransactionType(item.transactionType) && item.payout > 0) {
      compensationCountFromBreakdown += item.count;
      compensationPayoutFromBreakdown = round2(compensationPayoutFromBreakdown + item.payout);
      compensationFeesFromBreakdown = round2(compensationFeesFromBreakdown + itemFees);
    } else {
      otherDeductionCountFromBreakdown += item.count;
      otherDeductionPayoutFromBreakdown = round2(otherDeductionPayoutFromBreakdown + item.payout);
    }
  }

  const nonPosAll = Number(nonPosRow?.non_pos_all ?? 0);
  const nonPosAllChannels = Number(
    nonPosRow?.non_pos_all_channels ?? nonPosRow?.non_pos_all ?? 0,
  );
  const nonPosLinked = Number(nonPosRow?.non_pos_linked ?? 0);
  const nonPosOmsOnly = Number(nonPosRow?.non_pos_oms_only ?? 0);
  const nonPosUnlinked = Number(nonPosRow?.non_pos_unlinked ?? 0);
  const noPriceAllChannels = Number(noPriceRow?.no_price_all_channels ?? 0);
  const noPriceAll = Number(noPriceRow?.no_price_all ?? 0);
  const noPriceFb = Number(noPriceRow?.no_price_fb ?? 0);

  const clausesWithoutLink = [
    ...clausesWithoutLinkAndCat,
    BILL_CATEGORY_SQL[category],
    ...(shipping !== "all" ? [BILL_SHIPPING_SQL[shipping]] : []),
  ];
  const whereWithoutLink = clausesWithoutLink.join(" AND ");
  const dsCompensationCount = Number(dsRow?.compensation_count ?? 0);
  const effectiveCompensationCount =
    compensationCountFromBreakdown || dsCompensationCount;
  const canUseFastLinkCounts =
    category === "normal" &&
    !q &&
    !createdDate &&
    status === "all" &&
    channel === "all" &&
    shipping === "all" &&
    activeShop === "all";
  let fastLinkStatsRow: Record<string, unknown> | null = null;
  if (canUseFastLinkCounts && dsRow) {
    const allCountFromDs = Number(dsRow.all_count ?? dsRow.order_count ?? 0);
    const totalFromSummaries =
      Number(dsRow.linked_count ?? 0) +
      Number(dsRow.oms_only_count ?? 0) +
      Number(dsRow.unlinked_count ?? 0);
    if (
      allCountFromDs > 0 &&
      (totalFromSummaries === allCountFromDs ||
        totalFromSummaries + noPriceAllChannels === allCountFromDs)
    ) {
      const effectiveBillableCount =
        totalFromSummaries + noPriceAllChannels === allCountFromDs
          ? totalFromSummaries
          : allCountFromDs - noPriceAllChannels;
      const effectiveLinkedFromDs =
        totalFromSummaries + noPriceAllChannels === allCountFromDs
          ? Number(dsRow.linked_count ?? 0)
          : Number(dsRow.linked_count ?? 0) - noPriceAllChannels;
      fastLinkStatsRow = {
        all_count: Math.max(0, effectiveBillableCount - nonPosAll) + effectiveCompensationCount,
        all_with_no_price_count: Math.max(0, allCountFromDs - nonPosAll) + effectiveCompensationCount,
        linked_count: Math.max(0, effectiveLinkedFromDs - nonPosLinked) + effectiveCompensationCount,
        oms_only_count: Math.max(
          0,
          Number(dsRow.oms_only_count ?? 0) - nonPosOmsOnly,
        ),
        unlinked_count: Math.max(
          0,
          Number(dsRow.unlinked_count ?? 0) - nonPosUnlinked,
        ),
        no_price_count: noPriceAll,
        missing_items_count: 0,
        compensation_count: effectiveCompensationCount,
      };
    }
  }

  const clauses =
    linkStatus === "no_price"
      ? [
          ...clausesWithoutLinkAndCat,
          "t.income > 0",
          linkConditionSql,
          ...(shipping !== "all" ? [BILL_SHIPPING_SQL[shipping]] : []),
        ]
      : linkStatus === "all_fb"
        ? [
            ...clausesWithoutLinkAndCat,
            `(${BILL_CATEGORY_SQL[category]} OR ${ORDER_LINK_PRIORITY_SQL} = 3)`,
            ...(shipping !== "all" ? [BILL_SHIPPING_SQL[shipping]] : []),
          ]
        : [...clausesWithoutLink, linkConditionSql];
  const params = [...paramsWithoutLink];
  const where = clauses.join(" AND ");

  // Fast Path for Billion-Row Scale: read counts, totals, channelCounts, and dateScope from pre-aggregated daily_summaries
  const isUnfilteredBase =
    !q &&
    !createdDate &&
    status === "all" &&
    activeShop === "all";
  const canUseFastSummary =
    category === "normal" &&
    isUnfilteredBase &&
    linkStatus === "all" &&
    shipping === "all" &&
    activeShop === "all";
  let fastSummaryUsed = false;
  let total = 0;
  let summaryIncome = 0;
  let summaryFees = 0;
  let summaryPayout = 0;
  let summaryShippingPositive = 0;
  let summaryShippingNegative = 0;
  let minPaidDate: string | null = null;
  let maxPaidDate: string | null = null;
  let distinctDates = 0;
  const channelCounts: Record<string, number> = {
    all: 0,
    TikTok: 0,
    Shopee: 0,
    Facebook: 0,
    Lazada: 0,
    LINE: 0,
    Other: 0,
  };
  let channelCountsResolved = false;

  const dsOrderCount = Number(dsRow?.order_count ?? 0);
  const dsTikTokCount = Number(dsRow?.tiktok_count ?? 0);
  const dsShopeeCount = Number(dsRow?.shopee_count ?? 0);
  const dsFacebookCount = Number(dsRow?.facebook_count ?? 0);
  const dsLazadaCount = Number(dsRow?.lazada_count ?? 0);
  const dsLineCount = Number(dsRow?.line_count ?? 0);
  const dsOtherChannelCount = Number(dsRow?.other_channel_count ?? 0);
  const rawTikTokFromDs =
    dsTikTokCount > 0 || dsShopeeCount > 0 || dsFacebookCount > 0 || dsLazadaCount > 0 || dsLineCount > 0 || dsOtherChannelCount > 0
      ? dsTikTokCount
      : dsOrderCount;
  const normalAllFromDs =
    Math.max(0, dsOrderCount - nonPosAllChannels - noPriceAllChannels) +
    effectiveCompensationCount;
  const normalTikTokFromDs =
    Math.max(0, rawTikTokFromDs - Number(nonPosRow?.non_pos_tiktok ?? 0)) +
    effectiveCompensationCount;
  const normalShopeeFromDs = Math.max(
    0,
    dsShopeeCount - Number(nonPosRow?.non_pos_shopee ?? 0),
  );
  const normalFacebookFromDs = Math.max(
    0,
    dsFacebookCount - Number(nonPosRow?.non_pos_fb ?? 0) - noPriceFb,
  );
  const normalLazadaFromDs = Math.max(0, dsLazadaCount - Number(nonPosRow?.non_pos_lazada ?? 0));
  const normalLineFromDs = Math.max(
    0,
    dsLineCount - Number(nonPosRow?.non_pos_line ?? 0),
  );
  const normalOtherFromDs = Math.max(
    0,
    dsOtherChannelCount - Number(nonPosRow?.non_pos_other ?? 0),
  );

  // Channel counts belong to the parent hierarchy (Category + Date/Search/Status)
  // and must NEVER be filtered by the child linkStatus filter.
  if (category === "refund_fee") {
    channelCounts.all = Number(nonPosRow?.refund_fee_all_channels ?? 0);
    channelCounts.TikTok = Number(nonPosRow?.refund_fee_tiktok ?? 0);
    channelCounts.Shopee = Number(nonPosRow?.refund_fee_shopee ?? 0);
    channelCounts.Facebook = Number(nonPosRow?.refund_fee_fb ?? 0);
    channelCounts.Lazada = Number(nonPosRow?.refund_fee_lazada ?? 0);
    channelCounts.LINE = Number(nonPosRow?.refund_fee_line ?? 0);
    channelCounts.Other = Number(nonPosRow?.refund_fee_other ?? 0);
    channelCountsResolved = true;
  } else if (category === "zero") {
    channelCounts.all = Number(nonPosRow?.zero_all_channels ?? 0);
    channelCounts.TikTok = Number(nonPosRow?.zero_tiktok ?? 0);
    channelCounts.Shopee = Number(nonPosRow?.zero_shopee ?? 0);
    channelCounts.Facebook = Number(nonPosRow?.zero_fb ?? 0);
    channelCounts.Lazada = Number(nonPosRow?.zero_lazada ?? 0);
    channelCounts.LINE = Number(nonPosRow?.zero_line ?? 0);
    channelCounts.Other = Number(nonPosRow?.zero_other ?? 0);
    channelCountsResolved = true;
  } else if (isUnfilteredBase && dsOrderCount > 0) {
    channelCounts.all = normalAllFromDs;
    channelCounts.TikTok = normalTikTokFromDs;
    channelCounts.Shopee = normalShopeeFromDs;
    channelCounts.Facebook = normalFacebookFromDs;
    channelCounts.Lazada = normalLazadaFromDs;
    channelCounts.LINE = normalLineFromDs;
    channelCounts.Other = normalOtherFromDs;
    channelCountsResolved = true;
  }

  if (canUseFastSummary && dsOrderCount > 0 && channel === "all") {
    minPaidDate = dsRow?.min_paid_date ? String(dsRow.min_paid_date) : null;
    maxPaidDate = dsRow?.max_paid_date ? String(dsRow.max_paid_date) : null;
    distinctDates = Number(dsRow?.distinct_dates ?? 0);
    fastSummaryUsed = true;
    total = normalAllFromDs;
    summaryIncome = Number(
      (
        Number(dsRow?.order_income ?? 0) -
        Number(nonPosRow?.non_pos_income ?? 0) -
        Number(noPriceRow?.no_price_income ?? 0) +
        compensationPayoutFromBreakdown
      ).toFixed(2),
    );
    summaryFees = Number(
      (
        Number(dsRow?.order_fees ?? 0) -
        Number(nonPosRow?.non_pos_fees ?? 0) -
        Number(noPriceRow?.no_price_fees ?? 0) +
        compensationFeesFromBreakdown
      ).toFixed(2),
    );
    summaryPayout = Number(
      (
        Number(dsRow?.order_payout ?? 0) -
        Number(nonPosRow?.non_pos_payout ?? 0) -
        Number(noPriceRow?.no_price_payout ?? 0) +
        compensationPayoutFromBreakdown
      ).toFixed(2),
    );
    summaryShippingPositive = Number(
      (
        Number(dsRow?.shipping_positive ?? 0) -
        Number(nonPosRow?.non_pos_shipping_positive ?? 0) -
        Number(noPriceRow?.no_price_shipping_positive ?? 0)
      ).toFixed(2),
    );
    summaryShippingNegative = Number(
      (
        Number(dsRow?.shipping_negative ?? 0) -
        Number(nonPosRow?.non_pos_shipping_negative ?? 0) -
        Number(noPriceRow?.no_price_shipping_negative ?? 0)
      ).toFixed(2),
    );
  }

  // Channel counts are NEVER filtered by linkStatus (parent hierarchy)
  const clausesForChannelCounts = [
    ...baseClauses,
    BILL_CATEGORY_SQL[category],
    `${ORDER_LINK_PRIORITY_SQL} <> 3`,
  ];
  const whereForChannelCounts = clausesForChannelCounts.join(" AND ");
  const lineMismatchSelectSql =
    channel === "LINE" || channel === "Facebook" || linkStatus === "line_mismatch"
      ? `SUM(CASE WHEN ${LINE_MISMATCH_SQL} THEN 1 ELSE 0 END) AS line_mismatch_count`
      : `0 AS line_mismatch_count`;
  const lineOrdersOnlySelectSql =
    channel === "LINE" || channel === "Facebook" || linkStatus === "oms_only"
      ? `SUM(CASE WHEN ${LINE_ORDERS_ONLY_SQL} THEN 1 ELSE 0 END) AS line_orders_only_count`
      : `0 AS line_orders_only_count`;
  const linePendingAccSelectSql =
    channel === "LINE" || channel === "Facebook" || linkStatus === "line_pending_acc"
      ? `SUM(CASE WHEN ${LINE_PENDING_ACC_SQL} THEN 1 ELSE 0 END) AS line_pending_acc_count`
      : `0 AS line_pending_acc_count`;
  const distinctDatesSelectSql =
    isUnfilteredBase && channel === "all" && dsOrderCount > 0
      ? `${Number(dsRow?.distinct_dates ?? 0)} AS distinct_dates`
      : `COUNT(DISTINCT NULLIF(NULLIF(t.paid_date, ''), 'unknown')) AS distinct_dates`;

  const shopCountWhere = [
    ...baseClausesWithoutShop,
    BILL_CATEGORY_SQL[category],
    `${ORDER_LINK_PRIORITY_SQL} <> 3`,
    ...(shipping !== "all" ? [BILL_SHIPPING_SQL[shipping]] : []),
  ].join(" AND ");
  const shopCountRowsPromise = query<Record<string, unknown>>(
    `SELECT COALESCE(NULLIF(t.shop_name, ''), 'รอผูกไฟล์ร้านค้า') AS shop, COUNT(*)::int AS cnt
     FROM transactions t
     WHERE ${shopCountWhere}
     GROUP BY COALESCE(NULLIF(t.shop_name, ''), 'รอผูกไฟล์ร้านค้า')`,
    baseParamsWithoutShop,
    db,
  );
  const pageIdsOrderBySql =
    q.length >= 3
      ? orderBySql.replace(/^t\.paid_date\b/, "(t.paid_date || '')")
      : orderBySql;
  const fetchPageRows = (targetPage: number) =>
    query<Record<string, unknown>>(
      `WITH page_ids AS (
         SELECT t.id
         FROM transactions t
         WHERE ${where}
         ORDER BY ${pageIdsOrderBySql}
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}
       )
       SELECT t.*, r.invoice_no, i.filename AS import_filename, i.imported_at AS import_imported_at
       FROM page_ids p
       JOIN transactions t ON t.id = p.id
       LEFT JOIN invoice_registry r ON r.order_id = t.external_id AND r.status = 'active'
       LEFT JOIN imports i ON i.id = t.import_id
       ORDER BY ${orderBySql}`,
      [...params, pageSize, (targetPage - 1) * pageSize],
      db,
    ).then((rows) => enrichTransactionsWithOms(rows.map(mapTransaction), db));
  const earlyEnrichedRowsPromise = fastSummaryUsed
    ? fetchPageRows(Math.min(page, Math.max(1, Math.ceil(total / pageSize))))
    : null;

  const [linkStatsRow, missingDatesRows, summaryRow, chStatsRow] =
    await Promise.all([
      fastLinkStatsRow
        ? Promise.resolve(fastLinkStatsRow)
        : !fastSummaryUsed && linkStatus === "all"
          ? Promise.resolve(null)
          : queryOne<Record<string, unknown>>(
              `SELECT
                 SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END) AS all_count,
                 COUNT(*) AS all_with_no_price_count,
                 SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 0 THEN 1 ELSE 0 END) AS linked_count,
                 SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 1 THEN 1 ELSE 0 END) AS oms_only_count,
                 SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 2 THEN 1 ELSE 0 END) AS unlinked_count,
                 SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 3 THEN 1 ELSE 0 END) AS no_price_count,
                 SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 4 THEN 1 ELSE 0 END) AS missing_items_count,
                 SUM(CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN 1 ELSE 0 END) AS compensation_count,
                 SUM(CASE WHEN t.channel = 'Shopee' AND t.payout > 0 THEN 1 ELSE 0 END) AS shopee_normal_count,
                 SUM(CASE WHEN t.channel = 'Shopee' AND t.payout < 0 THEN 1 ELSE 0 END) AS shopee_neg_count,
                 SUM(CASE WHEN t.channel = 'Shopee' AND t.payout = 0 THEN 1 ELSE 0 END) AS shopee_zero_count,
                 ${lineMismatchSelectSql},
                 ${lineOrdersOnlySelectSql},
                 ${linePendingAccSelectSql}
               FROM transactions t
               WHERE ${whereWithoutLink}`,
              paramsWithoutLink,
              db,
            ),
      fastLinkStatsRow && Number(fastLinkStatsRow.unlinked_count ?? 0) === 0
        ? Promise.resolve([])
        : query<{ created_date: string }>(
            `SELECT DISTINCT t.created_date
             FROM transactions t
             WHERE ${whereWithoutLink}
               AND (t.order_code IS NULL OR t.order_code = '')
               AND ${ORDER_LINK_PRIORITY_SQL} = 2
               AND t.created_date <> ''
               AND t.created_date <> 'unknown'
             ORDER BY t.created_date DESC
             LIMIT 6`,
            paramsWithoutLink,
            db,
          ),
      fastSummaryUsed
        ? Promise.resolve(null)
        : queryOne<Record<string, unknown>>(
            `SELECT COUNT(*) AS count,
                    SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END) AS all_count,
                    SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 0 THEN 1 ELSE 0 END) AS linked_count,
                    SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 1 THEN 1 ELSE 0 END) AS oms_only_count,
                    SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 2 THEN 1 ELSE 0 END) AS unlinked_count,
                    SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 3 THEN 1 ELSE 0 END) AS no_price_count,
                    SUM(CASE WHEN ${ORDER_LINK_PRIORITY_SQL} = 4 THEN 1 ELSE 0 END) AS missing_items_count,
                    SUM(CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN 1 ELSE 0 END) AS compensation_count,
                    SUM(CASE WHEN t.channel = 'Shopee' AND t.payout > 0 THEN 1 ELSE 0 END) AS shopee_normal_count,
                    SUM(CASE WHEN t.channel = 'Shopee' AND t.payout < 0 THEN 1 ELSE 0 END) AS shopee_neg_count,
                    SUM(CASE WHEN t.channel = 'Shopee' AND t.payout = 0 THEN 1 ELSE 0 END) AS shopee_zero_count,
                    ${lineMismatchSelectSql},
                    ${lineOrdersOnlySelectSql},
                    ${linePendingAccSelectSql},
                    ROUND(SUM(CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN t.payout ELSE t.income END)::numeric, 2) AS income,
                    ROUND(SUM(t.fee_total)::numeric, 2) AS fees,
                    ROUND(SUM(t.payout)::numeric, 2) AS payout,
                    ROUND(COALESCE(SUM(t.shipping_positive), 0)::numeric, 2) AS shipping_positive,
                    ROUND(COALESCE(SUM(t.shipping_negative), 0)::numeric, 2) AS shipping_negative,
                    SUM(CASE WHEN t.channel = 'TikTok' AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END) AS tiktok_count,
                    SUM(CASE WHEN t.channel = 'Shopee' AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END) AS shopee_count,
                    SUM(CASE WHEN t.channel = 'Facebook' AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END) AS facebook_count,
                    SUM(CASE WHEN t.channel = 'Lazada' AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END) AS lazada_count,
                    SUM(CASE WHEN t.channel = 'LINE' AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END) AS line_count,
                    SUM(CASE WHEN t.channel = 'Other' AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END) AS other_count,
                    MIN(NULLIF(NULLIF(t.paid_date, ''), 'unknown')) AS min_paid_date,
                    MAX(NULLIF(NULLIF(t.paid_date, ''), 'unknown')) AS max_paid_date,
                    ${distinctDatesSelectSql}
             FROM transactions t WHERE ${where}`,
            params,
            db,
          ),
      channelCountsResolved || (channel === "all" && linkStatus === "all")
        ? Promise.resolve(null)
        : queryOne<Record<string, unknown>>(
            `SELECT COUNT(*) AS all_count,
                    SUM(CASE WHEN t.channel = 'TikTok' THEN 1 ELSE 0 END) AS tiktok_count,
                    SUM(CASE WHEN t.channel = 'Shopee' THEN 1 ELSE 0 END) AS shopee_count,
                    SUM(CASE WHEN t.channel = 'Facebook' THEN 1 ELSE 0 END) AS facebook_count,
                    SUM(CASE WHEN t.channel = 'Lazada' THEN 1 ELSE 0 END) AS lazada_count,
                    SUM(CASE WHEN t.channel = 'LINE' THEN 1 ELSE 0 END) AS line_count,
                    SUM(CASE WHEN t.channel = 'Other' THEN 1 ELSE 0 END) AS other_count
             FROM transactions t WHERE ${whereForChannelCounts}`,
            baseParams,
            db,
          ),
    ]);

  const effectiveLinkStatsRow = linkStatsRow ?? summaryRow;
  const resolvedAllCount = Number(
    effectiveLinkStatsRow?.all_count ?? effectiveLinkStatsRow?.count ?? 0,
  );
  const resolvedNoPriceCount =
    category === "normal"
      ? noPriceAll || Number(effectiveLinkStatsRow?.no_price_count ?? 0)
      : 0;
  const resolvedAllWithNoPriceCount =
    resolvedAllCount + resolvedNoPriceCount;
  const resolvedLinkedCount = Number(effectiveLinkStatsRow?.linked_count ?? 0);
  const resolvedLineMismatchCount = Number(
    effectiveLinkStatsRow?.line_mismatch_count ?? 0,
  );
  const resolvedLineOrdersOnlyCount = Number(
    effectiveLinkStatsRow?.line_orders_only_count ?? 0,
  );
  const resolvedLinePendingAccCount = Number(
    effectiveLinkStatsRow?.line_pending_acc_count ?? 0,
  );
  const linkCounts: BillLinkCounts = {
    all: resolvedAllCount,
    linked: resolvedLinkedCount,
    omsOnly:
      channel === "LINE" || channel === "Facebook"
        ? resolvedLineOrdersOnlyCount
        : Number(effectiveLinkStatsRow?.oms_only_count ?? 0),
    unlinked: Number(effectiveLinkStatsRow?.unlinked_count ?? 0),
    missingItems: Number(effectiveLinkStatsRow?.missing_items_count ?? 0),
    noPrice: resolvedNoPriceCount,
    allWithNoPrice: resolvedAllWithNoPriceCount,
    compensation:
      category === "normal" && (channel === "all" || channel === "TikTok")
        ? Number(effectiveLinkStatsRow?.compensation_count ?? effectiveCompensationCount ?? 0)
        : 0,
    shopeeNormal: Number(effectiveLinkStatsRow?.shopee_normal_count ?? 0),
    shopeeNegative: Number(effectiveLinkStatsRow?.shopee_neg_count ?? 0),
    shopeeZero: Number(effectiveLinkStatsRow?.shopee_zero_count ?? 0),
    lineMatched: Math.max(
      0,
      resolvedAllCount -
        resolvedLineMismatchCount -
        resolvedLineOrdersOnlyCount -
        resolvedLinePendingAccCount,
    ),
    lineMismatch: resolvedLineMismatchCount,
    linePendingAcc: resolvedLinePendingAccCount,
    missingOmsCreatedDates: missingDatesRows.map((r) => String(r.created_date)),
  };

  if (!fastSummaryUsed) {
    total = Number(summaryRow?.count ?? 0);
    summaryIncome = Number(summaryRow?.income ?? 0);
    summaryFees = Number(summaryRow?.fees ?? 0);
    summaryPayout = Number(summaryRow?.payout ?? 0);
    summaryShippingPositive = Number(summaryRow?.shipping_positive ?? 0);
    summaryShippingNegative = Number(summaryRow?.shipping_negative ?? 0);
    minPaidDate = summaryRow?.min_paid_date ? String(summaryRow.min_paid_date) : null;
    maxPaidDate = summaryRow?.max_paid_date ? String(summaryRow.max_paid_date) : null;
    distinctDates = Number(summaryRow?.distinct_dates ?? 0);
    if (!channelCountsResolved) {
      if (chStatsRow) {
        channelCounts.all = Number(chStatsRow.all_count ?? 0);
        channelCounts.TikTok = Number(chStatsRow.tiktok_count ?? 0);
        channelCounts.Shopee = Number(chStatsRow.shopee_count ?? 0);
        channelCounts.Facebook = Number(chStatsRow.facebook_count ?? 0);
        channelCounts.Lazada = Number(chStatsRow.lazada_count ?? 0);
        channelCounts.LINE = Number(chStatsRow.line_count ?? 0);
        channelCounts.Other = Number(chStatsRow.other_count ?? 0);
      } else {
        channelCounts.all = Number(summaryRow?.all_count ?? total);
        channelCounts.TikTok = Number(summaryRow?.tiktok_count ?? total);
        channelCounts.Shopee = Number(summaryRow?.shopee_count ?? 0);
        channelCounts.Facebook = Number(summaryRow?.facebook_count ?? 0);
        channelCounts.Lazada = Number(summaryRow?.lazada_count ?? 0);
        channelCounts.LINE = Number(summaryRow?.line_count ?? 0);
        channelCounts.Other = Number(summaryRow?.other_count ?? 0);
      }
    }
  }

  // Category counts are at Level 1 (filtered by Channel + Date/Search/Status, NEVER by linkStatus)
  let normalCategoryCount = linkCounts.all;
  if (isUnfilteredBase && dsOrderCount > 0) {
    if (channel === "TikTok") {
      normalCategoryCount = normalTikTokFromDs;
    } else if (channel === "Shopee") {
      normalCategoryCount = normalShopeeFromDs;
    } else if (channel === "Facebook") {
      normalCategoryCount = normalFacebookFromDs;
    } else if (channel === "Lazada") {
      normalCategoryCount = normalLazadaFromDs;
    } else if (channel === "LINE") {
      normalCategoryCount = normalLineFromDs;
    } else if (channel === "Other") {
      normalCategoryCount = normalOtherFromDs;
    } else {
      normalCategoryCount = normalAllFromDs;
    }
  } else if (category !== "normal") {
    const clausesForNormalCount = [
      ...clausesWithoutLinkAndCat,
      BILL_CATEGORY_SQL.normal,
      `${ORDER_LINK_PRIORITY_SQL} <> 3`,
    ];
    const normalRow = await queryOne<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM transactions t WHERE ${clausesForNormalCount.join(" AND ")}`,
      paramsWithoutLink,
      db,
    );
    normalCategoryCount = Number(normalRow?.c ?? 0);
  }

  const categoryCounts: BillCategoryCounts = {
    normal: normalCategoryCount,
    refundFee: Number(nonPosRow?.refund_fee_count ?? 0),
    zero: Number(nonPosRow?.zero_count ?? 0),
    refundFeePayout: Number(nonPosRow?.refund_fee_payout ?? 0),
  };

  // Period net summary across all 3 categories for the selected channel
  const channelTotalOrderCount =
    categoryCounts.normal + categoryCounts.refundFee + categoryCounts.zero;
  const channelOtherCount = nonOrderBreakdown.reduce(
    (sum, item) => sum + item.count,
    0,
  );
  const channelOtherPayout = round2(
    nonOrderBreakdown.reduce((sum, item) => sum + item.payout, 0),
  );

  const settlementNum = (key: string) => Number(settlementRow?.[key] ?? 0);
  const settlementSummary: SettlementSummary | undefined = settlementRow
    ? {
        netPayout: settlementNum("net_payout"),
        orderPayout: settlementNum("order_payout"),
        otherPayout: settlementNum("other_payout"),
        otherCount: nonOrderBreakdown.reduce((sum, item) => sum + item.count, 0),
        normalOrderPayout: settlementNum("normal_order_payout"),
        normalOrderCount: settlementNum("normal_order_count"),
        compensationPayout: settlementNum("compensation_payout"),
        compensationCount: settlementNum("compensation_count"),
        refundPayout: settlementNum("refund_payout"),
        refundCount: settlementNum("refund_count"),
        zeroPayout: settlementNum("zero_payout"),
        zeroCount: settlementNum("zero_count"),
        noPricePayout: settlementNum("no_price_payout"),
        noPriceCount: settlementNum("no_price_count"),
      }
    : undefined;
  const channelNetOrderIncome =
    channel === "all" && isUnfilteredBase
      ? Number(dsRow?.order_income ?? 0)
      : category === "normal" && linkStatus === "all"
        ? Number(
            (
              summaryIncome -
              compensationPayoutFromBreakdown +
              Number(nonPosRow?.non_pos_income ?? 0)
            ).toFixed(2),
          )
        : Number(dsRow?.order_income ?? 0);
  const channelNetOrderFees =
    channel === "all" && isUnfilteredBase
      ? Number(dsRow?.order_fees ?? 0)
      : category === "normal" && linkStatus === "all"
        ? Number(
            (summaryFees + Number(nonPosRow?.non_pos_fees ?? 0)).toFixed(2),
          )
        : Number(dsRow?.order_fees ?? 0);
  const channelNetOrderPayout =
    channel === "all" && isUnfilteredBase
      ? Number(dsRow?.order_payout ?? 0)
      : category === "normal" && linkStatus === "all"
        ? Number(
            (
              summaryPayout -
              compensationPayoutFromBreakdown +
              Number(nonPosRow?.non_pos_payout ?? 0)
            ).toFixed(2),
          )
        : Number(dsRow?.order_payout ?? 0);

  const periodNetSummary = {
    orderCount: channelTotalOrderCount,
    orderIncome: channelNetOrderIncome,
    orderFees: channelNetOrderFees,
    orderPayout: channelNetOrderPayout,
    otherCount: channelOtherCount,
    otherPayout: channelOtherPayout,
    totalPayout: Number((channelNetOrderPayout + channelOtherPayout).toFixed(2)),
    compensationCount: compensationCountFromBreakdown,
    compensationPayout: compensationPayoutFromBreakdown,
    otherDeductionCount: otherDeductionCountFromBreakdown,
    otherDeductionPayout: otherDeductionPayoutFromBreakdown,
    nonOrderBreakdown,
  };

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, pageCount);

  // Run page rows fetch+enrichment and shopCounts query in parallel
  const [enrichedRows, shopCountRows] = await Promise.all([
    earlyEnrichedRowsPromise ?? fetchPageRows(safePage),
    shopCountRowsPromise,
  ]);

  let allShopsCount = 0;
  const shopCounts: Record<string, number> = {
    all: 0,
  };
  for (const scr of shopCountRows) {
    const sName = String(scr.shop);
    const cnt = Number(scr.cnt ?? 0);
    shopCounts[sName] = cnt;
    allShopsCount += cnt;
  }
  shopCounts.all = allShopsCount;

  return {
    rows: enrichedRows,
    total,
    page: safePage,
    pageSize,
    pageCount,
    category,
    shipping,
    categoryCounts,
    summary: {
      count: total,
      income: summaryIncome,
      fees: summaryFees,
      payout: summaryPayout,
      shippingPositive: summaryShippingPositive,
      shippingNegative: summaryShippingNegative,
      shippingNet: Number(
        (summaryShippingPositive + summaryShippingNegative).toFixed(2),
      ),
    },
    periodNetSummary,
    settlementSummary,
    dateScope: {
      minPaidDate,
      maxPaidDate,
      distinctDates,
    },
    channelCounts,
    linkCounts,
    shopCounts,
    activeShop,
  };
}

export async function getBill(
  orderId: string,
  db?: Queryable,
  // แบบ ก: ออเดอร์เดียวมีได้หลายแถวคนละวัน (ขาย/คืนเงิน) — ส่งวันที่มาด้วยเพื่อเปิดแถวที่กดจริง
  paidDate?: string | null,
): Promise<TransactionRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT t.*, r.invoice_no, i.filename AS import_filename, i.imported_at AS import_imported_at
     FROM transactions t
     LEFT JOIN invoice_registry r ON r.order_id = t.external_id AND r.status = 'active'
     LEFT JOIN imports i ON i.id = t.import_id
     WHERE (t.external_id = $1 OR t.order_code = $1)
       AND ($2::text IS NULL OR t.paid_date = $2)
       AND ${BILLABLE_ORDER_OR_COMPENSATION_SQL}
       AND COALESCE(NULLIF(t.channel, ''), 'TikTok') IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
     ORDER BY CASE WHEN t.external_id = $1 THEN 0 ELSE 1 END, t.paid_date DESC, t.id DESC LIMIT 1`,
    [orderId, paidDate ?? null],
    db,
  );
  if (!row) return null;
  const [enriched] = await enrichTransactionsWithOms([mapTransaction(row)], db);
  return enriched ?? null;
}

/**
 * แถวเดียวสำหรับเปิดป๊อปอัปดูบิล — ต้องได้ข้อมูลชุดเดียวกับที่แถวในตาราง /bills มี
 * (invoiceNo ที่จัดรูปแบบตาม settings + sellerSettings) ไม่ใช่ค่าดิบจากตาราง
 */
export async function getBillForPreview(
  orderId: string,
  db?: Queryable,
  paidDate?: string | null,
): Promise<TransactionRow | null> {
  const [row, sellerSettings] = await Promise.all([
    getBill(orderId, db, paidDate),
    getDocumentSettings(db),
  ]);
  if (!row) return null;
  return {
    ...row,
    invoiceNo: formatInvoiceNoWithPrefix(
      row.invoiceNo,
      sellerSettings.invoicePrefix,
      row.paidDate || row.createdDate,
      row.channel,
      sellerSettings.channelInvoicePrefixes,
    ),
    sellerSettings,
  };
}

export async function getInvoiceNo(
  orderId: string,
  db?: Queryable,
): Promise<string | null> {
  const row = await queryOne<{ invoice_no: string }>(
    "SELECT invoice_no FROM invoice_registry WHERE order_id = $1 AND status = 'active'",
    [orderId],
    db,
  );
  return row ? row.invoice_no : null;
}

export async function updateOrderBuyerInfo(
  orderId: string,
  input: {
    buyerName?: string | null;
    buyerTaxId?: string | null;
    buyerAddress?: string | null;
  },
  db?: Queryable,
): Promise<{
  orderId: string;
  buyerName: string | null;
  buyerTaxId: string | null;
  buyerAddress: string | null;
} | null> {
  const cleanOrderId = String(orderId ?? "").trim();
  if (!cleanOrderId) return null;

  const cleanName = (input.buyerName ?? "").trim().slice(0, 300) || null;
  const cleanTaxId = (input.buyerTaxId ?? "").trim().slice(0, 40) || null;
  const cleanAddress = (input.buyerAddress ?? "").trim().slice(0, 600) || null;

  const rows = await query<{
    external_id: string;
    buyer_name: string | null;
    buyer_tax_id: string | null;
    buyer_address: string | null;
  }>(
    `UPDATE transactions
     SET buyer_name = $2,
         buyer_tax_id = $3,
         buyer_address = $4
     WHERE id = (
       SELECT id FROM transactions
       WHERE (external_id = $1 OR order_code = $1)
         AND (is_order = 1 OR (is_order = 0 AND transaction_type IN ('การชดเชยจากแพลตฟอร์ม', 'เงินชดเชยด้านโลจิสติกส์', 'ค่าชดเชยความพึงพอใจ') AND payout > 0))
       ORDER BY CASE WHEN external_id = $1 THEN 0 ELSE 1 END, paid_date DESC, id DESC
       LIMIT 1
     )
     RETURNING external_id, buyer_name, buyer_tax_id, buyer_address`,
    [cleanOrderId, cleanName, cleanTaxId, cleanAddress],
    db,
  );

  const first = rows[0];
  if (!first) return null;
  return {
    orderId: String(first.external_id),
    buyerName: first.buyer_name ? String(first.buyer_name) : null,
    buyerTaxId: first.buyer_tax_id ? String(first.buyer_tax_id) : null,
    buyerAddress: first.buyer_address ? String(first.buyer_address) : null,
  };
}

export type SwitchableOrderChannel = "Facebook" | "LINE" | "Shopee" | "Other";

export async function updateOrderChannel(
  orderId: string,
  targetChannel: SwitchableOrderChannel,
  db?: Queryable,
): Promise<{
  orderId: string;
  orderCode: string | null;
  previousChannel: string;
  channel: SwitchableOrderChannel;
  invoiceNo: string | null;
} | null> {
  const cleanOrderId = String(orderId ?? "").trim();
  if (
    !cleanOrderId ||
    !["Facebook", "LINE", "Shopee", "Other"].includes(targetChannel)
  ) {
    return null;
  }

  const run = async (client: Queryable) => {
    const existing = await queryOne<{
      external_id: string;
      order_code: string | null;
      oms_order_uid: string | null;
      channel: string;
      paid_date: string;
      created_date: string;
      transaction_type: string;
    }>(
      `SELECT external_id, order_code, oms_order_uid, channel, paid_date, created_date, transaction_type
       FROM transactions
       WHERE (external_id = $1 OR order_code = $1)
         AND is_order = 1
       ORDER BY CASE WHEN external_id = $1 THEN 0 ELSE 1 END, paid_date DESC, id DESC
       LIMIT 1`,
      [cleanOrderId],
      client,
    );

    if (!existing) return null;

    const extId = String(existing.external_id);
    const omsUid = existing.oms_order_uid
      ? String(existing.oms_order_uid)
      : extId;
    const orderCode = existing.order_code ? String(existing.order_code) : null;
    const previousChannel = String(existing.channel || "TikTok");
    const paidDate = String(existing.paid_date || existing.created_date || "");

    if (previousChannel !== targetChannel) {
      await query(
        `UPDATE transactions
         SET channel = $2
         WHERE external_id = $1 OR (oms_order_uid IS NOT NULL AND oms_order_uid = $3)`,
        [extId, targetChannel, omsUid],
        client,
      );

      await query(
        `UPDATE oms_orders
         SET channel = $2,
             updated_at = now()
         WHERE order_uid = $1 OR matched_external_id = $3`,
        [omsUid, targetChannel, extId],
        client,
      );

      await query(
        `UPDATE oms_order_items
         SET channel = $2
         WHERE order_uid = $1`,
        [omsUid, targetChannel],
        client,
      );

      await query(
        `UPDATE invoice_registry
         SET seq = NULL
         WHERE order_id = $1 AND channel <> $2`,
        [extId, targetChannel],
        client,
      );

      const { syncMonthlyInvoiceRegistry, refreshSummaryTables } = await import(
        "./ingest/import-service"
      );
      await syncMonthlyInvoiceRegistry(client);

      const skuRows = await query<{ sku_code: string }>(
        `SELECT DISTINCT sku_code FROM oms_order_items WHERE order_uid = $1`,
        [omsUid],
        client,
      );
      const affectedSkus = skuRows
        .map((r) => String(r.sku_code ?? ""))
        .filter(Boolean);

      await refreshSummaryTables(client, {
        dates: paidDate ? [paidDate] : [],
        skus: affectedSkus,
      });
    }

    const invRow = await queryOne<{ invoice_no: string }>(
      `SELECT invoice_no FROM invoice_registry WHERE order_id = $1 AND status = 'active'`,
      [extId],
      client,
    );
    const docSettings = await getDocumentSettings(client);
    const formattedInvoiceNo = invRow?.invoice_no
      ? formatInvoiceNoWithPrefix(
          invRow.invoice_no,
          docSettings.invoicePrefix,
          paidDate,
          targetChannel,
          docSettings.channelInvoicePrefixes,
        )
      : null;

    return {
      orderId: extId,
      orderCode,
      previousChannel,
      channel: targetChannel,
      invoiceNo: formattedInvoiceNo,
    };
  };

  if (db) {
    return run(db);
  }
  return withTransaction(run);
}

export interface SkuSummaryRow {
  skuCode: string;
  productName: string;
  defaultPrice: number;
  totalQty: number;
  orderCount: number;
  grossAmount: number;
  netSalesAmount: number;
  tiktokQty: number;
  shopeeQty: number;
  facebookQty: number;
  lazadaQty: number;
  lineQty: number;
  otherQty: number;
}

export type SkuSortKey =
  | "qty_desc"
  | "qty_asc"
  | "gross_desc"
  | "gross_asc"
  | "orders_desc"
  | "orders_asc"
  | "price_desc"
  | "price_asc";

const SKU_SORT_SQL: Record<SkuSortKey, string> = {
  qty_desc: "s.total_qty DESC, s.net_sales_amount DESC, s.sku_code ASC",
  qty_asc: "s.total_qty ASC, s.net_sales_amount ASC, s.sku_code ASC",
  gross_desc: "s.gross_amount DESC, s.total_qty DESC, s.sku_code ASC",
  gross_asc: "s.gross_amount ASC, s.total_qty ASC, s.sku_code ASC",
  orders_desc: "s.order_count DESC, s.total_qty DESC, s.sku_code ASC",
  orders_asc: "s.order_count ASC, s.total_qty ASC, s.sku_code ASC",
  price_desc: "COALESCE(p.default_price, 0) DESC, s.total_qty DESC, s.sku_code ASC",
  price_asc: "COALESCE(p.default_price, 0) ASC, s.total_qty ASC, s.sku_code ASC",
};

export async function listSkuSummariesPaged(
  options: {
    page?: number;
    pageSize?: number;
    q?: string;
    date?: string;
    channel?: string;
    sort?: SkuSortKey;
  } = {},
  db?: Queryable,
): Promise<{
  rows: SkuSummaryRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  totals: {
    skuCount: number;
    totalQty: number;
    grossAmount: number;
    netSalesAmount: number;
  };
}> {
  const pageSize = Math.min(200, Math.max(10, options.pageSize ?? 20));
  const rawPage = Math.max(1, options.page ?? 1);
  const q = escapeLikePattern(options.q ?? "");
  const date = (options.date ?? "").trim().slice(0, 32);
  const channel = (options.channel ?? "all").trim().slice(0, 32);
  const sortKey: SkuSortKey =
    options.sort && options.sort in SKU_SORT_SQL ? options.sort : "qty_desc";
  const orderBySql = SKU_SORT_SQL[sortKey];

  if (date || channel !== "all") {
    const isMonthFilter = /^\d{4}-\d{2}$/.test(date);
    const isYearFilter = /^\d{4}$/.test(date);
    const isDayFilter = /^\d{4}-\d{2}-\d{2}$/.test(date);

    const itemClauses: string[] = [
      "COALESCE(NULLIF(i.channel, ''), 'TikTok') IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')",
    ];
    const itemParams: unknown[] = [];

    if (date) {
      if (isDayFilter) {
        itemClauses.push(
          `COALESCE(NULLIF(i.paid_date, ''), i.created_date) = $${itemParams.length + 1}`,
        );
        itemParams.push(date);
      } else if (isMonthFilter || isYearFilter) {
        itemClauses.push(
          `COALESCE(NULLIF(i.paid_date, ''), i.created_date) LIKE $${itemParams.length + 1}`,
        );
        itemParams.push(`${date}-%`);
      } else {
        const safeDate = escapeLikePattern(date);
        itemClauses.push(
          `COALESCE(NULLIF(i.paid_date, ''), i.created_date) LIKE $${itemParams.length + 1} ESCAPE '\\'`,
        );
        itemParams.push(`%${safeDate}%`);
      }
    }

    if (channel === "TikTok") {
      itemClauses.push("COALESCE(NULLIF(i.channel, ''), 'TikTok') = 'TikTok'");
    } else if (channel === "Shopee") {
      itemClauses.push("i.channel = 'Shopee'");
    } else if (channel === "Facebook") {
      itemClauses.push("i.channel = 'Facebook'");
    } else if (channel === "Lazada") {
      itemClauses.push("i.channel = 'Lazada'");
    } else if (channel === "LINE") {
      itemClauses.push("i.channel = 'LINE'");
    } else if (channel === "Other") {
      itemClauses.push("i.channel = 'Other'");
    }

    if (q) {
      itemClauses.push(
        `(i.sku_code ILIKE $${itemParams.length + 1} ESCAPE '\\' OR i.product_name ILIKE $${itemParams.length + 2} ESCAPE '\\')`,
      );
      itemParams.push(`%${q}%`, `%${q}%`);
    }

    const itemWhere = `WHERE ${itemClauses.join(" AND ")}`;
    const filteredCteSql = `
      WITH order_lines AS (
        SELECT
          i.*,
          COALESCE(NULLIF(i.order_uid, ''), i.order_code) AS ord_key,
          SUM(i.unit_price * i.quantity) OVER (PARTITION BY COALESCE(NULLIF(i.order_uid, ''), i.order_code)) AS order_gross_sum,
          COUNT(*) OVER (PARTITION BY COALESCE(NULLIF(i.order_uid, ''), i.order_code)) AS order_line_cnt
        FROM oms_order_items i
        ${itemWhere}
      ),
      s AS (
        SELECT
          i.sku_code,
          MAX(i.product_name) AS product_name,
          COALESCE(SUM(i.quantity), 0)::int AS total_qty,
          COUNT(DISTINCT i.ord_key)::int AS order_count,
          ROUND(COALESCE(SUM(i.unit_price * i.quantity), 0)::numeric, 2) AS gross_amount,
          ROUND(COALESCE(SUM(
            CASE
              WHEN i.order_gross_sum > 0 THEN i.order_sales_amount * (i.unit_price * i.quantity) / i.order_gross_sum
              WHEN i.order_line_cnt > 0 THEN i.order_sales_amount / i.order_line_cnt
              ELSE i.order_sales_amount
            END
          ), 0)::numeric, 2) AS net_sales_amount,
          COALESCE(SUM(CASE WHEN COALESCE(NULLIF(i.channel, ''), 'TikTok') = 'TikTok' THEN i.quantity ELSE 0 END), 0)::int AS tiktok_qty,
          COALESCE(SUM(CASE WHEN i.channel = 'Shopee' THEN i.quantity ELSE 0 END), 0)::int AS shopee_qty,
          COALESCE(SUM(CASE WHEN i.channel = 'Facebook' THEN i.quantity ELSE 0 END), 0)::int AS facebook_qty,
          COALESCE(SUM(CASE WHEN i.channel = 'Lazada' THEN i.quantity ELSE 0 END), 0)::int AS lazada_qty,
          COALESCE(SUM(CASE WHEN i.channel = 'LINE' THEN i.quantity ELSE 0 END), 0)::int AS line_qty,
          COALESCE(SUM(CASE WHEN i.channel = 'Other' THEN i.quantity ELSE 0 END), 0)::int AS other_qty
        FROM order_lines i
        GROUP BY i.sku_code
      )
    `;

    const summaryRow = await queryOne<Record<string, unknown>>(
      `${filteredCteSql}
       SELECT
         COUNT(*) AS sku_count,
         COALESCE(SUM(s.total_qty), 0) AS total_qty,
         ROUND(COALESCE(SUM(s.gross_amount), 0)::numeric, 2) AS gross_amount,
         ROUND(COALESCE(SUM(s.net_sales_amount), 0)::numeric, 2) AS net_sales_amount
       FROM s`,
      itemParams,
      db,
    );

    const total = Number(summaryRow?.sku_count ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(rawPage, pageCount);

    const rows = await query<Record<string, unknown>>(
      `${filteredCteSql}
       SELECT
         s.*,
         COALESCE(p.default_price, 0) AS default_price
       FROM s
       LEFT JOIN products p ON p.sku_code = s.sku_code
       ORDER BY ${orderBySql}
       LIMIT $${itemParams.length + 1} OFFSET $${itemParams.length + 2}`,
      [...itemParams, pageSize, (page - 1) * pageSize],
      db,
    );

    return {
      rows: rows.map((r) => ({
        skuCode: String(r.sku_code ?? ""),
        productName: String(r.product_name ?? ""),
        defaultPrice: Number(r.default_price ?? 0),
        totalQty: Number(r.total_qty ?? 0),
        orderCount: Number(r.order_count ?? 0),
        grossAmount: Number(r.gross_amount ?? 0),
        netSalesAmount: Number(r.net_sales_amount ?? 0),
        tiktokQty: Number(r.tiktok_qty ?? 0),
        shopeeQty: Number(r.shopee_qty ?? 0),
        facebookQty: Number(r.facebook_qty ?? 0),
        lazadaQty: Number(r.lazada_qty ?? 0),
        lineQty: Number(r.line_qty ?? 0),
        otherQty: Number(r.other_qty ?? 0),
      })),
      total,
      page,
      pageSize,
      pageCount,
      totals: {
        skuCount: total,
        totalQty: Number(summaryRow?.total_qty ?? 0),
        grossAmount: Number(summaryRow?.gross_amount ?? 0),
        netSalesAmount: Number(summaryRow?.net_sales_amount ?? 0),
      },
    };
  }

  const clauses: string[] = [
    "(s.tiktok_qty > 0 OR s.shopee_qty > 0 OR s.facebook_qty > 0 OR COALESCE(s.lazada_qty, 0) > 0 OR COALESCE(s.line_qty, 0) > 0 OR COALESCE(s.other_qty, 0) > 0)",
  ];
  const params: unknown[] = [];
  if (q) {
    clauses.push(
      `(s.sku_code || ' ' || s.product_name) ILIKE $${params.length + 1} ESCAPE '\\'`,
    );
    params.push(`%${q}%`);
  }
  const where = `WHERE ${clauses.join(" AND ")}`;

  const summaryRow = await queryOne<Record<string, unknown>>(
    `SELECT
       COUNT(*) AS sku_count,
       COALESCE(SUM(s.total_qty), 0) AS total_qty,
       ROUND(COALESCE(SUM(s.gross_amount), 0)::numeric, 2) AS gross_amount,
       ROUND(COALESCE(SUM(s.net_sales_amount), 0)::numeric, 2) AS net_sales_amount
     FROM sku_summaries s
     ${where}`,
    params,
    db,
  );

  const total = Number(summaryRow?.sku_count ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(rawPage, pageCount);

  const rows = await query<Record<string, unknown>>(
    `SELECT
       s.*,
       COALESCE(p.default_price, 0) AS default_price
     FROM sku_summaries s
     LEFT JOIN products p ON p.sku_code = s.sku_code
     ${where}
     ORDER BY ${orderBySql}
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
    db,
  );

  return {
    rows: rows.map((r) => ({
      skuCode: String(r.sku_code ?? ""),
      productName: String(r.product_name ?? ""),
      defaultPrice: Number(r.default_price ?? 0),
      totalQty: Number(r.total_qty ?? 0),
      orderCount: Number(r.order_count ?? 0),
      grossAmount: Number(r.gross_amount ?? 0),
      netSalesAmount: Number(r.net_sales_amount ?? 0),
      tiktokQty: Number(r.tiktok_qty ?? 0),
      shopeeQty: Number(r.shopee_qty ?? 0),
      facebookQty: Number(r.facebook_qty ?? 0),
      lazadaQty: Number(r.lazada_qty ?? 0),
      lineQty: Number(r.line_qty ?? 0),
      otherQty: Number(r.other_qty ?? 0),
    })),
    total,
    page,
    pageSize,
    pageCount,
    totals: {
      skuCount: total,
      totalQty: Number(summaryRow?.total_qty ?? 0),
      grossAmount: Number(summaryRow?.gross_amount ?? 0),
      netSalesAmount: Number(summaryRow?.net_sales_amount ?? 0),
    },
  };
}

export interface ProductStockRow {
  skuCode: string;
  productName: string;
  defaultPrice: number;
  costPrice: number;
  initialStock: number;
  stockIn: number;
  soldQty: number; // ขายในงวด/ช่วงเวลาที่เลือก (หรือตลอดกาลถ้าไม่ได้เลือก)
  totalSoldAllTime: number; // ขายสะสมตลอดกาล
  remainingStock: number; // (initialStock + stockIn) - totalSoldAllTime
  stockValue: number; // remainingStock * costPrice (0 if remainingStock <= 0)
  cogs: number; // soldQty * costPrice
  orderCount: number;
}

export type StockFilterKey =
  | "all"
  | "in_stock"
  | "low_stock"
  | "out_of_stock"
  | "negative"
  | "no_cost";

export type StockSortKey =
  | "remaining_asc"
  | "remaining_desc"
  | "qty_desc"
  | "qty_asc"
  | "stock_value_desc"
  | "stock_value_asc"
  | "cogs_desc"
  | "cogs_asc"
  | "cost_desc"
  | "cost_asc"
  | "sku_asc"
  | "sku_desc";

const STOCK_SORT_SQL: Record<StockSortKey, string> = {
  remaining_asc: "remaining_stock ASC, sold_qty DESC, sku_code ASC",
  remaining_desc: "remaining_stock DESC, sold_qty DESC, sku_code ASC",
  qty_desc: "sold_qty DESC, remaining_stock ASC, sku_code ASC",
  qty_asc: "sold_qty ASC, remaining_stock ASC, sku_code ASC",
  stock_value_desc: "stock_value DESC, remaining_stock DESC, sku_code ASC",
  stock_value_asc: "stock_value ASC, remaining_stock ASC, sku_code ASC",
  cogs_desc: "cogs DESC, sold_qty DESC, sku_code ASC",
  cogs_asc: "cogs ASC, sold_qty ASC, sku_code ASC",
  cost_desc: "cost_price DESC, sku_code ASC",
  cost_asc: "cost_price ASC, sku_code ASC",
  sku_asc: "sku_code ASC",
  sku_desc: "sku_code DESC",
};

export async function listProductStockPaged(
  options: {
    page?: number;
    pageSize?: number;
    q?: string;
    date?: string;
    channel?: string;
    stockFilter?: StockFilterKey;
    sort?: StockSortKey;
  } = {},
  db?: Queryable,
): Promise<{
  rows: ProductStockRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  totals: {
    skuCount: number;
    totalStockValue: number;
    totalRemainingUnits: number;
    totalCogs: number;
    totalSoldQty: number;
    inStockCount: number;
    lowStockCount: number;
    outOfStockCount: number;
    negativeCount: number;
    noCostCount: number;
    allCount: number;
  };
}> {
  const pageSize = Math.min(200, Math.max(10, options.pageSize ?? 20));
  const rawPage = Math.max(1, options.page ?? 1);
  const q = escapeLikePattern(options.q ?? "");
  const date = (options.date ?? "").trim().slice(0, 32);
  const channel = (options.channel ?? "all").trim().slice(0, 32);
  const stockFilter: StockFilterKey = options.stockFilter ?? "all";
  const sortKey: StockSortKey =
    options.sort && options.sort in STOCK_SORT_SQL ? options.sort : "remaining_asc";
  const orderBySql = STOCK_SORT_SQL[sortKey];

  const isFiltered = Boolean(date || (channel && channel !== "all"));

  let cteSql = "";
  const params: unknown[] = [];

  if (isFiltered) {
    const itemClauses: string[] = [
      "COALESCE(NULLIF(i.channel, ''), 'TikTok') IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')",
    ];
    if (channel !== "all") {
      params.push(channel);
      itemClauses.push(`COALESCE(NULLIF(i.channel, ''), 'TikTok') = $${params.length}`);
    }
    if (date) {
      if (/^\d{4}-\d{2}$/.test(date)) {
        params.push(date);
        itemClauses.push(`i.paid_date LIKE $${params.length} || '%'`);
      } else if (/^\d{4}$/.test(date)) {
        params.push(date);
        itemClauses.push(`i.paid_date LIKE $${params.length} || '%'`);
      } else {
        params.push(date);
        itemClauses.push(`i.paid_date = $${params.length}`);
      }
    }

    cteSql = `
      WITH period_items AS (
        SELECT
          i.sku_code,
          COALESCE(SUM(i.quantity), 0)::int AS period_sold,
          COUNT(DISTINCT i.order_uid)::int AS order_count
        FROM oms_order_items i
        WHERE ${itemClauses.join(" AND ")}
        GROUP BY i.sku_code
      ),
      all_time AS (
        SELECT sku_code, total_qty AS all_time_sold FROM sku_summaries
      ),
      base AS (
        SELECT
          p.sku_code,
          p.product_name,
          COALESCE(p.default_price, 0) AS default_price,
          COALESCE(p.cost_price, 0) AS cost_price,
          COALESCE(p.initial_stock, 0) AS initial_stock,
          COALESCE(p.stock_in, 0) AS stock_in,
          COALESCE(pi.period_sold, 0)::int AS sold_qty,
          COALESCE(at.all_time_sold, 0)::int AS total_sold_all_time,
          COALESCE(pi.order_count, 0)::int AS order_count,
          (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(at.all_time_sold, 0))::int AS remaining_stock,
          ROUND((CASE WHEN (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(at.all_time_sold, 0)) > 0
                      THEN (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(at.all_time_sold, 0)) * COALESCE(p.cost_price, 0)
                      ELSE 0 END)::numeric, 2) AS stock_value,
          ROUND((COALESCE(pi.period_sold, 0) * COALESCE(p.cost_price, 0))::numeric, 2) AS cogs
        FROM products p
        LEFT JOIN period_items pi ON pi.sku_code = p.sku_code
        LEFT JOIN all_time at ON at.sku_code = p.sku_code
      )
    `;
  } else {
    cteSql = `
      WITH base AS (
        SELECT
          p.sku_code,
          p.product_name,
          COALESCE(p.default_price, 0) AS default_price,
          COALESCE(p.cost_price, 0) AS cost_price,
          COALESCE(p.initial_stock, 0) AS initial_stock,
          COALESCE(p.stock_in, 0) AS stock_in,
          COALESCE(s.total_qty, 0)::int AS sold_qty,
          COALESCE(s.total_qty, 0)::int AS total_sold_all_time,
          COALESCE(s.order_count, 0)::int AS order_count,
          (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(s.total_qty, 0))::int AS remaining_stock,
          ROUND((CASE WHEN (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(s.total_qty, 0)) > 0
                      THEN (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(s.total_qty, 0)) * COALESCE(p.cost_price, 0)
                      ELSE 0 END)::numeric, 2) AS stock_value,
          ROUND((COALESCE(s.total_qty, 0) * COALESCE(p.cost_price, 0))::numeric, 2) AS cogs
        FROM products p
        LEFT JOIN sku_summaries s ON s.sku_code = p.sku_code
      )
    `;
  }

  const baseWhereClauses: string[] = ["1=1"];
  if (q) {
    params.push(`%${q}%`);
    baseWhereClauses.push(`(sku_code || ' ' || product_name) ILIKE $${params.length} ESCAPE '\\'`);
  }

  let stockFilterCondition = "1=1";
  if (stockFilter === "in_stock") {
    stockFilterCondition = "remaining_stock > 10";
  } else if (stockFilter === "low_stock") {
    stockFilterCondition = "remaining_stock > 0 AND remaining_stock <= 10";
  } else if (stockFilter === "out_of_stock") {
    stockFilterCondition = "remaining_stock = 0";
  } else if (stockFilter === "negative") {
    stockFilterCondition = "remaining_stock < 0";
  } else if (stockFilter === "no_cost") {
    stockFilterCondition = "cost_price = 0";
  }

  const baseWhereSql = `WHERE ${baseWhereClauses.join(" AND ")}`;
  const filteredWhereSql = `WHERE ${baseWhereClauses.join(" AND ")} AND ${stockFilterCondition}`;

  const totalsRow = await queryOne<Record<string, unknown>>(
    `${cteSql}
     SELECT
       COUNT(CASE WHEN ${stockFilterCondition} THEN 1 END)::int AS sku_count,
       COALESCE(SUM(CASE WHEN ${stockFilterCondition} THEN sold_qty ELSE 0 END), 0)::int AS total_sold_qty,
       COALESCE(SUM(CASE WHEN ${stockFilterCondition} THEN remaining_stock ELSE 0 END), 0)::int AS total_remaining_units,
       ROUND(COALESCE(SUM(CASE WHEN ${stockFilterCondition} THEN stock_value ELSE 0 END), 0)::numeric, 2) AS total_stock_value,
       ROUND(COALESCE(SUM(CASE WHEN ${stockFilterCondition} THEN cogs ELSE 0 END), 0)::numeric, 2) AS total_cogs,
       COUNT(CASE WHEN remaining_stock > 10 THEN 1 END)::int AS in_stock_count,
       COUNT(CASE WHEN remaining_stock > 0 AND remaining_stock <= 10 THEN 1 END)::int AS low_stock_count,
       COUNT(CASE WHEN remaining_stock = 0 THEN 1 END)::int AS out_of_stock_count,
       COUNT(CASE WHEN remaining_stock < 0 THEN 1 END)::int AS negative_count,
       COUNT(CASE WHEN cost_price = 0 THEN 1 END)::int AS no_cost_count,
       COUNT(*)::int AS all_count
     FROM base
     ${baseWhereSql}`,
    params,
    db,
  );

  const total = Number(totalsRow?.sku_count ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(rawPage, pageCount);

  const rows = await query<Record<string, unknown>>(
    `${cteSql}
     SELECT *
     FROM base
     ${filteredWhereSql}
     ORDER BY ${orderBySql}
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
    db,
  );

  return {
    rows: rows.map((r) => ({
      skuCode: String(r.sku_code ?? ""),
      productName: String(r.product_name ?? ""),
      defaultPrice: Number(r.default_price ?? 0),
      costPrice: Number(r.cost_price ?? 0),
      initialStock: Number(r.initial_stock ?? 0),
      stockIn: Number(r.stock_in ?? 0),
      soldQty: Number(r.sold_qty ?? 0),
      totalSoldAllTime: Number(r.total_sold_all_time ?? 0),
      remainingStock: Number(r.remaining_stock ?? 0),
      stockValue: Number(r.stock_value ?? 0),
      cogs: Number(r.cogs ?? 0),
      orderCount: Number(r.order_count ?? 0),
    })),
    total,
    page,
    pageSize,
    pageCount,
    totals: {
      skuCount: total,
      totalStockValue: Number(totalsRow?.total_stock_value ?? 0),
      totalRemainingUnits: Number(totalsRow?.total_remaining_units ?? 0),
      totalCogs: Number(totalsRow?.total_cogs ?? 0),
      totalSoldQty: Number(totalsRow?.total_sold_qty ?? 0),
      inStockCount: Number(totalsRow?.in_stock_count ?? 0),
      lowStockCount: Number(totalsRow?.low_stock_count ?? 0),
      outOfStockCount: Number(totalsRow?.out_of_stock_count ?? 0),
      negativeCount: Number(totalsRow?.negative_count ?? 0),
      noCostCount: Number(totalsRow?.no_cost_count ?? 0),
      allCount: Number(totalsRow?.all_count ?? 0),
    },
  };
}

export async function updateProductStock(
  skuCode: string,
  data: {
    productName?: string;
    costPrice?: number;
    initialStock?: number;
    stockIn?: number;
    note?: string;
  },
  db?: Queryable,
): Promise<{ ok: boolean; product?: ProductStockRow }> {
  const cleanSku = skuCode.trim();
  if (!cleanSku) return { ok: false };

  const updates: string[] = [];
  const params: unknown[] = [cleanSku];

  if (data.productName !== undefined && data.productName.trim().length > 0) {
    params.push(data.productName.trim());
    updates.push(`product_name = $${params.length}`);
  }
  if (data.costPrice !== undefined) {
    params.push(Math.max(0, Math.round(data.costPrice * 100) / 100));
    updates.push(`cost_price = $${params.length}`);
  }
  if (data.initialStock !== undefined) {
    params.push(Math.max(0, Math.round(data.initialStock)));
    updates.push(`initial_stock = $${params.length}`);
  }
  if (data.stockIn !== undefined) {
    params.push(Math.max(0, Math.round(data.stockIn)));
    updates.push(`stock_in = $${params.length}`);
  }

  if (updates.length === 0) return { ok: true };

  updates.push("updated_at = now()");

  await query(
    `UPDATE products
     SET ${updates.join(", ")}
     WHERE sku_code = $1`,
    params,
    db,
  );

  // Log movement if stockIn or initialStock changed
  if (data.stockIn !== undefined && data.stockIn > 0) {
    await query(
      `INSERT INTO stock_movements (sku_code, movement_type, quantity, cost_price, movement_date, note)
       VALUES ($1, 'in', $2, COALESCE((SELECT cost_price FROM products WHERE sku_code = $1), 0), TO_CHAR(now(), 'YYYY-MM-DD'), $3)`,
      [cleanSku, Math.round(data.stockIn), data.note || "ปรับปรุงยอดของเข้า"],
      db,
    );
  } else if (data.initialStock !== undefined) {
    await query(
      `INSERT INTO stock_movements (sku_code, movement_type, quantity, cost_price, movement_date, note)
       VALUES ($1, 'initial', $2, COALESCE((SELECT cost_price FROM products WHERE sku_code = $1), 0), TO_CHAR(now(), 'YYYY-MM-DD'), $3)`,
      [cleanSku, Math.round(data.initialStock), data.note || "ปรับปรุงสต็อกตั้งต้น"],
      db,
    );
  }

  const paged = await listProductStockPaged({ q: cleanSku, pageSize: 1 }, db);
  const found = paged.rows.find((r) => r.skuCode === cleanSku);
  return { ok: true, product: found };
}

export async function createProduct(
  data: {
    skuCode: string;
    productName: string;
    defaultPrice?: number;
    costPrice?: number;
    initialStock?: number;
    stockIn?: number;
    note?: string;
  },
  db?: Queryable,
): Promise<{ ok: boolean; product?: ProductStockRow; error?: string }> {
  const cleanSku = (data.skuCode || "").trim();
  const cleanName = (data.productName || "").trim();

  if (!cleanSku) {
    return { ok: false, error: "กรุณาระบุรหัสสินค้า (SKU)" };
  }
  if (!cleanName) {
    return { ok: false, error: "กรุณาระบุชื่อสินค้า" };
  }

  const existing = await queryOne<{ sku_code: string }>(
    "SELECT sku_code FROM products WHERE LOWER(BTRIM(sku_code)) = LOWER(BTRIM($1))",
    [cleanSku],
    db,
  );
  if (existing) {
    return { ok: false, error: `รหัสสินค้า '${cleanSku}' มีอยู่ในระบบแล้ว` };
  }

  const defaultPrice = Math.max(0, Number(data.defaultPrice) || 0);
  const costPrice = Math.max(0, Number(data.costPrice) || 0);
  const initialStock = Math.max(0, Math.round(Number(data.initialStock) || 0));
  const stockIn = Math.max(0, Math.round(Number(data.stockIn) || 0));

  await query(
    `INSERT INTO products (sku_code, product_name, default_price, cost_price, initial_stock, stock_in, is_manual, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, true, now())`,
    [cleanSku, cleanName, defaultPrice, costPrice, initialStock, stockIn],
    db,
  );

  if (initialStock > 0) {
    await query(
      `INSERT INTO stock_movements (sku_code, movement_type, quantity, cost_price, movement_date, note)
       VALUES ($1, 'initial', $2, $3, TO_CHAR(now(), 'YYYY-MM-DD'), $4)`,
      [cleanSku, initialStock, costPrice, data.note || "สต็อกตั้งต้นตอนสร้างสินค้าใหม่"],
      db,
    );
  }
  if (stockIn > 0) {
    await query(
      `INSERT INTO stock_movements (sku_code, movement_type, quantity, cost_price, movement_date, note)
       VALUES ($1, 'in', $2, $3, TO_CHAR(now(), 'YYYY-MM-DD'), $4)`,
      [cleanSku, stockIn, costPrice, data.note || "รับเข้าสต็อกตอนสร้างสินค้าใหม่"],
      db,
    );
  }

  const paged = await listProductStockPaged({ q: cleanSku, pageSize: 1 }, db);
  const found = paged.rows.find((r) => r.skuCode === cleanSku);
  return { ok: true, product: found };
}

export async function deleteProduct(
  skuCode: string,
  db?: Queryable,
): Promise<{ ok: boolean; error?: string }> {
  const cleanSku = (skuCode || "").trim();
  if (!cleanSku) return { ok: false, error: "ไม่พบรหัสสินค้าที่ต้องการลบ" };

  const hasOrders = await queryOne<{ c: string | number }>(
    "SELECT COUNT(*) AS c FROM oms_order_items WHERE sku_code = $1",
    [cleanSku],
    db,
  );
  if (Number(hasOrders?.c ?? 0) > 0) {
    return {
      ok: false,
      error: `ไม่สามารถลบรหัสสินค้า '${cleanSku}' ได้ เนื่องจากมีประวัติคำสั่งซื้อในระบบ (${hasOrders?.c} รายการ)`,
    };
  }

  await query("DELETE FROM stock_movements WHERE sku_code = $1", [cleanSku], db);
  await query("DELETE FROM products WHERE sku_code = $1", [cleanSku], db);

  return { ok: true };
}

export async function bulkUpdateProductStock(
  items: Array<{
    skuCode: string;
    productName?: string;
    costPrice?: number;
    initialStock?: number;
    stockIn?: number;
  }>,
  db?: Queryable,
): Promise<{ updatedCount: number; insertedCount: number }> {
  if (!items || items.length === 0) return { updatedCount: 0, insertedCount: 0 };

  const validItems = items.filter((it) => it.skuCode && it.skuCode.trim().length > 0);
  if (validItems.length === 0) return { updatedCount: 0, insertedCount: 0 };

  let totalUpdated = 0;
  let totalInserted = 0;
  const CHUNK_SIZE = 200;

  for (let start = 0; start < validItems.length; start += CHUNK_SIZE) {
    const chunk = validItems.slice(start, start + CHUNK_SIZE);
    const placeholders: string[] = [];
    const params: unknown[] = [];

    for (let i = 0; i < chunk.length; i++) {
      const it = chunk[i]!;
      const base = i * 5;
      placeholders.push(
        `($${base + 1}::text, $${base + 2}::text, $${base + 3}::double precision, $${base + 4}::int, $${base + 5}::int)`,
      );
      params.push(
        it.skuCode.trim(),
        it.productName ? it.productName.trim() : null,
        it.costPrice !== undefined ? Math.max(0, it.costPrice) : null,
        it.initialStock !== undefined ? Math.max(0, Math.round(it.initialStock)) : null,
        it.stockIn !== undefined ? Math.max(0, Math.round(it.stockIn)) : null,
      );
    }

    const sql = `
      INSERT INTO products (sku_code, product_name, cost_price, initial_stock, stock_in, is_manual, updated_at)
      SELECT
        v.sku_code,
        COALESCE(NULLIF(v.product_name, ''), v.sku_code),
        COALESCE(v.cost_price, 0),
        COALESCE(v.initial_stock, 0),
        COALESCE(v.stock_in, 0),
        true,
        now()
      FROM (VALUES ${placeholders.join(", ")}) AS v(sku_code, product_name, cost_price, initial_stock, stock_in)
      ON CONFLICT (sku_code) DO UPDATE
      SET
        product_name = CASE
          WHEN EXCLUDED.product_name <> '' AND EXCLUDED.product_name <> EXCLUDED.sku_code
          THEN EXCLUDED.product_name
          ELSE products.product_name
        END,
        cost_price = CASE WHEN EXCLUDED.cost_price IS NOT NULL THEN EXCLUDED.cost_price ELSE products.cost_price END,
        initial_stock = CASE WHEN EXCLUDED.initial_stock IS NOT NULL THEN EXCLUDED.initial_stock ELSE products.initial_stock END,
        stock_in = CASE WHEN EXCLUDED.stock_in IS NOT NULL THEN EXCLUDED.stock_in ELSE products.stock_in END,
        updated_at = now()
      RETURNING sku_code, (xmax = 0) AS is_insert
    `;

    const res = await query<{ sku_code: string; is_insert: boolean }>(sql, params, db);
    for (const r of res) {
      if (r.is_insert) {
        totalInserted++;
      } else {
        totalUpdated++;
      }
    }
  }

  return { updatedCount: totalUpdated, insertedCount: totalInserted };
}

export async function listAllProductsForStockExport(
  options?: {
    date?: string;
    channel?: string;
    q?: string;
    stockFilter?: StockFilterKey;
    onlySold?: boolean;
  },
  db?: Queryable,
): Promise<Array<{
  skuCode: string;
  productName: string;
  defaultPrice: number;
  costPrice: number;
  initialStock: number;
  stockIn: number;
  soldQty: number;
  totalSoldAllTime: number;
  remainingStock: number;
  stockValue: number;
  cogs: number;
}>> {
  const date = (options?.date ?? "").trim().slice(0, 32);
  const channel = (options?.channel ?? "all").trim().slice(0, 32);
  const q = escapeLikePattern(options?.q ?? "");
  const stockFilter: StockFilterKey = options?.stockFilter ?? "all";
  const onlySold = Boolean(options?.onlySold);

  const isFiltered = Boolean(date || (channel && channel !== "all"));

  let cteSql = "";
  const params: unknown[] = [];

  if (isFiltered) {
    const itemClauses: string[] = [
      "COALESCE(NULLIF(i.channel, ''), 'TikTok') IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')",
    ];
    if (channel !== "all") {
      params.push(channel);
      itemClauses.push(`COALESCE(NULLIF(i.channel, ''), 'TikTok') = $${params.length}`);
    }
    if (date) {
      if (/^\d{4}-\d{2}$/.test(date)) {
        params.push(date);
        itemClauses.push(`i.paid_date LIKE $${params.length} || '%'`);
      } else if (/^\d{4}$/.test(date)) {
        params.push(date);
        itemClauses.push(`i.paid_date LIKE $${params.length} || '%'`);
      } else {
        params.push(date);
        itemClauses.push(`i.paid_date = $${params.length}`);
      }
    }

    cteSql = `
      WITH period_items AS (
        SELECT
          i.sku_code,
          COALESCE(SUM(i.quantity), 0)::int AS period_sold,
          COUNT(DISTINCT i.order_uid)::int AS order_count
        FROM oms_order_items i
        WHERE ${itemClauses.join(" AND ")}
        GROUP BY i.sku_code
      ),
      all_time AS (
        SELECT sku_code, total_qty AS all_time_sold FROM sku_summaries
      ),
      base AS (
        SELECT
          p.sku_code,
          p.product_name,
          COALESCE(p.default_price, 0) AS default_price,
          COALESCE(p.cost_price, 0) AS cost_price,
          COALESCE(p.initial_stock, 0) AS initial_stock,
          COALESCE(p.stock_in, 0) AS stock_in,
          COALESCE(pi.period_sold, 0)::int AS sold_qty,
          COALESCE(at.all_time_sold, 0)::int AS total_sold_all_time,
          (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(at.all_time_sold, 0))::int AS remaining_stock,
          ROUND((CASE WHEN (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(at.all_time_sold, 0)) > 0
                      THEN (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(at.all_time_sold, 0)) * COALESCE(p.cost_price, 0)
                      ELSE 0 END)::numeric, 2) AS stock_value,
          ROUND((COALESCE(pi.period_sold, 0) * COALESCE(p.cost_price, 0))::numeric, 2) AS cogs
        FROM products p
        LEFT JOIN period_items pi ON pi.sku_code = p.sku_code
        LEFT JOIN all_time at ON at.sku_code = p.sku_code
      )
    `;
  } else {
    cteSql = `
      WITH base AS (
        SELECT
          p.sku_code,
          p.product_name,
          COALESCE(p.default_price, 0) AS default_price,
          COALESCE(p.cost_price, 0) AS cost_price,
          COALESCE(p.initial_stock, 0) AS initial_stock,
          COALESCE(p.stock_in, 0) AS stock_in,
          COALESCE(s.total_qty, 0)::int AS sold_qty,
          COALESCE(s.total_qty, 0)::int AS total_sold_all_time,
          (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(s.total_qty, 0))::int AS remaining_stock,
          ROUND((CASE WHEN (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(s.total_qty, 0)) > 0
                      THEN (COALESCE(p.initial_stock, 0) + COALESCE(p.stock_in, 0) - COALESCE(s.total_qty, 0)) * COALESCE(p.cost_price, 0)
                      ELSE 0 END)::numeric, 2) AS stock_value,
          ROUND((COALESCE(s.total_qty, 0) * COALESCE(p.cost_price, 0))::numeric, 2) AS cogs
        FROM products p
        LEFT JOIN sku_summaries s ON s.sku_code = p.sku_code
      )
    `;
  }

  const whereClauses: string[] = ["1=1"];
  if (onlySold) {
    whereClauses.push("sold_qty > 0");
  }
  if (q) {
    params.push(`%${q}%`);
    whereClauses.push(`(sku_code || ' ' || product_name) ILIKE $${params.length} ESCAPE '\\'`);
  }
  if (stockFilter === "in_stock") {
    whereClauses.push("remaining_stock > 10");
  } else if (stockFilter === "low_stock") {
    whereClauses.push("remaining_stock > 0 AND remaining_stock <= 10");
  } else if (stockFilter === "out_of_stock") {
    whereClauses.push("remaining_stock = 0");
  } else if (stockFilter === "negative") {
    whereClauses.push("remaining_stock < 0");
  } else if (stockFilter === "no_cost") {
    whereClauses.push("cost_price = 0");
  }

  const rows = await query<Record<string, unknown>>(
    `${cteSql}
     SELECT *
     FROM base
     WHERE ${whereClauses.join(" AND ")}
     ORDER BY sku_code ASC`,
    params,
    db,
  );

  return rows.map((r) => ({
    skuCode: String(r.sku_code ?? ""),
    productName: String(r.product_name ?? ""),
    defaultPrice: Number(r.default_price ?? 0),
    costPrice: Number(r.cost_price ?? 0),
    initialStock: Number(r.initial_stock ?? 0),
    stockIn: Number(r.stock_in ?? 0),
    soldQty: Number(r.sold_qty ?? 0),
    totalSoldAllTime: Number(r.total_sold_all_time ?? 0),
    remainingStock: Number(r.remaining_stock ?? 0),
    stockValue: Number(r.stock_value ?? 0),
    cogs: Number(r.cogs ?? 0),
  }));
}

export async function getOverallStats(
  options?: { shop?: string },
  db?: Queryable,
): Promise<OverallStats> {
  const activeShop = (options?.shop ?? "all").trim();
  const isUnlinkedShop = activeShop === "รอผูกไฟล์ร้านค้า" || activeShop === "อื่นๆ";
  const shopWhereClause =
    activeShop && activeShop !== "all"
      ? isUnlinkedShop
        ? "AND (t.shop_name IS NULL OR t.shop_name = '' OR t.shop_name = 'อื่นๆ' OR t.shop_name = 'รอผูกไฟล์ร้านค้า')"
        : "AND t.shop_name = $1"
      : "";
  const shopParams: unknown[] =
    activeShop && activeShop !== "all" && !isUnlinkedShop ? [activeShop] : [];

  const importCountPromise = queryOne<{ import_count: number }>(
    "SELECT COUNT(*) AS import_count FROM imports",
    [],
    db,
  );
  const shopRowsPromise = query<Record<string, unknown>>(
    `SELECT 
       COALESCE(NULLIF(t.shop_name, ''), 'รอผูกไฟล์ร้านค้า') AS shop_name,
       COUNT(*)::int AS order_count,
       ROUND(SUM(t.payout)::numeric, 2) AS total_payout,
       ROUND(SUM(CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN t.payout ELSE t.income END)::numeric, 2) AS total_income,
       ROUND(SUM(t.fee_total)::numeric, 2) AS total_fees
     FROM transactions t
     WHERE ${BILLABLE_ORDER_OR_COMPENSATION_SQL}
       AND ${EXCLUDE_PENDING_SHOPEE_BILL_SQL}
       AND ${ORDER_LINK_PRIORITY_SQL} <> 3
     GROUP BY COALESCE(NULLIF(t.shop_name, ''), 'รอผูกไฟล์ร้านค้า')
     ORDER BY order_count DESC`,
    [],
    db,
  );

  const channelRowsPromise = query<Record<string, unknown>>(
    `SELECT
       COALESCE(NULLIF(t.channel, ''), 'TikTok') AS channel,
       COUNT(*)::int AS order_count,
       ROUND(SUM(CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN t.payout ELSE t.income END)::numeric, 2) AS total_income,
       ROUND(SUM(t.fee_total)::numeric, 2) AS total_fees,
       ROUND(SUM(t.payout)::numeric, 2) AS total_payout,
       SUM(CASE WHEN (${BILL_CATEGORY_SQL.normal}) AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END)::int AS normal_count,
       ROUND(SUM(CASE WHEN (${BILL_CATEGORY_SQL.normal}) AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN (CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN t.payout ELSE t.income END) ELSE 0 END)::numeric, 2) AS normal_income,
       ROUND(SUM(CASE WHEN (${BILL_CATEGORY_SQL.normal}) AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN t.fee_total ELSE 0 END)::numeric, 2) AS normal_fees,
       ROUND(SUM(CASE WHEN (${BILL_CATEGORY_SQL.normal}) AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN t.payout ELSE 0 END)::numeric, 2) AS normal_payout,
       SUM(CASE WHEN (${BILL_CATEGORY_SQL.refund_fee}) AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END)::int AS refund_count,
       ROUND(SUM(CASE WHEN (${BILL_CATEGORY_SQL.refund_fee}) AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN t.income ELSE 0 END)::numeric, 2) AS refund_income,
       ROUND(SUM(CASE WHEN (${BILL_CATEGORY_SQL.refund_fee}) AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN t.fee_total ELSE 0 END)::numeric, 2) AS refund_fees,
       ROUND(SUM(CASE WHEN (${BILL_CATEGORY_SQL.refund_fee}) AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN t.payout ELSE 0 END)::numeric, 2) AS refund_payout,
       SUM(CASE WHEN (${BILL_CATEGORY_SQL.zero}) AND ${ORDER_LINK_PRIORITY_SQL} <> 3 THEN 1 ELSE 0 END)::int AS zero_count,
       SUM(CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN 1 ELSE 0 END)::int AS comp_count,
       ROUND(SUM(CASE WHEN ${BILLABLE_COMPENSATION_SQL} THEN t.payout ELSE 0 END)::numeric, 2) AS comp_payout
     FROM transactions t
     WHERE ${BILLABLE_ORDER_OR_COMPENSATION_SQL}
       AND ${EXCLUDE_PENDING_SHOPEE_BILL_SQL}
       AND ${ORDER_LINK_PRIORITY_SQL} <> 3
       ${shopWhereClause}
     GROUP BY COALESCE(NULLIF(t.channel, ''), 'TikTok')
     ORDER BY order_count DESC`,
    shopParams,
    db,
  );

  const nonOrderRowsPromise = query<Record<string, unknown>>(
    `SELECT
       t.transaction_type,
       COUNT(*)::int AS cnt,
       ROUND(SUM(t.payout)::numeric, 2) AS sum_payout
     FROM transactions t
     WHERE t.is_order = 0
       ${shopWhereClause}
     GROUP BY t.transaction_type
     ORDER BY sum_payout DESC`,
    shopParams,
    db,
  );

  // คำสั่งทั้งสี่ไม่ขึ้นแก่กัน — ยิงพร้อมกันเพื่อไม่ให้เวลาบวกกันเป็นทอด ๆ
  const [stats, shopRows, channelRows, nonOrderRows] = await Promise.all([
    importCountPromise,
    shopRowsPromise,
    channelRowsPromise,
    nonOrderRowsPromise,
  ]);

  const shopSummaries: ShopSummaryStat[] = shopRows.map((r) => ({
    shopName: String(r.shop_name ?? "รอผูกไฟล์ร้านค้า"),
    orderCount: Number(r.order_count ?? 0),
    totalPayout: Number(r.total_payout ?? 0),
    totalIncome: Number(r.total_income ?? 0),
    totalFees: Number(r.total_fees ?? 0),
  }));

  const channelSummaries: ChannelSummaryStat[] = channelRows.map((r) => ({
    channel: String(r.channel ?? "TikTok"),
    orderCount: Number(r.order_count ?? 0),
    totalIncome: Number(r.total_income ?? 0),
    totalFees: Number(r.total_fees ?? 0),
    totalPayout: Number(r.total_payout ?? 0),
    normalCount: Number(r.normal_count ?? 0),
    normalIncome: Number(r.normal_income ?? 0),
    normalFees: Number(r.normal_fees ?? 0),
    normalPayout: Number(r.normal_payout ?? 0),
    refundCount: Number(r.refund_count ?? 0),
    refundIncome: Number(r.refund_income ?? 0),
    refundFees: Number(r.refund_fees ?? 0),
    refundPayout: Number(r.refund_payout ?? 0),
    zeroCount: Number(r.zero_count ?? 0),
    compensationCount: Number(r.comp_count ?? 0),
    compensationPayout: Number(r.comp_payout ?? 0),
  }));

  const nonOrderBreakdown: NonOrderTransactionBreakdownItem[] = nonOrderRows.map((r) => ({
    transactionType: String(r.transaction_type ?? ""),
    count: Number(r.cnt ?? 0),
    payout: Number(r.sum_payout ?? 0),
  }));

  if (activeShop && activeShop !== "all") {
    const shopRow = shopSummaries.find((r) =>
      isUnlinkedShop
        ? r.shopName === "รอผูกไฟล์ร้านค้า" || r.shopName === "อื่นๆ"
        : r.shopName === activeShop,
    );
    const latestRow = isUnlinkedShop
      ? await queryOne<{ latest_paid_date: string | null }>(
          `SELECT MAX(t.paid_date) AS latest_paid_date FROM transactions t WHERE ${BILLABLE_ORDER_OR_COMPENSATION_SQL} AND ${EXCLUDE_PENDING_SHOPEE_BILL_SQL} AND (t.shop_name IS NULL OR t.shop_name = '' OR t.shop_name = 'อื่นๆ' OR t.shop_name = 'รอผูกไฟล์ร้านค้า')`,
          [],
          db,
        )
      : await queryOne<{ latest_paid_date: string | null }>(
          `SELECT MAX(t.paid_date) AS latest_paid_date FROM transactions t WHERE ${BILLABLE_ORDER_OR_COMPENSATION_SQL} AND ${EXCLUDE_PENDING_SHOPEE_BILL_SQL} AND t.shop_name = $1`,
          [activeShop],
          db,
        );
    return {
      importCount: Number(stats?.import_count ?? 0),
      orderCount: shopRow?.orderCount ?? 0,
      totalPayout: shopRow?.totalPayout ?? 0,
      totalIncome: shopRow?.totalIncome ?? 0,
      totalFees: shopRow?.totalFees ?? 0,
      latestPaidDate: latestRow?.latest_paid_date ? String(latestRow.latest_paid_date) : null,
      shopSummaries,
      channelSummaries,
      nonOrderBreakdown,
      activeShop: isUnlinkedShop ? "รอผูกไฟล์ร้านค้า" : activeShop,
    };
  }

  let totalOrders = 0;
  let totalPayout = 0;
  let totalIncome = 0;
  let totalFees = 0;
  for (const s of shopSummaries) {
    totalOrders += s.orderCount;
    totalPayout += s.totalPayout;
    totalIncome += s.totalIncome;
    totalFees += s.totalFees;
  }

  const latestRow = await queryOne<{ latest_paid_date: string | null }>(
    `SELECT MAX(t.paid_date) AS latest_paid_date FROM transactions t WHERE ${BILLABLE_ORDER_OR_COMPENSATION_SQL} AND ${EXCLUDE_PENDING_SHOPEE_BILL_SQL}`,
    [],
    db,
  );

  return {
    importCount: Number(stats?.import_count ?? 0),
    orderCount: totalOrders,
    totalPayout: round2(totalPayout),
    totalIncome: round2(totalIncome),
    totalFees: round2(totalFees),
    latestPaidDate: latestRow?.latest_paid_date ? String(latestRow.latest_paid_date) : null,
    shopSummaries,
    channelSummaries,
    nonOrderBreakdown,
    activeShop: "all",
  };
}

export type UploadDateMode = "created" | "paid";

export interface DailyShopCompletenessBreakdown {
  shopName: string;
  orders: number;
  missingFile3: number;
}

export interface DailyUploadCompletenessRow {
  date: string;
  normalOrders: number;
  tiktokOrders: number;
  shopeeOrders: number;
  facebookOrders: number;
  lazadaOrders: number;
  lineOrders: number;
  otherOrders: number;
  completeCount: number;
  missingFile1Count: number;
  missingFile2Count: number;
  missingFile3Count: number;
  missingShopeeFile3Count: number;
  // ตัวเลขที่ขาดจริง (ก่อนใช้เกณฑ์ผ่อนผัน 5% / หน้าต่าง 7 วัน) — ต้องแสดงคู่กับสถานะเสมอ
  rawMissingFile3Count: number;
  rawMissingShopeeFile3Count: number;
  // true = วันนั้นผ่านสถานะ "มีไฟล์ 3" ได้ด้วยเกณฑ์ผ่อนผัน ทั้งที่ยังมีบิลรอไฟล์อยู่
  file3ToleranceApplied: boolean;
  shopeeFile3ToleranceApplied: boolean;
  hasFile1: boolean;
  hasFile2: boolean;
  hasFile3: boolean;
  hasShopeeFile3: boolean;
  isComplete: boolean;
  kiddeeOrders?: number;
  kissiOrders?: number;
  kiddeeMissingFile3?: number;
  kissiMissingFile3?: number;
  shopBreakdown?: DailyShopCompletenessBreakdown[];
}

export interface MonthlyCompletenessOverview {
  month: string;
  monthIndex: number;
  totalDays: number;
  completeDays: number;
  incompleteDays: number;
  emptyDays: number;
  totalNormalOrders: number;
  totalTiktokOrders: number;
  totalShopeeOrders: number;
  totalFacebookOrders: number;
  totalLazadaOrders: number;
  totalLineOrders: number;
  totalOtherOrders: number;
  totalCompleteOrders: number;
  missingFile1: number;
  missingFile2: number;
  missingFile3: number;
  missingShopeeFile3: number;
  // จำนวนบิลที่ยังรอไฟล์รายได้จริง (ไม่ถูกกลบด้วยเกณฑ์ผ่อนผัน)
  rawMissingFile3: number;
  rawMissingShopeeFile3: number;
  hasUploadedSettlement?: boolean;
  status: "complete" | "incomplete" | "empty";
}

export interface DailyUploadCompletenessReport {
  year: number;
  availableYears: number[];
  month: string;
  availableMonths: string[];
  monthsOverview: MonthlyCompletenessOverview[];
  mode: UploadDateMode;
  rows: DailyUploadCompletenessRow[];
  summary: {
    totalDays: number;
    completeDays: number;
    incompleteDays: number;
    emptyDays: number;
    totalNormalOrders: number;
    totalTiktokOrders: number;
    totalShopeeOrders: number;
    totalFacebookOrders: number;
    totalLazadaOrders: number;
    totalLineOrders: number;
    totalOtherOrders: number;
    totalCompleteOrders: number;
    totalMissingFile1: number;
    totalMissingFile2: number;
    totalMissingFile3: number;
    totalMissingShopeeFile3: number;
    totalRawMissingFile3: number;
    totalRawMissingShopeeFile3: number;
  };
  recentImports: {
    id: number;
    filename: string;
    fileType: string;
    periodStart: string | null;
    periodEnd: string | null;
    orderCount: number;
    importedAt: string;
  }[];
  activeShop: string;
  availableShops: string[];
}

function getCalendarDaysInMonth(
  year: number,
  monthNum: number,
  maxDateIso: string,
): number {
  const daysInMonth = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  const ym = `${year}-${String(monthNum).padStart(2, "0")}`;
  const maxYm = maxDateIso.slice(0, 7);
  if (ym === maxYm) {
    const maxDay = Number(maxDateIso.slice(8, 10));
    if (Number.isFinite(maxDay) && maxDay >= 1 && maxDay <= daysInMonth) {
      return maxDay;
    }
  }
  return daysInMonth;
}

const globalForCompletenessCache = globalThis as unknown as {
  __pcmsCompletenessCache?: Record<
    string,
    { report: DailyUploadCompletenessReport; cachedAtMs: number }
  >;
};

const COMPLETENESS_CACHE_TTL_MS = 30_000;

export function clearUploadCompletenessCache(): void {
  globalForCompletenessCache.__pcmsCompletenessCache = {};
}

export async function getDailyUploadCompleteness(
  options?: { year?: number | string; month?: string; mode?: UploadDateMode; shop?: string },
  db?: Queryable,
): Promise<DailyUploadCompletenessReport> {
  const mode: UploadDateMode = options?.mode === "paid" ? "paid" : "created";
  const activeShop = (options?.shop ?? "all").trim();
  const dateCol =
    mode === "paid"
      ? "COALESCE(NULLIF(t.paid_date, ''), t.created_date)"
      : "COALESCE(NULLIF(t.created_date, ''), t.paid_date)";

  // ปฏิทินความครบถ้วนเปลี่ยนเฉพาะเมื่อมี import ใหม่ — cache 30 วินาทีแบบเดียวกับ listDailyBatches
  // และเคลียร์ทันทีจาก refreshSummaryTables เมื่อนำเข้าเสร็จ
  const cacheKey = db
    ? ""
    : `${await getActiveCompanyId()}|${options?.year ?? ""}|${options?.month ?? ""}|${mode}|${activeShop}`;
  if (cacheKey) {
    const hit = globalForCompletenessCache.__pcmsCompletenessCache?.[cacheKey];
    if (hit && Date.now() - hit.cachedAtMs < COMPLETENESS_CACHE_TTL_MS) {
      return hit.report;
    }
  }

  const monthRows = await query<{ ym: string }>(
    `SELECT DISTINCT SUBSTRING(${dateCol} FROM 1 FOR 7) AS ym
     FROM transactions t
     WHERE t.is_order = 1
       AND t.income > 0
       AND ${dateCol} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       AND ${dateCol} <> '1970-01-01'
     ORDER BY ym DESC`,
    [],
    db,
  );

  const availableMonths = monthRows
    .map((r) => String(r.ym ?? ""))
    .filter((ym) => /^\d{4}-\d{2}$/.test(ym));

  const currentYear = new Date().getUTCFullYear();
  const requestedYearNum = options?.year ? Number(options.year) : NaN;
  const hasValidRequestedYear =
    Number.isFinite(requestedYearNum) &&
    requestedYearNum >= 2000 &&
    requestedYearNum <= 2100;

  let selectedMonth: string;
  if (options?.month && /^\d{4}-\d{2}$/.test(options.month)) {
    selectedMonth = options.month;
  } else if (hasValidRequestedYear) {
    const monthsInRequestedYear = availableMonths.filter((ym) =>
      ym.startsWith(`${requestedYearNum}-`),
    );
    selectedMonth = monthsInRequestedYear[0] ?? `${requestedYearNum}-01`;
  } else {
    selectedMonth = availableMonths[0] ?? new Date().toISOString().slice(0, 7);
  }

  const selectedYear = Number(selectedMonth.slice(0, 4)) || currentYear;
  const availableYearsSet = new Set<number>([currentYear, selectedYear]);
  for (const ym of availableMonths) {
    const y = Number(ym.slice(0, 4));
    if (Number.isFinite(y) && y >= 2000 && y <= 2100) {
      availableYearsSet.add(y);
    }
  }
  const availableYears = Array.from(availableYearsSet).sort((a, b) => b - a);

  const hasItemsSql = `((t.channel = 'Lazada' AND NULLIF(t.product_detail, '') IS NOT NULL AND t.product_detail <> '/') OR COALESCE(t.product_detail, '') LIKE '%·%' OR EXISTS (SELECT 1 FROM oms_order_items oi WHERE (NULLIF(t.oms_order_uid, '') IS NOT NULL AND oi.order_uid = t.oms_order_uid) OR (NULLIF(t.oms_order_uid, '') IS NULL AND oi.order_code = t.order_code)))`;

  const rawRowsPromise = query<Record<string, unknown>>(
    `WITH settled_paid_dates AS (
       SELECT DISTINCT paid_date AS d
       FROM transactions
       WHERE is_order = 1
         AND transaction_type <> 'คำสั่งซื้อ (OMS)'
         AND paid_date LIKE $1 || '-%'
     )
     SELECT
       ${dateCol} AS d,
       COUNT(*)::int AS normal_orders,
       SUM(
         CASE
           WHEN COALESCE(NULLIF(t.channel, ''), 'TikTok') = 'TikTok'
           THEN 1
           ELSE 0
         END
       )::int AS tiktok_orders,
       SUM(
         CASE
           WHEN t.channel = 'Shopee'
           THEN 1
           ELSE 0
         END
       )::int AS shopee_orders,
       SUM(
         CASE
           WHEN t.channel = 'Facebook'
           THEN 1
           ELSE 0
         END
       )::int AS facebook_orders,
       SUM(
         CASE
           WHEN t.channel = 'Lazada'
           THEN 1
           ELSE 0
         END
       )::int AS lazada_orders,
       SUM(
         CASE
           WHEN t.channel = 'LINE'
           THEN 1
           ELSE 0
         END
       )::int AS line_orders,
       SUM(
         CASE
           WHEN t.channel = 'Other'
           THEN 1
           ELSE 0
         END
       )::int AS other_orders,
       SUM(
         CASE
           WHEN t.order_code IS NOT NULL
            AND t.order_code <> ''
            AND ${hasItemsSql}
            AND (COALESCE(NULLIF(t.channel, ''), 'TikTok') <> 'TikTok' OR t.transaction_type <> 'คำสั่งซื้อ (OMS)')
           THEN 1
           ELSE 0
         END
       )::int AS complete_count,
       SUM(
         CASE
           WHEN t.order_code IS NULL OR t.order_code = ''
           THEN 1
           ELSE 0
         END
       )::int AS missing_file1_count,
       SUM(
         CASE
           WHEN t.order_code IS NOT NULL
            AND t.order_code <> ''
            AND NOT ${hasItemsSql}
           THEN 1
           ELSE 0
         END
       )::int AS missing_file2_count,
       SUM(
         CASE
           WHEN COALESCE(NULLIF(t.channel, ''), 'TikTok') = 'TikTok' AND t.transaction_type = 'คำสั่งซื้อ (OMS)'
           THEN 1
           ELSE 0
         END
       )::int AS missing_file3_count,
       SUM(
         CASE
           WHEN t.channel = 'Shopee' AND t.transaction_type = 'คำสั่งซื้อ (OMS)'
           THEN 1
           ELSE 0
         END
       )::int AS missing_shopee_file3_count,
       SUM(CASE WHEN t.shop_name = 'Kiddee Shop' THEN 1 ELSE 0 END)::int AS kiddee_orders,
       SUM(CASE WHEN t.shop_name = 'Kissi Studio' THEN 1 ELSE 0 END)::int AS kissi_orders,
       SUM(
         CASE
           WHEN t.shop_name = 'Kiddee Shop' AND COALESCE(NULLIF(t.channel, ''), 'TikTok') = 'TikTok' AND t.transaction_type = 'คำสั่งซื้อ (OMS)'
           THEN 1
           ELSE 0
         END
       )::int AS kiddee_missing_file3,
       SUM(
         CASE
           WHEN t.shop_name = 'Kissi Studio' AND COALESCE(NULLIF(t.channel, ''), 'TikTok') = 'TikTok' AND t.transaction_type = 'คำสั่งซื้อ (OMS)'
           THEN 1
           ELSE 0
         END
       )::int AS kissi_missing_file3,
       MAX(CASE WHEN spd.d IS NOT NULL THEN 1 ELSE 0 END)::int AS has_paid_settlement
     FROM transactions t
     LEFT JOIN settled_paid_dates spd ON spd.d = ${dateCol}
     WHERE t.is_order = 1
       AND t.income > 0${
         activeShop !== "all"
           ? activeShop === "รอผูกไฟล์ร้านค้า" || activeShop === "อื่นๆ"
             ? " AND (t.shop_name IS NULL OR t.shop_name = '' OR t.shop_name = 'อื่นๆ' OR t.shop_name = 'รอผูกไฟล์ร้านค้า')"
             : ` AND t.shop_name = '${activeShop.replace(/'/g, "''")}'`
           : ""
       }
       AND ${dateCol} LIKE $1 || '-%'
       AND ${dateCol} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       AND COALESCE(NULLIF(t.channel, ''), 'TikTok') IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
     GROUP BY ${dateCol}
     ORDER BY ${dateCol} ASC`,
    [String(selectedYear)],
    db,
  );
  const recentImportRowsPromise = query<Record<string, unknown>>(
    `SELECT id, filename, file_type, period_start, period_end, order_count, imported_at
     FROM imports
     ORDER BY id DESC
     LIMIT 6`,
    [],
    db,
  );
  const importPeriodRowsPromise = query<Record<string, unknown>>(
    `SELECT file_type, period_start, period_end
     FROM imports
     WHERE period_start IS NOT NULL
       AND period_end IS NOT NULL
       AND period_start ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       AND period_end ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       AND period_start >= '2000-01-01'`,
    [],
    db,
  );
  const distinctShopRowsPromise = query<Record<string, unknown>>(
    `SELECT DISTINCT COALESCE(NULLIF(shop_name, ''), 'รอผูกไฟล์ร้านค้า') AS shop_name FROM transactions WHERE is_order = 1 ORDER BY shop_name ASC`,
    [],
    db,
  );
  const rawShopDateRowsPromise = query<Record<string, unknown>>(
    `SELECT
       ${dateCol} AS d,
       t.shop_name AS shop_name,
       COUNT(*)::int AS orders,
       SUM(
         CASE
           WHEN COALESCE(NULLIF(t.channel, ''), 'TikTok') = 'TikTok' AND t.transaction_type = 'คำสั่งซื้อ (OMS)'
           THEN 1
           ELSE 0
         END
       )::int AS missing_file3
     FROM transactions t
     WHERE t.is_order = 1
       AND t.income > 0
       AND t.shop_name IS NOT NULL
       AND t.shop_name <> ''
       AND t.shop_name <> 'อื่นๆ'
       AND t.shop_name <> 'รอผูกไฟล์ร้านค้า'${
         activeShop !== "all"
           ? activeShop === "รอผูกไฟล์ร้านค้า" || activeShop === "อื่นๆ"
             ? " AND 1 = 0"
             : ` AND t.shop_name = '${activeShop.replace(/'/g, "''")}'`
           : ""
       }
       AND ${dateCol} LIKE $1 || '-%'
       AND ${dateCol} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       AND COALESCE(NULLIF(t.channel, ''), 'TikTok') IN ('TikTok', 'Shopee', 'Facebook', 'Lazada', 'LINE', 'Other')
     GROUP BY ${dateCol}, t.shop_name
     ORDER BY ${dateCol} ASC, t.shop_name ASC`,
    [String(selectedYear)],
    db,
  );

  // ห้าคำสั่งไม่ขึ้นแก่กัน (ขึ้นกับ selectedYear จากคำสั่งแรกเท่านั้น) — ยิงพร้อมกัน
  // เดิมเรียงกันทำให้เวลาบวกทอดกันเป็น 399+174+23+2+2 ms
  const [
    rawRows,
    recentImportRows,
    importPeriodRows,
    distinctShopRows,
    rawShopDateRows,
  ] = await Promise.all([
    rawRowsPromise,
    recentImportRowsPromise,
    importPeriodRowsPromise,
    distinctShopRowsPromise,
    rawShopDateRowsPromise,
  ]);

  const shopBreakdownByDate = new Map<string, DailyShopCompletenessBreakdown[]>();
  for (const sr of rawShopDateRows) {
    const d = String(sr.d ?? "");
    const sName = String(sr.shop_name ?? "").trim();
    if (!d || !sName) continue;
    const list = shopBreakdownByDate.get(d) ?? [];
    list.push({
      shopName: sName,
      orders: Number(sr.orders ?? 0),
      missingFile3: Number(sr.missing_file3 ?? 0),
    });
    shopBreakdownByDate.set(d, list);
  }

  const settlementPeriods: { start: string; end: string }[] = [];
  for (const r of importPeriodRows) {
    const ft = String(r.file_type ?? "settlement");
    const start = String(r.period_start ?? "");
    const end = String(r.period_end ?? "");
    if (
      (ft === "settlement" || ft === "shopee_settlement") &&
      /^\d{4}-\d{2}-\d{2}$/.test(start) &&
      /^\d{4}-\d{2}-\d{2}$/.test(end)
    ) {
      settlementPeriods.push({ start, end });
    }
  }
  const isDateInSettlementPeriods = (iso: string): boolean =>
    settlementPeriods.some((p) => iso >= p.start && iso <= p.end);

  const byDate = new Map<string, DailyUploadCompletenessRow>();
  let maxDateInYear = "";
  for (const r of rawRows) {
    const date = String(r.d ?? "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date > maxDateInYear) {
      maxDateInYear = date;
    }
  }

  let recentCutoffDate = "";
  if (maxDateInYear) {
    const maxTs = Date.parse(`${maxDateInYear}T00:00:00Z`);
    if (Number.isFinite(maxTs)) {
      recentCutoffDate = new Date(maxTs - 7 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
    }
  }

  for (const r of rawRows) {
    const date = String(r.d ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const normalOrders = Number(r.normal_orders ?? 0);
    const shopeeOrders = Number(r.shopee_orders ?? 0);
    const facebookOrders = Number(r.facebook_orders ?? 0);
    const lazadaOrders = Number(r.lazada_orders ?? 0);
    const lineOrders = Number(r.line_orders ?? 0);
    const otherOrders = Number(r.other_orders ?? 0);
    const tiktokOrders = Number(
      r.tiktok_orders ??
        Math.max(
          0,
          normalOrders -
            shopeeOrders -
            facebookOrders -
            lazadaOrders -
            lineOrders -
            otherOrders,
        ),
    );
    const rawMissingFile1 = Number(r.missing_file1_count ?? 0);
    const rawMissingFile2 = Number(r.missing_file2_count ?? 0);
    const rawMissingFile3 = Number(r.missing_file3_count ?? 0);
    const rawMissingShopeeFile3 = Number(r.missing_shopee_file3_count ?? 0);
    const hasPaidSettlement = Number(r.has_paid_settlement ?? 0) > 0;

    const hasFile1Orders = normalOrders - rawMissingFile1;
    const hasFile2Orders = hasFile1Orders - rawMissingFile2;
    const tiktokSettledOrders = Math.max(0, tiktokOrders - rawMissingFile3);
    const shopeeSettledOrders = Math.max(0, shopeeOrders - rawMissingShopeeFile3);

    // แยกตรวจสอบ TikTok, Shopee และ Facebook ตามกฎของระบบ:
    // - ไฟล์ 1 (ออเดอร์ Shipnity — TikTok + Shopee + Facebook): มีออเดอร์ที่มี order_code ในวันนั้น (และขาดไม่เกิน 5%)
    // - ไฟล์ 2 (สินค้า Shipnity — TikTok + Shopee + Facebook): มีออเดอร์ที่มีรายการสินค้าในวันนั้น (และขาดไม่เกิน 5%)
    // - ไฟล์ 3 (รายได้ TikTok — เฉพาะ TikTok เท่านั้น ห้ามนำ Shopee / Facebook มาคิดรวม):
    //   * หากวันนั้นมีเฉพาะออเดอร์ Shopee / Facebook (tiktokOrders === 0) ถือว่าครบ (เพราะใช้แค่ 2 ไฟล์จาก Shipnity)
    //   * หากมีออเดอร์ TikTok ต้องมีบิล TikTok ที่จับคู่รายได้แล้ว >= 95% (ขาดไม่เกิน 5%)
    //     ยกเว้นช่วง 7 วันล่าสุดของข้อมูล (recentCutoffDate) ที่ของยังอยู่ระหว่างขนส่ง/รอ COD หากอัปไฟล์รายได้ถึงวันนั้นแล้วให้ถือว่าครบ
    const hasFile1 =
      normalOrders > 0 &&
      hasFile1Orders > 0 &&
      rawMissingFile1 / normalOrders < 0.05;
    const hasFile2 =
      normalOrders > 0 &&
      hasFile1 &&
      hasFile2Orders > 0 &&
      rawMissingFile2 / normalOrders < 0.05;
    const isRecentInTransitWindow =
      mode === "created" && recentCutoffDate !== "" && date >= recentCutoffDate;
    const hasFile3 =
      normalOrders > 0 &&
      (tiktokOrders === 0
        ? true
        : (tiktokSettledOrders > 0 && rawMissingFile3 / tiktokOrders < 0.05) ||
          (isRecentInTransitWindow && hasPaidSettlement));
    // ไฟล์รายได้ Shopee (Shopee Settlement): เกณฑ์เดียวกับ TikTok — บิล Shopee ต้องจับคู่รายได้แล้ว >= 95%
    // (วันที่มีแต่ออเดอร์ช่องทางอื่น (shopeeOrders === 0) ถือว่าครบ)
    const hasShopeeFile3 =
      normalOrders > 0 &&
      (shopeeOrders === 0
        ? true
        : (shopeeSettledOrders > 0 &&
            rawMissingShopeeFile3 / shopeeOrders < 0.05) ||
          (isRecentInTransitWindow && hasPaidSettlement));

    const missingFile1Count = hasFile1 ? 0 : rawMissingFile1;
    const missingFile2Count = hasFile2 ? 0 : rawMissingFile2;
    const missingFile3Count = hasFile3 ? 0 : rawMissingFile3;
    const missingShopeeFile3Count = hasShopeeFile3 ? 0 : rawMissingShopeeFile3;
    // เกณฑ์ผ่อนผัน (ขาดไม่เกิน 5% / อยู่ในหน้าต่างรอขนส่ง 7 วัน) ยังคุมสถานะสีเหมือนเดิม
    // แต่ตัวเลขที่ขาดต้องไม่ถูกเซ็ตเป็น 0 — เก็บ raw ไว้ให้หน้าจอแสดงของจริง
    const file3ToleranceApplied = hasFile3 && rawMissingFile3 > 0;
    const shopeeFile3ToleranceApplied = hasShopeeFile3 && rawMissingShopeeFile3 > 0;
    const isComplete =
      normalOrders > 0 && hasFile1 && hasFile2 && hasFile3 && hasShopeeFile3;
    const completeCount = isComplete
      ? normalOrders
      : Number(r.complete_count ?? 0);

    byDate.set(date, {
      date,
      normalOrders,
      tiktokOrders,
      shopeeOrders,
      facebookOrders,
      lazadaOrders,
      lineOrders,
      otherOrders,
      completeCount,
      missingFile1Count,
      missingFile2Count,
      missingFile3Count,
      missingShopeeFile3Count,
      rawMissingFile3Count: rawMissingFile3,
      rawMissingShopeeFile3Count: rawMissingShopeeFile3,
      file3ToleranceApplied,
      shopeeFile3ToleranceApplied,
      hasFile1,
      hasFile2,
      hasFile3,
      hasShopeeFile3,
      isComplete,
      kiddeeOrders: Number(r.kiddee_orders ?? 0),
      kissiOrders: Number(r.kissi_orders ?? 0),
      kiddeeMissingFile3: Number(r.kiddee_missing_file3 ?? 0),
      kissiMissingFile3: Number(r.kissi_missing_file3 ?? 0),
      shopBreakdown: shopBreakdownByDate.get(date) ?? [],
    });
  }

  const maxMonthInYear = maxDateInYear
    ? Math.max(Number(maxDateInYear.slice(5, 7)), Number(selectedMonth.slice(5, 7)))
    : 12;

  const monthsOverview: MonthlyCompletenessOverview[] = [];
  const rowsByMonth = new Map<string, DailyUploadCompletenessRow[]>();

  for (let m = 1; m <= maxMonthInYear; m++) {
    const ym = `${selectedYear}-${String(m).padStart(2, "0")}`;
    const totalDaysForMonth = getCalendarDaysInMonth(
      selectedYear,
      m,
      maxDateInYear,
    );
    const mRows: DailyUploadCompletenessRow[] = [];
    let completeDays = 0;
    let incompleteDays = 0;
    let emptyDays = 0;
    let totalNormalOrders = 0;
    let totalTiktokOrders = 0;
    let totalShopeeOrders = 0;
    let totalFacebookOrders = 0;
    let totalLazadaOrders = 0;
    let totalLineOrders = 0;
    let totalOtherOrders = 0;
    let totalCompleteOrders = 0;
    let missingFile1 = 0;
    let missingFile2 = 0;
    let missingFile3 = 0;
    let missingShopeeFile3 = 0;
    let rawMissingFile3 = 0;
    let rawMissingShopeeFile3 = 0;

    for (let day = 1; day <= totalDaysForMonth; day++) {
      const dd = String(day).padStart(2, "0");
      const iso = `${ym}-${dd}`;
      const existing = byDate.get(iso);
      const row: DailyUploadCompletenessRow = existing ?? {
        date: iso,
        normalOrders: 0,
        tiktokOrders: 0,
        shopeeOrders: 0,
        facebookOrders: 0,
        lazadaOrders: 0,
        lineOrders: 0,
        otherOrders: 0,
        completeCount: 0,
        missingFile1Count: 0,
        missingFile2Count: 0,
        missingFile3Count: 0,
        missingShopeeFile3Count: 0,
        rawMissingFile3Count: 0,
        rawMissingShopeeFile3Count: 0,
        file3ToleranceApplied: false,
        shopeeFile3ToleranceApplied: false,
        hasFile1: false,
        hasFile2: false,
        hasFile3: isDateInSettlementPeriods(iso),
        hasShopeeFile3: isDateInSettlementPeriods(iso),
        isComplete: false,
      };
      mRows.push(row);
      if (row.isComplete) {
        completeDays += 1;
      } else {
        incompleteDays += 1;
        if (row.normalOrders === 0) emptyDays += 1;
      }
      totalNormalOrders += row.normalOrders;
      totalTiktokOrders += row.tiktokOrders;
      totalShopeeOrders += row.shopeeOrders;
      totalFacebookOrders += row.facebookOrders;
      totalLazadaOrders += row.lazadaOrders;
      totalLineOrders += row.lineOrders;
      totalOtherOrders += row.otherOrders;
      totalCompleteOrders += row.completeCount;
      missingFile1 += row.missingFile1Count;
      missingFile2 += row.missingFile2Count;
      missingFile3 += row.missingFile3Count;
      missingShopeeFile3 += row.missingShopeeFile3Count;
      rawMissingFile3 += row.rawMissingFile3Count;
      rawMissingShopeeFile3 += row.rawMissingShopeeFile3Count;
    }

    // วันที่ไม่มีออเดอร์เลย (normalOrders === 0 เช่น วันหยุดหรือวันที่ไม่มีคำสั่งซื้อ)
    // ที่อยู่ในช่วงวันที่ที่มีการอัปโหลดข้อมูลของเดือนนั้นแล้ว (ระหว่างวันแรกถึงวันสุดท้ายที่มีออเดอร์ครบในเดือนนั้น
    // หรืออยู่ในช่วงวันที่ของไฟล์รายได้ TikTok ที่อัปโหลดแล้ว) และบิลทั้งหมดในเดือนนั้นครบทั้ง 3 ไฟล์แล้ว
    // จะถือว่าตรวจสอบครบแล้ว (ไม่มีคำสั่งซื้อ 0 บิล)
    const completeDatesInMonth = mRows
      .filter((r) => r.normalOrders > 0 && r.isComplete)
      .map((r) => r.date);
    const minCompleteDateInMonth = completeDatesInMonth[0] ?? "";
    const maxCompleteDateInMonth =
      completeDatesInMonth[completeDatesInMonth.length - 1] ?? "";

    if (
      completeDatesInMonth.length > 0 &&
      missingFile1 === 0 &&
      missingFile2 === 0 &&
      missingFile3 === 0 &&
      missingShopeeFile3 === 0 &&
      emptyDays > 0
    ) {
      let newlyCompletedEmpty = 0;
      for (const r of mRows) {
        if (
          r.normalOrders === 0 &&
          ((r.date >= minCompleteDateInMonth &&
            r.date <= maxCompleteDateInMonth) ||
            r.hasFile3)
        ) {
          r.hasFile1 = true;
          r.hasFile2 = true;
          r.hasFile3 = true;
          r.hasShopeeFile3 = true;
          r.isComplete = true;
          newlyCompletedEmpty += 1;
        }
      }
      completeDays += newlyCompletedEmpty;
      incompleteDays -= newlyCompletedEmpty;
      emptyDays -= newlyCompletedEmpty;
    }

    rowsByMonth.set(ym, mRows);

    const status: "complete" | "incomplete" | "empty" =
      totalNormalOrders === 0
        ? "empty"
        : incompleteDays === 0 && completeDays > 0
          ? "complete"
          : "incomplete";

    monthsOverview.push({
      month: ym,
      monthIndex: m,
      totalDays: totalDaysForMonth,
      completeDays,
      incompleteDays,
      emptyDays,
      totalNormalOrders,
      totalTiktokOrders,
      totalShopeeOrders,
      totalFacebookOrders,
      totalLazadaOrders,
      totalLineOrders,
      totalOtherOrders,
      totalCompleteOrders,
      missingFile1,
      missingFile2,
      missingFile3,
      missingShopeeFile3,
      rawMissingFile3,
      rawMissingShopeeFile3,
      hasUploadedSettlement: mRows.some((r) => r.hasFile3),
      status,
    });
  }

  const rows = rowsByMonth.get(selectedMonth) ?? [];

  const summary = rows.reduce(
    (acc, r) => {
      acc.totalDays += 1;
      if (r.isComplete) {
        acc.completeDays += 1;
      } else {
        acc.incompleteDays += 1;
        if (r.normalOrders === 0) acc.emptyDays += 1;
      }
      acc.totalNormalOrders += r.normalOrders;
      acc.totalTiktokOrders += r.tiktokOrders;
      acc.totalShopeeOrders += r.shopeeOrders;
      acc.totalFacebookOrders += r.facebookOrders;
      acc.totalLazadaOrders += r.lazadaOrders;
      acc.totalLineOrders += r.lineOrders;
      acc.totalOtherOrders += r.otherOrders;
      acc.totalCompleteOrders += r.completeCount;
      acc.totalMissingFile1 += r.missingFile1Count;
      acc.totalMissingFile2 += r.missingFile2Count;
      acc.totalMissingFile3 += r.missingFile3Count;
      acc.totalMissingShopeeFile3 += r.missingShopeeFile3Count;
      acc.totalRawMissingFile3 += r.rawMissingFile3Count;
      acc.totalRawMissingShopeeFile3 += r.rawMissingShopeeFile3Count;
      return acc;
    },
    {
      totalDays: 0,
      completeDays: 0,
      incompleteDays: 0,
      emptyDays: 0,
      totalNormalOrders: 0,
      totalTiktokOrders: 0,
      totalShopeeOrders: 0,
      totalFacebookOrders: 0,
      totalLazadaOrders: 0,
      totalLineOrders: 0,
      totalOtherOrders: 0,
      totalCompleteOrders: 0,
      totalMissingFile1: 0,
      totalMissingFile2: 0,
      totalMissingFile3: 0,
      totalMissingShopeeFile3: 0,
      totalRawMissingFile3: 0,
      totalRawMissingShopeeFile3: 0,
    },
  );

  const report: DailyUploadCompletenessReport = {
    year: selectedYear,
    availableYears,
    month: selectedMonth,
    availableMonths:
      availableMonths.length > 0 ? availableMonths : [selectedMonth],
    monthsOverview,
    mode,
    activeShop,
    availableShops: distinctShopRows
      .map((r) => String(r.shop_name ?? ""))
      .filter((s) => s.length > 0),
    rows,
    summary,
    recentImports: recentImportRows.map((r) => ({
      id: Number(r.id ?? 0),
      filename: String(r.filename ?? ""),
      fileType: String(r.file_type ?? "settlement"),
      periodStart: r.period_start ? String(r.period_start) : null,
      periodEnd: r.period_end ? String(r.period_end) : null,
      orderCount: Number(r.order_count ?? 0),
      importedAt: String(r.imported_at ?? ""),
    })),
  };

  if (cacheKey) {
    const cache = globalForCompletenessCache.__pcmsCompletenessCache ?? {};
    cache[cacheKey] = { report, cachedAtMs: Date.now() };
    globalForCompletenessCache.__pcmsCompletenessCache = cache;
  }

  return report;
}

