"use client";
/**
 * Inventory analytics — what has NOT been filled in yet: selling price (KSh),
 * buying price (USD) and part number. Shows how much is missing, which
 * categories it sits in, the parts themselves (each with a box to fill the value
 * in), and what the stock is worth per category, selling against cost.
 *
 * A secretary's data has no prices or costs in it, so they get the part-number
 * gaps and the list of unpriced parts, but no money and no price boxes.
 */
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check, Download, Loader2, Search, X } from "lucide-react";
import toast from "react-hot-toast";
import { analyticsApi, api } from "@/lib/api";
import SharePdfButton from "@/components/admin/SharePdfButton";
import PartThumb from "@/components/admin/PartThumb";
import { kshFromUsd } from "@/lib/usdRate";

export type Field = "price" | "cost" | "part_number";
type Count = { missing: number; missing_in_stock: number };
export type Completeness = { total: number; part_number: Count; price: Count; cost?: Count };
export type CategoryRow = {
    name: string; letter: string | null; parts: number;
    missing_part_number: number; missing_price: number; missing_cost?: number;
    value_kes?: number; cost_usd?: number;
};
export type Gap = {
    product_id: string; name: string; sku: string; part_number: string | null; category: string;
    unit: string | null; thumbnail_url: string | null; on_hand: number;
    missing_part_number: boolean; missing_price: boolean; missing_cost?: boolean;
    price_kes?: number | null; buying_price_usd?: number | null;
};

// Set = blue, missing = orange; selling = blue, cost = aqua (validated palette).
const SET = "#257de0", MISSING = "#f47230", COST = "#1baf7a";

const FIELDS: Record<Field, { title: string; short: string; chip: string; chipClass: string }> = {
    price: { title: "No selling price", short: "Selling price", chip: "KSh", chipClass: "bg-lime-100 text-lime-800" },
    cost: { title: "No buying price", short: "Buying price", chip: "USD", chipClass: "bg-sky-100 text-sky-800" },
    part_number: { title: "No part number", short: "Part number", chip: "No.", chipClass: "bg-gray-100 text-gray-700" },
};

const nf = (n: number) => n.toLocaleString("en-KE");
const compact = new Intl.NumberFormat("en-KE", { notation: "compact", maximumFractionDigits: 2 });
const money = (n: number, symbol: string) => `${symbol}${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const perMetre = (unit: string | null) => (/^met(re|er)s?$/i.test(unit ?? "") ? " / m" : "");
const catLabel = (c: { name: string; letter?: string | null }) => (c.letter ? `${c.letter} · ${c.name}` : c.name);

const PAGE = 20;

export default function MissingDetails({ completeness, categories, gaps, usdRate, onPickPart, branchId }: {
    completeness: Completeness; categories: CategoryRow[]; gaps: Gap[];
    usdRate?: number; onPickPart?: (sku: string) => void; branchId?: string;
}) {
    const privileged = !!completeness.cost;
    const fields: Field[] = privileged ? ["price", "cost", "part_number"] : ["price", "part_number"];
    const [field, setField] = useState<Field>("price");
    const [category, setCategory] = useState("");
    const [inStockOnly, setInStockOnly] = useState(false);
    const [search, setSearch] = useState("");
    const [shown, setShown] = useState(PAGE);
    const [allValues, setAllValues] = useState(false);
    useEffect(() => { setShown(PAGE); }, [field, category, inStockOnly, search]);

    const count = (f: Field) => completeness[f] as Count;
    const missingKey = `missing_${field}` as const;
    const q = search.trim().toLowerCase();
    const list = gaps.filter((g) =>
        g[missingKey] &&
        (!category || g.category === category) &&
        (!inStockOnly || g.on_hand > 0) &&
        (!q || `${g.name} ${g.sku} ${g.part_number ?? ""}`.toLowerCase().includes(q)));

    const byCategory = categories.filter((c) => (c[missingKey] ?? 0) > 0).sort((a, b) => (b[missingKey] ?? 0) - (a[missingKey] ?? 0));
    const catMax = Math.max(1, ...byCategory.map((c) => c[missingKey] ?? 0));

    // Selling vs cost, both in shillings, so the two bars share one scale.
    const values = privileged
        ? categories.filter((c) => (c.value_kes ?? 0) > 0 || (c.cost_usd ?? 0) > 0).sort((a, b) => (b.value_kes ?? 0) - (a.value_kes ?? 0))
        : [];
    const valueMax = Math.max(1, ...values.map((c) => Math.max(c.value_kes ?? 0, (c.cost_usd ?? 0) * (usdRate ?? 0))));

    function download() {
        const cell = (v: unknown) => {
            let s = String(v ?? "");
            if (/^[=+\-@]/.test(s)) s = `'${s}`; // never let a part name run as a spreadsheet formula
            return `"${s.replace(/"/g, '""')}"`;
        };
        const head = ["Part", "SKU", "Part number", "Category", "On hand",
            ...(privileged ? ["Selling price (KSh)", "Buying price (USD)", "Buying price (KSh)"] : []), "Missing"];
        const lines = list.map((g) => [g.name, g.sku, g.part_number, g.category, g.on_hand,
            ...(privileged ? [g.price_kes ?? "", g.buying_price_usd ?? "",
                g.buying_price_usd && usdRate ? Math.round(g.buying_price_usd * usdRate) : ""] : []),
            fields.filter((f) => g[`missing_${f}`]).map((f) => FIELDS[f].short).join(", ")]);
        const csv = "﻿" + [head, ...lines].map((r) => r.map(cell).join(",")).join("\r\n");
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `printex-missing-${field.replace("_", "-")}-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    }

    return (
        <div className="min-w-0 space-y-3" data-testid="missing-details">
            <div className="grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
                {/* ── Set vs missing ───────────────────────────────── */}
                <section className="admin-card min-w-0 p-4 sm:p-5">
                    <h3 className="text-sm font-bold text-[#14151a]">What is filled in</h3>
                    <p className="mt-0.5 text-xs text-[#666]">Out of {nf(completeness.total)} parts · tap one to see its parts</p>
                    <div className="mt-2 flex gap-4 text-xs text-[#14151a]">
                        <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: SET }} />Filled in</span>
                        <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: MISSING }} />Missing</span>
                    </div>
                    <div className="mt-3 space-y-2">
                        {fields.map((f) => {
                            const missing = count(f).missing;
                            const set = completeness.total - missing;
                            const pct = completeness.total ? Math.round((set / completeness.total) * 100) : 0;
                            return (
                                <button key={f} type="button" data-testid={`gap-${f}`} aria-pressed={field === f}
                                    onClick={() => { setField(f); setCategory(""); }}
                                    className={`block w-full rounded-xl p-2.5 text-left ring-1 ${field === f ? "bg-gray-50 ring-[#14151a]" : "ring-gray-100 hover:ring-gray-300"}`}>
                                    <span className="flex items-center justify-between gap-2 text-xs">
                                        <span className="flex items-center gap-1.5 font-semibold text-[#14151a]">
                                            {FIELDS[f].short}
                                            <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${FIELDS[f].chipClass}`}>{FIELDS[f].chip}</span>
                                        </span>
                                        <b className="tabular-nums text-[#14151a]">{nf(missing)} missing</b>
                                    </span>
                                    <span className="mt-1.5 flex h-3 gap-0.5 overflow-hidden rounded-full">
                                        {set > 0 && <span style={{ flexGrow: set, background: SET }} />}
                                        {missing > 0 && <span style={{ flexGrow: missing, background: MISSING }} />}
                                    </span>
                                    <span className="mt-1 block text-[11px] tabular-nums text-[#666]">
                                        {nf(set)} filled in ({pct}%) · {nf(count(f).missing_in_stock)} of the missing are in stock
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </section>

                {/* ── Where the gaps are ───────────────────────────── */}
                <section className="admin-card min-w-0 p-4 sm:p-5 lg:col-span-2">
                    <h3 className="text-sm font-bold text-[#14151a]">{FIELDS[field].title} — by category</h3>
                    <p className="mt-0.5 text-xs text-[#666]">Parts missing it, out of the parts in that category · tap a bar to list only that category</p>
                    {byCategory.length === 0 ? (
                        <p className="mt-4 rounded-xl bg-green-50 p-4 text-center text-sm font-semibold text-green-700">Every part has this filled in.</p>
                    ) : (
                        <ul className="mt-3 max-h-[300px] space-y-1 overflow-y-auto pr-1">
                            {byCategory.map((c) => (
                                <li key={c.name}>
                                    <button type="button" onClick={() => setCategory((v) => (v === c.name ? "" : c.name))} aria-pressed={category === c.name}
                                        className={`flex w-full items-center gap-3 rounded-lg px-2 py-1 text-left text-xs ${category === c.name ? "bg-orange-50 ring-1 ring-orange-200" : "hover:bg-gray-50"}`}>
                                        <span className="w-2/5 shrink-0 truncate text-[#14151a]" title={catLabel(c)}>{catLabel(c)}</span>
                                        <span className="h-3 flex-1">
                                            <span className="block h-full rounded-r" style={{ width: `${Math.max(2, ((c[missingKey] ?? 0) / catMax) * 100)}%`, background: MISSING }} />
                                        </span>
                                        <span className="w-20 shrink-0 text-right tabular-nums text-[#666]"><b className="text-[#14151a]">{c[missingKey]}</b> of {c.parts}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            </div>

            {/* ── The parts themselves ─────────────────────────────── */}
            <section className="admin-card min-w-0 max-w-full overflow-hidden">
                <header className="space-y-3 border-b border-gray-100 px-4 py-3 sm:px-5">
                    <div className="flex flex-wrap gap-2">
                        {fields.map((f) => (
                            <button key={f} type="button" onClick={() => { setField(f); setCategory(""); }} aria-pressed={field === f}
                                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${field === f ? "bg-[#14151a] text-white" : "bg-gray-100 text-[#14151a] hover:bg-gray-200"}`}>
                                {FIELDS[f].title} · {nf(count(f).missing)}
                            </button>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                        <label className="relative min-w-[200px] flex-1">
                            <span className="sr-only">Search these parts</span>
                            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search these parts…"
                                className="w-full rounded-xl border border-gray-200 py-1.5 pl-8 pr-3 text-sm outline-none focus:border-[#f47230]" />
                        </label>
                        <label className="flex items-center gap-1.5 text-xs font-semibold text-[#14151a]">
                            <input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} /> Only parts in stock
                        </label>
                        {category && (
                            <button type="button" onClick={() => setCategory("")} className="flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-1 text-xs font-semibold text-[#14151a] ring-1 ring-orange-200">
                                {category} <X size={12} />
                            </button>
                        )}
                        <button type="button" onClick={download} disabled={!list.length}
                            className="flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-[#14151a] hover:bg-gray-50 disabled:opacity-50">
                            <Download size={13} /> Download this list (Excel)
                        </button>
                        <SharePdfButton disabled={!list.length} title={`Printex - ${FIELDS[field].title.toLowerCase()}`}
                            filename={`printex-missing-${field.replace("_", "-")}-${new Date().toISOString().slice(0, 10)}.pdf`}
                            getPdf={() => analyticsApi.missingDetailsPdfBlob({
                                field, in_stock: inStockOnly, category: category || undefined, search: search.trim() || undefined, branch_id: branchId,
                            })} />
                    </div>
                </header>
                {list.length === 0 ? (
                    <p className="p-8 text-center text-sm text-[#666]">No parts here.</p>
                ) : (
                    <div className="max-h-[460px] overflow-auto">
                        <table className={`w-full text-sm ${privileged ? "min-w-[900px]" : "min-w-[640px]"}`}>
                            <thead className="sticky top-0 z-10 bg-gray-50">
                                <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-[#666]">
                                    <th className="px-4 py-2.5">Part</th>
                                    <th className="px-3 py-2.5 text-right">On hand</th>
                                    {privileged && <th className="px-3 py-2.5 text-right">Selling (KSh)</th>}
                                    {privileged && <th className="px-3 py-2.5 text-right">Buying (USD)</th>}
                                    <th className="px-3 py-2.5">Part number</th>
                                    {(privileged || field === "part_number") && <th className="px-3 py-2.5">Fill it in here</th>}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {list.slice(0, shown).map((g) => (
                                    <tr key={g.product_id}>
                                        <td className="px-4 py-2">
                                            <button type="button" onClick={() => onPickPart?.(g.sku)} title="Show this part in the table below" className="flex items-center gap-3 text-left">
                                                <PartThumb src={g.thumbnail_url ?? undefined} alt={g.name} className="h-9 w-9 shrink-0 rounded-lg" />
                                                <span className="min-w-0">
                                                    <span className="line-clamp-1 font-semibold text-[#14151a] hover:underline">{g.name}</span>
                                                    <span className="block text-[11px] text-[#666]"><span className="font-mono">{g.sku}</span> · {g.category}</span>
                                                </span>
                                            </button>
                                        </td>
                                        <td className="px-3 py-2 text-right font-semibold tabular-nums">{nf(g.on_hand)}</td>
                                        {privileged && (
                                            <td className="px-3 py-2 text-right tabular-nums">
                                                {g.missing_price ? <NotSet /> : `${money(g.price_kes ?? 0, "KSh ")}${perMetre(g.unit)}`}
                                            </td>
                                        )}
                                        {privileged && (
                                            <td className="px-3 py-2 text-right tabular-nums">
                                                {g.missing_cost ? <NotSet /> : (
                                                    <>
                                                        {money(g.buying_price_usd ?? 0, "$")}{perMetre(g.unit)}
                                                        <span className="block text-[11px] text-[#666]">{kshFromUsd(g.buying_price_usd, usdRate)}</span>
                                                    </>
                                                )}
                                            </td>
                                        )}
                                        <td className="px-3 py-2 font-mono text-xs">{g.missing_part_number ? <NotSet /> : g.part_number}</td>
                                        {(privileged || field === "part_number") && (
                                            <td className="px-3 py-2"><FillIn key={field} gap={g} field={field} usdRate={usdRate} /></td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 bg-gray-50/60 px-4 py-2 text-[11px] text-[#666] sm:px-5">
                    <span>Showing {nf(Math.min(shown, list.length))} of {nf(list.length)} · most stock first</span>
                    {list.length > shown && (
                        <button type="button" onClick={() => setShown((n) => n + 50)} className="rounded-full bg-white px-3 py-1 font-semibold text-[#14151a] ring-1 ring-gray-200">Show more</button>
                    )}
                </div>
            </section>

            {/* ── Selling vs cost ──────────────────────────────────── */}
            {privileged && values.length > 0 && (
                <section className="admin-card min-w-0 p-4 sm:p-5" data-testid="value-by-category">
                    <h3 className="text-sm font-bold text-[#14151a]">Stock value by category: selling price vs buying cost</h3>
                    <p className="mt-0.5 text-xs text-[#666]">
                        Both in shillings{usdRate ? ` (cost converted at KSh ${usdRate.toFixed(2)} per $1)` : ""}. Quantity on hand × price.
                    </p>
                    <div className="mt-2 flex gap-4 text-xs text-[#14151a]">
                        <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: SET }} />Selling value</span>
                        <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: COST }} />Buying cost</span>
                    </div>
                    <ul className="mt-3 space-y-3">
                        {values.slice(0, allValues ? values.length : 8).map((c) => {
                            const cost = (c.cost_usd ?? 0) * (usdRate ?? 0);
                            const gapsHere = (c.missing_price ?? 0) + (c.missing_cost ?? 0);
                            return (
                                <li key={c.name} className="grid items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]">
                                    <span className="truncate text-xs font-semibold text-[#14151a]" title={catLabel(c)}>
                                        {catLabel(c)}
                                        {gapsHere > 0 && <span className="block text-[11px] font-normal text-[#666]">{gapsHere} price{gapsHere === 1 ? "" : "s"} missing</span>}
                                    </span>
                                    <span className="space-y-0.5">
                                        <Bar color={SET} share={(c.value_kes ?? 0) / valueMax} label={`KSh ${compact.format(c.value_kes ?? 0)}`} />
                                        <Bar color={COST} share={cost / valueMax}
                                            label={usdRate ? `KSh ${compact.format(cost)} ($${nf(Math.round(c.cost_usd ?? 0))})` : `$${nf(Math.round(c.cost_usd ?? 0))}`} />
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                    {values.length > 8 && (
                        <button type="button" onClick={() => setAllValues((v) => !v)} className="mt-3 rounded-full border border-gray-200 px-3 py-1 text-xs font-semibold text-[#14151a] hover:bg-gray-50">
                            {allValues ? "Show the top 8 only" : `Show all ${values.length} categories`}
                        </button>
                    )}
                </section>
            )}
        </div>
    );
}

function NotSet() {
    return <span className="whitespace-nowrap rounded-full bg-orange-50 px-2 py-0.5 font-sans text-[11px] font-semibold text-orange-800 ring-1 ring-orange-200">Not set</span>;
}

function Bar({ color, share, label }: { color: string; share: number; label: string }) {
    return (
        <span className="flex items-center gap-2">
            <span className="h-3 flex-1">
                <span className="block h-full rounded-r" style={{ width: `${share > 0 ? Math.max(1, share * 100) : 0}%`, background: color }} />
            </span>
            <span className="w-36 shrink-0 text-[11px] tabular-nums text-[#14151a]">{label}</span>
        </span>
    );
}

/** Saves only the one field being filled in, so nothing else on the part changes. */
function FillIn({ gap, field, usdRate }: { gap: Gap; field: Field; usdRate?: number }) {
    const [value, setValue] = useState("");
    const save = useMutation({
        mutationFn: (body: Record<string, unknown>) => api.patch(`/products/${gap.product_id}`, body),
        onSuccess: () => { setValue(""); toast.success(`Saved for ${gap.name}`); },
        onError: (e: any) => toast.error(e?.response?.data?.message || e?.response?.data?.detail || "Couldn't save. Please try again."),
    });

    // Already filled in (the list refreshes a moment after a save).
    if (!gap[`missing_${field}`]) return <span className="text-xs text-green-700">Saved</span>;

    function submit(e: React.FormEvent) {
        e.preventDefault();
        const text = value.trim();
        if (field === "part_number") {
            if (!text) { toast.error("Type the part number first"); return; }
            save.mutate({ part_number: text });
            return;
        }
        const n = Number(text);
        if (!text || !Number.isFinite(n) || n <= 0 || n > 10_000_000) { toast.error("Enter a price above 0"); return; }
        save.mutate({ [field === "price" ? "price_kes" : "buying_price_usd"]: Math.round(n * 100) });
    }

    const done = save.isSuccess && !value;
    return (
        <form onSubmit={submit} className="flex items-center gap-1.5">
            {field !== "part_number" && <span className="text-xs font-semibold text-[#666]">{field === "price" ? "KSh" : "$"}</span>}
            <input value={value} onChange={(e) => setValue(e.target.value)}
                type={field === "part_number" ? "text" : "number"} step="0.01" min="0.01" inputMode={field === "part_number" ? "text" : "decimal"}
                aria-label={`${FIELDS[field].short} for ${gap.name}`} placeholder={field === "part_number" ? "e.g. F4.020.292" : "0"}
                className={`rounded-lg border border-gray-200 px-2 py-1 text-sm outline-none focus:border-[#f47230] ${field === "part_number" ? "w-36" : "w-24"}`} />
            <button type="submit" disabled={save.isPending || !value.trim()} aria-label="Save"
                className="rounded-lg bg-[#14151a] p-1.5 text-white disabled:opacity-30">
                {save.isPending ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            </button>
            {done && <span className="text-xs text-green-700">Saved</span>}
            {field === "cost" && value && usdRate && <span className="whitespace-nowrap text-[11px] text-[#666]">= {kshFromUsd(value, usdRate)}</span>}
        </form>
    );
}
