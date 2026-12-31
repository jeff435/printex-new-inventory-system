"use client";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { BarChart3, Bell, Bike, CalendarDays, Check, Copy, ExternalLink, Globe, LayoutDashboard, RefreshCw, ShoppingBag, Tag, Users } from "lucide-react";
import type { WebOrder } from "./types";
import { stage } from "./types";
import DashboardTab from "./DashboardTab";
import OrdersTab from "./OrdersTab";
import CalendarTab from "./CalendarTab";
import CustomersTab from "./CustomersTab";
import PromosTab from "./PromosTab";
import RidersTab from "./RidersTab";
import AnalyticsTab from "./AnalyticsTab";
import RiderPortalBanner from "@/components/admin/RiderPortalBanner";

const SALES_URL = process.env.NEXT_PUBLIC_SALES_URL || "https://printex-sales-system.vercel.app";

type Tab = "dashboard" | "orders" | "riders" | "calendar" | "customers" | "promos" | "analytics";
const TABS: { id: Tab; label: string; icon: React.ElementType }[] = [
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { id: "orders", label: "Orders", icon: ShoppingBag },
    { id: "riders", label: "Riders", icon: Bike },
    { id: "calendar", label: "Calendar", icon: CalendarDays },
    { id: "customers", label: "Customers", icon: Users },
    { id: "promos", label: "Promotions", icon: Tag },
    { id: "analytics", label: "Analytics", icon: BarChart3 },
];

// The Sales website, managed from here. A sidebar of sections on the left (like a dashboard), the section on the right:
// an overview, the orders (received -> created -> packaging -> sent -> received), riders, calendar, customers,
// the promotions shown on the website, and how the website is being used.
export default function SalesWebsitePage() {
    const [tab, setTab] = useState<Tab>("dashboard");
    const [alertState, setAlertState] = useState<NotificationPermission | "unsupported">("unsupported");
    const [copied, setCopied] = useState(false);
    // Copies the website address to the clipboard. Falls back to a hidden text box where the
    // browser does not allow the clipboard API (an older browser or a page that is not https).
    const copyLink = async () => {
        let ok = false;
        try {
            await navigator.clipboard.writeText(SALES_URL);
            ok = true;
        } catch {
            try {
                const box = document.createElement("textarea");
                box.value = SALES_URL;
                box.setAttribute("readonly", "");
                box.style.position = "fixed";
                box.style.opacity = "0";
                document.body.appendChild(box);
                box.select();
                ok = document.execCommand("copy");
                document.body.removeChild(box);
            } catch {
                ok = false;
            }
        }
        if (ok) {
            setCopied(true);
            toast.success("Website link copied. Paste it anywhere.");
            setTimeout(() => setCopied(false), 2500);
        } else {
            toast.error(`Couldn't copy automatically. Select and copy this: ${SALES_URL}`);
        }
    };
    useEffect(() => {
        if (typeof Notification !== "undefined") setAlertState(Notification.permission);
    }, []);

    const { data, isLoading, isError, refetch, isFetching } = useQuery<WebOrder[]>({
        queryKey: ["web-orders"],
        queryFn: () => api.get("/web-orders", { params: { limit: 300 } }).then((r) => r.data),
        refetchInterval: 30_000,
    });
    const all = data ?? [];
    const waiting = all.filter((o) => stage(o.status) === 0).length;
    const onTheRoad = all.filter((o) => o.delivery_method === "bike" && stage(o.status) === 3).length;

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="flex items-center gap-2 text-xl font-bold text-gray-900"><Globe size={20} aria-hidden /> Sales website</h1>
                    <p className="text-sm text-gray-500">
                        {isError ? "The orders could not be loaded just now." : waiting > 0 ? `${waiting} ${waiting === 1 ? "order is" : "orders are"} waiting for someone to create it.` : "No orders waiting."}
                        {onTheRoad > 0 ? ` ${onTheRoad} on the road.` : ""}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <a href={SALES_URL} target="_blank" rel="noopener noreferrer" className="glass-btn text-sm"><ExternalLink size={14} aria-hidden /> Open the website</a>
                    <button onClick={copyLink} className="glass-btn whitespace-nowrap text-sm" title={`Copy ${SALES_URL} so you can paste it anywhere`} aria-live="polite">
                        {copied ? <Check size={14} aria-hidden className="text-green-600" /> : <Copy size={14} aria-hidden />} {copied ? "Link copied" : "Copy link"}
                    </button>
                    {alertState === "default" && (
                        <button onClick={() => Notification.requestPermission().then((p) => setAlertState(p))} className="glass-btn text-sm" title="Show a desktop alert when an order arrives, even while you are on another screen">
                            <Bell size={14} aria-hidden /> Turn on desktop alerts
                        </button>
                    )}
                    <button onClick={() => refetch()} disabled={isFetching} className="glass-btn text-sm"><RefreshCw size={14} className={isFetching ? "animate-spin" : ""} aria-hidden /> Refresh</button>
                </div>
            </div>

            <RiderPortalBanner />

            <div className="grid items-start gap-4 lg:grid-cols-[13rem_1fr]">
                <nav className="flex gap-1 overflow-x-auto rounded-3xl bg-white p-2 shadow-sm lg:flex-col lg:overflow-visible lg:p-3" aria-label="Sales website sections">
                    {TABS.map(({ id, label, icon: Icon }) => {
                        const on = tab === id;
                        return (
                            <button
                                key={id}
                                onClick={() => setTab(id)}
                                aria-current={on ? "page" : undefined}
                                className={`relative inline-flex shrink-0 items-center gap-3 whitespace-nowrap rounded-xl px-3.5 py-2.5 text-left text-sm font-semibold transition ${on ? "bg-orange-50 text-[#ff3d00]" : "text-gray-600 hover:bg-gray-100"}`}
                            >
                                {on && <span className="absolute inset-y-2 left-0 hidden w-1 rounded-full bg-[#ff3d00] lg:block" aria-hidden />}
                                <Icon size={16} aria-hidden /> {label}
                                {id === "orders" && waiting > 0 && <span className="ml-auto rounded-full bg-[#ff3d00] px-1.5 text-[11px] font-bold text-white">{waiting}</span>}
                            </button>
                        );
                    })}
                </nav>

                <div className="min-w-0">
                    {tab === "dashboard" && (isError ? (
                        <div className="rounded-3xl bg-white p-6 shadow-sm">
                            <p className="font-semibold text-gray-800">The overview could not be loaded.</p>
                            <p className="mt-1 text-sm text-gray-500">The server may be waking up. Wait a few seconds, then try again.</p>
                            <button onClick={() => refetch()} className="glass-btn mt-3 text-sm">Try again</button>
                        </div>
                    ) : isLoading ? (
                        <div className="rounded-3xl bg-white p-6 text-sm text-gray-500 shadow-sm">Loading…</div>
                    ) : (
                        <DashboardTab orders={all} go={setTab} />
                    ))}
                    {tab === "orders" && <OrdersTab orders={all} loading={isLoading} error={isError} retry={() => refetch()} />}
                    {tab === "riders" && <RidersTab orders={all} />}
                    {tab === "calendar" && <CalendarTab orders={all} />}
                    {tab === "customers" && <CustomersTab orders={all} />}
                    {tab === "promos" && <PromosTab />}
                    {tab === "analytics" && <AnalyticsTab />}
                </div>
            </div>
        </div>
    );
}
