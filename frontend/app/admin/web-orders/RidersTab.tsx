"use client";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { Bike, CheckCircle2, KeyRound, Laptop, MapPin, Package, Phone, Plus, Printer, Radio, Smartphone, Tablet, Trash2, Users } from "lucide-react";
import { type WebOrder, stage, when } from "./types";
import RiderFields from "./RiderFields";
import RiderTracker from "./RiderTracker";
import RiderPortalCard from "./RiderPortalCard";
import { ago, deviceLabel, useRiderStatus } from "./riderData";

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

function Tile({ icon: Icon, label, value, tone }: { icon: React.ElementType; label: string; value: number; tone: string }) {
    return (
        <div className="flex items-center gap-3 rounded-3xl bg-white p-4 shadow-sm">
            <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${tone}`}><Icon size={20} aria-hidden /></span>
            <span><span className="block text-2xl font-extrabold leading-none text-gray-900">{value}</span><span className="text-xs font-semibold text-gray-500">{label}</span></span>
        </div>
    );
}

/** The numbers at the top: riders signed up, online right now, deliveries waiting for a rider, on the road, delivered today. */
function Tiles({ orders }: { orders: WebOrder[] }) {
    const { data: riders = [] } = useRiderStatus();
    const bikes = orders.filter((o) => o.delivery_method === "bike");
    const today = new Date().toDateString();
    return (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="rider-tiles">
            <Tile icon={Users} label="Riders signed up" value={riders.filter((r) => r.registered).length} tone="bg-gray-100 text-gray-700" />
            <Tile icon={Radio} label="Online now" value={riders.filter((r) => r.online).length} tone="bg-green-100 text-green-700" />
            <Tile icon={Package} label="To send out" value={bikes.filter((o) => stage(o.status) >= 1 && stage(o.status) <= 2).length} tone="bg-amber-100 text-amber-700" />
            <Tile icon={Bike} label="On the road" value={bikes.filter((o) => stage(o.status) === 3).length} tone="bg-blue-100 text-blue-700" />
            <Tile icon={CheckCircle2} label="Delivered today" value={bikes.filter((o) => stage(o.status) === 4 && o.delivered_at && new Date(o.delivered_at).toDateString() === today).length} tone="bg-emerald-100 text-emerald-700" />
        </div>
    );
}

function Roster() {
    const queryClient = useQueryClient();
    const { data: riders = [], isLoading } = useRiderStatus();
    const [name, setName] = useState("");
    const [phone, setPhone] = useState("");
    const refresh = () => { queryClient.invalidateQueries({ queryKey: ["web-riders"] }); queryClient.invalidateQueries({ queryKey: ["rider-status"] }); };
    const add = useMutation({
        mutationFn: () => api.post("/web-orders/riders", { name: name.trim(), phone: phone.trim() }),
        onSuccess: () => { refresh(); setName(""); setPhone(""); toast.success("Rider saved"); },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not save the rider. Check the name and phone."),
    });
    const remove = useMutation({
        mutationFn: (id: string) => api.delete(`/web-orders/riders/${id}`),
        onSuccess: () => { refresh(); toast.success("Rider deleted"); },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not remove the rider. Try again."),
    });
    const reset = useMutation({
        mutationFn: (id: string) => api.post(`/web-orders/riders/${id}/reset-access`),
        onSuccess: () => { refresh(); toast.success("Access reset. The rider can create the account again."); },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not reset the access. Try again."),
    });
    const why = name.trim().length < 2 ? "Enter the rider's name" : phone.replace(/\D/g, "").length < 7 ? "Enter the rider's phone number" : "";

    return (
        <section className="admin-card space-y-3 p-5" aria-labelledby="riders-h">
            <div>
                <h2 id="riders-h" className="font-bold text-gray-900">Our riders</h2>
                <p className="text-sm text-gray-500">Riders appear here by themselves when they scan the QR code and sign up. You can also save a rider yourself. Then pick them on any order and the delivery shows on their phone.</p>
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
                <p className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">No riders yet. Show the QR code above to your first rider, or add one with the form.</p>
            ) : (
                <ul className="divide-y divide-gray-100 text-sm">
                    {riders.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                            <span className="min-w-0">
                                <span className="font-semibold text-gray-900">{r.name}</span> <span className="text-gray-500">· {r.phone}</span>
                                <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                                    {!r.registered ? (
                                        <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">Has not signed up on a phone yet</span>
                                    ) : r.online ? (
                                        <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 font-semibold text-green-800"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-green-600" aria-hidden /> Online</span>
                                    ) : (
                                        <span className="rounded-full bg-gray-100 px-2 py-0.5 font-semibold text-gray-600">Offline · last seen {ago(r.seconds_ago)}</span>
                                    )}
                                    {r.jobs > 0 && <span className="rounded-full bg-blue-100 px-2 py-0.5 font-semibold text-blue-800">{r.jobs} {r.jobs === 1 ? "delivery" : "deliveries"}</span>}
                                    {r.registered && r.device && (
                                        <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 font-semibold text-gray-700">
                                            {r.device === "computer" ? <Laptop size={11} aria-hidden /> : r.device === "tablet" ? <Tablet size={11} aria-hidden /> : <Smartphone size={11} aria-hidden />}
                                            {deviceLabel(r.device)}{r.platform ? ` · ${r.platform}` : ""}
                                        </span>
                                    )}
                                </span>
                            </span>
                            <span className="flex flex-wrap items-center gap-1">
                                {r.lat !== null && r.lng !== null && (
                                    <a href={`https://www.google.com/maps?q=${r.lat},${r.lng}`} target="_blank" rel="noopener noreferrer" className="glass-btn text-xs"><MapPin size={12} aria-hidden /> Where is {r.name.split(" ")[0]}?</a>
                                )}
                                <a href={tel(r.phone)} className="glass-btn text-xs"><Phone size={12} aria-hidden /> Call</a>
                                {r.registered && (
                                    <button
                                        onClick={() => { if (window.confirm(`Reset ${r.name}'s access? They are signed out and must create the account again (for a forgotten PIN or a lost phone).`)) reset.mutate(r.id); }}
                                        className="glass-btn text-xs"
                                    ><KeyRound size={12} aria-hidden /> Reset access</button>
                                )}
                                <button
                                    onClick={() => { if (window.confirm(`Delete ${r.name}? They are removed from the riders list and signed out on their phone. Past deliveries keep their name.`)) remove.mutate(r.id); }}
                                    aria-label={`Delete ${r.name}`} disabled={remove.isPending} className="inline-flex items-center gap-1 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"
                                ><Trash2 size={12} aria-hidden /> Delete</button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

// The riders dashboard: numbers, the QR code every rider scans, the riders (online or not), and the orders going out by bike
// with a rider chooser and a live map for each one.
export default function RidersTab({ orders }: { orders: WebOrder[] }) {
    const queryClient = useQueryClient();
    const bikes = orders.filter((o) => o.delivery_method === "bike" && stage(o.status) >= 1 && stage(o.status) <= 3);
    const [edits, setEdits] = useState<Record<string, { name: string; phone: string; note: string }>>({});

    const save = useMutation({
        mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api.patch(`/web-orders/${id}`, body).then((r) => r.data as WebOrder),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["web-orders"] });
            queryClient.invalidateQueries({ queryKey: ["web-orders-summary"] });
            queryClient.invalidateQueries({ queryKey: ["rider-status"] });
            queryClient.invalidateQueries({ queryKey: ["rider-tracking"] });
            toast.success("Saved");
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not save. Try again."),
    });

    return (
        <div className="space-y-4">
            <Tiles orders={orders} />
            <RiderPortalCard />
            <Roster />
            <h2 className="px-1 pt-1 text-lg font-bold text-gray-900">Deliveries by bike</h2>
            {bikes.length === 0 ? (
                <div className="admin-card p-8 text-center">
                    <Bike className="mx-auto text-gray-400" size={28} aria-hidden />
                    <p className="mt-2 font-semibold text-gray-800">No deliveries by bike right now.</p>
                    <p className="mt-1 text-sm text-gray-500">When a customer picks &ldquo;Send by bike&rdquo; and someone creates the order, it shows up here so you can choose a rider. It then appears on the rider&apos;s phone.</p>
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
                        <div className="flex flex-wrap items-center gap-2">
                            <button onClick={() => save.mutate({ id: o.id, body: { rider_name: e.name, rider_phone: e.phone, rider_note: e.note } })} disabled={save.isPending || !chosen} title={!chosen ? "Choose the rider first" : undefined} className="rounded-xl bg-[#14151a] px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
                                Give to this rider
                            </button>
                            <button onClick={() => printRiderNote({ ...o, rider_name: e.name, rider_phone: e.phone, rider_note: e.note })} disabled={!chosen} title={!chosen ? "Choose the rider first" : undefined} className="glass-btn text-sm disabled:opacity-50">
                                <Printer size={14} aria-hidden /> Print rider&apos;s note
                            </button>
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
                        <RiderTracker order={o} />
                    </div>
                );
            })}
        </div>
    );
}
