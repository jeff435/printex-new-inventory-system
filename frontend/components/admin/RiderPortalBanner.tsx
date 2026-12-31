"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Bike, Map as MapIcon, QrCode } from "lucide-react";
import { api } from "@/lib/api";
import { stage } from "@/app/admin/web-orders/types";
import type { WebOrder } from "@/app/admin/web-orders/types";

/**
 * A big, hard-to-miss card that leads to the Riders portal. It is shown on the Overview and on the
 * Sales website page, to every staff role (administrator, director and secretary), and says how many
 * bike deliveries are waiting for a rider and how many are on the road right now.
 * It shares the ["web-orders"] query with the Sales website page, so it costs no extra request there.
 */
export default function RiderPortalBanner() {
    const { data } = useQuery<WebOrder[]>({
        queryKey: ["web-orders"],
        queryFn: () => api.get("/web-orders", { params: { limit: 300 } }).then((r) => r.data),
        refetchInterval: 30_000,
        retry: false,
    });
    const bikes = (data ?? []).filter((o) => o.delivery_method === "bike");
    const toSend = bikes.filter((o) => stage(o.status) >= 1 && stage(o.status) <= 2).length;
    const onRoad = bikes.filter((o) => stage(o.status) === 3).length;
    return (
        <div className="flex flex-wrap items-center gap-4 rounded-3xl bg-gradient-to-r from-[#14151a] to-[#2a2c33] p-4 text-white shadow-lg shadow-black/10 sm:p-5">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#ff3d00] shadow-lg shadow-[#ff3d00]/30">
                <Bike size={28} aria-hidden />
            </span>
            <span className="min-w-0 flex-1 basis-60">
                <span className="flex items-center gap-2 text-lg font-bold leading-tight">
                    Riders portal <QrCode size={18} className="text-[#ff9a7a]" aria-hidden />
                </span>
                <span className="mt-0.5 block text-sm text-white/80">
                    Riders scan one QR code to sign up. Give them deliveries and watch them on a map until they arrive.
                </span>
                {(toSend > 0 || onRoad > 0) && (
                    <span className="mt-2 flex flex-wrap gap-2 text-xs font-semibold">
                        {toSend > 0 && <span className="rounded-full bg-white/15 px-2.5 py-1">{toSend} {toSend === 1 ? "delivery needs" : "deliveries need"} a rider</span>}
                        {onRoad > 0 && <span className="rounded-full bg-green-500/30 px-2.5 py-1">{onRoad} on the road now</span>}
                    </span>
                )}
            </span>
            <span className="flex flex-wrap gap-2">
                <Link href="/admin/riders?view=map" className="inline-flex items-center gap-2 rounded-2xl bg-[#ff3d00] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#e03600]">
                    <MapIcon size={15} aria-hidden /> Live map
                </Link>
                <Link href="/admin/riders" className="inline-flex items-center gap-2 rounded-2xl bg-white px-4 py-2.5 text-sm font-bold text-[#14151a] transition hover:bg-gray-100">
                    Open the Riders portal <ArrowRight size={15} aria-hidden />
                </Link>
            </span>
        </div>
    );
}