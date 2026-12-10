// Keeps the data the app has already fetched on the device, so the next time a
// page opens (or the app is re-opened) it shows the last-known numbers at once
// and quietly refreshes them in the background — instead of an empty spinner
// while the server answers.
//
// Stored per signed-in user (never shared between accounts) and wiped on
// sign-out. Only successful, reasonably small queries are kept.
import { dehydrate, hydrate, type QueryClient } from "@tanstack/react-query";

const PREFIX = "printex-qcache:";
const MAX_AGE = 24 * 60 * 60 * 1000;
// Money totals are never saved on the device: a saved copy would flash an old
// total (e.g. the stock value) before the live figure arrives.
const SKIP_KEYS = new Set([
  "pi-product-search", "add-part-modal-search",
  "sa-report", "sa-trend", "sa-activity", "analytics-summary", "admin-analytics-summary",
  "analytics-stock-value", "admin-dashboard", "analytics-demand", "usd-rate", "payroll",
]);

function currentUserId(): string | null {
  try {
    const raw = localStorage.getItem("printex-auth");
    return raw ? JSON.parse(raw)?.state?.user?.id ?? null : null;
  } catch { return null; }
}

export function clearPersistedQueries() {
  try {
    Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)).forEach((k) => localStorage.removeItem(k));
  } catch { /* ignore */ }
}

export function startQueryPersistence(client: QueryClient): () => void {
  if (typeof window === "undefined") return () => {};
  const uid = currentUserId();
  if (!uid) return () => {};
  const key = PREFIX + uid;
  // drop caches that belong to other accounts
  Object.keys(localStorage).filter((k) => k.startsWith(PREFIX) && k !== key).forEach((k) => localStorage.removeItem(k));

  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved?.ts && Date.now() - saved.ts < MAX_AGE && saved.state) {
        // copies of money totals saved by an older version are dropped, never shown
        saved.state.queries = (saved.state.queries ?? []).filter((q: any) => !SKIP_KEYS.has(String(q.queryKey?.[0])));
        hydrate(client, saved.state);
      }
    }
  } catch { localStorage.removeItem(key); }

  let timer: number | undefined;
  const save = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!currentUserId()) return;
      try {
        const state = dehydrate(client, {
          shouldDehydrateQuery: (q) =>
            q.state.status === "success" &&
            !SKIP_KEYS.has(String(q.queryKey[0])) &&
            JSON.stringify(q.state.data ?? null).length < 600_000,
        });
        const text = JSON.stringify({ ts: Date.now(), state });
        if (text.length < 4_000_000) localStorage.setItem(key, text);
      } catch { /* quota or serialisation problem: skip, the app still works */ }
    }, 1500);
  };
  const unsub = client.getQueryCache().subscribe((e) => { if (e.type === "updated") save(); });
  return () => { unsub(); window.clearTimeout(timer); };
}
