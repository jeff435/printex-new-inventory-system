export type Status =
    | "new" | "created" | "packaging" | "dispatched" | "delivered" | "cancelled"
    | "contacted" | "quoted" | "closed"; // the last three are older orders from before the new steps

export type WebOrder = {
    id: string;
    reference: string;
    status: Status;
    created_at: string;
    customer_name: string;
    phone: string;
    email: string | null;
    company: string | null;
    delivery: string | null;
    delivery_county?: string | null;
    delivery_city?: string | null;
    delivery_area?: string | null;
    delivery_landmark?: string | null;
    paid_amount?: number | null;
    paid_method?: string | null;
    paid_note?: string | null;
    paid_at?: string | null;
    delivery_lat?: number | null;
    delivery_lng?: number | null;
    notes: string | null;
    delivery_method: "pickup" | "bike";
    claimed_by: string | null;
    rider_name: string | null;
    rider_phone: string | null;
    rider_note: string | null;
    dispatched_at: string | null;
    delivered_at: string | null;
    items: { name: string; part_number: string | null; quantity: number }[];
};

/** Which of the five steps an order is at: 0 received … 4 received by the customer. -1 = cancelled. */
export function stage(status: Status): number {
    switch (status) {
        case "new": return 0;
        case "created": case "contacted": case "quoted": return 1;
        case "packaging": return 2;
        case "dispatched": return 3;
        case "delivered": case "closed": return 4;
        default: return -1;
    }
}

export function stageLabels(method: "pickup" | "bike"): string[] {
    return method === "bike"
        ? ["Order received", "Order created", "Packaging", "Sent by bike", "Received"]
        : ["Order received", "Order created", "Packaging", "Ready for pickup", "Collected"];
}

/** The one button that moves an order to its next step. */
export function nextAction(o: WebOrder): { to: Status; label: string } | null {
    const s = stage(o.status);
    if (s === 0) return { to: "created", label: "Create order" };
    if (s === 1) return { to: "packaging", label: "Start packaging" };
    if (s === 2) return { to: "dispatched", label: o.delivery_method === "bike" ? "Send by bike" : "Ready for pickup" };
    if (s === 3) return { to: "delivered", label: o.delivery_method === "bike" ? "Mark as received" : "Mark as collected" };
    return null;
}

export const PAY_NAMES: Record<string, string> = { cash: "Cash", mpesa: "M-Pesa", bank: "Bank transfer", card: "Card", other: "Other", not_paid: "Not paid yet" };

/** True once the money was received and confirmed (by the rider or by staff). */
export const isPaid = (o: WebOrder): boolean => !!o.paid_at && !!o.paid_method && o.paid_method !== "not_paid";

/** Finished (collected / received) and paid: shown with a green tick everywhere. */
export const isCollectedAndPaid = (o: WebOrder): boolean => stage(o.status) === 4 && isPaid(o);

export const when = (iso: string) => new Date(iso).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });

/** The last nine digits, so 0712 345 678 and +254 712 345 678 are the same customer. */
export const phoneKey = (phone: string) => phone.replace(/\D/g, "").slice(-9);

export type Rider = { id: string; name: string; phone: string };

/** A phone number the way WhatsApp wants it: digits only, with Kenya's 254 in front. */
export function waNumber(phone: string): string {
    const d = phone.replace(/\D/g, "");
    if (d.startsWith("254")) return d;
    if (d.startsWith("0")) return "254" + d.slice(1);
    return d.length <= 9 ? "254" + d : d;
}

/** Minutes since an ISO time, as "25 min" or "1 h 05 min". */
export function since(iso: string | null): string {
    if (!iso) return "";
    const m = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join("") || "?";