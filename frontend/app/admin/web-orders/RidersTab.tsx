"use client";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { Bike, MessageCircle, Phone, Plus, Printer, Trash2 } from "lucide-react";
import { type WebOrder, stage, waNumber, when } from "./types";
import RiderFields, { useRiders } from "./RiderFields";
import RiderTracker from "./RiderTracker";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
const tel = (p: string) => `tel:${p.replace(/[^\d+]/g, "")}`;

/** A one-page note the rider carries: where to go, who to call (tap-to-call on a phone), what is in the parcel. */
function printRiderNote(o: WebOrder) {
    const w = window.open("", "_blank", "width=720,height=900");
    if (!w) { toast.error("Your browser blocked the print window. Allow pop-ups for this site and try again."); return; }
    const rows = o.items.map((i) => `<tr><td>${esc(i.name)}${i.part_number ? `<br><small>${esc(i.part_number)}</small>` : ""}</td><td style="text-align:right">${i.quantity}</td></tr>`).join("");
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Rider note ${esc(o.reference)}</title>
<style>body{font-family:Arial,sans-serif;max-width:640px;margin:24px auto;color:#111}h1{margin:0 0 4px;font-size:22px}
.box{border:2px solid #111;border-radius:8px;padding:12px 14px;margin:14px 0}.big{font-size:20px;font-weight:700}
table{width:100%;border-collapse:collapse}td,th{padding:6px 4px;border-bottom:1px solid #ccc;text-align:left}small{color:#555}
a{color:#111;text-decoration:none}.sig{margin-top:36px;display:flex;gap:24px}.sig div{flex:1;border-top:1px solid #111;padding-top:4px;font-size:12px}</style></head><body>
<h1>Rider note</h1><div>Order <b>${esc(o.reference)}</b> · ${esc(when(o.created_at))}</div>
<div class="box"><div>Deliver to</div><div class="big">${esc(o.customer_name)}${o.company ? ` · ${esc(o.company)}` : ""}</div>
<div class="big">Call the customer: <a href="${esc(tel(o.phone))}">${esc(o.phone)}</a></div><div>${esc(o.delivery || "Address not given: call the customer")}</div></div>
<div class="box"><div>Rider</div><div class="big">${esc(o.rider_name || "Not assigned yet")}${o.rider_phone ? ` · ${esc(o.rider_phone)}` : ""}</div>
${o.rider_note ? `<div>${esc(o.rider_note)}</div>` : ""}</div>
${o.notes ? `<div class="box"><div>Customer notes</div><div>${esc(o.notes)}</div></div>` : ""}
<table><tr><th>Part</th><th style="text-align:right">Qty</th></tr>${rows}</table>
<div class="sig"><div>Rider signature</div><div>Customer signature</div></div>
<script>window.onload=function(){window.print()}</script></body></html>`);
    w.document.close();
}

/** The same job as text, ready to send to the rider on WhatsApp. */
function jobText(o: WebOrder, note: string): string {
    const parts = o.items.map((i) => `- ${i.quantity} x ${i.name}${i.part_number ? ` (${i.part_number})` : ""}`).join("\n");
    return `Printex delivery ${o.reference}\nCustomer: ${o.customer_name}${o.company ? `, ${o.company}` : ""}\nCall: ${o.phone}\nAddress: ${o.delivery || "not given, call the customer"}\n${note ? `Note: ${note}\n` : ""}Parcel:\n${parts}`;
}

function Roster() {
    const queryClient = useQueryClient();
    const { data: riders = [], isLoading } = useRiders();
    const [name, setName] = useState("");
    const [phone, setPhone] = useState("");
    const add = useMutation({
        mutationFn: () => api.post("/web-orders/riders", { name: name.trim(), phone: phone.trim() }),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["web-riders"] }); setName(""); setPhone(""); toast.success("Rider saved"); },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not save the rider. Check the name and phone."),
    });
    const remove = useMutation({
        mutationFn: (id: string) => api.delete(`/web-orders/riders/${id}`),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["web-riders"] }); toast.success("Rider removed"); },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not remove the rider. Try again."),
    });
    const why = name.trim().length < 2 ? "Enter the rider's name" : phone.replace(/\D/g, "").length < 7 ? "Enter the rider's phone number" : "";

    return (
        <section className="admin-card space-y-3 p-5" aria-labelledby="riders-h">
            <div>
                <h2 id="riders-h" className="font-bold text-gray-900">Our riders</h2>
                <p className="text-sm text-gray-500">Save each rider once. Then pick them from the list on any order, print their note, or send them the job on WhatsApp.</p>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); if (!why) add.mutate(); }} className="flex flex-wrap items-end gap-2">
                <label className="text-xs font-semibold text-gray-600">Name
                    <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className="mt-1 block w-48 rounded-lg border border-gray-200 px-3 py-2 text-sm font-normal text-gray-900" />
                </label>
                <label className="text-xs font-semibold text-gray-600">Phone
                    <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} inputMode="tel" className="mt-1 block w-44 rounded-lg border border-gray-200 px-3 py-2 text-sm font-normal text-gray-900" />
                </label>
                <button type="submit" disabled={add.isPending || Boolean(why)} title={why || undefined} className="rounded-xl bg-[#ff3d00] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"><Plus size={14} className="mr-1 inline" aria-hidden />Add rider</button>
                {why && <span className="pb-2 text-xs text-gray-500">{why}.</span>}
            </form>
            {isLoading ? <p className="text-sm text-gray-500">Loading riders…</p> : riders.length === 0 ? (
                <p className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">No riders saved yet. Add your first rider above.</p>
            ) : (
                <ul className="divide-y divide-gray-100 text-sm">
                    {riders.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                            <span><span className="font-semibold text-gray-900">{r.name}</span> <span className="text-gray-500">· {r.phone}</span></span>
                            <span className="flex items-center gap-1">
                                <a href={tel(r.phone)} className="glass-btn text-xs"><Phone size={12} aria-hidden /> Call</a>
                                <button
                                    onClick={() => { if (window.confirm(`Remove ${r.name} from the riders list? Past deliveries keep their name.`)) remove.mutate(r.id); }}
                                    aria-label={`Remove ${r.name}`} className="rounded-lg p-2 text-gray-400 hover:bg-red-50 hover:text-red-600"
                                ><Trash2 size={14} aria-hidden /></button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

// Orders going out by bike: pick a rider, print the rider's note or send the job on WhatsApp, mark sent and received.
export default function RidersTab({ orders }: { orders: WebOrder[] }) {
    const queryClient = useQueryClient();
    const bikes = orders.filter((o) => o.delivery_method === "bike" && stage(o.status) >= 1 && stage(o.status) <= 3);
    const [edits, setEdits] = useState<Record<string, { name: string; phone: string; note: string }>>({});

    const save = useMutation({
        mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api.patch(`/web-orders/${id}`, body).then((r) => r.data as WebOrder),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["web-orders"] });
            queryClient.invalidateQueries({ queryKey: ["web-orders-summary"] });
            toast.success("Saved");
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not save. Try again."),
    });

    return (
        <div className="space-y-4">
            <Roster />
            {bikes.length === 0 ? (
                <div className="admin-card p-8 text-center">
                    <Bike className="mx-auto text-gray-400" size={28} aria-hidden />
                    <p className="mt-2 font-semibold text-gray-800">No deliveries by bike right now.</p>
                    <p className="mt-1 text-sm text-gray-500">When a customer picks &ldquo;Send by bike&rdquo; and someone creates the order, it shows up here so you can choose a rider and print the rider&apos;s note.</p>
                </div>
            ) : bikes.map((o) => {
                const e = edits[o.id] ?? { name: o.rider_name ?? "", phone: o.rider_phone ?? "", note: o.rider_note ?? "" };
                const set = (patch: Partial<typeof e>) => setEdits((all) => ({ ...all, [o.id]: { ...e, ...patch } }));
                const sent = stage(o.status) === 3;
                const chosen = e.name.trim() !== "";
                return (
                    <div key={o.id} className="admin-card space-y-3 p-5 text-sm">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <p className="font-bold text-gray-900">{o.reference} · {o.customer_name}</p>
                                <p className="text-gray-600"><a href={tel(o.phone)} className="text-blue-600 hover:underline">{o.phone}</a> · {o.delivery || "No address given"}</p>
                            </div>
                            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${sent ? "bg-blue-50 text-blue-700" : "bg-gray-100 text-gray-700"}`}>{sent ? "On the road" : "Waiting to go out"}</span>
                        </div>
                        <RiderFields value={e} onChange={set} />
                        <RiderTracker order={o} />
                        <div className="flex flex-wrap items-center gap-2">
                            <button onClick={() => save.mutate({ id: o.id, body: { rider_name: e.name, rider_phone: e.phone, rider_note: e.note } })} disabled={save.isPending || !chosen} title={!chosen ? "Choose the rider first" : undefined} className="glass-btn text-sm disabled:opacity-50">
                                Save rider
                            </button>
                            <button onClick={() => printRiderNote({ ...o, rider_name: e.name, rider_phone: e.phone, rider_note: e.note })} disabled={!chosen} title={!chosen ? "Choose the rider first" : undefined} className="glass-btn text-sm disabled:opacity-50">
                                <Printer size={14} aria-hidden /> Print rider&apos;s note
                            </button>
                            {chosen && e.phone.replace(/\D/g, "").length >= 7 && (
                                <a href={`https://wa.me/${waNumber(e.phone)}?text=${encodeURIComponent(jobText(o, e.note))}`} target="_blank" rel="noopener noreferrer" className="glass-btn text-sm">
                                    <MessageCircle size={14} aria-hidden /> Send job on WhatsApp
                                </a>
                            )}
                            {!sent ? (
                                <button
                                    onClick={() => save.mutate({ id: o.id, body: { status: "dispatched", rider_name: e.name, rider_phone: e.phone, rider_note: e.note } })}
                                    disabled={save.isPending || stage(o.status) < 2 || !chosen}
                                    title={stage(o.status) < 2 ? "Finish packaging first (Orders tab)" : !chosen ? "Choose the rider first" : undefined}
                                    className="rounded-xl bg-[#ff3d00] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
                                >
                                    Sent by bike
                                </button>
                            ) : (
                                <button onClick={() => save.mutate({ id: o.id, body: { status: "delivered" } })} disabled={save.isPending} className="rounded-xl bg-green-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
                                    Customer received it
                                </button>
                            )}
                        </div>
                        {stage(o.status) < 2 && <p className="text-xs text-gray-500">This order is not packed yet. Start packaging in the Orders tab, then it can go out.</p>}
                    </div>
                );
            })}
        </div>
    );
}
