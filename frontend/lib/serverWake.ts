// The free hosting plan puts the API to sleep after ~15 minutes without traffic,
// and waking it takes up to a minute (sometimes the first wake-up attempt fails
// and a second one is needed). Instead of a dead "Network Error" screen the app
// now (1) wakes the server the moment it is opened, (2) retries read requests on
// its own while it starts, and (3) tells the person what is happening.
//
// This file holds only the tiny shared "is the server waking up?" flag and the
// warm-up call. It imports nothing from the API client, so the API client can
// import it without a circular dependency.

type Listener = () => void;

let waiting = 0;
let snapshot = false;
const listeners = new Set<Listener>();

function emit() {
  const next = waiting > 0;
  if (next !== snapshot) {
    snapshot = next;
    listeners.forEach((l) => l());
  }
}

export function beginWaking(): void {
  waiting += 1;
  emit();
}

export function endWaking(): void {
  waiting = Math.max(0, waiting - 1);
  emit();
}

export function subscribeWaking(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isWaking(): boolean {
  return snapshot;
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Turns the API base ("https://host/api/v1") into the host's health page.
export function healthUrlFor(apiBase: string): string | null {
  try {
    return new URL(apiBase).origin + "/health";
  } catch {
    return null;
  }
}

let warming = false;

// Calls the health page until the server answers. The banner only appears if the
// answer takes longer than a few seconds, so a server that is already awake shows
// nothing at all. Gives up quietly after about a minute and a half.
export async function warmServer(healthUrl: string): Promise<void> {
  if (typeof window === "undefined" || warming) return;
  warming = true;
  let shown = false;
  const timer = window.setTimeout(() => {
    shown = true;
    beginWaking();
  }, 4000);
  try {
    for (let attempt = 0; attempt < 16; attempt++) {
      const controller = new AbortController();
      const abort = window.setTimeout(() => controller.abort(), 25000);
      try {
        const res = await fetch(healthUrl, { cache: "no-store", signal: controller.signal });
        if (res.ok) return;
      } catch {
        // asleep, starting, or briefly unreachable — try again below
      } finally {
        window.clearTimeout(abort);
      }
      await sleep(4000);
    }
  } finally {
    window.clearTimeout(timer);
    if (shown) endWaking();
    warming = false;
  }
}
