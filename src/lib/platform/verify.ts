// ตัวเทียบข้อมูล TikTok API ↔ ฐานข้อมูล ↔ ยอดที่หน้าเว็บคำนวณ
// ใช้โดย scripts/verify-platform-sync.ts และเทสต์ (tests/platform-verify.test.ts)
// กฎ: ฟังก์ชันในไฟล์นี้เป็น pure — ไม่แตะ DB/เครือข่าย เพื่อให้เทสต์ได้โดยไม่ต้องมีข้อมูลจริง

export interface StatementSnapshot {
  id: string;
  revenue: number;
  fee: number;
  adjustment: number;
  settlement: number;
}

export interface StatementTotals {
  count: number;
  revenue: number;
  fee: number;
  adjustment: number;
  settlement: number;
}

export interface StatementCompare {
  ok: boolean;
  /** มีใน API แต่ไม่มีในฐานข้อมูล — ต้องดึงเพิ่ม/ซิงก์ขาด */
  missing: string[];
  /** มีในฐานข้อมูลแต่ API ไม่คืนแล้ว — ต้องลบ (ต้นเหตุยอดซ้ำ) */
  stale: string[];
  /** มีทั้งสองฝั่งแต่ตัวเลขไม่ตรงกัน */
  mismatched: Array<{ id: string; field: "revenue" | "fee" | "adjustment" | "settlement"; api: number; db: number }>;
  apiTotals: StatementTotals;
  dbTotals: StatementTotals;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function sumStatements(rows: StatementSnapshot[]): StatementTotals {
  const totals = rows.reduce(
    (acc, row) => ({
      count: acc.count + 1,
      revenue: acc.revenue + row.revenue,
      fee: acc.fee + row.fee,
      adjustment: acc.adjustment + row.adjustment,
      settlement: acc.settlement + row.settlement,
    }),
    { count: 0, revenue: 0, fee: 0, adjustment: 0, settlement: 0 },
  );
  return {
    count: totals.count,
    revenue: round2(totals.revenue),
    fee: round2(totals.fee),
    adjustment: round2(totals.adjustment),
    settlement: round2(totals.settlement),
  };
}

/**
 * เทียบชุด statement ของ TikTok API กับที่เก็บในฐานข้อมูล
 * ตรวจ 3 อย่าง: id หาย (missing), id เกินที่ API ไม่มีแล้ว (stale), ตัวเลขต่าง (mismatched)
 */
export function compareStatements(apiRows: StatementSnapshot[], dbRows: StatementSnapshot[]): StatementCompare {
  const apiById = new Map(apiRows.map((row) => [row.id, row]));
  const dbById = new Map(dbRows.map((row) => [row.id, row]));

  const missing: string[] = [];
  const stale: string[] = [];
  const mismatched: StatementCompare["mismatched"] = [];

  for (const [id, apiRow] of apiById) {
    const dbRow = dbById.get(id);
    if (!dbRow) {
      missing.push(id);
      continue;
    }
    for (const field of ["revenue", "fee", "adjustment", "settlement"] as const) {
      if (Math.abs(round2(apiRow[field]) - round2(dbRow[field])) > 0.001) {
        mismatched.push({ id, field, api: round2(apiRow[field]), db: round2(dbRow[field]) });
      }
    }
  }
  for (const id of dbById.keys()) {
    if (!apiById.has(id)) stale.push(id);
  }

  const apiTotals = sumStatements(apiRows);
  const dbTotals = sumStatements(dbRows);
  return {
    ok: missing.length === 0 && stale.length === 0 && mismatched.length === 0,
    missing,
    stale,
    mismatched,
    apiTotals,
    dbTotals,
  };
}

export interface IdCompare {
  ok: boolean;
  missing: string[];
  stale: string[];
}

/** เทียบชุด id (ออเดอร์/สต็อก) ระหว่าง API กับฐานข้อมูล */
export function compareIds(apiIds: string[], dbIds: string[]): IdCompare {
  const apiSet = new Set(apiIds);
  const dbSet = new Set(dbIds);
  const missing = [...apiSet].filter((id) => !dbSet.has(id));
  const stale = [...dbSet].filter((id) => !apiSet.has(id));
  return { ok: missing.length === 0 && stale.length === 0, missing, stale };
}

export interface PageTotalsInput {
  statements: number;
  revenue: number;
  fee: number;
  adjustment: number;
  settlement: number;
}

/**
 * ยอดที่หน้า /platform/statements คำนวณ (รวม statementCount ต่อวัน) ต้องเท่ากับยอดดิบในฐานข้อมูล
 * ต่างกันแม้แต่ cent เดียว = หน้าเว็บคำนวณผิด (เช่น group ซ้ำ/รวมข้ามร้าน)
 */
export function pageTotalsDiffer(page: PageTotalsInput, db: PageTotalsInput): string[] {
  const diffs: string[] = [];
  for (const field of ["statements", "revenue", "fee", "adjustment", "settlement"] as const) {
    if (Math.abs(round2(page[field]) - round2(db[field])) > 0.001) {
      diffs.push(`${field}: หน้าเว็บ ${round2(page[field])} ≠ ฐานข้อมูล ${round2(db[field])}`);
    }
  }
  return diffs;
}
