"use client";
/**
 * The riders' live map, for the administrator, director and secretary. It shows every rider who has shared a
 * location (orange = online now, grey = last known spot), the customers' addresses they are heading to, and a
 * line between the two. Beside the map, each rider is listed with where they are ("Westlands, Nairobi"), where they
 * are going, how far is left, and buttons to open the route in Google Maps or Waze. Free: OpenStreetMap.
 */
import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Loader2, MapPin, Navigation, Phone, RefreshCw, Smartphone } from "lucide-react";
import LiveMap, { type MapFocus, type MapLine, type MapMarker } from "./LiveMap";
import { type Pt, type RiderStatus, ago, cachedPlace, cachedPoint, deviceLabel, findAddress, findPlace, km, metres, useRiderStatus } from "./riderData";

const STEP_TEXT = { waiting: "Being packed", collect: "Ready to collect", on_the_way: "On the way", arrived: "Arrived", done: "Delivered" } as const;
const NEAR_METRES = 150;
const tel = (p: string) => `tel:${p.replace(/[^\d+]/g, "")}`;

export default function RiderMap() {
    const { data: all = [], isLoading, isError, refetch, isFetching } = useRiderStatus();
    const [selected, setSelected] = useState<string | null>(null);
    const [focus, setFocus] = useState<MapFocus | null>(null);
    const [, bump] = useState(0);                      // re-draw when a place look-up comes back

    const located = useMemo(() => all.filter((r) => r.lat !== null && r.lng !== null), [all]);
    const addresses = useMemo(
        () => Array.from(new Set(located.flatMap((r) => (r.deliveries ?? [])).filter((d) => d.step !== "done" && d.address && d.address.trim() && typeof d.dest_lat !== "number").map((d) => d.address!.trim()))),
        [located],
    );
    const spots = useMemo(() => located.map((r) => ({ lat: r.lat as number, lng: r.lng as number })), [located]);

    // Look the addresses and the riders' places up one by one (free, remembered on this computer).
    const addrKey = addresses.join("|");
    useEffect(() => {
        let stop = false;
        (async () => {
            for (const a of addresses) {
                if (stop) return;
                if (cachedPoint(a) !== undefined) continue;
                await findAddress(a);
                if (!stop) bump((n) => n + 1);
            }
        })();
        return () => { stop = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [addrKey]);
    const spotKey = spots.map((p) => `${p.lat.toFixed(2)},${p.lng.toFixed(2)}`).join("|");
    useEffect(() => {
        let stop = false;
        (async () => {
            for (const p of spots) {
                if (stop) return;
                if (cachedPlace(p) !== undefined) continue;
                await findPlace(p);
                if (!stop) bump((n) => n + 1);
            }
        })();
        return () => { stop = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [spotKey]);

    const markers: MapMarker[] = [];
    const lines: MapLine[] = [];
    const near = new Set<string>();
    for (const r of located) {
        const here: Pt = { lat: r.lat as number, lng: r.lng as number };
        markers.push({ id: `r-${r.id}`, lat: here.lat, lng: here.lng, label: r.name.split(" ")[0], sub: r.online ? "online" : `last seen ${ago(r.seconds_ago)}`, kind: r.online ? "rider" : "rider-off" });
        for (const d of (r.deliveries ?? [])) {
            const pinned = typeof d.dest_lat === "number" && typeof d.dest_lng === "number";
            if (d.step === "done" || (!d.address && !pinned)) continue;
            const pt = pinned ? { lat: d.dest_lat as number, lng: d.dest_lng as number } : cachedPoint((d.address as string).trim());
            if (!pt) continue;
            const close = r.online && metres(here, pt) <= NEAR_METRES;
            if (close) near.add(d.id);
            markers.push({ id: `d-${d.id}`, lat: pt.lat, lng: pt.lng, label: d.reference, sub: d.customer_name, kind: close || d.step === "arrived" ? "dest-near" : "dest" });
            lines.push({ id: `l-${d.id}`, from: here, to: pt });
        }
    }

    const missing = all.length - located.length;
    const online = all.filter((r) => r.online).length;

    const locate = (r: RiderStatus) => {
        setSelected(`r-${r.id}`);
        setFocus({ lat: r.lat as number, lng: r.lng as number, nonce: Date.now() });
    };

    if (isLoading) return <div className="flex items-center gap-2 rounded-3xl bg-white p-6 text-sm text-gray-500 shadow-sm"><Loader2 className="animate-spin" size={16} aria-hidden /> Loading the map…</div>;
    if (isError) {
        return (
            <div className="rounded-3xl bg-white p-6 shadow-sm">
                <p className="font-semibold text-gray-800">The riders could not be loaded.</p>
                <p className="mt-1 text-sm text-gray-500">The server may be waking up. Wait a few seconds, then try again.</p>
                <button onClick={() => refetch()} className="glass-btn mt-3 text-sm">Try again</button>
            </div>
        );
    }

    return (
        <div className="space-y-3" data-testid="rider-map">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-gray-600">
                    <b className="text-gray-900">{online}</b> {online === 1 ? "rider" : "riders"} online · <b className="text-gray-900">{located.length}</b> on the map
                    {missing > 0 ? ` · ${missing} not shared a location yet` : ""}
                </p>
                <button onClick={() => refetch()} disabled={isFetching} className="glass-btn text-sm"><RefreshCw size={14} className={isFetching ? "animate-spin" : ""} aria-hidden /> Refresh</button>
            </div>

            <div className="grid items-start gap-3 lg:grid-cols-[1fr_22rem]">
                <LiveMap markers={markers} lines={lines} selectedId={selected} onSelect={setSelected} focus={focus} className="h-[26rem] lg:h-[36rem]" />

                <div className="space-y-2 lg:max-h-[36rem] lg:overflow-y-auto">
                    {located.length === 0 ? (
                        <div className="rounded-2xl bg-white p-5 text-sm shadow-sm">
                            <p className="font-bold text-gray-900">No rider is on the map yet.</p>
                            <p className="mt-1 text-gray-600">A rider appears here once they scan the riders QR code, sign in on their phone, and allow their location.</p>
                        </div>
                    ) : located.map((r) => {
                        const here: Pt = { lat: r.lat as number, lng: r.lng as number };
                        const place = cachedPlace(here);
                        return (
                            <article key={r.id} className={`rounded-2xl border bg-white p-3 text-sm shadow-sm ${selected === `r-${r.id}` ? "border-[#ff3d00]" : "border-gray-200"}`}>
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <p className="flex items-center gap-1.5 font-bold text-gray-900">
                                            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${r.online ? "animate-pulse bg-green-500" : "bg-gray-400"}`} aria-hidden />
                                            <span className="truncate">{r.name}</span>
                                        </p>
                                        <p className="text-xs text-gray-500">{r.online ? "Online now" : `Offline · last seen ${ago(r.seconds_ago)}`}{r.device ? ` · ${deviceLabel(r.device)}${r.platform ? `, ${r.platform}` : ""}` : ""}</p>
                                    </div>
                                    <button onClick={() => locate(r)} className="glass-btn shrink-0 text-xs"><MapPin size={12} aria-hidden /> Show</button>
                                </div>
                                <p className="mt-1.5 text-gray-700"><span className="text-gray-500">Now near:</span> <b>{place ?? `${here.lat.toFixed(4)}, ${here.lng.toFixed(4)}`}</b></p>

                                {(r.deliveries ?? []).filter((d) => d.step !== "done").length === 0 ? (
                                    <p className="mt-1 text-xs text-gray-500">No delivery at the moment.</p>
                                ) : (r.deliveries ?? []).filter((d) => d.step !== "done").map((d) => {
                                    const to = d.address?.trim() ? cachedPoint(d.address.trim()) : undefined;
                                    const left = to ? metres(here, to) : null;
                                    const arrived = d.step === "arrived" || near.has(d.id);
                                    return (
                                        <div key={d.id} className="mt-2 rounded-xl bg-gray-50 p-2.5">
                                            <p className="font-semibold text-gray-900">Going to: {d.address?.trim() || "No address given"}</p>
                                            <p className="text-xs text-gray-600">{d.reference} · {d.customer_name} · {STEP_TEXT[d.step]}</p>
                                            {arrived ? (
                                                <p className="mt-1 flex items-center gap-1 text-xs font-bold text-green-700"><CheckCircle2 size={13} aria-hidden /> {d.step === "arrived" ? "Arrived at the customer" : "Very close to the customer"}</p>
                                            ) : left !== null ? (
                                                <p className="mt-1 text-xs font-semibold text-blue-700">About {km(left)} to go (straight line)</p>
                                            ) : d.address ? (
                                                <p className="mt-1 text-xs text-gray-500">Finding this address on the map…</p>
                                            ) : null}
                                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                                                {d.address && (
                                                    <a href={`https://www.google.com/maps/dir/?api=1&origin=${here.lat},${here.lng}&destination=${encodeURIComponent(d.address.trim())}`} target="_blank" rel="noopener noreferrer" className="glass-btn text-xs"><Navigation size={12} aria-hidden /> Google Maps</a>
                                                )}
                                                {d.address && (
                                                    <a href={to ? `https://waze.com/ul?ll=${to.lat},${to.lng}&navigate=yes` : `https://waze.com/ul?q=${encodeURIComponent(d.address.trim())}&navigate=yes`} target="_blank" rel="noopener noreferrer" className="glass-btn text-xs"><Navigation size={12} aria-hidden /> Waze</a>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}

                                <div className="mt-2 flex flex-wrap gap-1.5">
                                    <a href={tel(r.phone)} className="glass-btn text-xs"><Phone size={12} aria-hidden /> Call</a>
                                    <a href={`https://www.google.com/maps?q=${here.lat},${here.lng}`} target="_blank" rel="noopener noreferrer" className="glass-btn text-xs"><Smartphone size={12} aria-hidden /> Rider in Google Maps</a>
                                    <a href={`https://waze.com/ul?ll=${here.lat},${here.lng}`} target="_blank" rel="noopener noreferrer" className="glass-btn text-xs">Rider in Waze</a>
                                </div>
                            </article>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
