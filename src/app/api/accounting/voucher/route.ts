import { requireApiAuth } from "@/lib/auth";
import { getJournalVoucherById } from "@/lib/accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ใบสำคัญรายใบ — แท็บภาษีส่งเฉพาะข้อมูลอ้างอิงในรายการ จึงดึงใบเต็มเมื่อคลิกดู */
export async function GET(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const id = (url.searchParams.get("id") || "").trim();
  const period = url.searchParams.get("period") || "all";
  if (!id) {
    return Response.json(
      { error: "ต้องระบุรหัสใบสำคัญ", requestId: auth.requestId },
      { status: 400, headers: { "x-request-id": auth.requestId } },
    );
  }

  try {
    const voucher = await getJournalVoucherById(id, period);
    if (!voucher) {
      return Response.json(
        { error: "ไม่พบใบสำคัญนี้", requestId: auth.requestId },
        { status: 404, headers: { "x-request-id": auth.requestId } },
      );
    }
    return Response.json(
      { ok: true, voucher, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    console.error("[GET /api/accounting/voucher] failed", {
      requestId: auth.requestId,
      message: err instanceof Error ? err.message : "unknown_error",
    });
    return Response.json(
      { error: "ไม่สามารถดึงใบสำคัญได้", requestId: auth.requestId },
      { status: 500, headers: { "x-request-id": auth.requestId } },
    );
  }
}
