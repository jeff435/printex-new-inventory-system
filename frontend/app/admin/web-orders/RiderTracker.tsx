"use client";
/**
 * The rider's QR code and live tracking, for one bike delivery. Staff open it, show or send the QR code to
 * the rider; the rider scans it, signs in with a name and phone number and shares their location; the map
 * and status here then follow the rider until the parcel is delivered. The same link can simply be clicked
 * or copied when there is no QR code to scan.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { ExternalLink, Link2, Loader2, MapPin, MessageCircle, Phone, Printer, QrCode, RefreshCw } from "lucide-react";
import { type WebOrder, waNumber } from "./types";

type Qr = { size: number; rows: string[] };
type Link = { url: string; qr: Qr; joined: boolean; rider_name: string | null };
type Tracking = {
    has_link: boolean; joined: boolean; rider_name: string | null; rider_phone: string | null;
    step: "waiting" | "collect" | "on_the_way" | "arrived" | "done"; status: string;
    joined_at: string | null; arrived_at: string | null;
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
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** The QR code as one SVG path: a square for every dark module, with the quiet border a scanner needs. */
export function qrSvg(qr: Qr, px = 220): string {
    const border = 4, total = qr.size + border * 2;
    let d = "";
    qr.rows.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) if (row[x] === "1") d += `M${x + border} ${y + border}h1v1h-1z`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="Rider QR code"><rect width="${total}" height="${total}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

function QrImage({ qr }: { qr: Qr }) {
    const border = 4, total = qr.size + border * 2;
    const d = qr.rows.flatMap((row, y) => Array.from(row).flatMap((ch, x) => (ch === "1" ? [`M${x + border} ${y + border}h1v1h-1z`] : []))).join("");
    return (
        <svg viewBox={`0 0 ${total} ${total}`} className="h-48 w-48 rounded-lg border border-gray-200" shapeRendering="crispEdges" role="img" aria-label="QR code for the rider">
            <rect width={total} height={total} fill="#fff" />
            <path d={d} fill="#000" />
        </svg>
    );
}

const ago = (s: number | null) => (s === null ? "" : s < 5 ? "just now" : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} h ago`);

/** A small OpenStreetMap square with a pin on the rider. */
function PinMap({ lat: rawLat, lng: rawLng }: { lat: number; lng: number }) {
    // About 11 m steps, so the map only reloads when the rider has really moved.
    const lat = Number(rawLat.toFixed(4)), lng = Number(rawLng.toFixed(4));
    const d = 0.004;
    const src = `https://www.openstreetmap.org/export/embed.html?bbox=${lng - d}%2C${lat - d}%2C${lng + d}%2C${lat + d}&layer=mapnik&marker=${lat}%2C${lng}`;
    return <iframe title="Where the rider is" src={src} loading="lazy" referrerPolicy="no-referrer" className="h-56 w-full rounded-xl border border-gray-200" />;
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
    const [open, setOpen] = useState(false);
    const origin = typeof window === "undefined" ? "" : window.location.origin;

    const link = useQuery<Link>({
        queryKey: ["rider-link", order.id], enabled: open, staleTime: 5 * 60_000,
        queryFn: () => api.get(`/web-orders/${order.id}/rider-link`, { params: { base: origin } }).then((r) => r.data),
    });
    const track = useQuery<Tracking>({
        queryKey: ["rider-tracking", order.id], enabled: open, refetchInterval: 8000, refetchOnWindowFocus: true,
        queryFn: () => api.get(`/web-orders/${order.id}/rider-tracking`).then((r) => r.data),
    });
    const t = track.data;

    // The rider can mark the parcel collected or delivered from their phone: refresh the order list when that happens.
    useEffect(() => {
        if (t && t.status !== order.status) queryClient.invalidateQueries({ queryKey: ["web-orders"] });
    }, [t, order.status, queryClient]);

    const reset = useMutation({
        mutationFn: () => api.post(`/web-orders/${order.id}/rider-link/reset`, null, { params: { base: origin } }).then((r) => r.data as Link),
        onSuccess: (data) => {
            queryClient.setQueryData(["rider-link", order.id], data);
            queryClient.invalidateQueries({ queryKey: ["rider-tracking", order.id] });
            toast.success("New QR code ready. The old one no longer works.");
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not make a new QR code. Try again."),
    });

    const url = link.data?.url ?? "";
    const copy = async () => {
        try { await navigator.clipboard.writeText(url); toast.success("Link copied"); } catch { toast.error("Could not copy. Press and hold the link to copy it."); }
    };
    const text = `Printex delivery ${order.reference}. Open this link on your phone to take the job and share your location: ${url}`;
    const whatsapp = t?.rider_phone || order.rider_phone
        ? `https://wa.me/${waNumber((t?.rider_phone || order.rider_phone) as string)}?text=${encodeURIComponent(text)}`
        : `https://wa.me/?text=${encodeURIComponent(text)}`;

    // Opened straight from the click so the browser allows the window.
    const print = () => {
        if (!link.data) return;
        const w = window.open("", "_blank", "width=640,height=820");
        if (!w) { toast.error("Your browser blocked the print window. Allow pop-ups for this site and try again."); return; }
        w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Rider QR ${esc(order.reference)}</title>
<style>body{font-family:Arial,sans-serif;max-width:560px;margin:28px auto;text-align:center;color:#111}h1{margin:0 0 4px;font-size:24px}
.qr{margin:18px auto;display:inline-block;border:3px solid #111;border-radius:14px;padding:10px}p{margin:6px 0}small{word-break:break-all;color:#444}</style></head><body>
<h1>Printex rider delivery</h1><p>Order <b>${esc(order.reference)}</b> · ${esc(order.customer_name)}</p>
<div class="qr">${qrSvg(link.data.qr, 320)}</div>
<p><b>Scan with your phone camera</b></p><p>Give your name and phone number, then allow your location when your phone asks.</p>
<p><small>${esc(link.data.url)}</small></p><script>window.onload=function(){window.print()}</script></body></html>`);
        w.document.close();
    };

    if (!open) {
        return (
            <button type="button" onClick={() => setOpen(true)} className="glass-btn inline-flex items-center gap-1.5 text-sm">
                <QrCode size={14} aria-hidden /> Rider QR code &amp; live location
            </button>
        );
    }

    const stale = t?.seconds_ago !== null && t?.seconds_ago !== undefined && t.seconds_ago > 90;
    return (
        <section className="space-y-3 rounded-xl border border-gray-200 bg-white p-4 text-sm" aria-label={`Rider QR code and live location for ${order.reference}`} data-testid="rider-tracker">
            <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 font-bold text-gray-900"><QrCode size={15} aria-hidden /> Rider QR code &amp; live location</h3>
                <button type="button" onClick={() => setOpen(false)} className="text-xs font-semibold text-gray-500 hover:text-gray-800">Hide</button>
            </div>

            {link.isLoading ? <p className="flex items-center gap-2 text-gray-500"><Loader2 size={14} className="animate-spin" aria-hidden /> Preparing the QR code…</p>
                : link.isError || !link.data ? (
                    <p className="text-red-600">Could not prepare the QR code. {(link.error as any)?.response?.data?.detail || "Check the connection and try again."}{" "}
                        <button type="button" className="font-semibold underline" onClick={() => link.refetch()}>Try again</button></p>
                ) : (
                    <div className="flex flex-wrap items-start gap-4">
                        <div className="space-y-1 text-center">
                            <QrImage qr={link.data.qr} />
                            <p className="text-xs text-gray-500">The rider scans this with their phone camera.</p>
                        </div>
                        <div className="min-w-0 flex-1 basis-60 space-y-2">
                            <p className="text-gray-600">No QR code to scan? Send the rider this link, or open it yourself:</p>
                            <a href={url} target="_blank" rel="noopener noreferrer" className="block break-all rounded-lg bg-gray-50 p-2 text-xs text-blue-600 hover:underline">{url}</a>
                            <div className="flex flex-wrap gap-2">
                                <button type="button" onClick={copy} className="glass-btn text-xs"><Link2 size={13} aria-hidden /> Copy link</button>
                                <a href={url} target="_blank" rel="noopener noreferrer" className="glass-btn text-xs"><ExternalLink size={13} aria-hidden /> Open rider page</a>
                                <a href={whatsapp} target="_blank" rel="noopener noreferrer" className="glass-btn text-xs"><MessageCircle size={13} aria-hidden /> Send on WhatsApp</a>
                                <button type="button" onClick={print} className="glass-btn text-xs"><Printer size={13} aria-hidden /> Print QR code</button>
                                <button type="button" disabled={reset.isPending}
                                    onClick={() => { if (window.confirm("Make a new QR code? The old one stops working and the rider is signed out.")) reset.mutate(); }}
                                    className="glass-btn text-xs disabled:opacity-50"><RefreshCw size={13} aria-hidden /> New QR code</button>
                            </div>
                        </div>
                    </div>
                )}

            <div className="space-y-2 border-t border-gray-100 pt-3" aria-live="polite">
                {!t ? <p className="text-gray-500">Checking on the rider…</p> : !t.joined ? (
                    <p className="rounded-lg bg-amber-50 p-3 text-amber-800">The rider has not opened the link yet. Once they scan it and sign in, their name and live location show here.</p>
                ) : (
                    <>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="font-bold text-gray-900">{t.rider_name}</span>
                            {t.rider_phone && <a href={`tel:${t.rider_phone.replace(/[^\d+]/g, "")}`} className="inline-flex items-center gap-1 text-blue-600 hover:underline"><Phone size={13} aria-hidden /> {t.rider_phone}</a>}
                            <span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-700">{STEP_TEXT[t.step]}</span>
                        </div>
                        {t.lat === null || t.lng === null ? (
                            <p className="rounded-lg bg-amber-50 p-3 text-amber-800">Signed in, but no location yet. They may still be allowing it on their phone.</p>
                        ) : (
                            <>
                                <p className={`flex items-center gap-1.5 text-xs font-semibold ${stale ? "text-amber-700" : "text-green-700"}`}>
                                    <span className={`inline-block h-2 w-2 rounded-full ${stale ? "bg-amber-500" : "animate-pulse bg-green-500"}`} aria-hidden />
                                    {stale ? `Last seen ${ago(t.seconds_ago)}. The rider may have closed the page or lost signal.` : `Live · updated ${ago(t.seconds_ago)}`}
                                    {t.accuracy !== null && <span className="font-normal text-gray-500">· accurate to about {Math.round(t.accuracy)} m</span>}
                                </p>
                                <div className="flex flex-wrap items-start gap-3">
                                    <div className="min-w-0 flex-1 basis-64"><PinMap lat={t.lat} lng={t.lng} /></div>
                                    <Route points={t.trail} />
                                </div>
                                <a href={`https://www.google.com/maps?q=${t.lat},${t.lng}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline">
                                    <MapPin size={13} aria-hidden /> Open in Google Maps
                                </a>
                            </>
                        )}
                    </>
                )}
            </div>
        </section>
    );
}
