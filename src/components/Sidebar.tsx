"use client";

import {
   Suspense,
  useEffect,
  useState,
  type ComponentType,
  type FormEvent,
} from "react";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  BookOpenTextIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloudDownloadIcon,
  FileBarChart2Icon,
  FileTextIcon,
  FolderKanbanIcon,
  KeyRoundIcon,
  Loader2Icon,
  LogOutIcon,
  MenuIcon,
  ReceiptIcon,
  SettingsIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { toast } from "sonner";
import { PwaInstallControl } from "@/components/PwaInstallControl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
  AppMark,
  IconFile,
  IconHistory,
  IconHome,
  IconLedger,
  IconReceipt,
  IconTruck,
  IconUpload,
  IconWallet,
} from "./icons";

// เมนูหลักของระบบ (เรียงตามลำดับที่ผู้ใช้เห็น) — /platform คือทางเข้าหน้าดึงข้อมูลตรงจากแพลตฟอร์ม
// ซึ่งทำงานคู่ขนานกับ /import (อัปโหลดไฟล์) โดยยังไม่แทนที่กัน
const items = [
  {
    href: "/",
    label: "ภาพรวมสรุปยอด",
    sub: "สรุปรายได้และยอดโอน",
    icon: IconHome,
    match: (pathname: string) => pathname === "/",
  },
  {
    href: "/bills",
    label: "บิลคำสั่งซื้อทั้งหมด",
    sub: "บิลขายและใบกำกับภาษี",
    icon: IconReceipt,
    match: (pathname: string) =>
      pathname === "/bills" ||
      pathname.startsWith("/bills/") ||
      pathname.startsWith("/invoices/") ||
      pathname === "/days" ||
      pathname.startsWith("/days/"),
  },
  {
    href: "/orders",
    label: "ออเดอร์รอแพ็ค",
    sub: "ตัดรอบ 14.00 น. แยกตามขนส่ง",
    icon: IconTruck,
    match: (pathname: string) =>
      pathname === "/orders" || pathname.startsWith("/orders/"),
  },
  {
    href: "/products",
    label: "สรุปยอดรหัสสินค้า",
    sub: "ยอดขายแยกตามสินค้า",
    icon: IconFile,
    match: (pathname: string) =>
      pathname === "/products" || pathname.startsWith("/products/"),
  },
  {
    href: "/accounting",
    label: "บริหารบัญชี",
    sub: "บัญชี รายจ่าย และภาษี",
    icon: IconLedger,
    match: (pathname: string) =>
      pathname === "/accounting" ||
      pathname.startsWith("/accounting/") ||
      pathname === "/expenses" ||
      pathname.startsWith("/expenses/"),
  },
  {
    href: "/import",
    label: "อัปโหลดไฟล์รายได้",
    sub: "นำเข้าไฟล์รายงาน",
    icon: IconUpload,
    match: (pathname: string) => pathname === "/import",
  },
  {
    href: "/platform",
    label: "ดึงข้อมูลจากแพลตฟอร์ม",
    sub: "TikTok · Shopee (API)",
    icon: CloudDownloadIcon,
    match: (pathname: string) =>
      pathname === "/platform" || pathname.startsWith("/platform/"),
  },
  {
    href: "/history",
    label: "ประวัติการนำเข้าไฟล์",
    sub: "ตรวจสอบไฟล์ที่นำเข้า",
    icon: IconHistory,
    match: (pathname: string) =>
      pathname === "/history" || pathname.startsWith("/import/"),
  },
  {
    href: "/settings",
    label: "ตั้งค่าเอกสาร / บริษัท",
    sub: "ข้อมูลบริษัทและรูปแบบบิล",
    icon: SettingsIcon,
    match: (pathname: string) =>
      pathname === "/settings" || pathname.startsWith("/settings/"),
  },
];

function NavItemIcon({
  icon: Icon,
}: {
  icon: ComponentType<{ size?: number; className?: string }>;
}) {
  const { pending } = useLinkStatus();
  return (
    <span className="relative inline-flex size-[18px] shrink-0 items-center justify-center">
      <Icon
        size={18}
        aria-hidden="true"
        className={cn(
          "transition-opacity duration-150 ease-out",
          pending ? "opacity-0" : "opacity-100",
        )}
      />
      <Loader2Icon
        aria-hidden="true"
        data-nav-pending={pending ? "true" : undefined}
        className={cn(
          "absolute size-[18px] transition-opacity duration-150 ease-out",
          pending ? "opacity-100" : "opacity-0",
          pending && "motion-safe:animate-spin",
        )}
      />
    </span>
  );
}

function AccountingSidebarSubMenu({
  pathname,
  onNavigate,
}: {
  pathname: string;
  onNavigate?: () => void;
}) {
  const searchParams = useSearchParams();
  const urlTab = searchParams.get("tab") || "ledger";
  const urlBook = searchParams.get("book") || "all";
  const urlReport = searchParams.get("report") || "trial_balance";
  const urlVat = searchParams.get("vat") || "pp30_summary";
  const urlExp = searchParams.get("exp") || "ledger";
  const currentPeriod = searchParams.get("period");

  const [optimisticNav, setOptimisticNav] = useState<{
    tab: string;
    book: string;
    report: string;
    vat: string;
    exp: string;
  } | null>(null);

  useEffect(() => {
    setOptimisticNav(null);
  }, [urlTab, urlBook, urlReport, urlVat, urlExp, pathname]);

  useEffect(() => {
    function handleSyncFromPage(event: Event) {
      const custom = event as CustomEvent<{
        tab?: string;
        book?: string;
        report?: string;
        vat?: string;
        exp?: string;
      }>;
      const d = custom.detail;
      if (!d) return;
      setOptimisticNav((prev) => ({
        tab: d.tab ?? prev?.tab ?? urlTab,
        book: d.book ?? prev?.book ?? urlBook,
        report: d.report ?? prev?.report ?? urlReport,
        vat: d.vat ?? prev?.vat ?? urlVat,
        exp: d.exp ?? prev?.exp ?? urlExp,
      }));
    }
    window.addEventListener("pcms:accounting-nav", handleSyncFromPage);
    return () => {
      window.removeEventListener("pcms:accounting-nav", handleSyncFromPage);
    };
  }, [urlTab, urlBook, urlReport, urlVat, urlExp]);

  const currentTab = optimisticNav?.tab ?? urlTab;

  const buildAccountingHref = (params: Record<string, string>) => {
    const usp = new URLSearchParams();
    if (currentPeriod && currentPeriod !== "all") {
      usp.set("period", currentPeriod);
    }
    for (const [k, v] of Object.entries(params)) {
      if (v) usp.set(k, v);
    }
    const qs = usp.toString();
    return qs ? `/accounting?${qs}` : "/accounting";
  };

  const handleSubLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    detail: {
      tab: string;
      book?: string;
      report?: string;
      vat?: string;
      exp?: string;
    },
    targetHref: string,
  ) => {
    setOptimisticNav({
      tab: detail.tab,
      book: detail.book ?? urlBook,
      report: detail.report ?? urlReport,
      vat: detail.vat ?? urlVat,
      exp: detail.exp ?? urlExp,
    });

    // หากอยู่ในหน้า /accounting อยู่แล้ว ให้สลับแท็บทันทีฝั่ง Client (< 5ms) โดยไม่ต้องยิง Server ใหม่
    if (pathname === "/accounting") {
      e.preventDefault();
      if (typeof window !== "undefined") {
        window.history.replaceState(null, "", targetHref);
        window.dispatchEvent(
          new CustomEvent("pcms:accounting-nav", { detail }),
        );
      }
      onNavigate?.();
      return;
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("pcms:accounting-nav", { detail }),
      );
    }
    onNavigate?.();
  };

  const menuItems = [
    {
      tab: "ledger",
      label: "บัญชีแยกประเภท",
      sub: "ดูยอดเงินแต่ละบัญชี",
      icon: FolderKanbanIcon,
    },
    {
      tab: "journals",
      label: "สมุดรายวัน",
      sub: "รายการบันทึกบัญชี",
      icon: BookOpenTextIcon,
    },
    {
      tab: "reports",
      label: "รายงาน & ปิดงบ",
      sub: "งบการเงิน & ปิดงบ",
      icon: FileBarChart2Icon,
    },
    {
      tab: "vat",
      label: "ภาษีมูลค่าเพิ่ม",
      sub: "ภาษีซื้อ-ขาย ภ.พ.30",
      icon: FileTextIcon,
    },
    {
      tab: "expenses",
      exp: "ledger",
      label: "บิลค่าใช้จ่าย",
      sub: "บันทึก/ดูบิลจ่ายเงิน",
      icon: ReceiptIcon,
    },
  ];

  return (
    <div
      className="mt-1 ml-2 flex flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-2"
      aria-label="เมนูย่อยบริหารบัญชี"
    >
      {menuItems.map((item) => {
        const isActive = currentTab === item.tab;
        const href = buildAccountingHref({
          tab: item.tab,
          ...(item.exp ? { exp: item.exp } : {}),
        });
        const Icon = item.icon;
        return (
          <Link
            key={item.tab}
            href={href}
            prefetch={false}
            scroll={false}
            onClick={(e) =>
              handleSubLinkClick(
                e,
                { tab: item.tab, ...(item.exp ? { exp: item.exp } : {}) },
                href,
              )
            }
            className={cn(
              "flex min-h-[44px] items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors",
              isActive
                ? "bg-[#fe2c55]/20 text-white"
                : "text-[#cbd5e1] hover:bg-white/[0.06] hover:text-white",
            )}
          >
            <Icon
              className={cn(
                "size-4 shrink-0",
                isActive ? "text-[#fe2c55]" : "text-[#38bdf8]",
              )}
            />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="text-[12.5px] font-bold">{item.label}</span>
              <span
                className={cn(
                  "truncate text-[10.5px] font-normal",
                  isActive ? "text-white/75" : "text-[#94a3b8]",
                )}
              >
                {item.sub}
              </span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}

function NavLinks({
  pathname,
  onNavigate,
  role,
}: {
  pathname: string;
  onNavigate?: () => void;
  role?: "admin" | "staff" | "platform";
}) {
  const [accountingExpanded, setAccountingExpanded] = useState(
    () =>
      pathname === "/accounting" ||
      pathname.startsWith("/accounting/") ||
      pathname === "/expenses" ||
      pathname.startsWith("/expenses/"),
  );

  useEffect(() => {
    if (
      pathname === "/accounting" ||
      pathname.startsWith("/accounting/") ||
      pathname === "/expenses" ||
      pathname.startsWith("/expenses/")
    ) {
      setAccountingExpanded(true);
    }
  }, [pathname]);

  // บัญชีฝ่ายขาย (role "platform") เห็นเฉพาะหมวดแพลตฟอร์มกับหน้าตั้งค่าที่ใช้เชื่อมร้าน
  const visibleItems =
    role === "platform"
      ? items.filter((item) => item.href === "/platform" || item.href === "/settings")
      : items;

  return (
    <div className="sidebar-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
      <span className="px-3 text-[11px] font-bold tracking-[0.12em] uppercase text-[#64748b]">
        หมวดหมู่เมนูหลัก
      </span>
      <nav className="nav flex flex-col gap-1.5" aria-label="เมนูหลัก">
        {visibleItems.map((item) => {
          const active = item.match(pathname);
          const Icon = item.icon;
          const isAccounting = item.href === "/accounting";
          return (
            <div key={item.href} className="flex flex-col">
              <div className="relative flex items-center">
                <Link
                  href={item.href}
                  prefetch={false}
                  onClick={() => {
                    if (isAccounting) {
                      setAccountingExpanded(true);
                    }
                    onNavigate?.();
                  }}
                  className={cn(
                    "inline-flex min-h-[46px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-[14px] font-semibold transition-all",
                    isAccounting && "pr-10",
                    active ? "active" : undefined,
                  )}
                  aria-label={item.label}
                  title={item.label}
                  aria-current={active ? "page" : undefined}
                >
                  <NavItemIcon icon={Icon} />
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="!inline font-bold">{item.label}</span>
                    <span
                      className={cn(
                        "text-[11px] font-normal",
                        active ? "text-white/80" : "text-[#64748b]",
                      )}
                    >
                      {item.sub}
                    </span>
                  </span>
                </Link>
                {isAccounting && (
                  <button
                    type="button"
                    aria-label={
                      accountingExpanded
                        ? "ซ่อนหัวข้อย่อยบริหารบัญชี"
                        : "แสดงหัวข้อย่อยบริหารบัญชี"
                    }
                    aria-expanded={accountingExpanded}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setAccountingExpanded((prev) => !prev);
                    }}
                    className={cn(
                      "absolute right-1.5 inline-flex size-8 items-center justify-center rounded-lg transition-colors",
                      active
                        ? "text-white hover:bg-white/20"
                        : "text-[#94a3b8] hover:bg-white/10 hover:text-white",
                    )}
                  >
                    {accountingExpanded ? (
                      <ChevronDownIcon className="size-4" />
                    ) : (
                      <ChevronRightIcon className="size-4" />
                    )}
                  </button>
                )}
              </div>

              {isAccounting && accountingExpanded && (
                <Suspense fallback={null}>
                  <AccountingSidebarSubMenu
                    pathname={pathname}
                    onNavigate={onNavigate}
                  />
                </Suspense>
              )}
            </div>
          );
        })}
      </nav>
    </div>
  );
}

/**
 * บัญชีสาธิตสำหรับให้ฝ่ายขายลองใช้ — รหัสใช้ร่วมกันทั้งทีม
 * จึงไม่ให้เปลี่ยนรหัสผ่านจากในระบบ (เปลี่ยนแล้วคนอื่นที่ใช้บัญชีนี้เข้าไม่ได้)
 */
const DEMO_ACCOUNTS = new Set(["sales-demo"]);

function AccountControls({
  companyId = "dragon19",
  companyName,
  username,
  onAction,
}: {
  companyId?: "dragon19" | "seeheng";
  companyName?: string;
  username?: string | null;
  onAction?: () => void;
}) {
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [savingPwd, setSavingPwd] = useState(false);
  const [pwdError, setPwdError] = useState<string | null>(null);
  const companyLabel =
    companyName?.trim() ||
    (companyId === "seeheng"
      ? "บริษัท ซีเฮง จำกัด"
      : "บริษัท ดราก้อน 19 จำกัด");

  // บัญชีสาธิตซ่อนทั้งปุ่มและกล่องเปลี่ยนรหัสผ่าน
  const canChangePassword = !DEMO_ACCOUNTS.has((username ?? "").trim().toLowerCase());

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      toast.success("ออกจากระบบเรียบร้อยแล้ว");
      onAction?.();
      router.replace("/login");
      router.refresh();
    } catch {
      toast.error("ออกจากระบบไม่สำเร็จ");
    } finally {
      setLoggingOut(false);
    }
  }

  async function handleChangePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingPwd) return;
    if (!currentPassword || !newPassword) {
      setPwdError("กรุณากรอกรหัสผ่านให้ครบทุกช่อง");
      return;
    }
    if (newPassword.length < 6) {
      setPwdError("รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร");
      return;
    }

    setSavingPwd(true);
    setPwdError(null);
    try {
      const response = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const payload = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !payload.ok) {
        setPwdError(payload.error ?? "เปลี่ยนรหัสผ่านไม่สำเร็จ");
        return;
      }
      toast.success("เปลี่ยนรหัสผ่านสำเร็จ");
      setCurrentPassword("");
      setNewPassword("");
      setPwdOpen(false);
    } catch {
      setPwdError("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้");
    } finally {
      setSavingPwd(false);
    }
  }

  return (
    <div className="sidebar-foot mt-auto rounded-xl border border-white/10 bg-white/[0.04] p-3">
      <div className="flex items-center gap-2 text-xs font-semibold text-white">
        <ShieldCheckIcon className="size-3.5 text-[#00f2ea]" />
        <span>{companyLabel}</span>
      </div>
      <span className="mt-0.5 text-[11px] text-[#94a3b8]">
        แยกข้อมูลและเลขใบกำกับภาษีตามบริษัท
      </span>

      <div className="mt-2.5 flex flex-col gap-2">
        <PwaInstallControl variant="sidebar" />

        {canChangePassword ? (
          <Dialog open={pwdOpen} onOpenChange={setPwdOpen}>
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="outline-light"
                size="sm"
                className="w-full justify-start text-xs"
              >
                <KeyRoundIcon className="size-3.5" />
                เปลี่ยนรหัสผ่าน
              </Button>
            </DialogTrigger>
            <DialogContent className="no-print">
              <DialogHeader className="pr-11">
                <DialogTitle>เปลี่ยนรหัสผ่านผู้ดูแลระบบ</DialogTitle>
                <DialogDescription>
                  รหัสผ่านใหม่จะถูกเข้ารหัสอย่างปลอดภัยและบันทึกในฐานข้อมูลทันที
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={handleChangePassword} className="flex flex-col gap-3.5">
                {pwdError ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-[#fecaca] bg-[#fef2f2] px-3 py-2 text-center text-xs font-semibold text-[#b91c1c] text-balance"
                  >
                    {pwdError}
                  </div>
                ) : null}
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="current-password-input"
                    className="text-xs font-bold text-[#0f172a]"
                  >
                    รหัสผ่านปัจจุบัน
                  </label>
                  <Input
                    id="current-password-input"
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    disabled={savingPwd}
                    placeholder="กรอกรหัสผ่านปัจจุบัน"
                    required
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="new-password-input"
                    className="text-xs font-bold text-[#0f172a]"
                  >
                    รหัสผ่านใหม่ (อย่างน้อย 8 ตัวอักษร)
                  </label>
                  <Input
                    id="new-password-input"
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={savingPwd}
                    placeholder="กรอกรหัสผ่านใหม่"
                    required
                  />
                </div>
                <DialogFooter className="gap-2 pt-2">
                  <DialogClose asChild>
                    <Button type="button" variant="outline" disabled={savingPwd}>
                      ยกเลิก
                    </Button>
                  </DialogClose>
                  <Button
                    type="submit"
                    variant="default"
                    loading={savingPwd}
                    disabled={savingPwd}
                  >
                    บันทึกรหัสผ่านใหม่
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        ) : null}

        <Button
          type="button"
          variant="outline-light"
          size="sm"
          onClick={handleLogout}
          loading={loggingOut}
          disabled={loggingOut}
          className="w-full justify-start border-[#fe2c55]/40 text-xs text-[#fecdd3] hover:bg-[#fe2c55] hover:text-white"
        >
          <LogOutIcon className="size-3.5" />
          {loggingOut ? "กำลังออกจากระบบ..." : "ออกจากระบบ"}
        </Button>
      </div>
    </div>
  );
}

export function Sidebar({
  companyId = "dragon19",
  companyName,
  role = "admin",
  username,
}: {
  companyId?: "dragon19" | "seeheng";
  companyName?: string;
  role?: "admin" | "staff" | "platform";
  username?: string | null;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [liveCompanyName, setLiveCompanyName] = useState<string | undefined>(
    companyName,
  );

  useEffect(() => {
    setLiveCompanyName(companyName);
  }, [companyName, companyId]);

  useEffect(() => {
    function handleCompanyNameChanged(event: Event) {
      const custom = event as CustomEvent<string>;
      if (typeof custom.detail === "string") {
        setLiveCompanyName(custom.detail);
      }
    }
    window.addEventListener(
      "pcms:company-name-changed",
      handleCompanyNameChanged,
    );
    return () => {
      window.removeEventListener(
        "pcms:company-name-changed",
        handleCompanyNameChanged,
      );
    };
  }, []);

  const companySubLabel =
    liveCompanyName?.trim() ||
    companyName?.trim() ||
    (companyId === "seeheng"
      ? "บริษัท ซีเฮง จำกัด"
      : "บริษัท ดราก้อน 19 จำกัด");

  if (pathname === "/login") {
    return null;
  }

  return (
    <>
      <div className="mobile-topbar no-print sticky top-[var(--wco-offset,0px)] z-40 flex h-[61px] min-[1100px]:hidden items-center gap-3 border-b border-[#1e293b] bg-[#0f1117] px-3.5 py-2.5 text-white">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button
              type="button"
              variant="outline-light"
              size="icon"
              aria-label="เปิดเมนูหลัก"
              className="no-print shrink-0"
            >
              <MenuIcon className="size-5" />
            </Button>
          </SheetTrigger>
          <SheetContent
            side="left"
            className="no-print flex w-[276px] max-w-[85vw] flex-col gap-6 border-r border-[#1e293b] bg-[#0f1117] p-5 text-white"
          >
            <SheetHeader className="p-0 pr-12 text-left">
              <SheetTitle asChild>
                <Link
                  href="/"
                  onClick={() => setOpen(false)}
                  className="brand inline-flex min-h-[40px] items-center gap-3"
                >
                  <span className="brand-mark">
                    <AppMark size={38} />
                  </span>
                  <span className="brand-text">
                    <strong>PCMS Revenue</strong>
                    <small>{companySubLabel}</small>
                  </span>
                </Link>
              </SheetTitle>
              <SheetDescription className="sr-only">
                เมนูนำทางหลักของระบบ PCMS Revenue
              </SheetDescription>
            </SheetHeader>

            <NavLinks pathname={pathname} onNavigate={() => setOpen(false)} role={role} />

            <AccountControls
              companyId={companyId}
              companyName={companySubLabel}
              username={username}
              onAction={() => setOpen(false)}
            />
          </SheetContent>
        </Sheet>

        <Link
          href="/"
          className="brand inline-flex min-h-[40px] min-w-0 items-center gap-2.5 px-1"
        >
          <span className="brand-mark">
            <AppMark size={36} />
          </span>
          <span className="brand-text min-w-0">
            <strong className="truncate">PCMS Revenue</strong>
            <small className="truncate">{companySubLabel}</small>
          </span>
        </Link>

        <PwaInstallControl variant="topbar" />
      </div>

      <aside className="sidebar no-print hidden min-[1100px]:flex">
        <Link href="/" className="brand min-h-[44px]">
          <span className="brand-mark">
            <AppMark size={38} />
          </span>
          <span className="brand-text">
            <strong>PCMS Revenue</strong>
            <small>{companySubLabel}</small>
          </span>
        </Link>

        <NavLinks pathname={pathname} role={role} />

        <AccountControls companyId={companyId} companyName={companySubLabel} username={username} />
      </aside>
    </>
  );
}
