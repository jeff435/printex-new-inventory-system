"use client";
/**
 * Live tracking for one bike delivery, for the administrator, director and secretary. It shows who the rider is,
 * whether they have signed up on their phone, which step the delivery is at (waiting, collect, on the way,
 * arrived, delivered), and a map with the rider and the customer's address, so you can see the dispatch going
 * to its destination and when it has arrived. It opens by itself once the parcel is on the bike.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CheckCircle2, ExternalLink, MapPin, Navigation, Phone, TriangleAlert } from "lucide-react";
import { type WebOrder, stage } from "./types";

type Tracking = {
    assigned: boolean; registered: boolean; rider_name: string | null; rider_phone: string | null;
    step: "waiting" | "collect" | "on_the_way" | "arrived" | "done"; status: string; arrived_at: string | null;
    lat: number | null; lng: number | null; accuracy: number | null; seen_at: string | null; seconds_ago: number | null;
    trail: { lat: number; lng: number; at: string }[];
};

const STEP_TEXT: Record<Tracking["step"], string> = {
    waiting: "Waiting for the order to be packed",
    collect: "Ready for the rider to collect",
    on_the_way: "On the way to the customer",
    arrived: "Arrived at the customer",
    done: "Delivered",
};
const STEPS: Tracking["step"][] = ["waiting", "collect", "on_the_way", "arrived", "done"];
const STEP_SHORT = ["Packing", "Collect", "On the way", "Arrived", "Delivered"];

const ago = (s: number | null) => (s === null ? "" : s < 5 ? "just now" : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} h ago`);

/** A map with the rider and the destination: a route from the rider to the address when both are known. */
function RouteMap({ lat, lng, address }: { lat: number | null; lng: number | null; address: string }) {
    const to = address.trim();
    let src = "";
    if (lat !== null && lng !== null && to) {
        // About 110 m steps, so the map only reloads when the rider has really moved.
        src = `https://maps.google.com/maps?saddr=${lat.toFixed(3)},${lng.toFixed(3)}&daddr=${encodeURIComponent(to)}&output=embed`;
    } else if (to) {
        src = `https://maps.google.com/maps?q=${encodeURIComponent(to)}&output=embed`;
    } else if (lat !== null && lng !== null) {
        const a = Number(lat.toFixed(4)), b = Number(lng.toFixed(4)), d = 0.004;
        src = `https://www.openstreetmap.org/export/embed.html?bbox=${b - d}%2C${a - d}%2C${b + d}%2C${a + d}&layer=mapnik&marker=${a}%2C${b}`;
    }
    if (!src) return null;
    return <iframe title="Map of the delivery" src={src} loading="lazy" referrerPolicy="no-referrer" className="h-72 w-full rounded-xl border border-gray-200 sm:h-80" />;
}

/** The route so far, as a line, when there is more than one point. */
function Route({ points }: { points: { lat: number; lng: number }[] }) {
    if (points.length < 2) return null;
    const lats = points.map((p) => p.lat), lngs = points.map((p) => p.lng);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    const span = Math.max(maxLat - minLat, maxLng - minLng, 1e-5);
    const at = (p: { lat: number; lng: number }) => `${6 + ((p.lng - minLng) / span) * 88},${94 - ((p.lat - minLat) / span) * 88}`;
    const last = at(points[points.length - 1]).split(",");
    return (
        <svg viewBox="0 0 100 100" className="h-20 w-20 shrink-0 rounded-lg bg-gray-50" role="img" aria-label="The route so far">
            <polyline points={points.map(at).join(" ")} fill="none" stroke="#ff3d00" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            <circle cx={last[0]} cy={last[1]} r="3.5" fill="#16a34a" />
        </svg>
    );
}

export default function RiderTracker({ order }: { order: WebOrder }) {
    const queryClient = useQueryClient();
    const onRoad = stage(order.status) === 3;
    const [open, setOpen] = useState(onRoad);
    useEffect(() => { if (onRoad) setOpen(true); }, [onRoad]);

    const track = useQuery<Tracking>({
        queryKey: ["rider-tracking", order.id], refetchInterval: onRoad ? 12_000 : 45_000, refetchOnWindowFocus: true, retry: false,
        queryFn: () => api.get(`/web-orders/${order.id}/rider-tracking`).then((r) => r.data),
    });
    const t = track.data;

    // The rider can mark the parcel collected or delivered from their phone: refresh the order list when that happens.
    useEffect(() => {
        if (t && t.status !== order.status) queryClient.invalidateQueries({ queryKey: ["web-orders"] });
    }, [t, order.status, queryClient]);

    const address = order.delivery ?? "";
    const stale = t?.seconds_ago !== null && t?.seconds_ago !== undefined && t.seconds_ago > 90;
    const at = t ? STEPS.indexOf(t.step) : -1;
    const arrived = t?.step === "arrived" || t?.step === "done";

    return (
        <section className="space-y-3 rounded-xl border border-gray-200 bg-white p-4 text-sm" aria-label={`Rider tracking for ${order.reference}`} data-testid="rider-tracker">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 font-bold text-gray-900"><Navigation size={15} aria-hidden /> Rider tracking</h3>
                {t?.registered && (
                    <button type="button" onClick={() => setOpen((v) => !v)} className="rounded-lg bg-gray-100 px-2.5 py-1 text-xs font-bold text-gray-700 hover:bg-gray-200">{open ? "Hide map" : "Show map"}</button>
                )}
            </div>

            {track.isLoading ? <p className="text-gray-500">Checking on the rider…</p> : track.isError || !t ? (
                <p className="text-red-600">Could not load the tracking. <button type="button" className="font-semibold underline" onClick={() => track.refetch()}>Try again</button></p>
            ) : !t.assigned ? (
                <p className="rounded-lg bg-amber-50 p-3 text-amber-800">No rider chosen yet. Pick a rider above and save it. The delivery then appears on that rider&apos;s phone.</p>
            ) : (
                <>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="font-bold text-gray-900">{t.rider_name || "Rider"}</span>
                        {t.rider_phone && <a href={`tel:${t.rider_phone.replace(/[^\d+]/g, "")}`} className="inline-flex items-center gap-1 text-blue-600 hover:underline"><Phone size={13} aria-hidden /> {t.rider_phone}</a>}
                        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${arrived ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-700"}`}>{STEP_TEXT[t.step]}</span>
                    </div>

                    {!t.registered && (
                        <p className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-amber-800"><TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden /> This rider has not created an account yet, so the delivery cannot show on their phone. Ask them to scan the Riders sign-up QR code with their phone.</p>
                    )}

                    {t.registered && (
                        <>
                            <ol className="flex items-start justify-between gap-1" aria-label="Delivery progress">
                                {STEP_SHORT.map((label, i) => (
                                    <li key={label} className="flex min-w-0 flex-1 flex-col items-center gap-1 text-center">
                                        <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-extrabold ${i < at || t.step === "done" ? "bg-green-600 text-white" : i === at ? "bg-[#ff3d00] text-white" : "bg-gray-200 text-gray-500"}`}>{i < at || t.step === "done" ? "✓" : i + 1}</span>
                                        <span className={`text-[11px] leading-tight ${i === at ? "font-extrabold" : "text-gray-500"}`}>{label}</span>
                                    </li>
                                ))}
                            </ol>

                            {arrived && (
                                <p className="flex items-center gap-2 rounded-xl bg-green-50 p-3 font-bold text-green-800" role="status">
                                    <CheckCircle2 size={18} aria-hidden /> {t.step === "done" ? "Delivered to the customer." : "The rider has arrived at the customer."}
                                </p>
                            )}

                            {t.lat === null || t.lng === null ? (
                                <p className="rounded-lg bg-amber-50 p-3 text-amber-800">No location yet. The rider&apos;s phone has not shared a position. They may be offline, or still allowing it.</p>
                            ) : (
                                <p className={`flex flex-wrap items-center gap-1.5 text-xs font-semibold ${stale ? "text-amber-700" : "text-green-700"}`}>
                                    <span className={`inline-block h-2 w-2 rounded-full ${stale ? "bg-amber-500" : "animate-pulse bg-green-500"}`} aria-hidden />
                                    {stale ? `Last seen ${ago(t.seconds_ago)}. The rider may have closed the page or lost signal.` : `Live · updated ${ago(t.seconds_ago)}`}
                                    {t.accuracy !== null && <span className="font-normal text-gray-500">· accurate to about {Math.round(t.accuracy)} m</span>}
                                </p>
                            )}

                            {open && (
                                <div className="space-y-2">
                                    <div className="flex flex-wrap items-start gap-3">
                                        <div className="min-w-0 flex-1 basis-72"><RouteMap lat={t.lat} lng={t.lng} address={address} /></div>
                                        <Route points={t.trail} />
                                    </div>
                                    <p className="flex items-start gap-1.5 text-xs text-gray-600"><MapPin size={13} className="mt-0.5 shrink-0 text-[#ff3d00]" aria-hidden /> Going to: <b className="font-semibold text-gray-800">{address || "No address given"}</b></p>
                                    <div className="flex flex-wrap gap-3 text-xs font-semibold">
                                        {t.lat !== null && t.lng !== null && (
                                            <a href={address ? `https://www.google.com/maps/dir/?api=1&origin=${t.lat},${t.lng}&destination=${encodeURIComponent(address)}` : `https://www.google.com/maps?q=${t.lat},${t.lng}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-600 hover:underline"><ExternalLink size={13} aria-hidden /> Open in Google Maps</a>
                                        )}
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </>
            )}
        </section>
    );
}
