"use client";
/**
 * A real, draggable street map with no cost and no key: OpenStreetMap tiles drawn by plain code (no map library
 * to install). It covers every place in Kenya and the rest of Africa. Drag to move, use + and - (or the mouse
 * wheel, or a double click) to zoom. Riders and customers' addresses are pins; a dashed line joins a rider to
 * the place they are heading to.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Bike, Locate, MapPin, Minus, Plus } from "lucide-react";

export type MapMarker = { id: string; lat: number; lng: number; label: string; sub?: string; kind: "rider" | "rider-off" | "dest" | "dest-near" };
export type MapLine = { id: string; from: { lat: number; lng: number }; to: { lat: number; lng: number } };
export type MapFocus = { lat: number; lng: number; nonce: number };

const TILE = 256, MIN_Z = 3, MAX_Z = 18;
const NAIROBI = { lat: -1.2864, lng: 36.8172 };
const clampLat = (lat: number) => Math.max(-85, Math.min(85, lat));

function toPx(lat: number, lng: number, z: number) {
    const s = TILE * 2 ** z, sin = Math.sin((clampLat(lat) * Math.PI) / 180);
    return { x: ((lng + 180) / 360) * s, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s };
}
function fromPx(x: number, y: number, z: number) {
    const s = TILE * 2 ** z, n = Math.PI - (2 * Math.PI * y) / s;
    return { lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lng: (x / s) * 360 - 180 };
}

/** The view that shows every point with some room around it. */
function fitView(points: { lat: number; lng: number }[], w: number, h: number) {
    if (points.length === 0) return { ...NAIROBI, z: 11 };
    if (points.length === 1) return { lat: points[0].lat, lng: points[0].lng, z: 14 };
    for (let z = 16; z >= MIN_Z; z--) {
        const ps = points.map((p) => toPx(p.lat, p.lng, z));
        const minX = Math.min(...ps.map((p) => p.x)), maxX = Math.max(...ps.map((p) => p.x));
        const minY = Math.min(...ps.map((p) => p.y)), maxY = Math.max(...ps.map((p) => p.y));
        if (maxX - minX <= Math.max(120, w - 140) && maxY - minY <= Math.max(120, h - 140)) {
            const c = fromPx((minX + maxX) / 2, (minY + maxY) / 2, z);
            return { ...c, z };
        }
    }
    return { ...NAIROBI, z: MIN_Z };
}

export default function LiveMap({ markers, lines = [], selectedId, onSelect, focus, className = "h-[28rem]" }: {
    markers: MapMarker[]; lines?: MapLine[]; selectedId?: string | null; onSelect?: (id: string) => void; focus?: MapFocus | null; className?: string;
}) {
    const box = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ w: 640, h: 420 });
    const [view, setView] = useState({ ...NAIROBI, z: 11 });
    const touched = useRef(false);
    const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
    const sig = markers.map((m) => m.id).sort().join("|");
    const sizeRef = useRef(size); sizeRef.current = size;
    const markersRef = useRef(markers); markersRef.current = markers;

    // Keep the size of the box.
    useEffect(() => {
        const el = box.current;
        if (!el) return;
        const read = () => setSize({ w: Math.max(200, el.clientWidth), h: Math.max(200, el.clientHeight) });
        read();
        if (typeof ResizeObserver === "undefined") { window.addEventListener("resize", read); return () => window.removeEventListener("resize", read); }
        const ro = new ResizeObserver(read);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const fit = useCallback(() => { setView(fitView(markersRef.current, sizeRef.current.w, sizeRef.current.h)); }, []);

    // Show everything whenever the set of pins changes, until the viewer moves the map by hand.
    useEffect(() => { if (!touched.current) fit(); }, [sig, size.w, size.h, fit]);

    // Move to a rider or an address when asked.
    useEffect(() => {
        if (!focus) return;
        touched.current = true;
        setView((v) => ({ lat: focus.lat, lng: focus.lng, z: Math.max(v.z, 14) }));
    }, [focus]);

    const zoomBy = useCallback((d: number) => { touched.current = true; setView((v) => ({ ...v, z: Math.max(MIN_Z, Math.min(MAX_Z, v.z + d)) })); }, []);

    // The mouse wheel zooms the map instead of scrolling the page.
    useEffect(() => {
        const el = box.current;
        if (!el) return;
        let last = 0;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const now = Date.now();
            if (now - last < 150) return;
            last = now;
            zoomBy(e.deltaY < 0 ? 1 : -1);
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
    }, [zoomBy]);

    const { w, h } = size;
    const c = toPx(view.lat, view.lng, view.z);
    const left = c.x - w / 2, top = c.y - h / 2;
    const n = 2 ** view.z;
    const tiles: { key: string; x: number; y: number; src: string }[] = [];
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + h) / TILE); ty++) {
        if (ty < 0 || ty >= n) continue;
        for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + w) / TILE); tx++) {
            const wx = ((tx % n) + n) % n;
            tiles.push({ key: `${view.z}/${tx}/${ty}`, x: tx * TILE - left, y: ty * TILE - top, src: `https://tile.openstreetmap.org/${view.z}/${wx}/${ty}.png` });
        }
    }
    const at = (p: { lat: number; lng: number }) => { const q = toPx(p.lat, p.lng, view.z); return { x: q.x - left, y: q.y - top }; };

    return (
        <div
            ref={box}
            className={`relative w-full select-none overflow-hidden rounded-2xl border border-gray-200 bg-[#e8e4d8] ${className}`}
            style={{ touchAction: "none", cursor: drag.current ? "grabbing" : "grab" }}
            onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest("button, a")) return;
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                drag.current = { x: e.clientX, y: e.clientY, cx: c.x, cy: c.y };
            }}
            onPointerMove={(e) => {
                const d = drag.current;
                if (!d) return;
                touched.current = true;
                const p = fromPx(d.cx - (e.clientX - d.x), d.cy - (e.clientY - d.y), view.z);
                setView((v) => ({ ...v, lat: clampLat(p.lat), lng: p.lng }));
            }}
            onPointerUp={() => { drag.current = null; }}
            onPointerCancel={() => { drag.current = null; }}
            onDoubleClick={() => zoomBy(1)}
            role="application"
            aria-label="Map of the riders. Drag to move, use the plus and minus buttons to zoom."
            data-testid="live-map"
        >
            {tiles.map((t) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={t.key} src={t.src} alt="" draggable={false} width={TILE} height={TILE} className="pointer-events-none absolute max-w-none" style={{ left: t.x, top: t.y }} />
            ))}

            <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
                {lines.map((l) => {
                    const a = at(l.from), b = at(l.to);
                    return <line key={l.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#ff3d00" strokeWidth={3} strokeDasharray="8 6" strokeLinecap="round" opacity={0.85} />;
                })}
            </svg>

            {markers.map((m) => {
                const p = at(m);
                if (p.x < -60 || p.y < -60 || p.x > w + 60 || p.y > h + 60) return null;
                const rider = m.kind === "rider" || m.kind === "rider-off";
                const sel = selectedId === m.id;
                return (
                    <button
                        key={m.id} type="button" onClick={() => onSelect?.(m.id)}
                        className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center"
                        style={{ left: p.x, top: p.y, zIndex: sel ? 30 : rider ? 20 : 10 }}
                        aria-label={`${m.label}${m.sub ? `, ${m.sub}` : ""}`}
                    >
                        {rider ? (
                            <span className={`flex h-9 w-9 items-center justify-center rounded-full border-2 border-white text-white shadow-lg ${m.kind === "rider" ? "bg-[#ff3d00]" : "bg-gray-500"} ${sel ? "ring-4 ring-[#ff3d00]/40" : ""}`}><Bike size={18} aria-hidden /></span>
                        ) : (
                            <MapPin size={34} className={`drop-shadow ${m.kind === "dest-near" ? "fill-green-600 text-green-800" : "fill-red-500 text-red-800"}`} aria-hidden />
                        )}
                        <span className="mt-0.5 max-w-[9rem] truncate rounded-md bg-white/95 px-1.5 py-0.5 text-[11px] font-bold text-gray-900 shadow">{m.label}</span>
                    </button>
                );
            })}

            <div className="absolute right-2 top-2 z-40 flex flex-col gap-1">
                <button type="button" onClick={() => zoomBy(1)} disabled={view.z >= MAX_Z} className="flex h-9 w-9 items-center justify-center rounded-lg bg-white text-gray-800 shadow hover:bg-gray-100 disabled:opacity-40" aria-label="Zoom in"><Plus size={18} /></button>
                <button type="button" onClick={() => zoomBy(-1)} disabled={view.z <= MIN_Z} className="flex h-9 w-9 items-center justify-center rounded-lg bg-white text-gray-800 shadow hover:bg-gray-100 disabled:opacity-40" aria-label="Zoom out"><Minus size={18} /></button>
                <button type="button" onClick={() => { touched.current = false; fit(); }} className="flex h-9 w-9 items-center justify-center rounded-lg bg-white text-gray-800 shadow hover:bg-gray-100" aria-label="Show everyone" title="Show everyone"><Locate size={18} /></button>
            </div>
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" className="absolute bottom-0 right-0 z-40 rounded-tl-md bg-white/85 px-1.5 py-0.5 text-[10px] text-gray-700">© OpenStreetMap contributors</a>
        </div>
    );
}
