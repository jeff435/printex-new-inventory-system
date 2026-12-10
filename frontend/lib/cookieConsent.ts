export type CookieCategory = "functional" | "analytics" | "marketing";

export interface CookieConsent {
    functional: true; // always on — required for the app to work (auth, cart, branch prefs)
    analytics: boolean;
    marketing: boolean;
    decidedAt: string; // ISO timestamp
}

const KEY = "printex_cookie_consent";
const CONSENT_EVENT = "printex-cookie-consent-changed";
const OPEN_EVENT = "printex-cookie-settings-open";
const ONE_YEAR = 60 * 60 * 24 * 365; // seconds

export const DEFAULT_CONSENT: CookieConsent = {
    functional: true,
    analytics: false,
    marketing: false,
    decidedAt: "",
};

// The choice is kept in a first-party cookie, with a copy in local storage so it
// survives if the browser clears one of them. We only ask again if both are gone.
function readCookie(): string | null {
    const found = document.cookie.split("; ").find((c) => c.startsWith(`${KEY}=`));
    if (!found) return null;
    try {
        return decodeURIComponent(found.slice(KEY.length + 1));
    } catch {
        return null;
    }
}

function writeCookie(value: string) {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${KEY}=${encodeURIComponent(value)}; Max-Age=${ONE_YEAR}; Path=/; SameSite=Lax${secure}`;
}

function readStored(): string | null {
    try {
        return localStorage.getItem(KEY);
    } catch {
        return null; // storage blocked: the cookie still works
    }
}

function writeStored(value: string) {
    try {
        localStorage.setItem(KEY, value);
    } catch {
        /* storage blocked: the cookie still works */
    }
}

function parse(raw: string | null): CookieConsent | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return null;
        return { ...DEFAULT_CONSENT, ...parsed, functional: true };
    } catch {
        return null;
    }
}

export function getConsent(): CookieConsent | null {
    if (typeof window === "undefined") return null;
    const cookie = readCookie(), stored = readStored();
    const consent = parse(cookie) ?? parse(stored);
    // Put back whichever copy is missing (this also moves older saved choices into the cookie).
    if (consent) {
        const raw = JSON.stringify(consent);
        if (!parse(cookie)) writeCookie(raw);
        if (!parse(stored)) writeStored(raw);
    }
    return consent;
}

export function setConsent(consent: Omit<CookieConsent, "functional" | "decidedAt">) {
    if (typeof window === "undefined") return;
    const full: CookieConsent = {
        functional: true,
        analytics: consent.analytics,
        marketing: consent.marketing,
        decidedAt: new Date().toISOString(),
    };
    const raw = JSON.stringify(full);
    writeCookie(raw);
    writeStored(raw);
    window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: full }));
}

export function hasDecided(): boolean {
    return getConsent() !== null;
}

export function onConsentChange(cb: (consent: CookieConsent) => void) {
    if (typeof window === "undefined") return () => { };
    const handler = (e: Event) => cb((e as CustomEvent<CookieConsent>).detail);
    window.addEventListener(CONSENT_EVENT, handler);
    return () => window.removeEventListener(CONSENT_EVENT, handler);
}

/** Opens the cookie choices again, from a "Cookie settings" button. */
export function openCookieSettings() {
    window.dispatchEvent(new Event(OPEN_EVENT));
}

export function onOpenCookieSettings(cb: () => void) {
    window.addEventListener(OPEN_EVENT, cb);
    return () => window.removeEventListener(OPEN_EVENT, cb);
}
