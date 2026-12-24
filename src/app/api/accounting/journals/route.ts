import { revalidatePath } from "next/cache";
import { requireApiAuth } from "@/lib/auth";
import {
  createManualJournalEntry,
  deleteManualJournalEntry,
  getJournalVouchersPage,
  saveExpenseVoucherOverride,
  updateManualJournalEntry,
  updateManualJournalStatus,
  type JournalBookType,
  type JournalEntryLine,
  type JournalEntryStatus,
} from "@/lib/accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** undefined = ไม่ส่งมา (ใช้เดือนของวันที่เอกสาร), "" = ยังไม่เลือกเดือนที่ใช้ภาษี */
function parseTaxMonth(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return "";
  return String(raw);
}

/** ประเภทเลขเอกสารที่แก้ไขได้ — ค่าอื่นที่ไม่รู้จักถือว่าไม่ส่งมา (คงประเภทเดิม) */
function parseJournalType(raw: unknown): JournalBookType | undefined {
  return raw === "JV" || raw === "UV" || raw === "SV" || raw === "PV" || raw === "RV"
    ? raw
    : undefined;
}

/** prefix เลขที่เอกสารที่แก้ไขได้ (OP = ใบสำคัญเปิดบัญชี) */
function parseDocumentPrefix(
  raw: unknown,
): "JV" | "OP" | "UV" | "SV" | "PV" | "RV" | undefined {
  return raw === "JV" ||
    raw === "OP" ||
    raw === "UV" ||
    raw === "SV" ||
    raw === "PV" ||
    raw === "RV"
    ? raw
    : undefined;
}

export async function GET(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const period = url.searchParams.get("period") || "all";
  const book = url.searchParams.get("book") || "all";
  const status = url.searchParams.get("status") || "all";
  const search = url.searchParams.get("search") || "";
  const sortField = url.searchParams.get("sortField") === "amount" ? "amount" : "date";
  const sortDir = url.searchParams.get("sortDir") === "asc" ? "asc" : "desc";
  const page = Number(url.searchParams.get("page") || "1");
  const pageSizeParam = url.searchParams.get("pageSize");
  const pageSize = pageSizeParam === null ? 20 : Number(pageSizeParam);

  try {
    const data = await getJournalVouchersPage({
      period,
      book,
      status,
      search,
      sortField,
      sortDir,
      page,
      pageSize,
    });
    return Response.json(
      { ok: true, data, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    console.error("[GET /api/accounting/journals] failed", {
      requestId: auth.requestId,
      message: err instanceof Error ? err.message : "unknown_error",
    });
    return Response.json(
      {
        error: "ไม่สามารถดึงรายการสมุดรายวันได้",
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
    if (raw.length > 65536) {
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

  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const lines: JournalEntryLine[] = rawLines.map((item) => {
    const obj = (item || {}) as Record<string, unknown>;
    return {
      accountCode: String(obj.accountCode || ""),
      accountName: String(obj.accountName || ""),
      debit: Number(obj.debit || 0),
      credit: Number(obj.credit || 0),
      memo: String(obj.memo || ""),
    };
  });

  try {
    const overrideVoucherId = body.overrideVoucherId
      ? String(body.overrideVoucherId)
      : "";
    if (overrideVoucherId) {
      const voucher = await saveExpenseVoucherOverride({
        overrideVoucherId,
        documentNo: String(body.documentNo || ""),
        journalType:
          String(body.journalType || "UV") === "PV"
            ? "PV"
            : String(body.journalType || "UV") === "SV"
              ? "SV"
              : "UV",
        entryDate: String(body.entryDate || ""),
        taxMonth: parseTaxMonth(body.taxMonth),
        contactName: String(body.contactName || ""),
        referenceNo: String(body.referenceNo || ""),
        description: String(body.description || ""),
        remarks: String(body.remarks || ""),
        status: (body.status as JournalEntryStatus) || "approved",
        lines,
      });
      revalidatePath("/accounting");
      return Response.json(
        { ok: true, voucher, requestId: auth.requestId },
        { status: 200, headers: { "x-request-id": auth.requestId } },
      );
    }
    const rawPrefix = String(body.documentPrefix || body.journalType || "JV")
      .trim()
      .toUpperCase();
    const validPrefix = (
      ["JV", "OP", "UV", "SV", "PV", "RV"].includes(rawPrefix)
        ? rawPrefix
        : "JV"
    ) as "JV" | "OP" | "UV" | "SV" | "PV" | "RV";

    const voucher = await createManualJournalEntry({
      entryDate: String(body.entryDate || ""),
      taxMonth: parseTaxMonth(body.taxMonth),
      journalType: (body.journalType as JournalBookType) || "JV",
      documentPrefix: validPrefix,
      contactName: String(body.contactName || ""),
      referenceNo: String(body.referenceNo || ""),
      description: String(body.description || ""),
      remarks: String(body.remarks || ""),
      status: (body.status as JournalEntryStatus) || "approved",
      lines,
    });
    revalidatePath("/accounting");
    return Response.json(
      { ok: true, voucher, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    console.error("[POST /api/accounting/journals] failed", {
      requestId: auth.requestId,
      message: err instanceof Error ? err.message : "unknown_error",
    });
    return Response.json(
      {
        error: err instanceof Error ? err.message : "ไม่สามารถบันทึกสมุดรายวันได้",
        requestId: auth.requestId,
      },
      { status: 400, headers: { "x-request-id": auth.requestId } },
    );
  }
}

export async function PUT(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "รูปแบบข้อมูลไม่ถูกต้อง", requestId: auth.requestId },
      { status: 400, headers: { "x-request-id": auth.requestId } },
    );
  }

  const id = Number(body.id);
  const status = String(body.status || "approved") as JournalEntryStatus;
  if (!id || isNaN(id)) {
    return Response.json(
      { error: "ไม่พบรายการสมุดรายวันที่ต้องการแก้ไข", requestId: auth.requestId },
      { status: 400, headers: { "x-request-id": auth.requestId } },
    );
  }

  try {
    let voucher;
    if (Array.isArray(body.lines) && body.lines.length > 0) {
      const rawLines = body.lines as unknown[];
      const lines: JournalEntryLine[] = rawLines.map((item) => {
        const obj = (item || {}) as Record<string, unknown>;
        return {
          accountCode: String(obj.accountCode || ""),
          accountName: String(obj.accountName || ""),
          debit: Number(obj.debit || 0),
          credit: Number(obj.credit || 0),
          memo: String(obj.memo || ""),
        };
      });
      voucher = await updateManualJournalEntry(id, {
        entryDate: String(body.entryDate || ""),
        taxMonth: parseTaxMonth(body.taxMonth),
        contactName: String(body.contactName || ""),
        referenceNo: String(body.referenceNo || ""),
        description: String(body.description || ""),
        remarks: String(body.remarks || ""),
        status: body.status ? (String(body.status) as JournalEntryStatus) : undefined,
        journalType: parseJournalType(body.journalType),
        documentPrefix: parseDocumentPrefix(body.documentPrefix),
        lines,
      });
    } else {
      voucher = await updateManualJournalStatus(id, status);
    }
    revalidatePath("/accounting");
    return Response.json(
      { ok: true, voucher, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    return Response.json(
      {
        error: err instanceof Error ? err.message : "ไม่สามารถอัปเดตสถานะได้",
        requestId: auth.requestId,
      },
      { status: 400, headers: { "x-request-id": auth.requestId } },
    );
  }
}

export async function DELETE(request: Request) {
  const auth = requireApiAuth(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const id = Number(url.searchParams.get("id"));
  if (!id || isNaN(id)) {
    return Response.json(
      { error: "กรุณาระบุรายการสมุดรายวันที่ต้องการลบ", requestId: auth.requestId },
      { status: 400, headers: { "x-request-id": auth.requestId } },
    );
  }

  try {
    await deleteManualJournalEntry(id);
    revalidatePath("/accounting");
    return Response.json(
      { ok: true, requestId: auth.requestId },
      { status: 200, headers: { "x-request-id": auth.requestId } },
    );
  } catch (err) {
    return Response.json(
      {
        error: err instanceof Error ? err.message : "ไม่สามารถลบสมุดรายวันได้",
        requestId: auth.requestId,
      },
      { status: 500, headers: { "x-request-id": auth.requestId } },
    );
  }
}
