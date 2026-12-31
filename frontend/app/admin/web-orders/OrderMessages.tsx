"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { CheckCircle2, Check, ChevronDown, ChevronUp, Download, Eye, FileSpreadsheet, Mail, MessageCircle, Printer, Send } from "lucide-react";
import { type WebOrder, PAY_NAMES, isCollectedAndPaid, isPaid, stage, when, waNumber } from "./types";

type Kind = "received" | "created" | "packaging" | "dispatched" | "delivered" | "paid";
type LogRow = { kind: Kind; channel: "email" | "whatsapp"; to: string | null; ok: boolean; by: string | null; auto: boolean; at: string };
type Info = {
    email_connected: boolean;
    current: Kind;
    email: string | null;
    log: LogRow[];
    texts: Record<Kind, { subject: string; text: string; badge: string }>;
};

const message = (err: any, fallback: string): string => {
    const d = err?.response?.data;
    return (typeof d?.detail === "string" && d.detail) || (typeof d?.message === "string" && d.message) || fallback;
};

function labels(o: WebOrder): { kind: Kind; label: string }[] {
    const bike = o.delivery_method === "bike";
    return [
        { kind: "received", label: "Order received" },
        { kind: "created", label: "Order created" },
        { kind: "packaging", label: "Packaging" },
        { kind: "dispatched", label: bike ? "Sent by bike" : "Ready for pickup" },
        { kind: "delivered", label: bike ? "Received" : "Collected" },
        { kind: "paid", label: bike ? "Received and paid (full receipt)" : "Collected and paid (full receipt)" },
    ];
}

/** The status email needs to be connected once. This shows the three steps until it is. */
export function EmailBanner() {
    const status = useQuery({
        queryKey: ["email-status"],
        queryFn: () => api.get("/web-orders/email/status").then((r) => r.data as { connected: boolean; via: string | null; from: string }),
        staleTime: 60_000,
        retry: 1,
    });
    const [to, setTo] = useState("");
    const test = useMutation({
        mutationFn: () => api.post("/web-orders/email/test", { to: to.trim() }),
        onSuccess: () => toast.success("Test email sent. Check that inbox (and the spam folder)."),
        onError: (e: any) => toast.error(message(e, "The test email could not be sent.")),
    });
    if (!status.data) return null;
    if (status.data.connected) {
        return (
            <details className="rounded-xl border border-green-200 bg-green-50 px-4 py-2 text-sm text-green-800">
                <summary className="cursor-pointer font-semibold"><CheckCircle2 size={14} className="mr-1 inline" aria-hidden />Email is connected. Customers get an email at every step.</summary>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input value={to} onChange={(e) => setTo(e.target.value)} type="email" placeholder="Send a test to this email" aria-label="Email for the test" className="min-w-[14rem] flex-1 rounded-lg border border-green-300 bg-white px-3 py-1.5 text-sm text-gray-900" />
                    <button onClick={() => test.mutate()} disabled={test.isPending || !to.includes("@")} className="rounded-lg bg-green-700 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">{test.isPending ? "Sending…" : "Send test email"}</button>
                </div>
            </details>
        );
    }
    return (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-bold">Email is not connected yet, so no email can be sent.</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
                <li>Sign in to the Printex Gmail. Open Google Account, Security, turn on 2-Step Verification, then search for “App passwords” and create one named Printex. Copy the 16 letters.</li>
                <li>In Vercel (this website’s project), Settings, Environment Variables, add <b>GMAIL_USER</b> (the Gmail address), <b>GMAIL_APP_PASSWORD</b> (the 16 letters) and <b>MAIL_RELAY_SECRET</b> (any long random text). Then redeploy.</li>
                <li>In Render (the server), Environment, add <b>MAIL_RELAY_URL</b> = this website’s address followed by /api/mail-relay, and the same <b>MAIL_RELAY_SECRET</b>. Save.</li>
            </ol>
            <p className="mt-2">When done, this box turns green and you can send a test email.</p>
        </div>
    );
}

async function fetchFile(id: string, kind: "pdf" | "xlsx"): Promise<Blob> {
    const res = await api.get(`/web-orders/${id}/receipt.${kind}`, { responseType: "blob" });
    return res.data as Blob;
}

export default function OrderMessages({ order }: { order: WebOrder }) {
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [emailTo, setEmailTo] = useState("");
    const [amount, setAmount] = useState("");
    const [method, setMethod] = useState<"cash" | "mpesa" | "bank" | "card" | "other">("mpesa");
    const [reference, setReference] = useState("");
    const [busy, setBusy] = useState<string | null>(null);

    const info = useQuery({
        queryKey: ["order-messages", order.id],
        queryFn: () => api.get(`/web-orders/${order.id}/messages`).then((r) => r.data as Info),
        enabled: open,
        retry: 1,
    });
    const refresh = () => {
        queryClient.invalidateQueries({ queryKey: ["order-messages", order.id] });
        queryClient.invalidateQueries({ queryKey: ["web-orders"] });
    };

    const send = useMutation({
        mutationFn: (kind: Kind) => api.post(`/web-orders/${order.id}/send`, { kind, ...(emailTo.trim() ? { to: emailTo.trim() } : {}) }).then((r) => r.data as { to?: string }),
        onSuccess: (d) => { toast.success(`Email sent to ${d.to ?? "the customer"}`); refresh(); },
        onError: (e: any) => toast.error(message(e, "The email could not be sent.")),
    });
    const pay = useMutation({
        mutationFn: () => api.post(`/web-orders/${order.id}/payment`, { amount_kes: Number(amount), method, reference: reference.trim() || undefined }),
        onSuccess: () => { toast.success("Payment confirmed"); setAmount(""); setReference(""); refresh(); },
        onError: (e: any) => toast.error(message(e, "Could not save the payment.")),
    });

    const whatsapp = (kind: Kind) => {
        const t = info.data?.texts?.[kind]?.text;
        if (!t) return;
        window.open(`https://wa.me/${waNumber(order.phone)}?text=${encodeURIComponent(t)}`, "_blank", "noopener,noreferrer");
        api.post(`/web-orders/${order.id}/whatsapp-opened`, { kind }).then(refresh).catch(() => undefined);
    };

    const run = async (what: "preview" | "print" | "pdf" | "xlsx") => {
        setBusy(what);
        const tab = what === "preview" ? window.open("", "_blank") : null;   // opened first so the browser does not block it
        try {
            const blob = await fetchFile(order.id, what === "xlsx" ? "xlsx" : "pdf");
            const url = URL.createObjectURL(blob);
            if (what === "preview") {
                if (tab) tab.location.href = url; else window.open(url, "_blank");
            } else if (what === "print") {
                const frame = document.createElement("iframe");
                frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
                frame.src = url;
                frame.onload = () => { try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(url, "_blank"); } };
                document.body.appendChild(frame);
                setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 120_000);
            } else {
                const a = document.createElement("a");
                a.href = url;
                a.download = `Printex-${order.reference}.${what === "xlsx" ? "xlsx" : "pdf"}`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 30_000);
            }
        } catch (e) {
            tab?.close();
            toast.error(message(e, "Could not get the receipt. Try again."));
        } finally {
            setBusy(null);
        }
    };

    const rows = labels(order);
    const at = stage(order.status);
    const paid = isPaid(order);
    const cancelled = at === -1;
    const lastOk = (kind: Kind, channel: "email" | "whatsapp") => info.data?.log.find((l) => l.kind === kind && l.channel === channel && l.ok);

    return (
        <div className="rounded-xl border border-gray-200 bg-gray-50/60">
            <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm font-bold text-gray-800">
                <span className="inline-flex items-center gap-2"><Mail size={15} aria-hidden /> Messages and receipt{isCollectedAndPaid(order) && <span className="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-bold text-green-700">Collected and paid</span>}</span>
                {open ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
            </button>

            {open && (
                <div className="space-y-4 border-t border-gray-200 p-4">
                    <div>
                        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-gray-500">The receipt</p>
                        <div className="flex flex-wrap gap-2">
                            {([["preview", "Preview", Eye], ["print", "Print", Printer], ["pdf", "Download PDF", Download], ["xlsx", "Excel", FileSpreadsheet]] as const).map(([id, label, Icon]) => (
                                <button key={id} onClick={() => run(id)} disabled={busy !== null} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-800 hover:bg-gray-100 disabled:opacity-50">
                                    <Icon size={14} aria-hidden /> {busy === id ? "Please wait…" : label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {info.isLoading && <p className="text-sm text-gray-500">Loading…</p>}
                    {info.isError && <p className="text-sm text-red-600">Could not load the messages. <button onClick={() => info.refetch()} className="underline">Try again</button></p>}

                    {info.data && (
                        <>
                            {!info.data.email_connected && <p className="rounded-lg bg-amber-50 p-2.5 text-sm text-amber-900">Email is not connected yet. Follow the yellow box at the top of the Orders page. WhatsApp works already.</p>}
                            <div>
                                <label className="text-xs font-bold uppercase tracking-wide text-gray-500" htmlFor={`to-${order.id}`}>Send email to</label>
                                <input id={`to-${order.id}`} value={emailTo} onChange={(e) => setEmailTo(e.target.value)} type="email" placeholder={order.email || "Type the company or customer email"} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm" />
                                <p className="mt-1 text-xs text-gray-500">Leave empty to use {order.email ? order.email : "the order’s email (there is none, so type one)"}. WhatsApp goes to {order.phone}.</p>
                            </div>

                            <ul className="space-y-2">
                                {rows.filter((r) => r.kind !== "paid" || paid).map((r) => {
                                    const mail = lastOk(r.kind, "email");
                                    const wa = lastOk(r.kind, "whatsapp");
                                    const current = info.data!.current === r.kind;
                                    const stepNo = ["received", "created", "packaging", "dispatched", "delivered", "paid"].indexOf(r.kind);
                                    const reached = r.kind === "paid" ? paid : at >= Math.min(stepNo, 4);
                                    return (
                                        <li key={r.kind} className={`rounded-lg border bg-white p-3 ${current ? "border-[#ff3d00]/50" : "border-gray-200"}`}>
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <p className={`text-sm font-semibold ${reached ? "text-gray-900" : "text-gray-400"}`}>{reached && <Check size={13} className="mr-1 inline text-green-600" aria-hidden />}{r.label}{current && <span className="ml-2 rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-bold text-orange-700">Now</span>}</p>
                                                <div className="flex flex-wrap gap-2">
                                                    <button onClick={() => send.mutate(r.kind)} disabled={send.isPending || cancelled} className="inline-flex items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"><Send size={12} aria-hidden /> {mail ? "Email again" : "Email"}</button>
                                                    <button onClick={() => whatsapp(r.kind)} disabled={cancelled} className="inline-flex items-center gap-1.5 rounded-lg bg-[#25D366] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"><MessageCircle size={12} aria-hidden /> {wa ? "WhatsApp again" : "WhatsApp"}</button>
                                                </div>
                                            </div>
                                            {(mail || wa) && (
                                                <p className="mt-1.5 flex flex-wrap gap-x-4 text-xs text-green-700">
                                                    {mail && <span><Check size={11} className="mr-0.5 inline" aria-hidden />Emailed {mail.to} · {when(mail.at)}{mail.auto ? " (automatic)" : mail.by ? ` by ${mail.by}` : ""}</span>}
                                                    {wa && <span><Check size={11} className="mr-0.5 inline" aria-hidden />WhatsApp opened · {when(wa.at)}{wa.by ? ` by ${wa.by}` : ""}</span>}
                                                </p>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                            <p className="text-xs text-gray-500">The email goes out by itself at each step once email is connected. Every email carries the receipt as a PDF attachment. WhatsApp opens with the message and a link that opens the PDF receipt straight away: press Send there. (Sending without pressing Send needs the WhatsApp Business service.)</p>
                        </>
                    )}

                    {!cancelled && (
                        <div className="rounded-lg border border-gray-200 bg-white p-3">
                            <p className="text-sm font-bold text-gray-800">Payment</p>
                            {paid ? (
                                <p className="mt-1 text-sm font-semibold text-green-700"><CheckCircle2 size={15} className="mr-1 inline" aria-hidden />Paid: KES {((order.paid_amount ?? 0) / 100).toLocaleString("en-KE")} by {PAY_NAMES[order.paid_method ?? ""] ?? order.paid_method}{order.paid_note ? ` (${order.paid_note})` : ""}</p>
                            ) : (
                                <p className="mt-1 text-xs text-gray-500">Pay on delivery or collection. Cash, M-Pesa, bank or card all count. Confirm here once the money is received.</p>
                            )}
                            {!paid && (
                                <div className="mt-2 grid gap-2 sm:grid-cols-4">
                                    <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="Amount (KES)" aria-label="Amount received in shillings" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                                    <select value={method} onChange={(e) => setMethod(e.target.value as typeof method)} aria-label="How it was paid" className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                                        <option value="mpesa">M-Pesa</option><option value="cash">Cash</option><option value="bank">Bank transfer</option><option value="card">Card</option><option value="other">Other</option>
                                    </select>
                                    <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="M-Pesa code / reference" aria-label="Payment reference" maxLength={100} className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                                    <button onClick={() => pay.mutate()} disabled={pay.isPending || !(Number(amount) > 0)} className="rounded-lg bg-green-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">{pay.isPending ? "Saving…" : "Confirm payment received"}</button>
                                </div>
                            )}
                            {!paid && at < 4 && <p className="mt-2 text-xs text-gray-500">The full “collected and paid” receipt is emailed when the order is also marked {order.delivery_method === "bike" ? "received" : "collected"}.</p>}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
