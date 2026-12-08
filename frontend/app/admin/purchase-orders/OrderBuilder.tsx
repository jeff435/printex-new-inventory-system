"use client";
/**
 * Build a purchase order for one supplier, step by step:
 *   1. pick the supplier   2. pick the parts   3. create it.
 * Parts come from the low / out-of-stock list (the ones this supplier is
 * assigned come first) or from a search of the whole inventory. Creating it
 * saves a draft purchase — it then shows under Purchases & Expenses and in
 * "Orders by supplier" below.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Trash2, Check } from "lucide-react";
import toast from "react-hot-toast";
import { purchasesApi, suppliersApi } from "@/lib/api";
import PartThumb from "@/components/admin/PartThumb";
import { Card, SectionTitle, PartSearch, inputCls, nf, useSuppliers, useBranches } from "./shared";

type Line = { product: any; qty: string; cost: string };

export default function OrderBuilder({
    supplierId, setSupplierId, branchId, setBranchId, need,
}: {
    supplierId: string; setSupplierId: (v: string) => void;
    branchId: string; setBranchId: (v: string) => void;
    need: any[];
}) {
    const qc = useQueryClient();
    const suppliers = useSuppliers();
    const branches = useBranches();
    const tags = useQuery({ queryKey: ["supplier-tags"], queryFn: () => suppliersApi.allTags().then((r) => r.data) });

    const [lines, setLines] = useState<Record<string, Line>>({});
    const [notes, setNotes] = useState("");
    const [remember, setRemember] = useState(true);
    const [showAll, setShowAll] = useState(false);
    const [done, setDone] = useState<string | null>(null);

    const supplier = (suppliers.data ?? []).find((s) => s.id === supplierId);
    const tagMap = tags.data ?? {};
    const assigned = useMemo(() => need.filter((p) => (tagMap[p.product_id] ?? []).includes(supplierId)), [need, tagMap, supplierId]);
    const suggestions = showAll || assigned.length === 0 ? need : assigned;

    // Default the receiving branch once branches load.
    useEffect(() => {
        if (!branchId && branches.data?.length) setBranchId(branches.data[0].id);
    }, [branchId, branches.data, setBranchId]);

    const shortBy = (p: any) => Math.max((p.reorder_point ?? 0) - (p.quantity_on_hand ?? 0), 1);
    const asProduct = (p: any) => ({
        id: p.product_id ?? p.id, name: p.name, part_number: p.part_number, sku: p.sku, thumbnail_url: p.thumbnail_url,
    });

    function toggle(p: any) {
        const prod = asProduct(p);
        setLines((cur) => {
            const next = { ...cur };
            if (next[prod.id]) delete next[prod.id];
            else next[prod.id] = { product: prod, qty: String(p.reorder_point !== undefined ? shortBy(p) : 1), cost: "" };
            return next;
        });
        setDone(null);
    }
    function addFound(p: any) {
        setLines((cur) => (cur[p.id] ? cur : { ...cur, [p.id]: { product: asProduct(p), qty: "1", cost: "" } }));
        setDone(null);
    }
    function addAllSuggested() {
        setLines((cur) => {
            const next = { ...cur };
            suggestions.forEach((p) => { const id = p.product_id; if (!next[id]) next[id] = { product: asProduct(p), qty: String(shortBy(p)), cost: "" }; });
            return next;
        });
        setDone(null);
    }
    const setLine = (id: string, patch: Partial<Line>) => setLines((cur) => ({ ...cur, [id]: { ...cur[id], ...patch } }));

    const list = Object.values(lines);
    const valid = list.length > 0 && list.every((l) => parseInt(l.qty, 10) > 0);

    const create = useMutation({
        mutationFn: async () => {
            const res = await purchasesApi.create({
                supplier_id: supplierId, branch_id: branchId, notes: notes.trim() || null,
                items: list.map((l) => ({ product_id: l.product.id, quantity: parseInt(l.qty, 10), unit_cost: parseFloat(l.cost) || 0 })),
            });
            if (remember) {
                try { await suppliersApi.tagParts(supplierId, { product_ids: list.map((l) => l.product.id) }); } catch { /* the order is saved either way */ }
            }
            return res.data;
        },
        onSuccess: (po) => {
            qc.invalidateQueries({ queryKey: ["purchases"] });
            qc.invalidateQueries({ queryKey: ["supplier-tags"] });
            qc.invalidateQueries({ queryKey: ["supplier-tagged"] });
            toast.success(`${po.purchase_number} created for ${po.supplier_name ?? "the supplier"}`);
            setDone(po.purchase_number);
            setLines({}); setNotes("");
        },
        onError: (e: any) => toast.error(e?.response?.data?.detail || e?.response?.data?.message || "Couldn't create the purchase order"),
    });

    return (
        <Card>
            <SectionTitle step={1} title="Build a purchase order" hint="Pick who you are buying from, tick the parts, then create the order. It is saved as a draft until the goods arrive." />

            <div className="mt-4 grid gap-3 md:grid-cols-2">
                <label className="block">
                    <span className="mb-1 block text-xs font-semibold text-gray-600">Supplier</span>
                    <select value={supplierId} onChange={(e) => { setSupplierId(e.target.value); setShowAll(false); setDone(null); }} className={`${inputCls} w-full`}>
                        <option value="">Choose a supplier…</option>
                        {(suppliers.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                    {suppliers.data && suppliers.data.length === 0 && (
                        <span className="mt-1 block text-xs text-gray-500">No suppliers yet — add them on <Link href="/admin/purchases" className="font-semibold text-blue-600 underline">Purchases &amp; Expenses → Suppliers</Link>.</span>
                    )}
                </label>
                <label className="block">
                    <span className="mb-1 block text-xs font-semibold text-gray-600">Goods will be received at</span>
                    <select value={branchId} onChange={(e) => setBranchId(e.target.value)} className={`${inputCls} w-full`}>
                        {(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                </label>
            </div>

            {!supplierId ? (
                <p className="mt-5 rounded-2xl border border-dashed border-gray-200 px-4 py-6 text-center text-sm text-gray-500">
                    Choose a supplier to see the parts that need buying.
                </p>
            ) : (
                <>
                    {/* Suggestions */}
                    <div className="mt-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-sm font-semibold text-gray-900">
                                {showAll || assigned.length === 0 ? "Parts that need buying" : `Parts ${supplier?.name ?? "this supplier"} buys for us that need buying`}
                                <span className="ml-1.5 font-normal text-gray-400">({suggestions.length})</span>
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                                {assigned.length > 0 && need.length > assigned.length && (
                                    <button onClick={() => setShowAll((v) => !v)} className="rounded-full bg-gray-100 px-3 py-1.5 font-semibold text-gray-700 hover:bg-gray-200">
                                        {showAll ? `Only ${supplier?.name}'s parts` : `Show all ${need.length} parts to purchase`}
                                    </button>
                                )}
                                {suggestions.length > 0 && (
                                    <button onClick={addAllSuggested} className="rounded-full bg-gray-900 px-3 py-1.5 font-semibold text-white">Add all to order</button>
                                )}
                            </div>
                        </div>
                        {assigned.length === 0 && (
                            <p className="mt-1 text-xs text-gray-500">
                                No low/out-of-stock part is assigned to {supplier?.name ?? "this supplier"} yet, so every part that needs buying is shown.
                                Save their parts by code in "Which supplier buys which parts" below and they will appear here by themselves.
                            </p>
                        )}
                        <ul className="mt-3 grid max-h-72 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                            {suggestions.length === 0 && <li className="col-span-full py-6 text-center text-sm text-gray-400">Nothing needs buying right now.</li>}
                            {suggestions.map((p) => {
                                const on = !!lines[p.product_id];
                                return (
                                    <li key={p.product_id}>
                                        <button onClick={() => toggle(p)} className={`flex w-full items-center gap-3 rounded-2xl border px-3 py-2 text-left transition ${on ? "border-[#ff3d00] bg-[#ff3d00]/5" : "border-gray-200 hover:bg-gray-50"}`}>
                                            <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${on ? "border-[#ff3d00] bg-[#ff3d00] text-white" : "border-gray-300"}`}>{on && <Check size={13} />}</span>
                                            <PartThumb src={p.thumbnail_url} alt={p.name} className="h-10 w-10 rounded-lg" />
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate text-sm font-medium text-gray-900">{p.name}</span>
                                                <span className="block truncate font-mono text-[11px] text-gray-400">{p.part_number ?? p.sku}</span>
                                            </span>
                                            <span className="text-right text-[11px] leading-tight">
                                                <span className={`block font-semibold ${p.status === "out_of_stock" ? "text-red-600" : "text-amber-600"}`}>{p.status === "out_of_stock" ? "Out" : "Low"}</span>
                                                <span className="text-gray-400">need {nf.format(shortBy(p))}</span>
                                            </span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>

                    {/* Search the whole inventory */}
                    <div className="mt-5">
                        <p className="mb-1.5 text-sm font-semibold text-gray-900">Add any other part from the inventory</p>
                        <PartSearch onPick={addFound} placeholder="Type a part number or name, then pick it…" />
                    </div>

                    {/* Order lines */}
                    <div className="mt-5">
                        <p className="text-sm font-semibold text-gray-900">This order <span className="font-normal text-gray-400">({list.length} part{list.length === 1 ? "" : "s"})</span></p>
                        {list.length === 0 ? (
                            <p className="mt-2 rounded-2xl border border-dashed border-gray-200 px-4 py-5 text-center text-sm text-gray-500">Nothing added yet — tick parts above or search for one.</p>
                        ) : (
                            <ul className="mt-2 divide-y divide-gray-100">
                                {list.map((l) => (
                                    <li key={l.product.id} className="flex flex-wrap items-center gap-3 py-2.5">
                                        <PartThumb src={l.product.thumbnail_url} alt={l.product.name} className="h-11 w-11 rounded-xl" />
                                        <span className="min-w-[150px] flex-1">
                                            <span className="block truncate text-sm font-medium text-gray-900">{l.product.name}</span>
                                            <span className="block truncate font-mono text-[11px] text-gray-400">{l.product.part_number ?? l.product.sku}</span>
                                        </span>
                                        <label className="text-[11px] text-gray-500">Qty
                                            <input type="number" min="1" value={l.qty} onChange={(e) => setLine(l.product.id, { qty: e.target.value })} className={`${inputCls} ml-1.5 w-20 !py-1.5 text-center`} />
                                        </label>
                                        <label className="text-[11px] text-gray-500">Cost each (optional)
                                            <input type="number" min="0" step="0.01" value={l.cost} onChange={(e) => setLine(l.product.id, { cost: e.target.value })} placeholder="KES" className={`${inputCls} ml-1.5 w-28 !py-1.5`} />
                                        </label>
                                        <button onClick={() => toggle(l.product)} aria-label="Remove" className="rounded-full p-2 text-gray-400 hover:bg-red-50 hover:text-red-500"><Trash2 size={15} /></button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>

                    <div className="mt-4 grid gap-3 md:grid-cols-[1fr_auto] md:items-end">
                        <div className="space-y-2">
                            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Note for this order (optional)" className={`${inputCls} w-full`} />
                            <label className="flex items-center gap-2 text-xs text-gray-600">
                                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                                Remember these parts for {supplier?.name ?? "this supplier"} so they are suggested next time
                            </label>
                        </div>
                        <button
                            onClick={() => create.mutate()}
                            disabled={!valid || !branchId || create.isPending}
                            className="flex items-center justify-center gap-2 rounded-2xl bg-[#ff3d00] px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-[#ff3d00]/25 disabled:opacity-50"
                        >
                            {create.isPending ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Create purchase order
                        </button>
                    </div>
                    {done && (
                        <p className="mt-3 rounded-2xl bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">
                            <b>{done}</b> saved. Find it below under <b>Orders by supplier</b> (download it, then tick parts when they arrive) and in <Link href="/admin/purchases" className="font-semibold underline">Purchases &amp; Expenses</Link>.
                        </p>
                    )}
                </>
            )}
        </Card>
    );
}
