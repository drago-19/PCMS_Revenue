/** ชื่อร้านที่ระบบใช้เป็นมาตรฐาน กันชื่อเดียวกันที่ต่างตัวพิมพ์/จุด/ช่องว่างถูกแยกเป็นคนละร้าน */
const CANONICAL_SHOPS = ["Kiddee Shop", "Kissi Studio", "Kukid Shop"] as const;

function shopKey(name: string): string {
  return name.toLowerCase().replace(/[.\s_-]+/g, " ").trim();
}

const CANONICAL_BY_KEY = new Map<string, string>(
  CANONICAL_SHOPS.map((name) => [shopKey(name), name]),
);

/**
 * คืนชื่อร้านมาตรฐาน เช่น "kukid.shop" / "Kukid.Shop" / "kukid shop" → "Kukid Shop"
 * ไฟล์ Shopee เขียนชื่อผู้ขายเป็น "kukid.shop" แต่ไฟล์ Shipnity/TikTok ใช้ "Kukid Shop" (ร้านเดียวกัน)
 */
export function normalizeShopName(name: string | null | undefined): string | null {
  const trimmed = (name ?? "").replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return CANONICAL_BY_KEY.get(shopKey(trimmed)) ?? trimmed;
}
