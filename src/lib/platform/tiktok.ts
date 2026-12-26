// ตัวเรียก TikTok Shop Open API — เฉพาะงานนำเข้าข้อมูลจากแพลตฟอร์ม (หน้า /platform)
//
// แยกจากระบบนำเข้าไฟล์เดิมโดยสิ้นเชิง: ไม่เขียนลง transactions / oms_orders / invoice_registry
// เอกสาร: https://partner.tiktokshop.com/docv2/page/authorization-overview-202407
//         https://partner.tiktokshop.com/docv2/page/sign-your-api-request
//
// การเซ็นชื่อ: sign = HMAC_SHA256(app_secret, app_secret + path + {key}{value} เรียงตาม key + body + app_secret)
// โดยตัด `sign` และ `access_token` ออก และส่ง access token ทาง header `x-tts-access-token`

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TIKTOK_API_BASE = "https://open-api.tiktokglobalshop.com";
export const TIKTOK_AUTH_BASE = "https://auth.tiktok-shops.com";
export const TIKTOK_AUTHORIZE_URL = "https://services.tiktokshop.com/open/authorize";

/** คุกกี้เก็บ state ระหว่างเริ่ม authorize กับรับ callback (กันคำขอปลอม) */
export const TIKTOK_OAUTH_STATE_COOKIE = "tt_oauth_state";

export interface TikTokAppConfig {
  appKey: string;
  appSecret: string;
  serviceId: string;
}

export class TikTokApiError extends Error {
  readonly code: number | null;
  readonly requestId: string | null;

  constructor(message: string, code: number | null = null, requestId: string | null = null) {
    super(message);
    this.name = "TikTokApiError";
    this.code = code;
    this.requestId = requestId;
  }
}

/** ค่าที่ต้องใช้กันการปลอมคำขอ (state) — สุ่มใหม่ทุกครั้งที่เริ่ม authorize */
export function createOAuthState(): string {
  return randomBytes(16).toString("hex");
}

export function buildAuthorizeUrl(config: TikTokAppConfig, state: string): string {
  const url = new URL(TIKTOK_AUTHORIZE_URL);
  url.searchParams.set("service_id", config.serviceId);
  url.searchParams.set("state", state);
  return url.toString();
}

export function signRequest({
  path,
  query,
  body,
  appSecret,
}: {
  path: string;
  query: Record<string, string>;
  body?: string;
  appSecret: string;
}): string {
  const keys = Object.keys(query)
    .filter((key) => key !== "sign" && key !== "access_token")
    .sort();

  let input = path;
  for (const key of keys) {
    input += key + query[key];
  }
  if (body) input += body;

  return createHmac("sha256", appSecret)
    .update(appSecret + input + appSecret)
    .digest("hex");
}

/**
 * ลบความลับออกจากข้อความ error ก่อนส่งต่อ บันทึก หรือใส่ใน URL
 * (fetch error ของ Node บางกรณีมี URL เต็มติดมา ซึ่งมี app_secret อยู่ใน query)
 */
export function redactSecret(message: string, secret: string): string {
  let out = message;
  if (secret) out = out.split(secret).join("[redacted]");
  out = out.replace(/app_secret=[^&\s"']+/gi, "app_secret=[redacted]");
  out = out.replace(/refresh_token=[^&\s"']+/gi, "refresh_token=[redacted]");
  out = out.replace(/auth_code=[^&\s"']+/gi, "auth_code=[redacted]");
  return out.slice(0, 400);
}

/** เรียก fetch และแปลง network error เป็นข้อความที่ไม่มีข้อมูลลับ */
async function safeFetch(url: URL, secret: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    const raw = err instanceof Error ? err.message : "เชื่อมต่อ TikTok ไม่สำเร็จ";
    throw new TikTokApiError(redactSecret(raw, secret));
  }
}

/**
 * กันยิงถี่เกินลิมิตของ TikTok (Dynamic QPS — แนะนำ 3–10 req/s สำหรับ read/sync)
 * ยิงพร้อมกันได้ไม่เกิน N คำขอ (ค่าเริ่มต้น 3) และเว้นระยะขั้นต่ำระหว่างการเริ่มแต่ละคำขอ
 * ถ้าถูกจำกัดอัตราจะถอยแล้วลองใหม่ตามเดิม
 */
const MAX_RETRIES = 5;

let lastCallAt = 0;
let inFlight = 0;
const waiting: Array<() => void> = [];

// อ่านค่าจาก env ตอนเรียก เพื่อให้เทสต์ปรับได้โดยไม่ต้อง import ใหม่
function minIntervalMs(): number {
  // 250 ms ≈ 4 คำขอ/วินาที — อยู่ในช่วงที่ TikTok แนะนำ (3–10 rps) แต่ไม่ถึงเพดาน
  const value = Number(process.env.TIKTOK_MIN_INTERVAL_MS ?? 250);
  return Number.isFinite(value) && value >= 0 ? value : 250;
}

function maxConcurrency(): number {
  const value = Number(process.env.TIKTOK_MAX_CONCURRENCY ?? 3);
  if (!Number.isFinite(value) || value < 1) return 3;
  return Math.min(8, Math.floor(value));
}

/** จองช่อง: รอให้มีช่องว่าง แล้วเว้นระยะขั้นต่ำก่อนเริ่มคำขอ */
async function acquireSlot(): Promise<void> {
  if (inFlight >= maxConcurrency()) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  inFlight += 1;

  const wait = lastCallAt + minIntervalMs() - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastCallAt = Date.now();
}

function releaseSlot(): void {
  inFlight = Math.max(0, inFlight - 1);
  const next = waiting.shift();
  if (next) next();
}

function backoffDelay(attempt: number, retryAfterHeader: string | null): number {
  const baseMs = Number(process.env.TIKTOK_RETRY_BASE_MS ?? 1000);
  const retryAfter = Number(retryAfterHeader);
  const base =
    Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter * 1000
      : (Number.isFinite(baseMs) ? baseMs : 1000) * 2 ** attempt;
  const jitter = Math.floor(Math.random() * Math.min(500, base));
  return Math.min(base + jitter, 60_000);
}

interface TikTokEnvelope<T> {
  code: number;
  message: string;
  request_id?: string;
  data?: T;
}

async function readEnvelope<T>(response: Response): Promise<T> {
  let payload: TikTokEnvelope<T> | null = null;
  try {
    payload = (await response.json()) as TikTokEnvelope<T>;
  } catch {
    throw new TikTokApiError(`TikTok ตอบกลับไม่ใช่ JSON (HTTP ${response.status})`);
  }

  if (!response.ok || !payload || payload.code !== 0) {
    throw new TikTokApiError(
      payload?.message || `TikTok API error (HTTP ${response.status})`,
      payload?.code ?? null,
      payload?.request_id ?? null,
    );
  }
  return (payload.data ?? {}) as T;
}

async function readJson<T>(response: Response): Promise<TikTokEnvelope<T> | null> {
  try {
    return (await response.json()) as TikTokEnvelope<T>;
  } catch {
    return null;
  }
}

const CLOCK_SKEW_THRESHOLD_SEC = 5;

let clockOffsetSeconds = 0;

/** เวลาปัจจุบัน (วินาที Unix) ที่ชดเชยส่วนต่างกับนาฬิกาเซิร์ฟเวอร์ของ TikTok แล้ว */
export function tikTokNowSeconds(): number {
  return Math.floor(Date.now() / 1000) + clockOffsetSeconds;
}

/** รีเซ็ตค่าชดเชยนาฬิกา (ใช้ในเทสต์เพื่อให้แต่ละเคสเริ่มจากศูนย์) */
export function resetTikTokClockOffset(): void {
  clockOffsetSeconds = 0;
}

function syncClockOffsetFromResponse(response: Response): boolean {
  const dateHeader = response.headers.get("date");
  if (!dateHeader) return false;

  const serverMs = Date.parse(dateHeader);
  if (!Number.isFinite(serverMs)) return false;

  const serverSec = Math.floor(serverMs / 1000);
  const localSec = Math.floor(Date.now() / 1000);
  const rawOffset = serverSec - localSec;
  const nextOffset = Math.abs(rawOffset) >= CLOCK_SKEW_THRESHOLD_SEC ? rawOffset : 0;
  const changed = Math.abs(nextOffset - clockOffsetSeconds) >= 2;
  clockOffsetSeconds = nextOffset;
  return changed;
}

function isTimestampError<T>(payload: TikTokEnvelope<T> | null): boolean {
  const message = payload?.message ?? "";
  return /\btimestamp\b/i.test(message);
}

function buildSignedApiUrl({
  config,
  path,
  query,
  rawBody,
}: {
  config: TikTokAppConfig;
  path: string;
  query: Record<string, string>;
  rawBody: string;
}): URL {
  const params: Record<string, string> = {
    ...query,
    app_key: config.appKey,
    timestamp: String(tikTokNowSeconds()),
  };

  const sign = signRequest({
    path,
    query: params,
    body: rawBody,
    appSecret: config.appSecret,
  });

  const url = new URL(TIKTOK_API_BASE + path);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  url.searchParams.set("sign", sign);
  return url;
}

function unwrapEnvelope<T>(response: Response, payload: TikTokEnvelope<T> | null): T {
  if (!response.ok || !payload || payload.code !== 0) {
    throw new TikTokApiError(
      payload?.message || `TikTok API error (HTTP ${response.status})`,
      payload?.code ?? null,
      payload?.request_id ?? null,
    );
  }
  return (payload.data ?? {}) as T;
}

/**
 * เรียก endpoint ที่รับไฟล์ (multipart/form-data) เช่น อัปโหลดรูปสินค้า
 * TikTok คิดลายเซ็นจาก query เท่านั้น ไม่รวมเนื้อไฟล์ — จึงเซ็นด้วย rawBody ว่าง
 */
export async function callTikTokMultipart<T>({
  config,
  path,
  query = {},
  form,
  accessToken,
}: {
  config: TikTokAppConfig;
  path: string;
  query?: Record<string, string>;
  form: FormData;
  accessToken?: string;
}): Promise<T> {
  await acquireSlot();
  try {
    const url = buildSignedApiUrl({ config, path, query, rawBody: "" });
    const response = await safeFetch(url, config.appSecret, {
      method: "POST",
      cache: "no-store",
      headers: accessToken ? { "x-tts-access-token": accessToken } : {},
      body: form,
    });
    syncClockOffsetFromResponse(response);
    const payload = await readJson<T>(response);
    return unwrapEnvelope<T>(response, payload);
  } finally {
    releaseSlot();
  }
}

export async function callTikTokApi<T>({
  config,
  path,
  method = "GET",
  query = {},
  body,
  accessToken,
}: {
  config: TikTokAppConfig;
  path: string;
  method?: "GET" | "POST" | "PUT";
  query?: Record<string, string>;
  body?: unknown;
  accessToken?: string;
}): Promise<T> {
  const rawBody =
    body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);

  let retriedClockSkew = false;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
    await acquireSlot();

    const url = buildSignedApiUrl({ config, path, query, rawBody });

    const response = await safeFetch(url, config.appSecret, {
      method,
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        ...(accessToken ? { "x-tts-access-token": accessToken } : {}),
      },
      ...(method === "GET" ? {} : { body: rawBody }),
    }).finally(() => releaseSlot());

    const clockAdjusted = syncClockOffsetFromResponse(response);

    // 429 = ถูกจำกัดอัตรา (ฝั่ง transport) — ถอยแล้วลองใหม่ ไม่นับเป็น error
    if (response.status === 429) {
      if (attempt === MAX_RETRIES - 1) {
        throw new TikTokApiError("ถูกจำกัดอัตราการเรียก (429) — ลองใหม่ภายหลัง", 429);
      }
      await new Promise((resolve) =>
        setTimeout(resolve, backoffDelay(attempt, response.headers.get("retry-after"))),
      );
      continue;
    }

    const payload = await readJson<T>(response);

    // นาฬิกาเครื่องไม่ตรงกับ TikTok (> 30 วินาที): ชดเชยจาก header Date แล้วเซ็นใหม่ทันที 1 ครั้ง
    if (isTimestampError(payload) && clockAdjusted && !retriedClockSkew && attempt < MAX_RETRIES - 1) {
      retriedClockSkew = true;
      continue;
    }

    // 36009002 = TikTok แจ้งว่ายิงถี่เกิน — ถอยแล้วลองใหม่เช่นกัน
    if (payload?.code === 36009002 && attempt < MAX_RETRIES - 1) {
      await new Promise((resolve) =>
        setTimeout(resolve, backoffDelay(attempt, response.headers.get("retry-after"))),
      );
      continue;
    }

    return unwrapEnvelope<T>(response, payload);
  }

  throw new TikTokApiError("เรียก TikTok API ไม่สำเร็จหลังลองซ้ำครบจำนวน");
}

export interface TikTokTokenResult {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  grantedScopes: string[];
  sellerName: string | null;
  sellerBaseRegion: string | null;
}

interface RawTokenData {
  access_token?: string;
  access_token_expire_in?: number;
  refresh_token?: string;
  refresh_token_expire_in?: number;
  granted_scopes?: string[];
  seller_name?: string;
  seller_base_region?: string;
}

/**
 * แปลง `*_expire_in` ของ TikTok เป็นเวลาหมดอายุ
 *
 * TikTok ส่งมาเป็นเวลา Unix สัมบูรณ์ (วินาที) ไม่ใช่ระยะเวลา: ค่าที่ได้จริง
 * 1795248763 = 2026-11-21T08:12:43Z ซึ่งตรงกับนาทีที่ token หมดอายุและซิงก์ล้มทั้งระบบ
 * โค้ดรุ่นก่อนเอาไปบวกกับเวลาปัจจุบัน ทำให้ DB เก็บว่าหมดอายุปี 2083 จึงไม่มีใครต่ออายุเลย
 * ค่าที่เล็กกว่า 1e9 (ก่อนปี 2001) ยังถือเป็นระยะเวลาวินาทีตามรูปแบบเดิม
 */
export function parseTokenExpiry(value: number | undefined, nowMs: number): Date {
  const raw = Number(value ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return new Date(nowMs);
  if (raw >= 1_000_000_000) return new Date(raw * 1000);
  return new Date(nowMs + raw * 1000);
}

function toTokenResult(data: RawTokenData): TikTokTokenResult {
  const now = Date.now();
  if (!data.access_token || !data.refresh_token) {
    throw new TikTokApiError("TikTok ไม่ได้คืน access_token / refresh_token");
  }
  return {
    accessToken: data.access_token,
    accessTokenExpiresAt: parseTokenExpiry(data.access_token_expire_in, now),
    refreshToken: data.refresh_token,
    refreshTokenExpiresAt: parseTokenExpiry(data.refresh_token_expire_in, now),
    grantedScopes: Array.isArray(data.granted_scopes) ? data.granted_scopes : [],
    sellerName: data.seller_name ?? null,
    sellerBaseRegion: data.seller_base_region ?? null,
  };
}

/** แลก auth_code (อายุ 30 นาที ใช้ได้ครั้งเดียว) เป็น token */
export async function exchangeAuthCode(
  config: TikTokAppConfig,
  authCode: string,
): Promise<TikTokTokenResult> {
  const url = new URL(TIKTOK_AUTH_BASE + "/api/v2/token/get");
  url.searchParams.set("app_key", config.appKey);
  url.searchParams.set("app_secret", config.appSecret);
  url.searchParams.set("auth_code", authCode);
  // ค่าที่ TikTok กำหนดไว้จริงคือ authorized_code (ไม่ใช่ authorization_code)
  url.searchParams.set("grant_type", "authorized_code");

  await acquireSlot();
  const response = await safeFetch(url, config.appSecret, { cache: "no-store" }).finally(() =>
    releaseSlot(),
  );
  const data = await readEnvelope<RawTokenData>(response);
  return toTokenResult(data);
}

export async function refreshAccessToken(
  config: TikTokAppConfig,
  refreshToken: string,
): Promise<TikTokTokenResult> {
  const url = new URL(TIKTOK_AUTH_BASE + "/api/v2/token/refresh");
  url.searchParams.set("app_key", config.appKey);
  url.searchParams.set("app_secret", config.appSecret);
  url.searchParams.set("refresh_token", refreshToken);
  url.searchParams.set("grant_type", "refresh_token");

  await acquireSlot();
  const response = await safeFetch(url, config.appSecret, { cache: "no-store" }).finally(() =>
    releaseSlot(),
  );
  const data = await readEnvelope<RawTokenData>(response);
  return toTokenResult(data);
}

export interface TikTokShop {
  id: string;
  name: string;
  region: string | null;
  cipher: string;
  sellerType: string | null;
}

interface RawShopsData {
  shops?: Array<{
    id?: string;
    name?: string;
    region?: string;
    cipher?: string;
    seller_type?: string;
  }>;
}

/** ร้านที่ authorize แอปไว้ — ใช้เอา shop_cipher ซึ่งทุก API ระดับร้านต้องส่ง */
export async function getAuthorizedShops(
  config: TikTokAppConfig,
  accessToken: string,
): Promise<TikTokShop[]> {
  const data = await callTikTokApi<RawShopsData>({
    config,
    path: "/authorization/202309/shops",
    accessToken,
  });

  return (data.shops ?? [])
    .filter((shop): shop is { id: string; cipher: string } & typeof shop =>
      Boolean(shop.id && shop.cipher),
    )
    .map((shop) => ({
      id: shop.id,
      name: shop.name ?? shop.id,
      region: shop.region ?? null,
      cipher: shop.cipher,
      sellerType: shop.seller_type ?? null,
    }));
}

export interface TikTokOrder {
  id: string;
  status: string;
  createTime: number;
  paidTime: number | null;
  shippedTime: number | null;
  deliveredTime: number | null;
  cancelledTime: number | null;
  cancelReason: string | null;
  cancelUser: string | null;
  currency: string | null;
  totalAmount: string | null;
  trackingNumber: string | null;
  shippingProvider: string | null;
  /** user_id ของผู้ซื้อ — ใช้จับว่าลูกค้าคนเดิมซื้อซ้ำ ไม่ขึ้นกับชื่อที่ถูกปิด */
  buyerUserId: string | null;
  /** ชื่อ/เบอร์/ที่อยู่ที่ TikTok ส่งมา — ออเดอร์ที่ส่งผ่านขนส่งของ TikTok จะถูกปิดบางส่วน */
  recipientName: string | null;
  recipientPhone: string | null;
  province: string | null;
  district: string | null;
  postalCode: string | null;
  /** ชนิดออเดอร์จาก TikTok — PRE_ORDER = พรีออเดอร์ (ไม่ใช่ธงที่เราตั้งเอง) */
  orderType: string | null;
  /** วันที่ TikTok เริ่มจัดส่ง — ส่งมาเฉพาะออเดอร์ PRE_ORDER (หน่วยวินาที) */
  releaseDate: number | null;
  items: Array<{
    lineItemId: string;
    skuId: string | null;
    productName: string | null;
    skuName: string | null;
    imageUrl: string | null;
    quantity: number;
    salePrice: string | null;
    currency: string | null;
  }>;
  raw: unknown;
}

interface RawOrdersData {
  orders?: Array<Record<string, unknown>>;
  next_page_token?: string;
}

/**
 * ค้นหาออเดอร์ตามช่วงเวลา (ต้องมีสิทธิ์ Order Information)
 * timeField = "create" → ออเดอร์ที่สร้างในช่วงนั้น (ใช้ตอนดึงย้อน)
 * timeField = "update" → ออเดอร์ที่ถูกแก้ไขในช่วงนั้น (ใช้ตอนดึงสด — จับสถานะที่เปลี่ยนด้วย)
 */
export async function searchOrders({
  config,
  accessToken,
  shopCipher,
  timeGe,
  timeLt,
  timeField = "create",
  pageToken,
  pageSize = 100,
}: {
  config: TikTokAppConfig;
  accessToken: string;
  shopCipher: string;
  timeGe: number;
  timeLt: number;
  timeField?: "create" | "update";
  pageToken?: string;
  pageSize?: number;
}): Promise<{ orders: TikTokOrder[]; nextPageToken: string | null }> {
  const byUpdate = timeField === "update";
  const query: Record<string, string> = {
    shop_cipher: shopCipher,
    page_size: String(pageSize),
    sort_field: byUpdate ? "update_time" : "create_time",
    sort_order: "ASC",
  };
  if (pageToken) query.page_token = pageToken;

  const data = await callTikTokApi<RawOrdersData>({
    config,
    path: "/order/202309/orders/search",
    method: "POST",
    query,
    body: byUpdate
      ? { update_time_ge: timeGe, update_time_lt: timeLt }
      : { create_time_ge: timeGe, create_time_lt: timeLt },
    accessToken,
  });

  const num = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const str = (value: unknown): string | null =>
    typeof value === "string" && value.length > 0 ? value : null;

  const orders: TikTokOrder[] = (data.orders ?? []).map((row) => {
    const payment = (row.payment ?? {}) as Record<string, unknown>;
    const cancellation = (row.cancellation ?? row.cancel_info ?? {}) as Record<string, unknown>;
    const tracking = (row.tracking_number ?? {}) as Record<string, unknown>;
    const lineItems = Array.isArray(row.line_items) ? (row.line_items as Array<Record<string, unknown>>) : [];
    const address = (row.recipient_address ?? {}) as Record<string, unknown>;
    const districtInfo = Array.isArray(address.district_info)
      ? (address.district_info as Array<Record<string, unknown>>)
      : [];
    // L0 = ประเทศ · L1 = จังหวัด · L2 = อำเภอ/เขต — ระดับที่ลึกกว่านี้ถูกปิดเมื่อเป็นออเดอร์ 4PL
    const districtAt = (level: string): string | null => {
      const found = districtInfo.find((entry) => entry.address_level === level);
      return found ? str(found.address_name) : null;
    };

    return {
      id: String(row.id ?? ""),
      status: String(row.status ?? "UNKNOWN"),
      createTime: num(row.create_time) ?? 0,
      paidTime: num(row.paid_time),
      shippedTime: num(row.rts_time) ?? num(row.shipped_time),
      deliveredTime: num(row.delivered_time),
      cancelledTime: num(row.cancelled_time),
      cancelReason: str(cancellation.reason) ?? str(row.cancel_reason),
      cancelUser: str(cancellation.initiator) ?? str(cancellation.cancel_user),
      currency: str(payment.currency),
      totalAmount: str(payment.total_amount),
      trackingNumber: str(tracking.number) ?? str(row.tracking_number_text),
      shippingProvider: str(row.shipping_provider) ?? str(row.shipping_provider_name),
      buyerUserId: str(row.user_id),
      recipientName: str(address.name),
      recipientPhone: str(address.phone_number),
      province: districtAt("L1"),
      district: districtAt("L2"),
      postalCode: str(address.postal_code),
      orderType: str(row.order_type),
      releaseDate: num(row.release_date),
      items: lineItems.map((item) => ({
        lineItemId: String(item.id ?? ""),
        skuId: str(item.sku_id),
        productName: str(item.product_name),
        skuName: str(item.sku_name),
        imageUrl: str(item.sku_image),
        // TikTok ไม่ส่ง quantity มาใน line_items บางออเดอร์ — ถือเป็น 1 ชิ้น
        quantity:
          typeof item.quantity === "number"
            ? item.quantity
            : typeof item.item_quantity === "number"
              ? item.item_quantity
              : 1,
        salePrice: str(item.sale_price),
        currency: str(item.currency),
      })),
      raw: row,
    };
  });

  return { orders, nextPageToken: data.next_page_token ?? null };
}

export interface TikTokReturnItem {
  lineItemId: string;
  orderLineItemId: string | null;
  skuId: string | null;
  sellerSku: string | null;
  productName: string | null;
  quantity: number;
  refundAmount: string | null;
}

export interface TikTokReturn {
  id: string;
  orderId: string;
  returnType: string | null;
  status: string | null;
  reason: string | null;
  reasonText: string | null;
  trackingNumber: string | null;
  providerName: string | null;
  /** รวมยอดที่จะคืนให้ลูกค้าจากทุกรายการ (ถ้า API ส่งมา) */
  refundTotal: string | null;
  createTime: number | null;
  updateTime: number | null;
  items: TikTokReturnItem[];
  raw: unknown;
}

interface RawReturnsData {
  return_orders?: Array<Record<string, unknown>>;
  returns?: Array<Record<string, unknown>>;
  next_page_token?: string;
}

// เวอร์ชันของเส้นทางคืนสินค้าที่แอปนี้เรียกได้จริง — จำไว้หลังสำเร็จครั้งแรก
// จะได้ไม่ต้องลองผิดเวอร์ชันซ้ำทุกรอบ (202602 เป็นตัวใหม่; แอปที่ยังไม่อัปเกรดจะใช้ 202309)
let returnsPathVersion: string | null = null;

/**
 * ค้นหาคำขอคืนสินค้า/คืนเงินตามช่วงเวลา (ต้องมีสิทธิ์ seller.return_refund.basic)
 * timeField = "update" สำหรับรอบดึงสด (จับสถานะที่เปลี่ยน เช่น ลูกค้าส่งของกลับแล้ว)
 * timeField = "create" สำหรับดึงย้อนครั้งแรก
 */
export async function searchReturns({
  config,
  accessToken,
  shopCipher,
  timeGe,
  timeLt,
  timeField = "update",
  pageToken,
  pageSize = 50,
}: {
  config: TikTokAppConfig;
  accessToken: string;
  shopCipher: string;
  timeGe: number;
  timeLt: number;
  timeField?: "create" | "update";
  pageToken?: string;
  pageSize?: number;
}): Promise<{ returns: TikTokReturn[]; nextPageToken: string | null }> {
  const byUpdate = timeField === "update";
  const query: Record<string, string> = {
    shop_cipher: shopCipher,
    page_size: String(pageSize),
    sort_field: byUpdate ? "update_time" : "create_time",
    sort_order: "ASC",
  };
  if (pageToken) query.page_token = pageToken;

  const body = byUpdate
    ? { update_time_ge: timeGe, update_time_lt: timeLt }
    : { create_time_ge: timeGe, create_time_lt: timeLt };

  const candidates = returnsPathVersion ? [returnsPathVersion] : ["202602", "202309"];
  let data: RawReturnsData | null = null;
  let lastError: unknown = null;
  for (const version of candidates) {
    try {
      data = await callTikTokApi<RawReturnsData>({
        config,
        path: `/return_refund/${version}/returns/search`,
        method: "POST",
        query,
        body,
        accessToken,
      });
      returnsPathVersion = version;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!data) throw lastError instanceof Error ? lastError : new Error("ดึงคำขอคืนสินค้าไม่สำเร็จ");

  const num = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const str = (value: unknown): string | null =>
    typeof value === "string" && value.length > 0 ? value : null;
  const money = (value: unknown): string | null => {
    if (typeof value === "string" && value.length > 0) return value;
    if (typeof value === "number" && Number.isFinite(value)) return value.toFixed(2);
    return null;
  };

  const rows = data.return_orders ?? data.returns ?? [];
  const returns: TikTokReturn[] = rows
    .map((row) => {
      const lines = Array.isArray(row.return_line_items)
        ? (row.return_line_items as Array<Record<string, unknown>>)
        : [];
      const items: TikTokReturnItem[] = lines
        .map((line, index) => {
          const refund = (line.refund_amount ?? {}) as Record<string, unknown>;
          return {
            lineItemId: str(line.return_line_item_id) ?? `${str(row.return_id) ?? "return"}-${index}`,
            orderLineItemId: str(line.order_line_item_id),
            skuId: str(line.sku_id),
            sellerSku: str(line.seller_sku),
            productName: str(line.product_name) ?? str(line.sku_name),
            quantity: num(line.quantity) ?? 0,
            refundAmount: money(refund.refund_total),
          };
        });
      const refundTotal = items.reduce((sum, item) => sum + Number(item.refundAmount ?? 0), 0);
      return {
        id: str(row.return_id) ?? "",
        orderId: str(row.order_id) ?? "",
        returnType: str(row.return_type),
        status: str(row.return_status),
        reason: str(row.return_reason),
        reasonText: str(row.return_reason_text),
        trackingNumber: str(row.return_tracking_number),
        providerName: str(row.return_provider_name),
        createTime: num(row.create_time),
        updateTime: num(row.update_time),
        items,
        refundTotal: items.some((item) => item.refundAmount !== null)
          ? refundTotal.toFixed(2)
          : null,
        raw: row,
      };
    })
    .filter((row) => row.id.length > 0 && row.orderId.length > 0);

  return { returns, nextPageToken: data.next_page_token ?? null };
}

export interface TikTokStatementTransaction {
  statementId: string;
  type: string;
  orderId: string | null;
  orderCreateTime: number | null;
  settlementAmount: string;
  revenueAmount: string;
  feeAndTaxAmount: string;
  shippingCostAmount: string;
  currency: string;
  raw: unknown;
}

interface RawStatementTransactionsData {
  id?: string;
  currency?: string;
  transactions?: Array<Record<string, unknown>>;
  next_page_token?: string;
}

/** รายการเงินต่อออเดอร์ของ statement หนึ่งใบ — ตัวเลขที่ใช้กระทบยอด/ภาษี */
export async function listStatementTransactions({
  config,
  accessToken,
  shopCipher,
  statementId,
  pageToken,
  pageSize = 100,
}: {
  config: TikTokAppConfig;
  accessToken: string;
  shopCipher: string;
  statementId: string;
  pageToken?: string;
  pageSize?: number;
}): Promise<{ transactions: TikTokStatementTransaction[]; nextPageToken: string | null; currency: string }> {
  const query: Record<string, string> = {
    shop_cipher: shopCipher,
    page_size: String(pageSize),
    sort_field: "order_create_time",
    sort_order: "ASC",
  };
  if (pageToken) query.page_token = pageToken;

  const data = await callTikTokApi<RawStatementTransactionsData>({
    config,
    path: `/finance/202501/statements/${encodeURIComponent(statementId)}/statement_transactions`,
    query,
    accessToken,
  });

  const num = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const str = (value: unknown): string | null =>
    typeof value === "string" && value.length > 0 ? value : null;

  const transactions: TikTokStatementTransaction[] = (data.transactions ?? []).map((row) => ({
    statementId,
    type: str(row.type) ?? "UNKNOWN",
    orderId: str(row.order_id) ?? str(row.associated_order_id),
    orderCreateTime: num(row.order_create_time) ?? num(row.create_time),
    settlementAmount: str(row.settlement_amount) ?? "0",
    revenueAmount: str(row.revenue_amount) ?? "0",
    // TikTok ใช้ชื่อฟิลด์ fee_tax_amount (ไม่ใช่ fee_and_tax_amount)
    feeAndTaxAmount: str(row.fee_tax_amount) ?? str(row.fee_and_tax_amount) ?? "0",
    shippingCostAmount: str(row.shipping_cost_amount) ?? "0",
    currency: str(row.currency) ?? str(data.currency) ?? "THB",
    raw: row,
  }));

  return {
    transactions,
    nextPageToken: data.next_page_token ?? null,
    currency: str(data.currency) ?? "THB",
  };
}

/** เหตุการณ์ที่เราต้องการรับแจ้งจาก TikTok (มีเมื่อข้อมูลเปลี่ยนจริง ไม่ต้องดึงเป็นรอบ) */
export const TIKTOK_WEBHOOK_EVENTS = [
  "ORDER_STATUS_CHANGE",
  "CANCELLATION_STATUS_CHANGE",
  "RETURN_STATUS_CHANGE",
  "RECIPIENT_ADDRESS_UPDATE",
] as const;

/**
 * ตรวจลายเซ็นของ webhook: TikTok Shop เซ็น HMAC-SHA256(app_secret, app_key + rawBody)
 * เป็น hex ตัวเล็ก ส่งมาใน header Authorization (ไม่มี Bearer)
 *
 * เคยเซ็นแค่ body — webhook ของจริงจึงถูกปฏิเสธ 401 ทุกครั้ง (พบ 18 พ.ย. 2026 จาก log prod)
 * สเปก: Hookdeck tiktok-shop-webhooks · ไม่มี timestamp ในลายเซ็น
 */
export function verifyWebhookSignature({
  rawBody,
  signature,
  appSecret,
  appKey,
}: {
  rawBody: string;
  signature: string | null;
  appSecret: string;
  appKey: string;
}): boolean {
  if (!signature) return false;
  const expected = createHmac("sha256", appSecret).update(appKey + rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.trim().toLowerCase(), "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** สมัครรับแจ้งเตือนสำหรับร้านหนึ่ง (ต้องมีสิทธิ์ของร้านนั้น) */
export async function registerWebhooks({
  config,
  accessToken,
  shopCipher,
  address,
  eventTypes = TIKTOK_WEBHOOK_EVENTS,
}: {
  config: TikTokAppConfig;
  accessToken: string;
  shopCipher: string;
  address: string;
  eventTypes?: readonly string[];
}): Promise<void> {
  for (const eventType of eventTypes) {
    await callTikTokApi({
      config,
      path: "/event/202309/webhooks",
      method: "PUT",
      query: { shop_cipher: shopCipher },
      body: { address, event_type: eventType },
      accessToken,
    });
  }
}

export interface TikTokPackage {
  id: string;
  status: string;
  createTime: number;
  updateTime: number;
  trackingNumber: string | null;
  shippingProvider: string | null;
  orderIds: string[];
}

interface RawPackagesData {
  packages?: Array<{
    id?: string;
    status?: string;
    create_time?: number;
    update_time?: number;
    tracking_number?: string;
    shipping_provider_name?: string;
    orders?: Array<{ id?: string }>;
  }>;
  total_count?: number;
  next_page_token?: string;
}

/** ค้นหาพัสดุตามช่วงเวลาที่สร้าง — ใช้ทำสรุปสถานะขนส่ง (ไม่ต้องใช้ Order Information) */
export async function searchPackages({
  config,
  accessToken,
  shopCipher,
  createTimeGe,
  createTimeLt,
  pageSize = 100,
  packageStatus,
  pageToken,
}: {
  config: TikTokAppConfig;
  accessToken: string;
  shopCipher: string;
  createTimeGe: number;
  createTimeLt: number;
  pageSize?: number;
  packageStatus?: string;
  pageToken?: string;
}): Promise<{ packages: TikTokPackage[]; totalCount: number; nextPageToken: string | null }> {
  const data = await callTikTokApi<RawPackagesData>({
    config,
    path: "/fulfillment/202309/packages/search",
    method: "POST",
    query: {
      shop_cipher: shopCipher,
      page_size: String(pageSize),
      sort_field: "create_time",
      sort_order: "DESC",
      ...(pageToken ? { page_token: pageToken } : {}),
    },
    body: {
      create_time_ge: createTimeGe,
      create_time_lt: createTimeLt,
      ...(packageStatus ? { package_status: packageStatus } : {}),
    },
    accessToken,
  });

  return {
    packages: (data.packages ?? []).map((row) => ({
      id: row.id ?? "",
      status: row.status ?? "UNKNOWN",
      createTime: row.create_time ?? 0,
      updateTime: row.update_time ?? 0,
      trackingNumber: row.tracking_number ?? null,
      shippingProvider: row.shipping_provider_name ?? null,
      orderIds: (row.orders ?? []).map((order) => order.id ?? "").filter(Boolean),
    })),
    totalCount: data.total_count ?? 0,
    nextPageToken: data.next_page_token ?? null,
  };
}

export interface TikTokStatement {
  id: string;
  statementTime: number;
  settlementAmount: string;
  currency: string;
  paymentStatus: string;
  adjustmentAmount: string;
  revenueAmount: string | null;
  feeAmount: string | null;
}

interface RawStatementsData {
  statements?: Array<{
    id?: string;
    statement_time?: number;
    settlement_amount?: string;
    currency?: string;
    payment_status?: string;
    adjustment_amount?: string;
    revenue_amount?: string;
    fee_amount?: string;
  }>;
  next_page_token?: string;
}

/** Statement รายวันของ TikTok — ใช้เป็นตัวทดสอบว่าเชื่อมต่อและสิทธิ์ Finance ใช้ได้จริง */
export async function listStatements({
  config,
  accessToken,
  shopCipher,
  fromUnix,
  toUnix,
  pageSize = 20,
  pageToken,
}: {
  config: TikTokAppConfig;
  accessToken: string;
  shopCipher: string;
  fromUnix?: number;
  toUnix?: number;
  pageSize?: number;
  pageToken?: string;
}): Promise<{ statements: TikTokStatement[]; nextPageToken: string | null }> {
  const query: Record<string, string> = {
    shop_cipher: shopCipher,
    page_size: String(pageSize),
    sort_field: "statement_time",
    sort_order: "DESC",
  };
  if (fromUnix) query.statement_time_ge = String(fromUnix);
  if (toUnix) query.statement_time_lt = String(toUnix);
  if (pageToken) query.page_token = pageToken;

  const data = await callTikTokApi<RawStatementsData>({
    config,
    path: "/finance/202309/statements",
    query,
    accessToken,
  });

  return {
    statements: (data.statements ?? []).map((row) => ({
      id: row.id ?? "",
      statementTime: row.statement_time ?? 0,
      settlementAmount: row.settlement_amount ?? "0",
      currency: row.currency ?? "THB",
      paymentStatus: row.payment_status ?? "UNKNOWN",
      adjustmentAmount: row.adjustment_amount ?? "0",
      revenueAmount: row.revenue_amount ?? null,
      feeAmount: row.fee_amount ?? null,
    })),
    nextPageToken: data.next_page_token ?? null,
  };
}
