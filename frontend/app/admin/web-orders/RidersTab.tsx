"use client";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { Bike, Printer } from "lucide-react";
import { type WebOrder, stage, when } from "./types";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** A one-page note the rider carries: where to go, who to call, what is in the parcel. */
function printRiderNote(o: WebOrder) {
    const w = window.open("", "_blank", "width=720,height=900");
    if (!w) { toast.error("Your browser blocked the print window. Allow pop-ups for this site and try again."); return; }
    const rows = o.items.map((i) => `<tr><td>${esc(i.name)}${i.part_number ? `<br><small>${esc(i.part_number)}</small>` : ""}</td><td style="text-align:right">${i.quantity}</td></tr>`).join("");
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Rider note ${esc(o.reference)}</title>
<style>body{font-family:Arial,sans-serif;max-width:640px;margin:24px auto;color:#111}h1{margin:0 0 4px;font-size:22px}
.box{border:2px solid #111;border-radius:8px;padding:12px 14px;margin:14px 0}.big{font-size:20px;font-weight:700}
table{width:100%;border-collapse:collapse}td,th{padding:6px 4px;border-bottom:1px solid #ccc;text-align:left}small{color:#555}
.sig{margin-top:36px;display:flex;gap:24px}.sig div{flex:1;border-top:1px solid #111;padding-top:4px;font-size:12px}</style></head><body>
<h1>Rider note</h1><div>Order <b>${esc(o.reference)}</b> · ${esc(when(o.created_at))}</div>
<div class="box"><div>Deliver to</div><div class="big">${esc(o.customer_name)}${o.company ? ` · ${esc(o.company)}` : ""}</div>
<div class="big">${esc(o.phone)}</div><div>${esc(o.delivery || "Address not given: call the customer")}</div></div>
<div class="box"><div>Rider</div><div class="big">${esc(o.rider_name || "Not assigned yet")}${o.rider_phone ? ` · ${esc(o.rider_phone)}` : ""}</div>
${o.rider_note ? `<div>${esc(o.rider_note)}</div>` : ""}</div>
${o.notes ? `<div class="box"><div>Customer notes</div><div>${esc(o.notes)}</div></div>` : ""}
<table><tr><th>Part</th><th style="text-align:right">Qty</th></tr>${rows}</table>
<div class="sig"><div>Rider signature</div><div>Customer signature</div></div>
<script>window.onload=function(){window.print()}</script></body></html>`);
    w.document.close();
}

// Orders going out by bike: assign a rider, print the rider's note, mark them sent and received.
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

    if (bikes.length === 0) {
        return (
            <div className="admin-card p-8 text-center">
                <Bike className="mx-auto text-gray-400" size={28} aria-hidden />
                <p className="mt-2 font-semibold text-gray-800">No deliveries by bike right now.</p>
                <p className="mt-1 text-sm text-gray-500">When a customer picks &ldquo;Send by bike&rdquo; and the order is created, it shows up here so you can assign a rider and print the rider&apos;s note.</p>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            {bikes.map((o) => {
                const e = edits[o.id] ?? { name: o.rider_name ?? "", phone: o.rider_phone ?? "", note: o.rider_note ?? "" };
                const set = (patch: Partial<typeof e>) => setEdits((all) => ({ ...all, [o.id]: { ...e, ...patch } }));
                const sent = stage(o.status) === 3;
                return (
                    <div key={o.id} className="admin-card space-y-3 p-5 text-sm">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <p className="font-bold text-gray-900">{o.reference} · {o.customer_name}</p>
                                <p className="text-gray-600">{o.phone} · {o.delivery || "No address given"}</p>
                            </div>
                            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${sent ? "bg-blue-50 text-blue-700" : "bg-gray-100 text-gray-700"}`}>{sent ? "On the road" : "Waiting to go out"}</span>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-3">
                            <label className="text-xs font-semibold text-gray-600">Rider name
                                <input value={e.name} onChange={(ev) => set({ name: ev.target.value })} maxLength={120} className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-normal text-gray-900" />
                            </label>
                            <label className="text-xs font-semibold text-gray-600">Rider phone
                                <input value={e.phone} onChange={(ev) => set({ phone: ev.target.value })} maxLength={30} inputMode="tel" className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-normal text-gray-900" />
                            </label>
                            <label className="text-xs font-semibold text-gray-600">Note for the rider
                                <input value={e.note} onChange={(ev) => set({ note: ev.target.value })} maxLength={500} className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-normal text-gray-900" />
                            </label>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                onClick={() => save.mutate({ id: o.id, body: { rider_name: e.name, rider_phone: e.phone, rider_note: e.note } })}
                                disabled={save.isPending}
                                className="glass-btn text-sm"
                            >
                                Save rider
                            </button>
                            <button onClick={() => printRiderNote({ ...o, rider_name: e.name, rider_phone: e.phone, rider_note: e.note })} className="glass-btn text-sm">
                                <Printer size={14} aria-hidden /> Print rider&apos;s note
                            </button>
                            {!sent ? (
                                <button
                                    onClick={() => save.mutate({ id: o.id, body: { status: "dispatched", rider_name: e.name, rider_phone: e.phone, rider_note: e.note } })}
                                    disabled={save.isPending || stage(o.status) < 2 || !e.name.trim()}
                                    title={stage(o.status) < 2 ? "Finish packaging first (Orders tab)" : !e.name.trim() ? "Enter the rider's name first" : undefined}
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
                    </div>
                );
            })}
        </div>
    );
}
