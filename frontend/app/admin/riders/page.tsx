"use client";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bike, ClipboardList, LayoutDashboard, Map as MapIcon, QrCode, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import RidersTab from "../web-orders/RidersTab";
import RiderMap from "../web-orders/RiderMap";
import RiderActivity from "../web-orders/RiderActivity";
import type { WebOrder } from "../web-orders/types";

type View = "dashboard" | "map" | "activity";
const VIEWS: { id: View; label: string; icon: React.ElementType }[] = [
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { id: "map", label: "Live map", icon: MapIcon },
    { id: "activity", label: "Who has been in", icon: ClipboardList },
];

// The Riders portal, as its own page in the main menu. Open to the administrator, the director and the
// secretary. Three views: the dashboard (QR code, riders, deliveries), the live map of every rider, and the
// record of who has been into the riders' page and from what device.
export default function RidersPortalPage() {
    const [view, setView] = useState<View>("dashboard");
    // A link such as /admin/riders?view=map opens straight on the map.
    useEffect(() => {
        const v = new URLSearchParams(window.location.search).get("view");
        if (v === "map" || v === "activity") setView(v);
    }, []);
    const pick = (v: View) => {
        setView(v);
        try { window.history.replaceState(null, "", v === "dashboard" ? "/admin/riders" : `/admin/riders?view=${v}`); } catch { /* not needed */ }
    };

    const { data, isLoading, isError, refetch, isFetching } = useQuery<WebOrder[]>({
        queryKey: ["web-orders"],
        queryFn: () => api.get("/web-orders", { params: { limit: 300 } }).then((r) => r.data),
        refetchInterval: 30_000,
    });
    return (
        <div className="mx-auto max-w-6xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-[#14151a]"><Bike size={24} aria-hidden /> Riders portal</h1>
                    <p className="text-sm text-gray-500">The riders&apos; QR code, a live map of every rider, and who has been in.</p>
                </div>
                <button onClick={() => refetch()} disabled={isFetching} className="glass-btn text-sm"><RefreshCw size={14} className={isFetching ? "animate-spin" : ""} aria-hidden /> Refresh</button>
            </div>

            <nav className="flex gap-1 overflow-x-auto rounded-3xl bg-white p-1.5 shadow-sm" aria-label="Riders portal sections">
                {VIEWS.map(({ id, label, icon: Icon }) => {
                    const on = view === id;
                    return (
                        <button key={id} onClick={() => pick(id)} aria-current={on ? "page" : undefined}
                            className={`inline-flex min-h-[44px] flex-1 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-2xl px-4 text-sm font-bold transition ${on ? "bg-[#14151a] text-white" : "text-gray-600 hover:bg-gray-100"}`}>
                            <Icon size={16} aria-hidden /> {label}
                        </button>
                    );
                })}
            </nav>

            {view === "map" && <RiderMap />}
            {view === "activity" && <RiderActivity />}
            {view === "dashboard" && (
                <>
                    <ol className="grid gap-3 sm:grid-cols-3">
                        {[
                            ["1", "Rider signs up", "The rider scans the QR code below with their phone, creates an account and allows their location."],
                            ["2", "Give the delivery", "On a bike order, choose the rider and tap Give to this rider. It appears on their phone."],
                            ["3", "Watch the delivery", "Open Live map to see the rider going to the customer, and when they have arrived."],
                        ].map(([n, title, text]) => (
                            <li key={n} className="flex gap-3 rounded-3xl bg-white p-4 shadow-sm">
                                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#ff3d00] text-sm font-bold text-white">{n}</span>
                                <span className="text-sm"><span className="flex items-center gap-1 font-bold text-gray-900">{title}{n === "1" && <QrCode size={14} aria-hidden />}</span><span className="block text-gray-600">{text}</span></span>
                            </li>
                        ))}
                    </ol>

                    {isError ? (
                        <div className="rounded-3xl bg-white p-6 shadow-sm">
                            <p className="font-semibold text-gray-800">The deliveries could not be loaded.</p>
                            <p className="mt-1 text-sm text-gray-500">The server may be waking up. Wait a few seconds, then try again.</p>
                            <button onClick={() => refetch()} className="glass-btn mt-3 text-sm">Try again</button>
                        </div>
                    ) : isLoading ? (
                        <div className="rounded-3xl bg-white p-6 text-sm text-gray-500 shadow-sm">Loading…</div>
                    ) : (
                        <RidersTab orders={data ?? []} />
                    )}
                </>
            )}
        </div>
    );
}
