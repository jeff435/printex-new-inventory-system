"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { authApi } from "@/lib/api";
import { useAuthStore } from "@/stores";
import {
  ArrowRight, Check, Contact, Eye, EyeOff, Loader2, Lock, LayoutDashboard, ShieldCheck, User, UserCog,
} from "lucide-react";
import { openCookieSettings } from "@/lib/cookieConsent";

type StaffRole = "super_admin" | "director" | "secretary";

// Each role has its own welcome — so the screen already tells you what you're about to open.
const ROLES: {
  role: StaffRole; label: string; short: string; icon: React.ElementType; tagline: string; points: string[];
}[] = [
  {
    role: "super_admin", label: "Administrator", short: "Admin", icon: LayoutDashboard,
    tagline: "Full control of Printex — every module, every user, every number.",
    points: ["Every module and report", "Staff accounts and permissions", "Prices, costs and stock value"],
  },
  {
    role: "director", label: "Director", short: "Director", icon: UserCog,
    tagline: "The whole business at a glance, wherever you are.",
    points: ["Stock value, analytics and trends", "Proforma invoices from every desk", "Selling prices and USD costs"],
  },
  {
    role: "secretary", label: "Secretary", short: "Secretary", icon: Contact,
    tagline: "Your daily desk — quick, simple and focused on the work.",
    points: ["Raise proforma invoices", "Update and count stock", "Find any part in seconds"],
  },
];

const PREF_KEY = "printex-login-pref";

/** Slow-moving amber / graphite silk. Pure SVG + CSS, no images, respects reduced motion. */
function Silk() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      <style>{`
        @keyframes lg-a { 0%{transform:translate3d(-3%,2%,0) rotate(-2deg)} 100%{transform:translate3d(4%,-3%,0) rotate(2deg)} }
        @keyframes lg-b { 0%{transform:translate3d(3%,-2%,0) rotate(1.5deg)} 100%{transform:translate3d(-4%,3%,0) rotate(-2deg)} }
        @keyframes lg-c { 0%{transform:translate3d(0,3%,0) scale(1)} 100%{transform:translate3d(-2%,-3%,0) scale(1.06)} }
        .lg-a{animation:lg-a 15s ease-in-out infinite alternate}
        .lg-b{animation:lg-b 19s ease-in-out infinite alternate}
        .lg-c{animation:lg-c 23s ease-in-out infinite alternate}
        @media (prefers-reduced-motion: reduce){.lg-a,.lg-b,.lg-c{animation:none}}
      `}</style>
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 700 700" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="lg-bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#0c0c0e" /><stop offset="1" stopColor="#1b1409" />
          </linearGradient>
          <linearGradient id="lg-amber" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffb938" /><stop offset=".55" stopColor="#f08a12" /><stop offset="1" stopColor="#8a4a07" />
          </linearGradient>
          <linearGradient id="lg-amber2" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffc85a" stopOpacity=".95" /><stop offset="1" stopColor="#c46a0a" stopOpacity=".55" />
          </linearGradient>
          <linearGradient id="lg-graphite" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#1d1d21" /><stop offset=".5" stopColor="#47474d" /><stop offset="1" stopColor="#17171a" />
          </linearGradient>
          <radialGradient id="lg-glow" cx=".5" cy=".5" r=".5">
            <stop offset="0" stopColor="#ff9d1c" stopOpacity=".55" /><stop offset="1" stopColor="#ff9d1c" stopOpacity="0" />
          </radialGradient>
          <filter id="lg-soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5" /></filter>
          <filter id="lg-blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="40" /></filter>
        </defs>
        <rect width="700" height="700" fill="url(#lg-bg)" />
        <circle cx="560" cy="610" r="260" fill="url(#lg-glow)" filter="url(#lg-blur)" />

        {/* graphite ribbon */}
        <g className="lg-b" style={{ transformOrigin: "350px 350px" }}>
          <path d="M-60 560 C 90 420, 180 250, 330 170 S 590 20, 780 -60 L 780 130 C 600 190, 520 330, 420 450 S 190 640, 20 760 Z"
            fill="url(#lg-graphite)" opacity=".95" filter="url(#lg-soft)" />
        </g>
        {/* main amber ribbon */}
        <g className="lg-a" style={{ transformOrigin: "350px 350px" }}>
          <path d="M120 780 C 200 560, 330 470, 420 360 S 560 150, 790 80 L 790 280 C 640 330, 590 450, 520 560 S 380 740, 330 800 Z"
            fill="url(#lg-amber)" filter="url(#lg-soft)" />
          <path d="M300 800 C 360 640, 470 560, 540 470 S 650 330, 790 290 L 790 330 C 690 380, 640 470, 590 560 S 480 740, 440 800 Z"
            fill="url(#lg-amber2)" opacity=".8" filter="url(#lg-soft)" />
        </g>
        {/* thin highlight */}
        <g className="lg-c" style={{ transformOrigin: "350px 350px" }}>
          <path d="M-40 330 C 110 300, 190 210, 280 120 S 430 -10, 560 -40" fill="none" stroke="#ffb938" strokeOpacity=".35" strokeWidth="3" strokeLinecap="round" filter="url(#lg-soft)" />
        </g>
      </svg>
      {/* keep text legible over the brightest part */}
      <div className="absolute inset-0 bg-gradient-to-r from-black/55 via-black/10 to-transparent" />
    </div>
  );
}

function LoginContent() {
  const router = useRouter();
  const setUser = useAuthStore((s) => s.setUser);

  const [staffRole, setStaffRole] = useState<StaffRole>("super_admin");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [capsOn, setCapsOn] = useState(false);
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState("");
  const [shake, setShake] = useState(0);
  const idRef = useRef<HTMLInputElement>(null);

  const current = ROLES.find((r) => r.role === staffRole)!;

  // Pick up where this device left off: last role and (if allowed) the email/phone.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(PREF_KEY);
      if (raw) {
        const pref = JSON.parse(raw);
        if (ROLES.some((r) => r.role === pref.role)) setStaffRole(pref.role);
        if (typeof pref.identifier === "string") setIdentifier(pref.identifier);
        if (pref.remember === false) setRemember(false);
      }
    } catch { /* ignore a corrupt value */ }
  }, []);

  const fail = (message: string) => {
    setError(message);
    setShake((n) => n + 1);
    toast.error(message);
  };

  const handleLogin = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError("");
    // The free hosting plan can take a few seconds to wake up — say so instead of hanging silently.
    const slowTimer = window.setTimeout(() => setSlow(true), 5000);
    try {
      const { data } = await authApi.login({ identifier: identifier.trim(), password });
      const role = data.user.role;

      if (role !== staffRole) {
        const actual = ROLES.find((r) => r.role === role)?.label;
        fail(actual
          ? `That's a ${actual} account, so I've switched you to ${actual}. Enter your password again to continue.`
          : `This account isn't registered as ${current.label}.`);
        if (ROLES.some((r) => r.role === role)) setStaffRole(role);
        setPassword("");
        return;
      }

      try {
        if (remember) window.localStorage.setItem(PREF_KEY, JSON.stringify({ role: staffRole, identifier: identifier.trim(), remember: true }));
        else window.localStorage.setItem(PREF_KEY, JSON.stringify({ role: staffRole, remember: false }));
      } catch { /* storage blocked — not essential */ }

      setUser(data.user, data.access_token, data.refresh_token);
      toast.success(`Welcome back, ${data.user.full_name.split(" ")[0]}!`);
      router.push("/admin");
    } catch (err: any) {
      const status = err.response?.status;
      if (!err.response) fail("Can't reach the server. Check your connection and try again.");
      else if (status >= 500) fail("The server is having trouble (database unavailable). Your password is fine — please try again shortly or contact the administrator.");
      else fail(err.response?.data?.message || "That email/phone or password isn't right.");
    } finally {
      window.clearTimeout(slowTimer);
      setSlow(false);
      setLoading(false);
    }
  };

  const field =
    "peer w-full rounded-2xl border border-[#e3e4e8] bg-[#f6f6f8] py-3 pl-11 pr-4 text-[15px] text-[#14151a] placeholder-[#9a9ea6] outline-none transition " +
    "focus:border-[#f08a12] focus:bg-white focus:ring-4 focus:ring-[#f08a12]/15";

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#0b0b0d] p-3 sm:p-8">
      <style>{`@keyframes lg-shake{10%,90%{transform:translateX(-1px)}20%,80%{transform:translateX(2px)}30%,50%,70%{transform:translateX(-4px)}40%,60%{transform:translateX(4px)}} .lg-shake{animation:lg-shake .5s}
        @keyframes lg-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}} .lg-in{animation:lg-in .45s ease both}`}</style>

      {/* ambient warm light behind the card */}
      <div className="pointer-events-none absolute inset-0" aria-hidden
        style={{ background: "radial-gradient(900px 520px at 85% 12%, rgba(240,138,18,.40), transparent 60%), radial-gradient(700px 480px at 8% 100%, rgba(240,138,18,.22), transparent 60%)" }} />

      <main className="relative grid w-full max-w-[1060px] overflow-hidden rounded-[28px] bg-white shadow-[0_40px_120px_-20px_rgba(0,0,0,.8)] md:min-h-[640px] md:grid-cols-[minmax(360px,450px)_1fr]">
        {/* ── sign-in panel ───────────────────────────────────────── */}
        <section className="order-2 flex flex-col px-6 py-8 sm:px-10 sm:py-10 md:order-1">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#ff3d00] text-lg font-black text-white shadow-[0_8px_20px_-6px_rgba(255,61,0,.7)]">P</span>
            <div className="leading-tight">
              <p className="text-[15px] font-extrabold tracking-tight text-[#14151a]">Printex Engineers</p>
              <p className="text-xs text-[#6b7078]">Inventory &amp; proforma system</p>
            </div>
          </div>

          <div className="mt-8">
            <h1 className="text-[28px] font-extrabold leading-tight tracking-tight text-[#14151a]">Sign in</h1>
            <p className="mt-1 text-sm text-[#6b7078]">Choose your role, then enter your details.</p>
          </div>

          <form onSubmit={handleLogin} className="mt-6 flex flex-1 flex-col">
            {/* role selector */}
            <fieldset>
              <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#6b7078]">I am a</legend>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Your role">
                {ROLES.map(({ role, short, icon: Icon }) => {
                  const on = role === staffRole;
                  return (
                    <label key={role}
                      className={`group relative flex cursor-pointer flex-col items-center gap-1.5 rounded-2xl border px-2 py-3 text-center transition
                        ${on ? "border-[#14151a] bg-[#14151a] text-white shadow-lg" : "border-[#e3e4e8] bg-white text-[#14151a] hover:border-[#bfc2c9] hover:bg-[#f6f6f8]"}
                        focus-within:ring-4 focus-within:ring-[#f08a12]/25`}>
                      <input type="radio" name="role" value={role} checked={on} className="sr-only"
                        onChange={() => { setStaffRole(role); setError(""); idRef.current?.focus(); }} />
                      <Icon size={19} className={on ? "text-[#ffb938]" : "text-[#6b7078] group-hover:text-[#14151a]"} aria-hidden />
                      <span className={`text-[13px] font-bold leading-none ${on ? "!text-white" : "!text-[#14151a]"}`}>{short}</span>
                      {on && <Check size={12} className="absolute right-2 top-2 text-[#ffb938]" aria-hidden />}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div key={shake} className={`mt-5 space-y-3.5 ${error ? "lg-shake" : ""}`}>
              <div>
                <label htmlFor="identifier" className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#6b7078]">Email or phone</label>
                <div className="relative">
                  <User size={17} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[#6b7078]" aria-hidden />
                  <input id="identifier" ref={idRef} type="text" value={identifier} onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="you@printex.co.ke or +2547…" required autoComplete="username" autoCapitalize="none" spellCheck={false}
                    className={field} />
                </div>
              </div>
              <div>
                <label htmlFor="password" className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#6b7078]">Password</label>
                <div className="relative">
                  <Lock size={17} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[#6b7078]" aria-hidden />
                  <input id="password" type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)}
                    onKeyUp={(e) => setCapsOn(e.getModifierState?.("CapsLock") ?? false)}
                    onBlur={() => setCapsOn(false)}
                    placeholder="Your password" required autoComplete="current-password" className={`${field} pr-12`} />
                  <button type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-xl text-[#6b7078] transition hover:bg-black/5 hover:text-[#14151a]">
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
                {capsOn && <p className="mt-1.5 text-xs font-medium text-[#b45309]">Caps Lock is on.</p>}
              </div>
            </div>

            {error && (
              <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3.5 py-2.5 text-[13px] font-medium leading-snug text-red-700 ring-1 ring-red-100">{error}</p>
            )}

            <div className="mt-4 flex items-center justify-between gap-3 text-[13px]">
              <label className="flex cursor-pointer select-none items-center gap-2 text-[#4b5058]">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="h-4 w-4 accent-[#14151a]" />
                Remember me
              </label>
              <span className="text-right text-xs text-[#6b7078]" title="Contact the administrator to reset a staff password">Forgot password? Ask the admin.</span>
            </div>

            <button type="submit" disabled={loading}
              className="group mt-6 flex w-full items-center justify-center gap-2 rounded-2xl bg-[#14151a] py-3.5 text-[15px] font-bold text-white shadow-[0_14px_30px_-12px_rgba(20,21,26,.8)] transition hover:bg-black active:scale-[.99] disabled:cursor-not-allowed disabled:opacity-70 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#f08a12]/35">
              {loading ? (<><Loader2 size={18} className="animate-spin" />{slow ? "Waking the server — one moment…" : "Signing in…"}</>)
                : (<>Sign in as {current.label}<ArrowRight size={18} className="transition-transform group-hover:translate-x-0.5" /></>)}
            </button>

            <p className="mt-auto flex items-center justify-center gap-1.5 pt-6 text-center text-xs text-[#6b7078]">
              <ShieldCheck size={13} aria-hidden /> Staff only · encrypted session ·
              <button type="button" onClick={openCookieSettings} className="underline underline-offset-2 hover:text-[#14151a]">Cookie settings</button>
            </p>
          </form>
        </section>

        {/* ── welcome panel ───────────────────────────────────────── */}
        <aside className="relative order-1 flex min-h-[190px] flex-col justify-between overflow-hidden bg-[#0c0c0e] p-6 text-white sm:p-10 md:order-2">
          <Silk />
          <div className="relative flex items-center justify-between text-xs">
            <span className="flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 font-medium text-white/85 backdrop-blur">
              <i className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" /></i>
              System online
            </span>
            <span className="hidden text-white/60 sm:inline">Nairobi · Kenya</span>
          </div>

          <div key={staffRole} className="lg-in relative mt-6 md:mt-0">
            <h2 className="text-[44px] font-black leading-[0.95] tracking-tight sm:text-[64px] md:text-[78px]">Welcome.</h2>
            <p className="mt-2 text-sm font-semibold uppercase tracking-[0.18em] text-[#ffb938]">{current.label}</p>
            <p className="mt-3 max-w-sm text-[15px] leading-relaxed text-white/75">{current.tagline}</p>
            <ul className="mt-5 hidden space-y-2.5 md:block">
              {current.points.map((p) => (
                <li key={p} className="flex items-center gap-2.5 text-sm text-white/90">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#ffb938]/90 text-[#14151a]"><Check size={12} strokeWidth={3} /></span>
                  {p}
                </li>
              ))}
            </ul>
          </div>

          <p className="relative mt-8 hidden text-xs text-white/55 md:block">
            Need an account? <span className="font-semibold text-white/85">Ask the administrator.</span>
          </p>
        </aside>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginContent />
    </Suspense>
  );
}
