import { requireApiAuth } from "@/lib/auth";
import { getAccountingOverview } from "@/lib/accounting";
import { getExpensesOverview } from "@/lib/expenses";
import { buildVatTabPayload } from "@/lib/vat-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ข้อมูลแท็บภาษีมูลค่าเพิ่ม — รายการภาษีขาย/ซื้อที่คำนวณแล้ว โดยไม่แนบใบสำคัญเต็มทุกใบ */
export async function GET(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const period = url.searchParams.get("period") || "all";
  const expenseYear = /^\d{4}$/.test(period) ? period : "all";

  try {
    const [overview, expensesData, creditNotesData] = await Promise.all([
      getAccountingOverview(period),
      getExpensesOverview(expenseYear),
      getExpensesOverview(expenseYear, undefined, "credit_note"),
    ]);
    const data = buildVatTabPayload(overview.journals, [
      ...(expensesData.records ?? []),
      ...(creditNotesData.records ?? []),
    ]);
    return Response.json(
      { ok: true, data, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    console.error("[GET /api/accounting/vat-tab] failed", {
      requestId: auth.requestId,
      message: err instanceof Error ? err.message : "unknown_error",
    });
    return Response.json(
      {
        error: "ไม่สามารถดึงข้อมูลภาษีมูลค่าเพิ่มได้",
        requestId: auth.requestId,
      },
      { status: 500, headers: { "x-request-id": auth.requestId } },
    );
  }
}
