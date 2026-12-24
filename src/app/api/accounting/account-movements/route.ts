import { requireApiAuth } from "@/lib/auth";
import { getAccountLedgerMovements } from "@/lib/accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const period = url.searchParams.get("period") || "all";
  const accountCode = (url.searchParams.get("code") || "").trim();
  if (!accountCode) {
    return Response.json(
      { error: "ต้องระบุรหัสบัญชี", requestId: auth.requestId },
      { status: 400, headers: { "x-request-id": auth.requestId } },
    );
  }

  try {
    const movements = await getAccountLedgerMovements(period, accountCode);
    return Response.json(
      { ok: true, movements, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    console.error("[GET /api/accounting/account-movements] failed", {
      requestId: auth.requestId,
      message: err instanceof Error ? err.message : "unknown_error",
    });
    return Response.json(
      {
        error: "ไม่สามารถดึงรายการเดินบัญชีได้",
        requestId: auth.requestId,
      },
      { status: 500, headers: { "x-request-id": auth.requestId } },
    );
  }
}
