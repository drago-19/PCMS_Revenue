import Link from "next/link";
import { notFound } from "next/navigation";
import { BillDocument } from "@/components/BillDocument";
import { OrderChannelSwitcher } from "@/components/OrderChannelSwitcher";
import { PrintButton } from "@/components/PrintButton";
import { IconArrowLeft, IconCalendar, IconReceipt } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { buildBill } from "@/lib/bill";
import { isOrderEligibleForInvoice } from "@/lib/invoice";
import { getBill, getImport } from "@/lib/queries";

export const dynamic = "force-dynamic";

export const metadata = { title: "บิลคำสั่งซื้อ" };

export default async function BillDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ orderId: string }>;
  // แบบ ก: ออเดอร์เดียวมีหลายวัน — ?date= ระบุว่าจะเปิดแถวของวันไหน
  searchParams: Promise<{ date?: string }>;
}) {
  const { orderId } = await params;
  const { date } = await searchParams;
  const paidDate = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? date : null;
  const row = await getBill(decodeURIComponent(orderId), undefined, paidDate);
  if (!row) notFound();

  const importRow = await getImport(row.importId);
  const bill = buildBill(row.normalized);

  return (
    <>
      <style media="print">{"@page { size: A4 portrait; margin: 8mm; }"}</style>
      <div className="bill-toolbar no-print">
        <Button asChild variant="ghost" className="back-link px-2">
          <Link href="/bills">
            <IconArrowLeft size={17} /> กลับไปบิลทั้งหมด
          </Link>
        </Button>
        <div className="bill-toolbar-actions">
          <OrderChannelSwitcher
            orderId={row.externalId}
            orderCode={row.orderCode}
            currentChannel={row.channel}
            transactionType={row.transactionType}
          />
          {isOrderEligibleForInvoice(row) ? (
            <Button asChild variant="secondary" className="no-print">
              <Link
                href={`/invoices/${encodeURIComponent(row.externalId)}${
                  /^\d{4}-\d{2}-\d{2}$/.test(row.paidDate ?? "") ? `?date=${row.paidDate}` : ""
                }`}
              >
                <IconReceipt size={16} /> ใบกำกับภาษี
              </Link>
            </Button>
          ) : null}
          {row.paidDate ? (
            <Button asChild variant="secondary" className="no-print">
              <Link href={`/bills?date=${encodeURIComponent(row.paidDate)}`}>
                <IconCalendar size={16} /> ดูบิลรอบนี้
              </Link>
            </Button>
          ) : null}
          <PrintButton orderIds={row.invoiceNo ? [row.externalId] : undefined} />
        </div>
      </div>

      <BillDocument
        bill={bill}
        shopName={row.shopName}
        invoiceNo={row.invoiceNo}
        channel={row.channel}
        orderCode={row.orderCode}
        customerName={row.buyerName || row.customerName}
        trackingNo={row.trackingNo}
        courier={row.courier}
        discountCode={row.discountCode}
        discountTotal={row.discountTotal}
        shippingFeeCustomer={row.shippingFeeCustomer}
        shippingFeeSeller={row.shippingFeeSeller}
        marketplaceOrderRaw={row.marketplaceOrderRaw}
        productDetail={row.productDetail}
        omsItems={row.omsItems}
        omsNote={row.omsNote}
        isNoProductPriceOrder={row.isNoProductPriceOrder}
        omsItemsSalesAmount={row.omsItemsSalesAmount}
        lineComparisonStatus={row.lineComparisonStatus}
        lineSalesDiff={row.lineSalesDiff}
        source={{
          filename: importRow?.filename ?? "ไม่ทราบไฟล์",
          importedAt: importRow?.importedAt ?? row.createdAt,
          importId: row.importId,
        }}
      />

      <p className="bill-page-note no-print">
        บิลนี้สร้างจากข้อมูลในไฟล์ export ของ TikTok Shop โดยยอด “จำนวนเงินที่ชำระทั้งหมด”
        ใช้ค่าจากคอลัมน์ยอดชำระของต้นฉบับ และระบบตรวจสอบว่ายอดรายได้ + ค่าธรรมเนียม +
        รายการปรับปรุง ตรงกับยอดดังกล่าว
      </p>
    </>
  );
}
