"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { useAuthStore } from "@/stores";
import { api, analyticsApi, proformaApi, purchasesApi, expensesApi } from "@/lib/api";
import { useTheme } from "@/lib/theme";
import BranchSelector from "@/components/admin/BranchSelector";
import AdminAIWidget from "@/components/admin/AdminAIWidget";
import FitTables from "@/components/admin/FitTables";
import InstallAppButton from "@/components/InstallAppButton";
import Link from "next/link";
import { PieChart,
    LayoutDashboard, ClipboardList, Package, Tags,
    Warehouse, Users, GitBranch, LogOut, Menu, X,
    UserCog, Contact, FileText, Settings, Receipt, BarChart3, Search, ShoppingCart, Wallet, HandCoins, Globe, Bike,
} from "lucide-react";

// Printex is a staff-only inventory system for exactly three roles.
const ADMIN_ROLES = ["super_admin", "director", "secretary"];

type NavItem = { href: string; label: string; icon: React.ElementType; roles: string[] };

const NAV: NavItem[] = [
    { href: "/admin", label: "Overview", icon: LayoutDashboard, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/products", label: "Parts catalogue", icon: Package, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/inventory", label: "Inventory", icon: Warehouse, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/proforma-invoices", label: "Proforma Invoices", icon: FileText, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/stock-analytics", label: "Analytics", icon: PieChart, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/purchase-orders", label: "Items to order", icon: ShoppingCart, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/debts", label: "Debts", icon: HandCoins, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/purchases", label: "Purchases & Expenses", icon: Receipt, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/payroll", label: "Payroll", icon: Wallet, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/web-orders", label: "Sales website", icon: Globe, roles: ["super_admin", "director", "secretary"] },
    // The Riders portal: QR codes for riders and live tracking. Every role (administrator, director, secretary).
    { href: "/admin/riders", label: "Riders portal", icon: Bike, roles: ["super_admin", "director", "secretary"] },
    { href: "/admin/orders", label: "Orders", icon: ClipboardList, roles: ["super_admin", "director"] },
    { href: "/admin/categories", label: "Categories", icon: Tags, roles: ["super_admin", "director", "secretary"] },
    // Directors manage staff too now (secretaries specifically — the backend
    // enforces exactly who, see _can_manage in app/auth/router.py), so they
    // need the Users page the nav previously reserved for super_admin.
    { href: "/admin/users", label: "Users", icon: Users, roles: ["super_admin", "director"] },
    { href: "/admin/secretaries", label: "Secretaries", icon: Contact, roles: ["super_admin", "director"] },
    { href: "/admin/directors", label: "Directors", icon: UserCog, roles: ["super_admin"] },
    { href: "/admin/branches", label: "Branches", icon: GitBranch, roles: ["super_admin"] },
    { href: "/admin/settings", label: "Settings", icon: Settings, roles: ["super_admin", "director", "secretary"] },
];

const ROLE_LABEL: Record<string, string> = { super_admin: "Administrator", director: "Director", secretary: "Secretary" };

/** Header search — jumps to the catalogue filtered by what was typed. */
function GlobalSearch() {
    const router = useRouter();
    const params = useSearchParams();
    const pathname = usePathname();
    const [q, setQ] = useState("");
    useEffect(() => {
        if (pathname.startsWith("/admin/products")) setQ(params.get("search") ?? "");
    }, [pathname, params]);
    return (
        <form
            onSubmit={(e) => {
                e.preventDefault();
                router.push(`/admin/products${q.trim() ? `?search=${encodeURIComponent(q.trim())}` : ""}`);
            }}
            className="relative hidden w-full max-w-[320px] sm:block"
            role="search"
        >
            <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9ca0a8]" />
            <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search parts, numbers…"
                aria-label="Search parts"
                className="w-full rounded-2xl border border-transparent bg-white py-2.5 pl-10 pr-3 text-sm text-[#14151a] shadow-[0_1px_2px_rgba(20,21,26,.05)] placeholder:text-[#9ca0a8] focus:border-[#ff3d00]/40 focus:outline-none focus:ring-2 focus:ring-[#ff3d00]/15"
            />
        </form>
    );
}

export default function AdminShellClient({ children }: { children: React.ReactNode }) {
    const { user, isAuthenticated, _hasHydrated, clearUser } = useAuthStore();
    const router = useRouter();
    const pathname = usePathname();
    const [drawerOpen, setDrawerOpen] = useState(false);
    useTheme(); // applies the saved Light / Dark / System choice and follows the device when on System
    const queryClient = useQueryClient();

    // Warm-up: once signed in, quietly load the code for every page in the menu
    // and the data behind the busiest ones, so tapping a tab shows it straight
    // away instead of waiting on the server. (The menu's own links only
    // prefetch while they are on screen, which a closed phone menu never is.)
    useEffect(() => {
        if (!_hasHydrated || !isAuthenticated || !user) return;
        const role = user.role;
        const privileged = role === "super_admin" || role === "director";
        const id = window.setTimeout(() => {
            NAV.filter((n) => n.roles.includes(role)).forEach((n) => router.prefetch(n.href));
            const warm = (key: unknown[], fn: () => Promise<any>) =>
                queryClient.prefetchQuery({ queryKey: key, queryFn: () => fn().then((r: any) => r.data), staleTime: 60_000 });
            warm(["admin-dashboard"], () => analyticsApi.dashboard());
            warm(["proforma-invoices", "all"], () => proformaApi.list());
            if (privileged) {
                warm(["purchases"], () => purchasesApi.list());
                warm(["expenses"], () => expensesApi.list());
            }
        }, 1200);
        return () => window.clearTimeout(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [_hasHydrated, isAuthenticated, user?.id]);

    // Website orders: every role (administrator, director, secretary) polls the orders waiting for
    // someone to tap "Create order", wherever they are in the app. Each waiting order shows a pop-up
    // with a Create order button. As soon as one person creates it, it disappears for everyone else.
    const signedIn = _hasHydrated && isAuthenticated && ADMIN_ROLES.includes(user?.role ?? "");
    type WaitingOrder = { id: string; reference: string; customer_name: string; delivery_method: string };
    const { data: webSummary } = useQuery<{ new: number; latest_at: string | null; orders: WaitingOrder[] }>({
        queryKey: ["web-orders-summary"],
        queryFn: () => api.get("/web-orders/summary").then((r) => r.data),
        enabled: signedIn,
        refetchInterval: 20_000,
        refetchIntervalInBackground: true,
        retry: false,
    });
    const newWebOrders = webSummary?.new ?? 0;
    const shownToasts = useRef<Set<string>>(new Set());
    const firstSummary = useRef(true);
    useEffect(() => {
        if (!webSummary) return;
        const waiting = webSummary.orders ?? [];
        const ids = new Set(waiting.map((o) => o.id));
        // Created by someone else (or cancelled): take the pop-up away.
        shownToasts.current.forEach((id) => {
            if (!ids.has(id)) {
                toast.dismiss(`web-${id}`);
                shownToasts.current.delete(id);
            }
        });
        const fresh = waiting.filter((o) => !shownToasts.current.has(o.id));
        fresh.forEach((o) => {
            shownToasts.current.add(o.id);
            toast.custom(
                (t) => (
                    <div className={`${t.visible ? "animate-enter" : "opacity-0"} pointer-events-auto w-full max-w-sm rounded-2xl bg-white p-4 shadow-xl ring-1 ring-black/10`}>
                        <p className="text-sm font-bold text-gray-900">New website order</p>
                        <p className="mt-0.5 text-sm text-gray-600">{o.customer_name} · {o.reference}{o.delivery_method === "bike" ? " · by bike" : ""}</p>
                        <div className="mt-3 flex items-center gap-2">
                            <button
                                onClick={async () => {
                                    try {
                                        const r = await api.patch(`/web-orders/${o.id}`, { status: "created" });
                                        toast.dismiss(t.id);
                                        const by = r.data?.claimed_by;
                                        toast.success(by ? `Order created by ${by}` : "Order created");
                                    } catch {
                                        toast.error("Could not create the order. Open it and try again.");
                                    }
                                    queryClient.invalidateQueries({ queryKey: ["web-orders-summary"] });
                                    queryClient.invalidateQueries({ queryKey: ["web-orders"] });
                                }}
                                className="rounded-xl bg-[#ff3d00] px-4 py-2 text-sm font-bold text-white hover:bg-[#e03600]"
                            >
                                Create order
                            </button>
                            <button onClick={() => { toast.dismiss(t.id); router.push("/admin/web-orders"); }} className="rounded-xl px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-100">View</button>
                            <button onClick={() => toast.dismiss(t.id)} aria-label="Hide this notice" className="ml-auto rounded-lg p-1.5 text-gray-400 hover:bg-gray-100"><X size={15} /></button>
                        </div>
                    </div>
                ),
                { id: `web-${o.id}`, duration: Infinity },
            );
        });
        if (fresh.length > 0) {
            queryClient.invalidateQueries({ queryKey: ["web-orders"] });
            if (!firstSummary.current) {
                try {
                    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
                        new Notification("Printex", { body: fresh.length === 1 ? `New website order from ${fresh[0].customer_name}` : `${fresh.length} new website orders` });
                    }
                } catch { /* notifications are optional */ }
            }
        }
        firstSummary.current = false;
    }, [webSummary, queryClient, router]);
    useEffect(() => {
        if (!_hasHydrated) return;
        if (!isAuthenticated) { router.push("/login"); return; }
        if (!ADMIN_ROLES.includes(user?.role ?? "")) {
            router.push("/login");
            return;
        }
    }, [_hasHydrated, isAuthenticated, user, router]);

    if (!_hasHydrated || !isAuthenticated || !ADMIN_ROLES.includes(user?.role ?? "")) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <div className="w-8 h-8 border-4 border-[#ff3d00] border-t-transparent rounded-full animate-spin" />
            </div>
        );
    }

    const visibleNav = NAV.filter((n) => n.roles.includes(user?.role ?? ""));
    // The detailed director reports live under /admin/directors/analytics but belong to "Analytics", not "Directors".
    const isReports = pathname.startsWith("/admin/directors/analytics");
    const isActive = (href: string) => {
        if (href === "/admin/stock-analytics") return pathname.startsWith(href) || isReports;
        if (href === "/admin/directors" && isReports) return false;
        return pathname === href || (href !== "/admin" && pathname.startsWith(href));
    };
    const current = visibleNav.find((n) => isActive(n.href));
    const handleSignOut = () => { clearUser(); router.push("/login"); };
    const roleLabel = ROLE_LABEL[user?.role ?? ""] ?? "Staff";

    const Logo = () => (
        <Link href="/admin" className="flex items-center gap-3" aria-label="Printex home">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#ff3d00] text-lg font-black text-white shadow-lg shadow-[#ff3d00]/30">P</span>
        </Link>
    );

    return (
        <div className="admin-root flex h-screen overflow-hidden bg-[#f1f1f3] print:h-auto print:overflow-visible print:bg-white">
            {/* Desktop icon rail — hidden when printing so only page content prints */}
            <aside className="glass-rail hidden w-[88px] shrink-0 flex-col items-center bg-white py-5 md:flex print:hidden">
                <Logo />
                <nav className="mt-6 flex w-full flex-1 flex-col items-center gap-2 overflow-y-auto overflow-x-hidden px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Main">
                    {visibleNav.map(({ href, label, icon: Icon }) => {
                        const active = isActive(href);
                        return (
                            <Link
                                key={href}
                                href={href}
                                aria-label={label}
                                title={label}
                                aria-current={active ? "page" : undefined}
                                className={`group relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl transition-all ${active
                                    ? "bg-[#14151a] text-white shadow-lg shadow-black/20"
                                    : href === "/admin/riders"
                                        ? "bg-orange-50 text-[#ff3d00] hover:bg-orange-100"
                                        : "text-[#6b7078] hover:bg-[#f1f2f4] hover:text-[#14151a]"}`}
                            >
                                <Icon size={19} strokeWidth={active ? 2.2 : 1.8} />
                                {href === "/admin/web-orders" && newWebOrders > 0 && (
                                    <span className="absolute -right-1 -top-1 flex min-w-[18px] items-center justify-center rounded-full bg-[#ff3d00] px-1 text-[10px] font-bold leading-[18px] text-white ring-2 ring-white" aria-label={`${newWebOrders} website orders waiting`}>
                                        {newWebOrders > 99 ? "99+" : newWebOrders}
                                    </span>
                                )}
                            </Link>
                        );
                    })}
                </nav>
                <button
                    onClick={handleSignOut}
                    aria-label="Sign out"
                    className="group relative mt-2 flex h-12 w-12 items-center justify-center rounded-2xl text-[#6b7078] transition-colors hover:bg-[#f1f2f4] hover:text-[#14151a]"
                >
                    <LogOut size={18} />
                    <span className="pointer-events-none absolute left-[58px] z-50 whitespace-nowrap rounded-lg bg-[#14151a] px-2.5 py-1.5 text-xs font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100">Sign out</span>
                </button>
            </aside>

            {/* Mobile labelled drawer */}
            {drawerOpen && (
                <div className="fixed inset-0 z-50 flex md:hidden print:hidden">
                    <div className="glass-drawer flex w-72 max-w-[85vw] flex-col bg-white p-4 shadow-2xl">
                        <div className="mb-4 flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <Logo />
                                <div>
                                    <p className="text-sm font-bold leading-tight text-[#14151a]">Printex</p>
                                    <p className="text-[11px] leading-tight text-[#6b7078]">Inventory system</p>
                                </div>
                            </div>
                            <button onClick={() => setDrawerOpen(false)} className="rounded-xl p-2 hover:bg-[#f1f2f4]" aria-label="Close menu"><X size={18} /></button>
                        </div>
                        <nav className="flex-1 space-y-1 overflow-y-auto" aria-label="Main">
                            {visibleNav.map(({ href, label, icon: Icon }) => (
                                <Link
                                    key={href}
                                    href={href}
                                    onClick={() => setDrawerOpen(false)}
                                    className={`flex items-center gap-3 rounded-2xl px-3 py-3 text-sm font-medium ${isActive(href) ? "bg-[#14151a] text-white" : href === "/admin/riders" ? "bg-orange-50 text-[#ff3d00]" : "text-[#4b5058] hover:bg-[#f1f2f4]"}`}
                                >
                                    <Icon size={18} /> {label}
                                    {href === "/admin/web-orders" && newWebOrders > 0 && (
                                        <span className="ml-auto rounded-full bg-[#ff3d00] px-2 text-[11px] font-bold leading-5 text-white">{newWebOrders > 99 ? "99+" : newWebOrders}</span>
                                    )}
                                </Link>
                            ))}
                        </nav>
                        <button onClick={handleSignOut} className="mt-3 flex items-center gap-3 rounded-2xl px-3 py-3 text-sm font-medium text-[#4b5058] hover:bg-[#f1f2f4]">
                            <LogOut size={18} /> Sign out
                        </button>
                    </div>
                    <div className="flex-1 bg-black/30" onClick={() => setDrawerOpen(false)} />
                </div>
            )}

            {/* Main */}
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden print:overflow-visible">
                <header className="flex h-[72px] shrink-0 items-center gap-3 px-4 md:px-7 xl:px-10 print:hidden">
                    <button className="glass-chip rounded-xl bg-white p-2.5 shadow-sm md:hidden" onClick={() => setDrawerOpen(true)} aria-label="Open menu">
                        <Menu size={18} />
                    </button>
                    <div className="min-w-0 leading-tight">
                        <p className="truncate text-[15px] font-bold text-[#14151a]">Printex Inventory</p>
                        <p className="truncate text-[12px] text-[#6b7078]">{current?.label ?? "Admin"}</p>
                    </div>
                    <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-3">
                        <Suspense fallback={null}><GlobalSearch /></Suspense>
                        <InstallAppButton />
                        <div className="hidden lg:block"><BranchSelector /></div>
                        <div className="glass-chip flex items-center gap-2.5 rounded-2xl bg-white py-1.5 pl-1.5 pr-3 shadow-[0_1px_2px_rgba(20,21,26,.05)]">
                            {user?.avatar_url ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={user.avatar_url} alt="" className="h-8 w-8 rounded-xl object-cover" />
                            ) : (
                                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#14151a] text-sm font-bold text-white">
                                    {user?.full_name?.[0] ?? "A"}
                                </span>
                            )}
                            <span className="hidden min-w-0 leading-tight sm:block">
                                <span className="block max-w-[120px] truncate text-[13px] font-semibold text-[#14151a]">{user?.full_name}</span>
                                <span className="block text-[11px] text-[#ff3d00]">{roleLabel}</span>
                            </span>
                        </div>
                    </div>
                </header>
                {/* Extra room at the bottom on phones so the Assistant button never covers the last item. */}
                <main className="flex-1 overflow-y-auto px-4 pb-24 pt-1 md:px-7 md:pb-8 xl:px-10 print:overflow-visible print:p-0">{children}</main>
            </div>
            <AdminAIWidget />
            <FitTables />
        </div>
    );
}
