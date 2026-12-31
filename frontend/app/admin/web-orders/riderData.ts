"use client";
/**
 * Shared bits for the riders screens: the rider list with their latest position (refreshed every 10 seconds),
 * and free place look-ups from OpenStreetMap (no account, no key, no cost). The look-ups turn a customer's
 * address into a point on the map, and a rider's position into a place name such as "Westlands, Nairobi".
 * Answers are remembered on this computer, and requests are spaced one per second as OpenStreetMap asks.
 */
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export type RiderDelivery = { id: string; reference: string; step: "waiting" | "collect" | "on_the_way" | "arrived" | "done"; customer_name: string; address: string | null; dest_lat?: number | null; dest_lng?: number | null };
export type RiderStatus = {
    id: string; name: string; phone: string; registered: boolean; registered_at: string | null;
    seen_at: string | null; seconds_ago: number | null; online: boolean; lat: number | null; lng: number | null; accuracy: number | null;
    jobs: number; deliveries: RiderDelivery[];
    device: string | null; platform: string | null; browser: string | null; last_signin_at: string | null;
};
export type AccessLine = {
    id: number; rider_id: string | null; name: string | null; phone: string | null; event: "registered" | "signed_in" | "opened" | "bad_pin" | string;
    device: string | null; platform: string | null; browser: string | null; in_app: boolean; at: string;
};

export function useRiderStatus() {
    return useQuery<RiderStatus[]>({
        queryKey: ["rider-status"], refetchInterval: 10_000, refetchOnWindowFocus: true,
        queryFn: () => api.get("/web-orders/riders/status").then((r) => r.data),
    });
}

export function useRiderActivity(limit = 80) {
    return useQuery<AccessLine[]>({
        queryKey: ["rider-activity", limit], refetchInterval: 15_000, refetchOnWindowFocus: true,
        queryFn: () => api.get("/web-orders/riders/activity", { params: { limit } }).then((r) => r.data),
    });
}

export const ago = (s: number | null) => (s === null ? "never" : s < 5 ? "just now" : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`);

export const deviceLabel = (d: string | null) => (d === "phone" ? "Phone" : d === "tablet" ? "Tablet" : d === "computer" ? "Laptop / computer" : "Unknown device");

/** Straight-line distance in metres. */
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export const km = (m: number) => (m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`);

// ── Free place look-ups (OpenStreetMap Nominatim) ───────────────────────────
export type Pt = { lat: number; lng: number };
const STORE = "printex-places-v1";
const cache: Record<string, Pt | string | null> = {};
let loaded = false;
const failedAt: Record<string, number> = {};

function readStore() {
    if (loaded || typeof window === "undefined") return;
    loaded = true;
    try { Object.assign(cache, JSON.parse(localStorage.getItem(STORE) || "{}")); } catch { /* nothing saved yet */ }
}
function writeStore() {
    try {
        const keys = Object.keys(cache);
        if (keys.length > 500) keys.slice(0, keys.length - 400).forEach((k) => delete cache[k]);
        localStorage.setItem(STORE, JSON.stringify(cache));
    } catch { /* storage full or private mode: the look-ups simply are not remembered */ }
}

let chain: Promise<unknown> = Promise.resolve();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** One request at a time, a little over a second apart. */
function spaced<T>(job: () => Promise<T>): Promise<T> {
    const run = chain.then(job, job);
    chain = run.then(() => wait(1100), () => wait(1100));
    return run;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** Where is this address? Looks in Kenya first, then anywhere in Africa and beyond. Null = not found; undefined = could not ask just now. */
export function cachedPoint(address: string): Pt | null | undefined {
    readStore();
    const hit = cache["g:" + norm(address)];
    return hit === undefined ? undefined : (hit as Pt | null);
}
export async function findAddress(address: string): Promise<Pt | null | undefined> {
    readStore();
    const key = "g:" + norm(address);
    if (key in cache) return cache[key] as Pt | null;
    if (Date.now() - (failedAt[key] ?? 0) < 60_000) return undefined;
    const ask = async (extra: string) => {
        const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=en${extra}&q=${encodeURIComponent(address.trim().slice(0, 200))}`, { headers: { Accept: "application/json" } });
        if (!res.ok) throw new Error(String(res.status));
        const rows = (await res.json()) as { lat: string; lon: string }[];
        return rows.length ? { lat: Number(rows[0].lat), lng: Number(rows[0].lon) } : null;
    };
    try {
        let pt = await spaced(() => ask("&countrycodes=ke"));
        if (!pt) pt = await spaced(() => ask(""));
        cache[key] = pt && Number.isFinite(pt.lat) && Number.isFinite(pt.lng) ? pt : null;
        writeStore();
        return cache[key] as Pt | null;
    } catch {
        failedAt[key] = Date.now();
        return undefined;
    }
}

/** A place name for a position, such as "Westlands, Nairobi". Rounded to about a kilometre so it is asked rarely. */
export function cachedPlace(p: Pt): string | undefined {
    readStore();
    const v = cache[`p:${p.lat.toFixed(2)},${p.lng.toFixed(2)}`];
    return typeof v === "string" ? v : undefined;
}
export async function findPlace(p: Pt): Promise<string | undefined> {
    readStore();
    const key = `p:${p.lat.toFixed(2)},${p.lng.toFixed(2)}`;
    const hit = cache[key];
    if (typeof hit === "string") return hit;
    if (Date.now() - (failedAt[key] ?? 0) < 60_000) return undefined;
    try {
        const name = await spaced(async () => {
            const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&accept-language=en&lat=${p.lat}&lon=${p.lng}`, { headers: { Accept: "application/json" } });
            if (!res.ok) throw new Error(String(res.status));
            const a = ((await res.json()) as { address?: Record<string, string> }).address ?? {};
            const small = a.suburb || a.neighbourhood || a.quarter || a.village || a.hamlet || a.city_district || a.town || "";
            const big = a.city || a.town || a.county || a.state_district || a.state || a.country || "";
            return [small, big && big !== small ? big : ""].filter(Boolean).join(", ");
        });
        if (!name) { failedAt[key] = Date.now(); return undefined; }
        cache[key] = name;
        writeStore();
        return name;
    } catch {
        failedAt[key] = Date.now();
        return undefined;
    }
}
