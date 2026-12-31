"use client";
/**
 * The rider's page. A rider scans the QR code (or opens the link), gives a name and phone number,
 * allows their location, and then works the delivery from their phone: who to call, where to go,
 * what is in the parcel, and three big buttons - collected, arrived, delivered.
 *
 * Location: a web page can never switch a phone's location on by itself; the browser always asks
 * the rider first. So the job stays hidden until they have allowed it and the first position is
 * in, and the page explains how to turn it on if they said no. While the page is open it keeps
 * the screen awake and sends the position every few seconds. Phones pause web pages that are
 * not on screen, so the page tells the rider to keep it open, and the office sees "last seen"
 * if the signal stops.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { Bike, CheckCircle2, Copy, Loader2, LocateFixed, LogOut, MapPin, Navigation, Package, Phone, ShieldAlert, WifiOff } from "lucide-react";
import { API_BASE_URL } from "@/lib/api";

type Step = "waiting" | "collect" | "on_the_way" | "arrived" | "done";
type Job = {
    reference: string; joined: boolean; signed_in: boolean;
    step?: Step; status?: string; customer_name?: string; company?: string | null; phone?: string; address?: string | null;
    notes?: string | null; rider_note?: string | null; rider_name?: string | null; rider_phone?: string | null;
    items?: { name: string; part_number: string | null; quantity: number }[];
};
type Perm = "unknown" | "prompt" | "granted" | "denied" | "unsupported";
type Reply = { status: number; data: any };

const STEPS: { id: Step; label: string }[] = [
    { id: "waiting", label: "Packing" }, { id: "collect", label: "Collect" }, { id: "on_the_way", label: "On the way" },
    { id: "arrived", label: "Arrived" }, { id: "done", label: "Delivered" },
];
const SEND_EVERY = 4000;      // how often a new position goes to the office
const HEARTBEAT = 15000;      // even when standing still, say "still here" this often
const POLL_EVERY = 15000;     // how often the job is checked for changes made at the office
const tel = (p: string) => `tel:${p.replace(/[^\d+]/g, "")}`;
const detail = (r: Reply, fallback: string) => (typeof r.data?.detail === "string" ? r.data.detail : fallback);

export default function RiderPage() {
    const { token } = useParams<{ token: string }>();
    const keyName = `printex-rider-key:${token}`;

    const [ready, setReady] = useState(false);
    const [key, setKey] = useState<string | null>(null);
    const [job, setJob] = useState<Job | null>(null);
    const [fatal, setFatal] = useState<"invalid" | "ended" | null>(null);
    const [offline, setOffline] = useState(false);
    const [note, setNote] = useState("");                  // a message shown above the form or the job

    const [name, setName] = useState("");
    const [phone, setPhone] = useState("");
    const [joining, setJoining] = useState(false);

    const [perm, setPerm] = useState<Perm>("unknown");
    const [fix, setFix] = useState<{ lat: number; lng: number; accuracy: number | null } | null>(null);
    const [gpsWait, setGpsWait] = useState(false);
    const [sentAt, setSentAt] = useState<number | null>(null);
    const [sendFailed, setSendFailed] = useState(false);
    const [awake, setAwake] = useState(false);
    const [mapPos, setMapPos] = useState<{ lat: number; lng: number } | null>(null);
    const [, setTick] = useState(0);

    const [busy, setBusy] = useState(false);
    const [confirming, setConfirming] = useState(false);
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
    const finished = useRef(false);
    const mapAt = useRef(0);

    const call = useCallback(async (path: string, init: { method?: string; body?: unknown } = {}): Promise<Reply> => {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (keyRef.current) headers["X-Rider-Key"] = keyRef.current;
        const res = await fetch(`${API_BASE_URL}/public/rider/${token}${path}`, {
            method: init.method ?? "GET", headers, cache: "no-store",
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
        });
        let data: any = null;
        try { data = await res.json(); } catch { /* an empty answer */ }
        return { status: res.status, data };
    }, [token]);

    const signOut = useCallback((message = "") => {
        try { localStorage.removeItem(keyName); } catch { /* private mode */ }
        keyRef.current = null;
        setKey(null); setConfirming(false); setNote(message);
    }, [keyName]);

    // ── Keeping the screen awake ───────────────────────────────────────────
    const holdScreen = useCallback(async () => {
        try {
            const api = (navigator as unknown as { wakeLock?: { request: (t: "screen") => Promise<NonNullable<typeof wake.current>> } }).wakeLock;
            if (!api || wake.current || finished.current || document.visibilityState !== "visible") return;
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
        if (!pos || !keyRef.current || sending.current || finished.current) return;
        const now = Date.now();
        const fresh = fixAt.current !== sentFixAt.current;
        if (!force && !(fresh && now - lastSent.current >= SEND_EVERY - 500) && now - lastSent.current < HEARTBEAT) return;
        sending.current = true;
        const sentFor = fixAt.current;
        try {
            const r = await call("/location", { method: "POST", body: { lat: pos.lat, lng: pos.lng, accuracy: pos.accuracy } });
            if (r.status === 200) { sentFixAt.current = sentFor; lastSent.current = Date.now(); setSentAt(Date.now()); setSendFailed(false); setOffline(false); if (r.data?.stopped) finished.current = true; }
            else if (r.status === 401) signOut("You were signed out. Please sign in again.");
            else if (r.status === 410 || r.status === 404) setFatal(r.status === 410 ? "ended" : "invalid");
            else setSendFailed(true);
        } catch { setSendFailed(true); setOffline(true); }
        finally { sending.current = false; }
    }, [call, signOut]);

    const startWatch: () => void = useCallback(() => {
        if (!("geolocation" in navigator)) { setPerm("unsupported"); return; }
        if (watchId.current !== null || finished.current) return;
        watchId.current = navigator.geolocation.watchPosition(
            (p) => {
                setPerm("granted"); setGpsWait(false);
                lastPos.current = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : null };
                fixAt.current = Date.now();
                setFix(lastPos.current);
                // The little map reloads when it changes, so move it at most every 20 seconds.
                if (Date.now() - mapAt.current > 20000) { mapAt.current = Date.now(); setMapPos({ lat: p.coords.latitude, lng: p.coords.longitude }); }
                void send();
            },
            (err) => {
                stopWatch();
                if (err.code === err.PERMISSION_DENIED) { setPerm("denied"); return; }
                // No signal for a moment (or a timeout). Some phones do not retry by themselves, so start again shortly.
                setGpsWait(true);
                retry.current = window.setTimeout(() => { retry.current = null; startWatch(); }, 4000);
            },
            { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
        );
    }, [send, stopWatch]);

    // ── Loading the job ────────────────────────────────────────────────────
    const load = useCallback(async () => {
        try {
            const r = await call("");
            setOffline(false);
            if (r.status === 404) { setFatal("invalid"); return; }
            if (r.status === 410) { setFatal("ended"); return; }
            if (r.status !== 200) return;
            const j = r.data as Job;
            setJob(j);
            if (keyRef.current && !j.signed_in) signOut(j.joined ? "Please sign in again to carry on with this delivery." : "");
            if (j.step === "done") { finished.current = true; stopWatch(); releaseScreen(); }
        } catch { setOffline(true); }
    }, [call, signOut, stopWatch, releaseScreen]);

    // First load: read the saved key and the rider's name and phone from this phone.
    useEffect(() => {
        let saved: string | null = null;
        try {
            saved = localStorage.getItem(keyName);
            const me = JSON.parse(localStorage.getItem("printex-rider-me") || "null");
            if (me?.name) setName(String(me.name));
            if (me?.phone) setPhone(String(me.phone));
        } catch { /* private mode */ }
        keyRef.current = saved; setKey(saved); setReady(true);
        void load();
    }, [keyName, load]);

    const signedIn = Boolean(key && job?.signed_in);

    // Once signed in: look up the location permission and, if already allowed, start straight away.
    useEffect(() => {
        if (!signedIn) return;
        if (!("geolocation" in navigator)) { setPerm("unsupported"); return; }
        const watcher: { s: PermissionStatus | null } = { s: null };
        const apply = () => {
            const status = watcher.s;
            if (!status) return;
            if (status.state === "granted") { setPerm("granted"); startWatch(); void holdScreen(); }
            else if (status.state === "denied") { setPerm("denied"); stopWatch(); }
            else setPerm("prompt");
        };
        navigator.permissions?.query({ name: "geolocation" as PermissionName }).then((s) => { watcher.s = s; s.onchange = apply; apply(); }).catch(() => setPerm((p) => (p === "unknown" ? "prompt" : p)));
        if (!navigator.permissions) setPerm((p) => (p === "unknown" ? "prompt" : p));
        return () => { if (watcher.s) watcher.s.onchange = null; };
    }, [signedIn, startWatch, stopWatch, holdScreen]);

    // While signed in: send positions, keep the clock for "sent 3 s ago", and check the job for changes.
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
    async function join(e: React.FormEvent) {
        e.preventDefault();
        const n = name.replace(/\s+/g, " ").trim(), p = phone.trim();
        if (n.length < 2) { setNote("Type your name."); return; }
        if (!/^[0-9+\-()\s]{7,30}$/.test(p) || p.replace(/\D/g, "").length < 7) { setNote("Type a phone number we can call, for example 0712 345 678."); return; }
        setNote(""); setJoining(true);
        // Ask for the location right now, while the rider has just tapped: the phone shows its own question.
        startWatch(); void holdScreen();
        try {
            const r = await call("/join", { method: "POST", body: { name: n, phone: p } });
            if (r.status === 200 && r.data?.key) {
                try { localStorage.setItem(keyName, r.data.key); localStorage.setItem("printex-rider-me", JSON.stringify({ name: n, phone: p })); } catch { /* private mode */ }
                keyRef.current = r.data.key; setKey(r.data.key);
                finished.current = false;
                await load();
            } else {
                stopWatch();
                if (r.status === 404) setFatal("invalid"); else if (r.status === 410) setFatal("ended");
                else setNote(detail(r, "Could not sign you in. Try again."));
            }
        } catch { stopWatch(); setNote("No internet connection. Check your data and try again."); }
        finally { setJoining(false); }
    }

    async function act(action: "picked_up" | "arrived" | "delivered") {
        setBusy(true); setNote("");
        try {
            const r = await call("/action", { method: "POST", body: { action } });
            if (r.status === 401) signOut("You were signed out. Please sign in again.");
            else if (r.status !== 200) setNote(detail(r, "Could not save that. Try again."));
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
                    {job && <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold tracking-wide">{job.reference}</span>}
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

    if (!ready) return shell(<div className="flex justify-center py-20"><Loader2 className="animate-spin text-gray-400" aria-label="Loading" /></div>);

    if (fatal) {
        return shell(
            <div className={`${card} mt-8 text-center`}>
                <ShieldAlert className="mx-auto text-[#ff3d00]" size={34} aria-hidden />
                <h1 className="mt-2 text-xl font-extrabold">{fatal === "ended" ? "This delivery has ended" : "This link is not valid"}</h1>
                <p className="mt-1 text-gray-600">{fatal === "ended" ? "The parcel was delivered or the order was cancelled. Thank you!" : "Check that you scanned the right QR code, or ask the office for a new one."}</p>
            </div>,
        );
    }

    if (!job) {
        return shell(<div className="flex flex-col items-center gap-2 py-20 text-gray-500"><Loader2 className="animate-spin" aria-hidden /> <span>Opening your delivery… this can take a few seconds.</span></div>);
    }

    // 1. Sign in.
    if (!signedIn) {
        return shell(
            <>
                <section className={card}>
                    <h1 className="text-2xl font-extrabold">Take this delivery</h1>
                    <p className="mt-1 text-gray-600">Order <b>{job.reference}</b>. {job.joined ? "A rider has already taken this delivery. If that is you, type the same phone number to carry on." : "Type your name and phone number to start."}</p>
                    <form onSubmit={join} className="mt-4 space-y-3" noValidate>
                        <label className="block text-sm font-bold">Your name
                            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="name" placeholder="For example Tom"
                                className="mt-1 block min-h-[52px] w-full rounded-xl border-2 border-gray-300 px-3 text-lg font-normal focus:border-[#ff3d00] focus:outline-none" />
                        </label>
                        <label className="block text-sm font-bold">Your phone number
                            <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} inputMode="tel" autoComplete="tel" placeholder="0712 345 678"
                                className="mt-1 block min-h-[52px] w-full rounded-xl border-2 border-gray-300 px-3 text-lg font-normal focus:border-[#ff3d00] focus:outline-none" />
                        </label>
                        {note && <p className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{note}</p>}
                        <button type="submit" disabled={joining} className={`${big} bg-[#ff3d00] text-white`}>
                            {joining ? <Loader2 className="animate-spin" size={20} aria-hidden /> : <LocateFixed size={20} aria-hidden />} Continue
                        </button>
                    </form>
                </section>
                <section className={`${card} text-sm text-gray-600`}>
                    <p className="font-bold text-[#14151a]">What happens next</p>
                    <p className="mt-1">Your phone will ask to share your location. Choose <b>Allow</b> (and <b>Precise</b> if it asks). The office follows your delivery on a map and the customer is told when you are on the way.</p>
                </section>
            </>,
        );
    }

    // 2. Location must be on before the job is shown.
    if (job.step !== "done" && (perm !== "granted" || !fix)) {
        const denied = perm === "denied", unsupported = perm === "unsupported";
        return shell(
            <section className={`${card} mt-4 text-center`} data-testid="location-gate">
                <LocateFixed className="mx-auto text-[#ff3d00]" size={40} aria-hidden />
                <h1 className="mt-2 text-2xl font-extrabold">{denied ? "Location is turned off" : unsupported ? "This phone cannot share location" : perm === "granted" ? "Finding your location…" : "Share your location"}</h1>
                {unsupported ? (
                    <p className="mt-2 text-gray-600">This browser cannot share a location. Open this link in Chrome (Android) or Safari (iPhone), or call the office.</p>
                ) : denied ? (
                    <div className="mt-2 space-y-2 text-left text-gray-700">
                        <p>You need to allow it so the office can follow your delivery. Then try again.</p>
                        <p><b>Android (Chrome):</b> tap the padlock next to the address, then <b>Permissions</b> → <b>Location</b> → <b>Allow</b>.</p>
                        <p><b>iPhone (Safari):</b> open <b>Settings</b> → <b>Privacy &amp; Security</b> → <b>Location Services</b> → <b>Safari Websites</b> → <b>While Using the App</b>.</p>
                        <p>Also make sure your phone&apos;s location (GPS) is switched on.</p>
                    </div>
                ) : perm === "granted" ? (
                    <p className="mt-2 text-gray-600">{gpsWait ? "Waiting for a GPS signal. Step outside or near a window if you are indoors." : "This takes a few seconds."}</p>
                ) : (
                    <p className="mt-2 text-gray-600">Tap the button. Your phone will ask for permission: choose <b>Allow</b>. Your delivery details show right after.</p>
                )}
                {perm === "granted" && <Loader2 className="mx-auto mt-4 animate-spin text-gray-400" aria-hidden />}
                {!unsupported && perm !== "granted" && (
                    <div className="mt-4 space-y-2">
                        <button type="button" onClick={() => { setPerm("unknown"); startWatch(); void holdScreen(); }} className={`${big} bg-[#ff3d00] text-white`}>
                            <LocateFixed size={20} aria-hidden /> {denied ? "I have allowed it, try again" : "Share my location"}
                        </button>
                        {denied && <button type="button" onClick={() => window.location.reload()} className={`${big} border-2 border-gray-300 text-[#14151a]`}>Reload the page</button>}
                    </div>
                )}
                <button type="button" onClick={() => signOut()} className="mt-4 text-sm font-semibold text-gray-500 underline">Not me</button>
            </section>,
        );
    }

    // 3. The job.
    const step: Step = job.step ?? "waiting";
    const at = STEPS.findIndex((s) => s.id === step);
    const seconds = sentAt === null ? null : Math.max(0, Math.round((Date.now() - sentAt) / 1000));
    const live = !sendFailed && seconds !== null && seconds < 40;
    const address = job.address?.trim() || "";
    const customer = [job.customer_name, job.company].filter(Boolean).join(" · ");
    const mapsLink = address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}&travelmode=driving` : "";
    const d = 0.003;
    const mp = mapPos ?? fix;
    const mapSrc = mp ? `https://www.openstreetmap.org/export/embed.html?bbox=${mp.lng - d}%2C${mp.lat - d}%2C${mp.lng + d}%2C${mp.lat + d}&layer=mapnik&marker=${mp.lat}%2C${mp.lng}` : "";

    const action = step === "collect" ? { label: "I have collected the parcel", run: () => act("picked_up") }
        : step === "on_the_way" ? { label: "I have arrived", run: () => act("arrived") }
        : step === "arrived" ? { label: confirming ? "Tap again to confirm delivery" : "Parcel handed over", run: () => { if (!confirming) { setConfirming(true); window.setTimeout(() => setConfirming(false), 6000); } else void act("delivered"); } }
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
            <div className={`flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-bold ${sendFailed ? "bg-red-100 text-red-800" : live ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-900"}`} role="status" data-testid="live-status">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${sendFailed ? "bg-red-600" : live ? "animate-pulse bg-green-600" : "bg-amber-500"}`} aria-hidden />
                {step === "done" ? "Delivery complete. Location sharing has stopped."
                    : sendFailed ? "Cannot reach the office. Trying again…"
                    : live ? `Sharing your location live · sent ${seconds} s ago` : "Getting your location to the office…"}
            </div>
            {step !== "done" && <p className="px-1 text-xs text-gray-500">Keep this page open on your screen. {awake ? "Your screen will stay on." : "Do not lock your phone, or the office stops seeing you."}</p>}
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
                    <h1 className="mt-2 text-2xl font-extrabold">Delivered. Thank you, {job.rider_name || "rider"}!</h1>
                    <p className="mt-1 text-gray-600">You can close this page.</p>
                </section>
            ) : (
                <>
                    <section className={card}>
                        <p className="text-xs font-bold uppercase tracking-wide text-gray-500">Deliver to</p>
                        <h1 className="text-xl font-extrabold">{customer || "Customer"}</h1>
                        {job.phone && (
                            <a href={tel(job.phone)} className={`${big} mt-3 bg-[#14151a] text-white`}><Phone size={20} aria-hidden /> Call {job.phone}</a>
                        )}
                        <div className="mt-3 flex items-start gap-2 text-base">
                            <MapPin className="mt-0.5 shrink-0 text-[#ff3d00]" size={18} aria-hidden />
                            <p className="min-w-0 flex-1 break-words font-semibold">{address || "No address given. Call the customer."}</p>
                        </div>
                        {address && (
                            <div className="mt-3 grid grid-cols-2 gap-2">
                                <a href={mapsLink} target="_blank" rel="noopener noreferrer" className={`${big} min-h-[48px] bg-[#ff3d00] text-sm text-white`}><Navigation size={18} aria-hidden /> Navigate</a>
                                <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(address); setCopied(true); window.setTimeout(() => setCopied(false), 2000); } catch { /* not allowed */ } }}
                                    className={`${big} min-h-[48px] border-2 border-gray-300 text-sm`}><Copy size={16} aria-hidden /> {copied ? "Copied" : "Copy address"}</button>
                            </div>
                        )}
                    </section>

                    <section className={card}>
                        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-gray-500"><Package size={14} aria-hidden /> Parcel</p>
                        <ul className="mt-2 divide-y divide-gray-100">
                            {(job.items ?? []).map((i, n) => (
                                <li key={`${i.name}-${n}`} className="flex items-start justify-between gap-3 py-2">
                                    <span className="min-w-0"><span className="font-semibold">{i.name}</span>{i.part_number && <span className="block text-xs text-gray-500">{i.part_number}</span>}</span>
                                    <span className="shrink-0 rounded-lg bg-gray-100 px-2.5 py-1 text-sm font-extrabold">× {i.quantity}</span>
                                </li>
                            ))}
                        </ul>
                        {job.notes && <p className="mt-2 rounded-xl bg-amber-50 p-3 text-sm"><b>Customer note:</b> {job.notes}</p>}
                        {job.rider_note && <p className="mt-2 rounded-xl bg-gray-100 p-3 text-sm"><b>From the office:</b> {job.rider_note}</p>}
                    </section>

                    {fix && (
                        <section className={card}>
                            <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-gray-500"><LocateFixed size={14} aria-hidden /> You are here</p>
                            <iframe title="Your position" src={mapSrc} loading="lazy" referrerPolicy="no-referrer" className="mt-2 h-48 w-full rounded-xl border border-gray-200" />
                            {fix.accuracy !== null && <p className="mt-1 text-xs text-gray-500">Accurate to about {Math.round(fix.accuracy)} m</p>}
                        </section>
                    )}
                </>
            )}

            <div className="flex items-center justify-between px-1 text-xs text-gray-500">
                <span>Signed in as <b>{job.rider_name}</b></span>
                <button type="button" onClick={() => { if (step === "done" || window.confirm("Sign out of this delivery on this phone?")) { stopWatch(); signOut(); } }} className="inline-flex items-center gap-1 font-semibold underline"><LogOut size={12} aria-hidden /> Sign out</button>
            </div>
        </>,
        bar,
    );
}
