import { requireApiAuth } from "@/lib/auth";
import { getAccountingOverview } from "@/lib/accounting";
import { toLightOverview } from "@/lib/accounting-payload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const period = url.searchParams.get("period") || url.searchParams.get("year") || "all";
  const light = url.searchParams.get("light") === "1";
  const includeJournals = url.searchParams.get("journals") !== "0";

  try {
    const overview = await getAccountingOverview(period);
    // light=1: ตัด movements ของผังบัญชี (580 KB) ออก, journals=0: ไม่ส่งใบสำคัญทั้งชุด
    const data = light
      ? toLightOverview(overview, { includeJournals })
      : includeJournals
        ? overview
        : { ...overview, journals: [] };
    return Response.json(
      { ok: true, data, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    console.error("[GET /api/accounting] failed", {
      requestId: auth.requestId,
      message: err instanceof Error ? err.message : "unknown_error",
    });
    return Response.json(
      {
        error: "ไม่สามารถดึงข้อมูลระบบบริหารบัญชีได้",
        requestId: auth.requestId,
      },
      { status: 500, headers: { "x-request-id": auth.requestId } },
    );
  }
}
