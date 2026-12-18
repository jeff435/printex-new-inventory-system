"use client";
import { useSyncExternalStore } from "react";
import { Loader2 } from "lucide-react";
import { isWaking, subscribeWaking } from "@/lib/serverWake";

// Shown only while the server is starting up after a sleep. It explains what is
// happening and that nothing needs to be done — the page retries by itself.
export default function ServerWakeBanner() {
  const waking = useSyncExternalStore(subscribeWaking, isWaking, () => false);
  if (!waking) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-2 z-[9998] flex justify-center px-3"
    >
      <div className="pointer-events-auto flex max-w-md items-start gap-2.5 rounded-2xl bg-[#14151a] px-4 py-3 text-sm text-white shadow-xl shadow-black/20 ring-1 ring-white/10">
        <Loader2 size={18} className="mt-0.5 shrink-0 animate-spin" aria-hidden />
        <p>
          <span className="font-semibold">The server is starting up.</span> It had gone to sleep, and
          this takes up to a minute. Nothing is lost, and this page will load by itself.
        </p>
      </div>
    </div>
  );
}
