import { revalidatePath } from "next/cache";
import { requireApiAuth } from "@/lib/auth";
import {
  getAccountingAutoJournalSettings,
  saveAccountingAutoJournalSettings,
} from "@/lib/accounting-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  try {
    const settings = await getAccountingAutoJournalSettings();
    return Response.json(
      { ok: true, settings, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    console.error("[GET /api/accounting/auto-journal] failed", {
      requestId: auth.requestId,
      message: err instanceof Error ? err.message : "unknown_error",
    });
    return Response.json(
      {
        error: "ไม่สามารถดึงค่าตั้งสมุดรายวันอัตโนมัติได้",
        requestId: auth.requestId,
      },
      { status: 500, headers: { "x-request-id": auth.requestId } },
    );
  }
}

export async function POST(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 4096) {
      return Response.json(
        { error: "ข้อมูลคำขอมีขนาดใหญ่เกินกำหนด", requestId: auth.requestId },
        { status: 413, headers: { "x-request-id": auth.requestId } },
      );
    }
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "รูปแบบข้อมูลไม่ถูกต้อง", requestId: auth.requestId },
      { status: 400, headers: { "x-request-id": auth.requestId } },
    );
  }

  try {
    const settings = await saveAccountingAutoJournalSettings(
      { autoJournalFromExpenses: Boolean(body.autoJournalFromExpenses) },
      auth.session.sub,
    );
    revalidatePath("/accounting");
    return Response.json(
      { ok: true, settings, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    console.error("[POST /api/accounting/auto-journal] failed", {
      requestId: auth.requestId,
      message: err instanceof Error ? err.message : "unknown_error",
    });
    return Response.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "ไม่สามารถบันทึกค่าตั้งสมุดรายวันอัตโนมัติได้",
        requestId: auth.requestId,
      },
      { status: 400, headers: { "x-request-id": auth.requestId } },
    );
  }
}
