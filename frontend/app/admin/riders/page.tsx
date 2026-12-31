"use client";
import { useQuery } from "@tanstack/react-query";
import { Bike, QrCode, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import RidersTab from "../web-orders/RidersTab";
import type { WebOrder } from "../web-orders/types";

// The Riders portal, as its own page in the main menu. Open to the administrator, the director and the
// secretary. It is the same Riders section as in the Sales website page: pick a rider for a bike order,
// show the rider's QR code or link, and follow the rider on the map until the parcel is delivered.
export default function RidersPortalPage() {
    const { data, isLoading, isError, refetch, isFetching } = useQuery<WebOrder[]>({
        queryKey: ["web-orders"],
        queryFn: () => api.get("/web-orders", { params: { limit: 300 } }).then((r) => r.data),
        refetchInterval: 30_000,
    });
    return (
        <div className="mx-auto max-w-5xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-[#14151a]"><Bike size={24} aria-hidden /> Riders portal</h1>
                    <p className="text-sm text-gray-500">The riders&apos; QR code, who is online, and a live map of every delivery on the road.</p>
                </div>
                <button onClick={() => refetch()} disabled={isFetching} className="glass-btn text-sm"><RefreshCw size={14} className={isFetching ? "animate-spin" : ""} aria-hidden /> Refresh</button>
            </div>

            <ol className="grid gap-3 sm:grid-cols-3">
                {[
                    ["1", "Rider signs up", "The rider scans the QR code below with their phone, creates an account and allows their location."],
                    ["2", "Give the delivery", "On a bike order, choose the rider and tap Give to this rider. It appears on their phone."],
                    ["3", "Watch the delivery", "A map shows the rider going to the customer, and tells you when they have arrived."],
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
        </div>
    );
}
