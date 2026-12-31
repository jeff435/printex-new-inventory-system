"use client";
/**
 * The one QR code every rider scans. It is not tied to an order: a rider scans it with their phone, creates an
 * account (name, phone, PIN), allows their location, and from then on sees the deliveries the office assigns to them.
 * Staff see it here all the time. If the code cannot be scanned, the link below it opens the same page.
 */
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { ExternalLink, Link2, Loader2, Printer, QrCode, Smartphone } from "lucide-react";

type Qr = { size: number; rows: string[] };
type PortalLink = { url: string; qr: Qr };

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
        <svg viewBox={`0 0 ${total} ${total}`} className="h-56 w-56 rounded-xl border-4 border-[#14151a] bg-white" shapeRendering="crispEdges" role="img" aria-label="QR code for riders. Scan it with a phone camera.">
            <rect width={total} height={total} fill="#fff" />
            <path d={d} fill="#000" />
        </svg>
    );
}

export default function RiderPortalCard() {
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    const q = useQuery<PortalLink>({
        queryKey: ["rider-portal-link", origin], enabled: origin !== "", staleTime: 60 * 60_000,
        queryFn: () => api.get("/web-orders/riders/portal-link", { params: { base: origin } }).then((r) => r.data),
    });
    const url = q.data?.url ?? "";
    const copy = async () => {
        try { await navigator.clipboard.writeText(url); toast.success("Link copied"); } catch { toast.error("Could not copy. Press and hold the link to copy it."); }
    };
    // Opened straight from the click so the browser allows the window.
    const print = () => {
        if (!q.data) return;
        const w = window.open("", "_blank", "width=640,height=860");
        if (!w) { toast.error("Your browser blocked the print window. Allow pop-ups for this site and try again."); return; }
        w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Printex riders QR code</title>
<style>body{font-family:Arial,sans-serif;max-width:560px;margin:28px auto;text-align:center;color:#111}h1{margin:0 0 4px;font-size:26px}
.qr{margin:18px auto;display:inline-block;border:3px solid #111;border-radius:14px;padding:10px}p{margin:6px 0;font-size:16px}small{word-break:break-all;color:#444}</style></head><body>
<h1>Printex riders</h1><p>Scan this with your phone camera</p>
<div class="qr">${qrSvg(q.data.qr, 340)}</div>
<p><b>1.</b> Create your account: your name, phone number and a 4-digit PIN.</p><p><b>2.</b> Allow your location when your phone asks.</p>
<p><b>3.</b> Your deliveries appear on the page.</p><p><small>${esc(q.data.url)}</small></p><script>window.onload=function(){window.print()}</script></body></html>`);
        w.document.close();
    };

    return (
        <section className="overflow-hidden rounded-3xl bg-gradient-to-br from-[#14151a] to-[#2a2c33] p-5 text-white shadow-lg" aria-labelledby="rider-qr-h" data-testid="rider-portal-card">
            <div className="flex flex-wrap items-center gap-6">
                <div className="flex w-full justify-center sm:w-auto">
                    {q.isLoading ? <div className="flex h-56 w-56 items-center justify-center rounded-xl bg-white/10"><Loader2 className="animate-spin" aria-label="Preparing the QR code" /></div>
                        : q.isError || !q.data ? (
                            <div className="flex h-56 w-56 flex-col items-center justify-center gap-2 rounded-xl bg-white/10 p-4 text-center text-sm">
                                <span>Could not prepare the QR code.</span>
                                <button type="button" onClick={() => q.refetch()} className="rounded-lg bg-white px-3 py-1.5 font-bold text-[#14151a]">Try again</button>
                            </div>
                        ) : <QrImage qr={q.data.qr} />}
                </div>
                <div className="min-w-0 flex-1 basis-64 space-y-3">
                    <h2 id="rider-qr-h" className="flex items-center gap-2 text-xl font-extrabold"><QrCode size={22} aria-hidden /> Riders sign-up QR code</h2>
                    <p className="flex items-start gap-2 text-sm text-white/85"><Smartphone size={16} className="mt-0.5 shrink-0" aria-hidden /> A rider scans this with their phone camera, creates an account, and allows their location. No order is needed. Then pick that rider on a delivery and it appears on their phone.</p>
                    {url && <a href={url} target="_blank" rel="noopener noreferrer" className="block break-all rounded-xl bg-white/10 px-3 py-2 text-xs text-white/90 hover:bg-white/15">{url}</a>}
                    <div className="flex flex-wrap gap-2">
                        <button type="button" onClick={copy} disabled={!url} className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-sm font-bold text-[#14151a] disabled:opacity-50"><Link2 size={14} aria-hidden /> Copy link</button>
                        <a href={url || undefined} target="_blank" rel="noopener noreferrer" aria-disabled={!url} className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-sm font-bold text-[#14151a]"><ExternalLink size={14} aria-hidden /> Open the riders page</a>
                        <button type="button" onClick={print} disabled={!q.data} className="inline-flex items-center gap-1.5 rounded-xl bg-[#ff3d00] px-3 py-2 text-sm font-bold text-white disabled:opacity-50"><Printer size={14} aria-hidden /> Print QR code</button>
                    </div>
                </div>
            </div>
        </section>
    );
}
