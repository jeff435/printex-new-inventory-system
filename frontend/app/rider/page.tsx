"use client";
/**
 * The riders' page. Every rider scans the same QR code (or opens the same link), creates an account once
 * (name, phone number and a 4-digit PIN) and allows their location. From then on the page lists the
 * deliveries the office has assigned to their phone number; no order is needed to sign up. Tapping a
 * delivery shows who to call, where to go, what is in the parcel and three big buttons: collected,
 * arrived, delivered.
 *
 * Location: a web page can never switch a phone's location on by itself; the browser always asks the
 * rider first. So nothing is shown past sign-in until they have allowed it and the first position is
 * in, and the page explains how to turn it on if they said no. While the page is open it keeps the
 * screen awake and sends the position every few seconds. Phones pause web pages that are not on
 * screen, so the page tells the rider to keep it open, and the office sees "last seen" if it stops.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Bike, CheckCircle2, ChevronRight, Copy, Loader2, LocateFixed, LogOut, MapPin, Navigation, Package, Phone, WifiOff } from "lucide-react";
import { API_BASE_URL } from "@/lib/api";
import LiveMap, { type MapLine, type MapMarker } from "../admin/web-orders/LiveMap";
import { cachedPoint, findAddress, type Pt } from "../admin/web-orders/riderData";

type Step = "waiting" | "collect" | "on_the_way" | "arrived" | "done";
type Job = {
    id: string; reference: string; step: Step; status: string;
    customer_name: string; company: string | null; phone: string; address: string | null;
    county?: string | null; city?: string | null; area?: string | null; landmark?: string | null; dest_lat?: number | null; dest_lng?: number | null; paid_amount?: number | null; paid_method?: string | null;
    notes: string | null; rider_note: string | null;
    items: { name: string; part_number: string | null; quantity: number }[];
};
type Me = { rider: { name: string; phone: string }; jobs: Job[] };
type Perm = "unknown" | "prompt" | "granted" | "denied" | "unsupported";
type Reply = { status: number; data: any };

const STEPS: { id: Step; label: string }[] = [
    { id: "waiting", label: "Packing" }, { id: "collect", label: "Collect" }, { id: "on_the_way", label: "On the way" },
    { id: "arrived", label: "Arrived" }, { id: "done", label: "Delivered" },
];
const STEP_TEXT: Record<Step, string> = {
    waiting: "The office is packing it", collect: "Ready to collect", on_the_way: "On the way", arrived: "Arrived", done: "Delivered",
};
const SEND_EVERY = 4000;      // how often a new position goes to the office
const HEARTBEAT = 15000;      // even when standing still, say "still here" this often
const POLL_EVERY = 12000;     // how often the list is checked for deliveries the office has assigned
const KEY_NAME = "printex-rider-key";
const ME_NAME = "printex-rider-me";
const tel = (p: string) => `tel:${p.replace(/[^\d+]/g, "")}`;
const detail = (r: Reply, fallback: string) => (typeof r.data?.detail === "string" ? r.data.detail : fallback);

/** The map on the rider's home screen: where the rider is, and every delivery given to them. Tap a pin to open it. */
function DeliveriesMap({ jobs, here, onOpen }: {
    jobs: { id: string; reference: string; customer_name: string; address: string | null; dest_lat?: number | null; dest_lng?: number | null }[];
    here: { lat: number; lng: number } | null;
    onOpen: (id: string) => void;
}) {
    const [found, setFound] = useState<Record<string, Pt>>({});
    const need = jobs.filter((j) => !(typeof j.dest_lat === "number" && typeof j.dest_lng === "number") && j.address && j.address.trim());
    const needKey = need.map((j) => `${j.id}:${j.address}`).join("|");

    // Customers who did not share a map point: find their address on the map, one at a time (free).
    useEffect(() => {
        let stop = false;
        (async () => {
            for (const j of need) {
                const addr = (j.address as string).trim();
                const hit = cachedPoint(addr) ?? (await findAddress(addr));
                if (stop) return;
                if (hit) setFound((prev) => (prev[j.id] ? prev : { ...prev, [j.id]: hit }));
            }
        })();
        return () => { stop = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [needKey]);

    const markers: MapMarker[] = [];
    const lines: MapLine[] = [];
    if (here) markers.push({ id: "me", lat: here.lat, lng: here.lng, label: "You", kind: "rider" });
    let placed = 0;
    for (const j of jobs) {
        const pt: Pt | undefined = typeof j.dest_lat === "number" && typeof j.dest_lng === "number"
            ? { lat: j.dest_lat, lng: j.dest_lng } : found[j.id] ?? undefined;
        if (!pt) continue;
        placed++;
        markers.push({ id: `d-${j.id}`, lat: pt.lat, lng: pt.lng, label: j.reference, sub: j.customer_name, kind: "dest" });
        if (here) lines.push({ id: `l-${j.id}`, from: here, to: pt });
    }
    if (markers.length === 0) return null;
    return (
        <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm" aria-label="Map of my deliveries">
            <LiveMap markers={markers} lines={lines} className="h-64" onSelect={(id) => { if (id.startsWith("d-")) onOpen(id.slice(2)); }} />
            <p className="px-3 py-2 text-xs text-gray-500">
                {placed === 0 ? "Finding your deliveries on the map…" : placed < jobs.length ? `${placed} of ${jobs.length} deliveries on the map. The rest have no place we can find. Open them to see the address.` : "Orange pins are where you are taking each delivery. Tap a pin to open it."}
            </p>
        </section>
    );
}
export default function RidersPage() {
    const [ready, setReady] = useState(false);
    const [key, setKey] = useState<string | null>(null);
    const [me, setMe] = useState<Me | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    const [offline, setOffline] = useState(false);
    const [note, setNote] = useState("");                  // a message shown above the form or the list
    const [fresh, setFresh] = useState("");                // "New delivery: WEB-…"

    const [mode, setMode] = useState<"register" | "signin">("register");
    const [name, setName] = useState("");
    const [phone, setPhone] = useState("");
    const [pin, setPin] = useState("");
    const [joining, setJoining] = useState(false);

    const [perm, setPerm] = useState<Perm>("unknown");
    const [fix, setFix] = useState<{ lat: number; lng: number; accuracy: number | null } | null>(null);
    const [gpsWait, setGpsWait] = useState(false);
    const [sentAt, setSentAt] = useState<number | null>(null);
    const [sendFailed, setSendFailed] = useState(false);
    const [awake, setAwake] = useState(false);
    const [mapPos, setMapPos] = useState<{ lat: number; lng: number } | null>(null);
    const [, setTick] = useState(0);
    const [device, setDevice] = useState<"phone" | "computer" | null>(null);
    const [inApp, setInApp] = useState(false);              // opened inside a chat or scanner app, which often blocks location
    const [siteBlocked, setSiteBlocked] = useState(false);  // the browser says this website is blocked from using location
    const [geoMsg, setGeoMsg] = useState("");               // what the phone said, shown small for the office to read out
    const highAcc = useRef(true);
    const [attempts, setAttempts] = useState(0);              // how many times the page has asked for the location

    const [busy, setBusy] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [payMethod, setPayMethod] = useState<"" | "cash" | "mpesa" | "not_paid">("");
    const [payAmount, setPayAmount] = useState("");
    const [payNote, setPayNote] = useState("");
    const [copied, setCopied] = useState(false);

    // Values the timers read, so they never act on stale state.
    const keyRef = useRef<string | null>(null);
    const watchId = useRef<number | null>(null);
    const retry = useRef<number | null>(null);
    const lastPos = useRef<{ lat: number; lng: number; accuracy: number | null } | null>(null);
    const fixAt = useRef(0);
    const sentFixAt = useRef(0);
    const lastSent = useRef(0);
    const sending = useRef(false);
    const wake = useRef<{ release: () => Promise<void>; addEventListener: (t: string, f: () => void) => void } | null>(null);
    const mapAt = useRef(0);
    const known = useRef<Set<string> | null>(null);       // the deliveries already seen, to spot a new one

    const call = useCallback(async (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> => {
        const headers: Record<string, string> = { "Content-Type": "application/json", ...(init.headers ?? {}) };
        if (keyRef.current) headers["X-Rider-Key"] = keyRef.current;
        const res = await fetch(`${API_BASE_URL}/public/riders${path}`, {
            method: init.method ?? "GET", headers, cache: "no-store",
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
        });
        let data: any = null;
        try { data = await res.json(); } catch { /* an empty answer */ }
        return { status: res.status, data };
    }, []);

    const signOut = useCallback((message = "") => {
        try { localStorage.removeItem(KEY_NAME); } catch { /* private mode */ }
        keyRef.current = null; known.current = null;
        setKey(null); setMe(null); setOpenId(null); setConfirming(false); setPin(""); setNote(message); setMode("signin");
    }, []);

    // ── Keeping the screen awake ───────────────────────────────────────────
    const holdScreen = useCallback(async () => {
        try {
            const api = (navigator as unknown as { wakeLock?: { request: (t: "screen") => Promise<NonNullable<typeof wake.current>> } }).wakeLock;
            if (!api || wake.current || document.visibilityState !== "visible") return;
            const lock = await api.request("screen");
            wake.current = lock;
            setAwake(true);
            lock.addEventListener("release", () => { wake.current = null; setAwake(false); });
        } catch { setAwake(false); }
    }, []);
    const releaseScreen = useCallback(() => { wake.current?.release().catch(() => {}); wake.current = null; setAwake(false); }, []);

    // ── Location ───────────────────────────────────────────────────────────
    const stopWatch = useCallback(() => {
        if (watchId.current !== null) { navigator.geolocation.clearWatch(watchId.current); watchId.current = null; }
        if (retry.current !== null) { window.clearTimeout(retry.current); retry.current = null; }
    }, []);

    const send = useCallback(async (force = false) => {
        const pos = lastPos.current;
        if (!pos || !keyRef.current || sending.current) return;
        const now = Date.now();
        const freshFix = fixAt.current !== sentFixAt.current;
        if (!force && !(freshFix && now - lastSent.current >= SEND_EVERY - 500) && now - lastSent.current < HEARTBEAT) return;
        sending.current = true;
        const sentFor = fixAt.current;
        try {
            const r = await call("/location", { method: "POST", body: { lat: pos.lat, lng: pos.lng, accuracy: pos.accuracy } });
            if (r.status === 200) { sentFixAt.current = sentFor; lastSent.current = Date.now(); setSentAt(Date.now()); setSendFailed(false); setOffline(false); }
            else if (r.status === 401) signOut("You were signed out. Please sign in again.");
            else setSendFailed(true);
        } catch { setSendFailed(true); setOffline(true); }
        finally { sending.current = false; }
    }, [call, signOut]);

    // A position has come in (from the continuous watch, or from one of the repeated asks below).
    const acceptFix = useCallback((p: GeolocationPosition) => {
        setPerm("granted"); setGpsWait(false); setGeoMsg("");
        lastPos.current = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : null };
        fixAt.current = Date.now();
        setFix(lastPos.current);
        // The little map reloads when it changes, so move it at most every 20 seconds.
        if (Date.now() - mapAt.current > 20000) { mapAt.current = Date.now(); setMapPos({ lat: p.coords.latitude, lng: p.coords.longitude }); }
        void send();
    }, [send]);

    const startWatch: () => void = useCallback(() => {
        if (!("geolocation" in navigator)) { setPerm("unsupported"); return; }
        if (watchId.current !== null) return;
        watchId.current = navigator.geolocation.watchPosition(
            acceptFix,
            (err) => {
                stopWatch();
                setGeoMsg(`${err.code === err.PERMISSION_DENIED ? "denied" : err.code === err.POSITION_UNAVAILABLE ? "no position" : "timed out"}${err.message ? `: ${err.message}` : ""}`.slice(0, 140));
                if (err.code === err.PERMISSION_DENIED) { setPerm("denied"); return; }
                // No signal for a moment (or a timeout). Some phones do not retry by themselves, so start again shortly.
                // After a failure, accept a rougher position (mobile network / wifi) rather than waiting for GPS only.
                highAcc.current = false;
                setGpsWait(true);
                retry.current = window.setTimeout(() => { retry.current = null; startWatch(); }, 4000);
            },
            { enableHighAccuracy: highAcc.current, maximumAge: 5000, timeout: 20000 },
        );
    }, [acceptFix, stopWatch]);

    // Ask for the location again, as often as it takes. A browser that was told "not now" asks the person again
    // each time this runs; one that is already allowed answers straight away. Only one question is open at a time.
    const asking = useRef(false);
    const askAgain = useCallback(() => {
        if (!("geolocation" in navigator) || asking.current) return;
        asking.current = true;
        setAttempts((n) => n + 1);
        navigator.geolocation.getCurrentPosition(
            (p) => { asking.current = false; acceptFix(p); startWatch(); void holdScreen(); },
            (err) => {
                asking.current = false;
                setGeoMsg(`${err.code === err.PERMISSION_DENIED ? "denied" : err.code === err.POSITION_UNAVAILABLE ? "no position" : "timed out"}${err.message ? `: ${err.message}` : ""}`.slice(0, 140));
                if (err.code === err.PERMISSION_DENIED) setPerm("denied");
                else { highAcc.current = false; setGpsWait(true); setPerm((p) => (p === "denied" || p === "unknown" ? "prompt" : p)); }
            },
            { enableHighAccuracy: false, maximumAge: 0, timeout: 10000 },
        );
    }, [acceptFix, startWatch, holdScreen]);

    // ── Loading the deliveries ─────────────────────────────────────────────
    const load = useCallback(async (opened = false) => {
        if (!keyRef.current) return;
        try {
            // "opened" tells the office this rider has come back to the page with the phone still signed in.
            const r = await call("/me", opened ? { headers: { "X-Rider-Open": "1" } } : {});
            setOffline(false);
            if (r.status === 401) { signOut("You were signed out. Please sign in again."); return; }
            if (r.status !== 200) return;
            const next = r.data as Me;
            setMe(next);
            // A delivery the office has just assigned: buzz the phone and say so.
            const live = next.jobs.filter((j) => j.step !== "done").map((j) => j.id);
            if (known.current) {
                const added = next.jobs.find((j) => j.step !== "done" && !known.current!.has(j.id));
                if (added) {
                    setFresh(`New delivery assigned: ${added.reference}`);
                    try { navigator.vibrate?.([300, 150, 300]); } catch { /* not supported */ }
                }
            }
            known.current = new Set(live.concat(known.current ? Array.from(known.current) : []));
        } catch { setOffline(true); }
    }, [call, signOut]);

    // First load: read the saved key and the rider's name and phone from this phone.
    useEffect(() => {
        // Is this a phone? A phone shares an accurate GPS position; a computer can only guess from its network.
        try {
            const touch = navigator.maxTouchPoints > 0 && window.matchMedia("(pointer: coarse)").matches;
            setDevice(/Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(navigator.userAgent) || touch ? "phone" : "computer");
            setInApp(/FBAN|FBAV|Instagram|MicroMessenger|Snapchat|TikTok|GSA\/|; wv\)|Line\//i.test(navigator.userAgent));
        } catch { setDevice("phone"); }
        let saved: string | null = null;
        try {
            saved = localStorage.getItem(KEY_NAME);
            const mine = JSON.parse(localStorage.getItem(ME_NAME) || "null");
            if (mine?.name) setName(String(mine.name));
            if (mine?.phone) { setPhone(String(mine.phone)); setMode("signin"); }
        } catch { /* private mode */ }
        keyRef.current = saved; setKey(saved); setReady(true);
        if (saved) void load(true);
    }, [load]);

    const signedIn = Boolean(key && me);

    // A saved key but the list has not come yet (no signal, or the server is waking up): keep trying.
    useEffect(() => {
        if (!key || me) return;
        const id = window.setInterval(() => { void load(); }, 4000);
        return () => window.clearInterval(id);
    }, [key, me, load]);

    // Once signed in: look up the location permission and, if already allowed, start straight away.
    useEffect(() => {
        if (!signedIn) return;
        if (!("geolocation" in navigator)) { setPerm("unsupported"); return; }
        const watcher: { s: PermissionStatus | null } = { s: null };
        const apply = () => {
            const status = watcher.s;
            if (!status) return;
            setSiteBlocked(status.state === "denied");
            if (status.state === "granted") { setPerm("granted"); startWatch(); void holdScreen(); }
            else if (status.state === "denied") { setPerm("denied"); stopWatch(); }
            else setPerm("prompt");
        };
        navigator.permissions?.query({ name: "geolocation" as PermissionName }).then((s) => { watcher.s = s; s.onchange = apply; apply(); }).catch(() => setPerm((p) => (p === "unknown" ? "prompt" : p)));
        if (!navigator.permissions) setPerm((p) => (p === "unknown" ? "prompt" : p));
        return () => { if (watcher.s) watcher.s.onchange = null; };
    }, [signedIn, startWatch, stopWatch, holdScreen]);

    // Until the location is on: ask again straight away, then every few seconds, and again the moment the rider
    // comes back to this page (for example after switching Location on in the phone settings).
    useEffect(() => {
        if (!signedIn || perm === "unsupported" || (perm === "granted" && fix)) return;
        askAgain();
        const id = window.setInterval(askAgain, 4000);
        const onBack = () => { if (document.visibilityState === "visible") askAgain(); };
        document.addEventListener("visibilitychange", onBack);
        window.addEventListener("focus", onBack);
        return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", onBack); window.removeEventListener("focus", onBack); };
    }, [signedIn, perm, fix, askAgain]);

    // While signed in: send positions, keep the clock for "sent 3 s ago", and look for new deliveries.
    useEffect(() => {
        if (!signedIn) return;
        const a = window.setInterval(() => { void send(); setTick((n) => n + 1); }, 1000);
        const b = window.setInterval(() => { void load(); }, POLL_EVERY);
        const onVisible = () => {
            if (document.visibilityState !== "visible") return;
            void load(); void holdScreen();
            if (perm === "granted" && watchId.current === null) startWatch();
            void send(true);
        };
        document.addEventListener("visibilitychange", onVisible);
        window.addEventListener("online", onVisible);
        return () => { window.clearInterval(a); window.clearInterval(b); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("online", onVisible); };
    }, [signedIn, perm, send, load, holdScreen, startWatch]);

    // Leaving the page: stop the GPS and let the screen sleep again.
    useEffect(() => () => { stopWatch(); releaseScreen(); }, [stopWatch, releaseScreen]);

    // ── Actions ────────────────────────────────────────────────────────────
    async function submit(e: React.FormEvent) {
        e.preventDefault();
        const n = name.replace(/\s+/g, " ").trim(), p = phone.trim();
        if (mode === "register" && n.length < 2) { setNote("Type your name."); return; }
        if (!/^[0-9+\-()\s]{7,30}$/.test(p) || p.replace(/\D/g, "").length < 7) { setNote("Type a phone number we can call, for example 0712 345 678."); return; }
        if (!/^\d{4}$/.test(pin)) { setNote("The PIN is 4 digits, for example 4821."); return; }
        setNote(""); setJoining(true);
        // Ask for the location right now, while the rider has just tapped: the phone shows its own question.
        startWatch(); void holdScreen();
        try {
            const r = mode === "register" ? await call("/register", { method: "POST", body: { name: n, phone: p, pin } })
                : await call("/signin", { method: "POST", body: { phone: p, pin } });
            if (r.status === 200 && r.data?.key) {
                try { localStorage.setItem(KEY_NAME, r.data.key); localStorage.setItem(ME_NAME, JSON.stringify({ name: n, phone: p })); } catch { /* private mode */ }
                keyRef.current = r.data.key; setKey(r.data.key); setPin("");
                await load();
            } else {
                stopWatch();
                if (r.status === 409 && r.data?.code === "ALREADY_REGISTERED") setMode("signin");
                setNote(detail(r, "Could not sign you in. Try again."));
            }
        } catch { stopWatch(); setNote("No internet connection. Check your data and try again."); }
        finally { setJoining(false); }
    }

    async function act(job: Job, action: "picked_up" | "arrived" | "delivered") {
        setBusy(true); setNote("");
        try {
            const pay = action === "delivered" && payMethod
                ? { method: payMethod, amount_kes: payMethod === "not_paid" ? undefined : Number(payAmount.replace(/,/g, "")), pay_note: payNote.trim() || undefined }
                : {};
            const r = await call(`/jobs/${job.id}/action`, { method: "POST", body: { action, ...pay } });
            if (r.status === 401) signOut("You were signed out. Please sign in again.");
            else if (r.status !== 200) setNote(detail(r, "Could not save that. Try again."));
            else if (action === "delivered") { setPayMethod(""); setPayAmount(""); setPayNote(""); }
            await load();
        } catch { setNote("No internet connection. Try again when you have signal."); }
        finally { setBusy(false); setConfirming(false); }
    }

    // ── What is on screen ──────────────────────────────────────────────────
    const shell = (body: React.ReactNode, bar?: React.ReactNode) => (
        <div className="min-h-[100dvh] bg-[#f4f5f9] text-[#14151a]" data-testid="rider-page">
            <header className="sticky top-0 z-10 bg-[#14151a] px-4 py-3 text-white">
                <div className="mx-auto flex max-w-md items-center justify-between gap-3">
                    <span className="flex items-center gap-2 text-base font-extrabold"><Bike size={20} className="text-[#ff3d00]" aria-hidden /> Printex Riders</span>
                    {signedIn && me && <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold tracking-wide">{me.rider.name}</span>}
                </div>
            </header>
            {offline && (
                <p className="bg-amber-100 px-4 py-2 text-center text-sm font-semibold text-amber-900" role="status"><WifiOff size={14} className="mr-1 inline" aria-hidden /> No internet. Still trying…</p>
            )}
            <main className={`mx-auto max-w-md space-y-3 px-4 pt-4 ${bar ? "pb-32" : "pb-10"}`}>{body}</main>
            {bar && <div className="fixed inset-x-0 bottom-0 z-10 border-t border-gray-200 bg-white px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-8px_24px_rgba(0,0,0,.08)]"><div className="mx-auto max-w-md">{bar}</div></div>}
        </div>
    );
    const card = "rounded-2xl border border-gray-200 bg-white p-4 shadow-sm";
    const big = "flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-base font-extrabold disabled:opacity-60";
    const field = "mt-1 block min-h-[52px] w-full rounded-xl border-2 border-gray-300 px-3 text-lg font-normal focus:border-[#ff3d00] focus:outline-none";

    if (!ready || (key && !me && !note)) {
        return shell(<div className="flex flex-col items-center gap-2 py-20 text-gray-500"><Loader2 className="animate-spin" aria-label="Loading" /> <span>Opening your page… this can take a few seconds.</span></div>);
    }

    // 1. Create an account or sign in.
    if (!signedIn || !me) {
        const register = mode === "register";
        return shell(
            <>
                <section className={card}>
                    <h1 className="text-2xl font-extrabold">{register ? "Create your rider account" : "Sign in"}</h1>
                    <p className="mt-1 text-gray-600">
                        {register ? "Do this once. After that, the deliveries the office gives you appear here." : "Welcome back. Type your phone number and PIN."}
                    </p>
                    <form onSubmit={submit} className="mt-4 space-y-3" noValidate>
                        {register && (
                            <label className="block text-sm font-bold">Your name
                                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="name" placeholder="For example Tom" className={field} />
                            </label>
                        )}
                        <label className="block text-sm font-bold">Your phone number
                            <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} inputMode="tel" autoComplete="tel" placeholder="0712 345 678" className={field} />
                        </label>
                        <label className="block text-sm font-bold">{register ? "Choose a 4-digit PIN" : "Your 4-digit PIN"}
                            <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))} type="password" inputMode="numeric" maxLength={4}
                                autoComplete={register ? "new-password" : "current-password"} placeholder="••••" className={`${field} tracking-[0.5em]`} />
                            {register && <span className="mt-1 block text-xs font-normal text-gray-500">Pick 4 numbers you will remember. You need them to sign in on another phone.</span>}
                        </label>
                        {note && <p className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{note}</p>}
                        <button type="submit" disabled={joining} className={`${big} bg-[#ff3d00] text-white`}>
                            {joining ? <Loader2 className="animate-spin" size={20} aria-hidden /> : <LocateFixed size={20} aria-hidden />} {register ? "Create account" : "Sign in"}
                        </button>
                    </form>
                    <button type="button" onClick={() => { setMode(register ? "signin" : "register"); setNote(""); }} className="mt-4 w-full text-center text-sm font-bold text-[#ff3d00] underline">
                        {register ? "I already have an account" : "I am new here. Create an account"}
                    </button>
                </section>
                <section className={`${card} text-sm text-gray-600`}>
                    <p className="font-bold text-[#14151a]">What happens next</p>
                    <p className="mt-1">Your phone will ask to share your location. Choose <b>Allow</b> (and <b>Precise</b> if it asks). The office gives deliveries to riders by phone number, and they show up on this page. Forgot your PIN? Ask the office to reset it.</p>
                </section>
            </>,
        );
    }

    // 2. Location must be on before anything else is shown.
    if (perm !== "granted" || !fix) {
        const denied = perm === "denied", unsupported = perm === "unsupported";
        return shell(
            <section className={`${card} mt-4 text-center`} data-testid="location-gate">
                <LocateFixed className="mx-auto text-[#ff3d00]" size={40} aria-hidden />
                <h1 className="mt-2 text-2xl font-extrabold">{denied ? "Location is turned off" : unsupported ? "This phone cannot share location" : perm === "granted" ? "Finding your location…" : "Share your location"}</h1>
                {unsupported ? (
                    <p className="mt-2 text-gray-600">This browser cannot share a location. Open this link in Chrome (Android) or Safari (iPhone), or call the office.</p>
                ) : denied ? (
                    <div className="mt-2 space-y-2 text-left text-gray-700">
                        <p>You need to allow it so the office can follow your deliveries. Do these in order, then tap the orange button.</p>
                        {inApp && <p className="rounded-xl bg-amber-50 p-3 font-semibold text-amber-900">You opened this inside another app (a scanner, chat or social app). Those often block location. Tap the menu (⋮) and choose <b>Open in Chrome</b> (or Safari), then try again.</p>}
                        <p><b>1. Phone location:</b> swipe down from the top of the screen and switch <b>Location</b> on.</p>
                        <p><b>2. The browser app:</b> <b>Android:</b> Settings → Apps → Chrome → Permissions → Location → <b>Allow</b> (choose <b>Precise</b>). <b>iPhone:</b> Settings → Privacy &amp; Security → Location Services → Safari Websites → <b>While Using the App</b>.</p>
                        <p><b>3. This website:</b> {siteBlocked ? <>your browser has blocked it. </> : null}Tap the padlock next to the address → <b>Permissions</b> → <b>Location</b> → <b>Allow</b>. If it says <b>Reset permissions</b>, tap that.</p>
                        {geoMsg && <p className="text-xs text-gray-400">Your phone said: {geoMsg}</p>}
                    </div>
                ) : perm === "granted" ? (
                    <p className="mt-2 text-gray-600">{gpsWait ? "Waiting for a GPS signal. Step outside or near a window if you are indoors." : "This takes a few seconds."}</p>
                ) : (
                    <p className="mt-2 text-gray-600">Tap the button. Your phone will ask for permission: choose <b>Allow</b>. Your deliveries show right after.</p>
                )}
                {perm === "granted" && <Loader2 className="mx-auto mt-4 animate-spin text-gray-400" aria-hidden />}
                {!unsupported && perm !== "granted" && (
                    <div className="mt-4 space-y-2">
                        <button type="button" onClick={() => { highAcc.current = true; startWatch(); void holdScreen(); askAgain(); }} className={`${big} bg-[#ff3d00] text-white`}>
                            <LocateFixed size={20} aria-hidden /> {denied ? "I have allowed it, try again" : "Share my location"}
                        </button>
                        <p className="flex items-center justify-center gap-2 text-xs font-semibold text-gray-500" role="status"><Loader2 className="animate-spin" size={13} aria-hidden /> Asking again automatically every few seconds{attempts > 1 ? ` (tried ${attempts} times)` : ""}</p>
                        {denied && <button type="button" onClick={() => window.location.reload()} className={`${big} border-2 border-gray-300 text-[#14151a]`}>Reload the page</button>}
                    </div>
                )}
                <button type="button" onClick={() => { stopWatch(); signOut(); }} className="mt-4 text-sm font-semibold text-gray-500 underline">Not me</button>
            </section>,
        );
    }

    // Shared by the list and the delivery screens.
    const seconds = sentAt === null ? null : Math.max(0, Math.round((Date.now() - sentAt) / 1000));
    const live = !sendFailed && seconds !== null && seconds < 40;
    const statusPill = (
        <div className={`flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-bold ${sendFailed ? "bg-red-100 text-red-800" : live ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-900"}`} role="status" data-testid="live-status">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${sendFailed ? "bg-red-600" : live ? "animate-pulse bg-green-600" : "bg-amber-500"}`} aria-hidden />
            {sendFailed ? "Cannot reach the office. Trying again…" : live ? `Online · the office can see you · sent ${seconds} s ago` : "Getting your location to the office…"}
        </div>
    );
    const keepOpen = (
        <div className="space-y-1 px-1 text-xs text-gray-500">
            <p>{device === "phone" ? "Phone detected. " : ""}Keep this page open on your screen. {awake ? "Your screen will stay on." : "Do not lock your phone, or the office stops seeing you."}</p>
            {device === "computer" && <p className="rounded-lg bg-amber-50 p-2 font-semibold text-amber-900">You are on a computer, so your location can be rough. For accurate tracking, open this page on your phone.</p>}
        </div>
    );
    const signOutRow = (
        <div className="flex items-center justify-between px-1 text-xs text-gray-500">
            <span>Signed in as <b>{me.rider.name}</b></span>
            <button type="button" onClick={() => { if (window.confirm("Sign out on this phone? You will not get deliveries here until you sign in again.")) { stopWatch(); releaseScreen(); signOut(); } }} className="inline-flex items-center gap-1 font-semibold underline"><LogOut size={12} aria-hidden /> Sign out</button>
        </div>
    );

    const job = openId ? me.jobs.find((j) => j.id === openId) ?? null : null;
    const active = me.jobs.filter((j) => j.step !== "done");
    const finished = me.jobs.filter((j) => j.step === "done");

    // 3. My deliveries.
    if (!job) {
        return shell(
            <>
                {statusPill}
                {keepOpen}
                {fresh && (
                    <button type="button" onClick={() => setFresh("")} className="w-full rounded-2xl bg-[#ff3d00] px-4 py-3 text-left text-sm font-extrabold text-white shadow" role="alert">
                        {fresh} <span className="block text-xs font-semibold opacity-90">Tap to dismiss</span>
                    </button>
                )}
                {note && <p className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{note}</p>}

                <h1 className="px-1 pt-1 text-xl font-extrabold">My deliveries</h1>
                <DeliveriesMap jobs={active} here={fix} onOpen={(id) => { setOpenId(id); setFresh(""); setConfirming(false); setNote(""); }} />
                {active.length === 0 ? (
                    <section className={`${card} text-center`} data-testid="no-work">
                        <Package className="mx-auto text-gray-400" size={36} aria-hidden />
                        <h2 className="mt-2 text-lg font-extrabold">No deliveries yet</h2>
                        <p className="mt-1 text-gray-600">You are signed in and the office can see you. When a delivery is given to you, it appears here and your phone buzzes. Keep this page open.</p>
                    </section>
                ) : (
                    <ul className="space-y-2">
                        {active.map((j) => (
                            <li key={j.id}>
                                <button type="button" onClick={() => { setOpenId(j.id); setFresh(""); setConfirming(false); setNote(""); }} className={`${card} flex w-full items-center gap-3 text-left`}>
                                    <span className="min-w-0 flex-1">
                                        <span className="block text-xs font-bold tracking-wide text-gray-500">{j.reference}</span>
                                        <span className="block truncate text-lg font-extrabold">{j.customer_name}</span>
                                        <span className="block truncate text-sm text-gray-600">{j.address || "No address given"}</span>
                                        <span className={`mt-1 inline-block rounded-full px-2.5 py-1 text-xs font-bold ${j.step === "collect" ? "bg-orange-100 text-orange-800" : j.step === "waiting" ? "bg-gray-100 text-gray-700" : "bg-blue-100 text-blue-800"}`}>{STEP_TEXT[j.step]}</span>
                                    </span>
                                    <ChevronRight className="shrink-0 text-gray-400" aria-hidden />
                                </button>
                            </li>
                        ))}
                    </ul>
                )}

                {finished.length > 0 && (
                    <>
                        <h2 className="px-1 pt-2 text-sm font-extrabold uppercase tracking-wide text-gray-500">Delivered today</h2>
                        <ul className="space-y-2">
                            {finished.map((j) => (
                                <li key={j.id} className={`${card} flex items-center gap-3`}>
                                    <CheckCircle2 className="shrink-0 text-green-600" size={22} aria-hidden />
                                    <span className="min-w-0 flex-1"><span className="block truncate font-bold">{j.customer_name}</span><span className="block text-xs text-gray-500">{j.reference}</span></span>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
                {signOutRow}
            </>,
        );
    }

    // 4. One delivery.
    const step = job.step;
    const at = STEPS.findIndex((s) => s.id === step);
    const address = job.address?.trim() || "";
    const customer = [job.customer_name, job.company].filter(Boolean).join(" · ");
    const hasPin = typeof job.dest_lat === "number" && typeof job.dest_lng === "number";
    const dest = hasPin ? `${job.dest_lat},${job.dest_lng}` : address;   // the exact map point the customer shared beats a typed address
    const mapsLink = dest ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}&travelmode=driving` : "";
    const placeLine = [job.area, job.city, job.county].filter(Boolean).join(", ");
    const mp = mapPos ?? fix;
    // The route from where the rider is to the customer's address; just the rider's spot when there is no address.
    const mapSrc = dest
        ? `https://maps.google.com/maps?saddr=${mp.lat.toFixed(4)},${mp.lng.toFixed(4)}&daddr=${encodeURIComponent(dest)}&output=embed`
        : `https://maps.google.com/maps?q=${mp.lat.toFixed(5)},${mp.lng.toFixed(5)}&z=16&output=embed`;

    const action = step === "collect" ? { label: "I have collected the parcel", run: () => act(job, "picked_up") }
        : step === "on_the_way" ? { label: "I have arrived", run: () => act(job, "arrived") }
        : step === "arrived" ? { label: confirming ? "Tap again to confirm delivery" : "Parcel handed over", run: () => {
            const amount = Number(payAmount.replace(/,/g, ""));
            if (!payMethod) { setNote("First choose how the customer paid: Cash, M-Pesa, or Not paid."); return; }
            if (payMethod !== "not_paid" && !(amount > 0)) { setNote("Type the amount the customer paid, for example 1500."); return; }
            if (payMethod === "not_paid" && !payNote.trim()) { setNote("Write why it was not paid, for example the customer will pay tomorrow."); return; }
            setNote("");
            if (!confirming) { setConfirming(true); window.setTimeout(() => setConfirming(false), 6000); } else void act(job, "delivered"); } }
        : null;

    const bar = step === "done" ? undefined : action ? (
        <button type="button" disabled={busy} onClick={action.run} className={`${big} ${step === "arrived" ? (confirming ? "bg-green-700" : "bg-green-600") : "bg-[#ff3d00]"} text-white`}>
            {busy ? <Loader2 className="animate-spin" size={20} aria-hidden /> : <CheckCircle2 size={20} aria-hidden />} {action.label}
        </button>
    ) : (
        <button type="button" disabled className={`${big} bg-gray-200 text-gray-600`}>Waiting for the office to pack it</button>
    );

    return shell(
        <>
            <button type="button" onClick={() => { setOpenId(null); setConfirming(false); setNote(""); }} className="inline-flex min-h-[44px] items-center gap-1 text-sm font-extrabold text-[#14151a]"><ArrowLeft size={18} aria-hidden /> All deliveries</button>
            {statusPill}
            {step !== "done" && keepOpen}
            {note && <p className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{note}</p>}

            <ol className="flex items-start justify-between gap-1 px-1" aria-label="Delivery progress">
                {STEPS.map((s, i) => (
                    <li key={s.id} className="flex min-w-0 flex-1 flex-col items-center gap-1 text-center" aria-current={i === at ? "step" : undefined}>
                        <span className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-extrabold ${i < at || step === "done" ? "bg-green-600 text-white" : i === at ? "bg-[#ff3d00] text-white" : "bg-gray-200 text-gray-500"}`}>{i < at || step === "done" ? "✓" : i + 1}</span>
                        <span className={`text-[11px] leading-tight ${i === at ? "font-extrabold" : "text-gray-500"}`}>{s.label}</span>
                    </li>
                ))}
            </ol>

            {step === "done" ? (
                <section className={`${card} text-center`}>
                    <CheckCircle2 className="mx-auto text-green-600" size={44} aria-hidden />
                    <h1 className="mt-2 text-2xl font-extrabold">Delivered. Thank you, {me.rider.name}!</h1>
                    {typeof job.paid_amount === "number" && <p className="mt-1 font-bold">Payment recorded: KES {(job.paid_amount / 100).toLocaleString("en-KE")} ({job.paid_method === "mpesa" ? "M-Pesa" : "cash"})</p>}
                    <p className="mt-1 text-gray-600">{job.reference} is done. Go back to see your other deliveries.</p>
                </section>
            ) : (
                <>
                    <section className={card}>
                        <p className="text-xs font-bold uppercase tracking-wide text-gray-500">Deliver to · {job.reference}</p>
                        <h1 className="text-xl font-extrabold">{customer || "Customer"}</h1>
                        {job.phone && (
                            <a href={tel(job.phone)} className={`${big} mt-3 bg-[#14151a] text-white`}><Phone size={20} aria-hidden /> Call {job.phone}</a>
                        )}
                        <div className="mt-3 flex items-start gap-2 text-base">
                            <MapPin className="mt-0.5 shrink-0 text-[#ff3d00]" size={18} aria-hidden />
                            <div className="min-w-0 flex-1 break-words">
                                <p className="font-semibold">{address || "No address given. Call the customer."}</p>
                                {placeLine && placeLine !== address && <p className="text-sm text-gray-600">{placeLine}</p>}
                                {job.landmark && <p className="text-sm text-gray-600">Near: {job.landmark}</p>}
                                {hasPin && <p className="text-xs font-semibold text-green-700">The customer shared the exact spot on the map.</p>}
                            </div>
                        </div>
                        {dest && (
                            <div className="mt-3 grid grid-cols-2 gap-2">
                                <a href={mapsLink} target="_blank" rel="noopener noreferrer" className={`${big} min-h-[48px] bg-[#ff3d00] text-sm text-white`}><Navigation size={18} aria-hidden /> Navigate</a>
                                <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(address); setCopied(true); window.setTimeout(() => setCopied(false), 2000); } catch { /* not allowed */ } }}
                                    className={`${big} min-h-[48px] border-2 border-gray-300 text-sm`}><Copy size={16} aria-hidden /> {copied ? "Copied" : "Copy address"}</button>
                            </div>
                        )}
                    </section>

                    {step === "arrived" && (
                        <section className={`${card} border-2 border-green-600`} aria-label="Payment">
                            <p className="text-xs font-bold uppercase tracking-wide text-gray-500">Payment on delivery</p>
                            <p className="mt-1 text-sm text-gray-600">Nothing is paid online. Collect the money, or call the customer to confirm they have paid, then record it here.</p>
                            <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label="How did the customer pay?">
                                {([["cash", "Cash"], ["mpesa", "M-Pesa"], ["not_paid", "Not paid"]] as const).map(([v, l]) => (
                                    <button key={v} type="button" onClick={() => setPayMethod(v)} aria-pressed={payMethod === v}
                                        className={`min-h-[48px] rounded-xl border-2 text-sm font-extrabold ${payMethod === v ? "border-[#ff3d00] bg-[#ff3d00] text-white" : "border-gray-300 bg-white"}`}>{l}</button>
                                ))}
                            </div>
                            {payMethod && payMethod !== "not_paid" && (
                                <label className="mt-3 block text-sm font-bold">Amount paid (KES)
                                    <input inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value.replace(/[^0-9.,]/g, "").slice(0, 12))} placeholder="for example 1500"
                                        className="mt-1 block min-h-[48px] w-full rounded-xl border-2 border-gray-300 px-3 text-lg font-extrabold" />
                                </label>
                            )}
                            {payMethod && (
                                <label className="mt-3 block text-sm font-bold">{payMethod === "not_paid" ? "Why was it not paid?" : payMethod === "mpesa" ? "M-Pesa code (optional)" : "Note (optional)"}
                                    <input value={payNote} onChange={(e) => setPayNote(e.target.value.slice(0, 300))} className="mt-1 block min-h-[48px] w-full rounded-xl border-2 border-gray-300 px-3" />
                                </label>
                            )}
                        </section>
                    )}

                    <section className={card}>
                        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-gray-500"><Package size={14} aria-hidden /> Parcel</p>
                        <ul className="mt-2 divide-y divide-gray-100">
                            {job.items.map((i, n) => (
                                <li key={`${i.name}-${n}`} className="flex items-start justify-between gap-3 py-2">
                                    <span className="min-w-0"><span className="font-semibold">{i.name}</span>{i.part_number && <span className="block text-xs text-gray-500">{i.part_number}</span>}</span>
                                    <span className="shrink-0 rounded-lg bg-gray-100 px-2.5 py-1 text-sm font-extrabold">× {i.quantity}</span>
                                </li>
                            ))}
                        </ul>
                        {job.notes && <p className="mt-2 rounded-xl bg-amber-50 p-3 text-sm"><b>Customer note:</b> {job.notes}</p>}
                        {job.rider_note && <p className="mt-2 rounded-xl bg-gray-100 p-3 text-sm"><b>From the office:</b> {job.rider_note}</p>}
                    </section>

                    <section className={card}>
                        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-gray-500"><LocateFixed size={14} aria-hidden /> {dest ? "Map: you to the customer" : "You are here"}</p>
                        <iframe title="Map of your delivery" src={mapSrc} loading="lazy" referrerPolicy="no-referrer" className="mt-2 h-64 w-full rounded-xl border border-gray-200" />
                        {fix.accuracy !== null && <p className="mt-1 text-xs text-gray-500">Accurate to about {Math.round(fix.accuracy)} m</p>}
                    </section>
                </>
            )}
            {signOutRow}
        </>,
        bar,
    );
}
