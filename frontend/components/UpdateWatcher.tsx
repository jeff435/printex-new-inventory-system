"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { API_BASE_URL } from "@/lib/api";

const BUILD = process.env.NEXT_PUBLIC_BUILD_ID || "dev";

// Two jobs, both about speed:
//  1. Notice when a newer version of the app has been published and offer to
//     switch to it straight away (it also switches by itself on the next page
//     change, so nobody keeps running yesterday's code).
//  2. Keep the API server awake. The free hosting plan puts it to sleep after
//     a quiet spell and the first request then waits ~30 s — pinging it as the
//     app opens, and every few minutes while it stays open, avoids that.
export default function UpdateWatcher() {
  const [stale, setStale] = useState(false);
  const staleRef = useRef(false);
  const pathname = usePathname();
  const first = useRef(true);

  useEffect(() => {
    const check = async () => {
      if (staleRef.current || document.visibilityState !== "visible") return;
      try {
        const r = await fetch(`/api/version?t=${Date.now()}`, { cache: "no-store" });
        const { id } = await r.json();
        if (id && id !== BUILD && BUILD !== "dev") { staleRef.current = true; setStale(true); }
        navigator.serviceWorker?.getRegistration().then((reg) => reg?.update()).catch(() => {});
      } catch { /* offline: try again later */ }
    };
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      const root = API_BASE_URL.replace(/\/api\/v1\/?$/, "");
      fetch(`${root}/health`, { mode: "no-cors", cache: "no-store" }).catch(() => {});
    };
    wake(); check();
    const a = window.setInterval(check, 90_000);
    const b = window.setInterval(wake, 8 * 60_000);
    const onVis = () => { if (document.visibilityState === "visible") { check(); wake(); } };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("online", check);
    return () => { clearInterval(a); clearInterval(b); document.removeEventListener("visibilitychange", onVis); window.removeEventListener("online", check); };
  }, []);

  // a newer version is waiting: load it on the very next page change
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (staleRef.current) window.location.reload();
  }, [pathname]);

  if (!stale) return null;
  return (
    <button type="button" onClick={() => window.location.reload()}
      className="fixed bottom-4 left-1/2 z-[100] flex -translate-x-1/2 items-center gap-2 rounded-full bg-[#14151a] px-4 py-2.5 text-sm font-semibold text-white shadow-2xl ring-1 ring-white/15">
      <RefreshCw size={14} className="text-[#ff3d00]" /> A new version is ready — tap to update
    </button>
  );
}
