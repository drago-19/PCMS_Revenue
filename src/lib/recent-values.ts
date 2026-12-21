/**
 * ความจำค่าที่ผู้ใช้เคยกรอกในช่องข้อความ (เก็บใน localStorage ของเบราว์เซอร์นั้น)
 * ใช้เติมตัวเลือกให้ช่องพิมพ์ซ้ำ ๆ ผ่าน <datalist> โดยไม่ต้องแก้ schema/API
 */
const STORAGE_PREFIX = "pcms:recent-values:";
const MAX_RECENT_VALUES = 20;

function getStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** ค่าเดิมล่าสุดก่อน (ตัดช่องว่างหัวท้าย, ตัดค่าว่าง, ไม่ซ้ำ) */
export function readRecentValues(key: string): string[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${key}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const value = item.trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      list.push(value);
    }
    return list;
  } catch {
    return [];
  }
}

/** จำค่าที่เพิ่งกรอกไว้ต้นรายการ เก็บสูงสุด MAX_RECENT_VALUES ค่า */
export function rememberRecentValue(key: string, value: string): void {
  const trimmed = value.trim();
  if (!trimmed) return;
  const storage = getStorage();
  if (!storage) return;
  try {
    const next = [
      trimmed,
      ...readRecentValues(key).filter((item) => item !== trimmed),
    ].slice(0, MAX_RECENT_VALUES);
    storage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(next));
  } catch {
    // localStorage เต็มหรือถูกปิด — ข้ามได้ ช่องพิมพ์ยังทำงานปกติ
  }
}
