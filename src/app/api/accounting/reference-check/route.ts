import { requireApiAuth } from "@/lib/auth";
import { findJournalByReferenceNo } from "@/lib/accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ตรวจเลขอ้างอิงซ้ำสด ๆ กับฐานข้อมูล — หน้าต่างสมุดรายวันเรียกตอนพิมพ์/เปิด เพื่อไม่ให้ข้อมูลที่โหลดไว้ตอนเปิดหน้าทำให้พลาดเลขที่เครื่องอื่นเพิ่งบันทึก */
export async function GET(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const ref = String(url.searchParams.get("ref") || "").trim().slice(0, 80);
  if (!ref) {
    return Response.json(
      { ok: true, match: null, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  }
  const exclude = String(url.searchParams.get("exclude") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);

  try {
    const match = await findJournalByReferenceNo(ref, exclude);
    return Response.json(
      { ok: true, match, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    console.error("[GET /api/accounting/reference-check] failed", {
      requestId: auth.requestId,
      message: err instanceof Error ? err.message : "unknown_error",
    });
    return Response.json(
      {
        error: "ไม่สามารถตรวจเลขที่เอกสารอ้างอิงได้",
        requestId: auth.requestId,
      },
      { status: 500, headers: { "x-request-id": auth.requestId } },
    );
  }
}
