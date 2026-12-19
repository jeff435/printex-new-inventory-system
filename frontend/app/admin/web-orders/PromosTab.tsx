"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { Plus, Search, Tag, Trash2, X } from "lucide-react";

type Promo = {
    id: string; title: string; blurb: string | null; badge: string | null; part_slugs: string[];
    starts_at: string | null; ends_at: string | null; is_active: boolean; sort_order: number;
};
type Found = { slug: string; name: string; part_number: string | null };

const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

function Editor({ promo, onDone }: { promo: Promo | null; onDone: () => void }) {
    const queryClient = useQueryClient();
    const [title, setTitle] = useState(promo?.title ?? "");
    const [blurb, setBlurb] = useState(promo?.blurb ?? "");
    const [badge, setBadge] = useState(promo?.badge ?? "");
    const [starts, setStarts] = useState(toLocal(promo?.starts_at ?? null));
    const [ends, setEnds] = useState(toLocal(promo?.ends_at ?? null));
    const [chosen, setChosen] = useState<Found[]>((promo?.part_slugs ?? []).map((s) => ({ slug: s, name: s.replace(/-/g, " "), part_number: null })));
    const [term, setTerm] = useState("");
    const [results, setResults] = useState<Found[]>([]);
    const [searching, setSearching] = useState(false);

    const search = async () => {
        if (term.trim().length < 2) return;
        setSearching(true);
        try {
            const r = await api.get("/public/parts", { params: { search: term.trim(), limit: 8 } });
            setResults(r.data.items);
        } catch {
            toast.error("Could not search the parts. Try again.");
        } finally {
            setSearching(false);
        }
    };

    const save = useMutation({
        mutationFn: () => {
            const body = {
                title: title.trim(), blurb: blurb.trim(), badge: badge.trim(), part_slugs: chosen.map((c) => c.slug),
                starts_at: fromLocal(starts), ends_at: fromLocal(ends),
            };
            return promo ? api.patch(`/promos/${promo.id}`, { ...body, clear_dates: !starts && !ends }) : api.post("/promos", body);
        },
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["promos"] }); toast.success(promo ? "Promotion saved" : "Promotion added"); onDone(); },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not save the promotion. Check the fields and try again."),
    });

    const why = title.trim().length < 2 ? "Give the promotion a title" : chosen.length === 0 ? "Add at least one part" : "";

    return (
        <div className="admin-card space-y-4 p-5">
            <h3 className="font-bold text-gray-900">{promo ? "Edit promotion" : "New promotion"}</h3>
            <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-semibold text-gray-600">Title
                    <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-normal text-gray-900" />
                </label>
                <div className="grid grid-cols-[7rem_1fr] gap-3">
                    <label className="text-xs font-semibold text-gray-600">Discount %
                        <input
                            type="number" inputMode="numeric" min={1} max={99} placeholder="20"
                            onChange={(e) => { const n = Math.floor(Number(e.target.value)); setBadge(n >= 1 && n <= 99 ? `${n}% off` : ""); }}
                            className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-normal text-gray-900"
                        />
                    </label>
                    <label className="text-xs font-semibold text-gray-600">Badge shown on each part
                        <input value={badge} onChange={(e) => setBadge(e.target.value)} maxLength={40} placeholder="20% off, Online exclusive…" className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-normal text-gray-900" />
                    </label>
                </div>
                <label className="text-xs font-semibold text-gray-600 sm:col-span-2">One line for customers
                    <input value={blurb} onChange={(e) => setBlurb(e.target.value)} maxLength={300} className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-normal text-gray-900" />
                </label>
                <label className="text-xs font-semibold text-gray-600">Starts (optional)
                    <input type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-normal text-gray-900" />
                </label>
                <label className="text-xs font-semibold text-gray-600">Ends (optional)
                    <input type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-normal text-gray-900" />
                </label>
            </div>

            <div>
                <p className="text-xs font-semibold text-gray-600">Parts on offer</p>
                <div className="mt-1 flex gap-2">
                    <div className="relative flex-1">
                        <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden />
                        <input
                            value={term}
                            onChange={(e) => setTerm(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void search(); } }}
                            placeholder="Search a part name or number"
                            aria-label="Search parts to add"
                            className="w-full rounded-lg border border-gray-200 py-2 pl-9 pr-3 text-sm"
                        />
                    </div>
                    <button type="button" onClick={() => void search()} disabled={searching || term.trim().length < 2} className="glass-btn text-sm">{searching ? "Searching…" : "Search"}</button>
                </div>
                {results.length > 0 && (
                    <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200 text-sm">
                        {results.map((p) => {
                            const has = chosen.some((c) => c.slug === p.slug);
                            return (
                                <li key={p.slug} className="flex items-center justify-between gap-3 px-3 py-2">
                                    <span className="min-w-0 truncate">{p.name}{p.part_number ? <span className="text-gray-500"> · {p.part_number}</span> : null}</span>
                                    <button type="button" disabled={has} onClick={() => setChosen((c) => [...c, p])} className="glass-btn shrink-0 text-xs disabled:opacity-50">{has ? "Added" : <><Plus size={12} aria-hidden /> Add</>}</button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {chosen.length > 0 ? (
                    <ul className="mt-3 flex flex-wrap gap-2">
                        {chosen.map((c) => (
                            <li key={c.slug} className="inline-flex items-center gap-1 rounded-full bg-orange-50 py-1 pl-3 pr-1 text-xs font-semibold text-orange-800">
                                {c.name}
                                <button type="button" onClick={() => setChosen((all) => all.filter((x) => x.slug !== c.slug))} aria-label={`Remove ${c.name}`} className="rounded-full p-1 hover:bg-orange-100"><X size={12} aria-hidden /></button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="mt-2 text-xs text-gray-500">Search for a part, then press Add. The website shows them on the Promos page and in the Promos row on the home page.</p>
                )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => save.mutate()} disabled={save.isPending || Boolean(why)} title={why || undefined} className="rounded-xl bg-[#ff3d00] px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">
                    {save.isPending ? "Saving…" : "Save promotion"}
                </button>
                <button onClick={onDone} className="glass-btn text-sm">Cancel</button>
                {why && <span className="text-xs text-gray-500">{why}.</span>}
            </div>
        </div>
    );
}

// Offers shown on the Sales website's home page ("On offer").
export default function PromosTab() {
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState<Promo | "new" | null>(null);
    const { data, isLoading, isError, refetch } = useQuery<Promo[]>({ queryKey: ["promos"], queryFn: () => api.get("/promos").then((r) => r.data) });

    const patch = useMutation({
        mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api.patch(`/promos/${id}`, body),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ["promos"] }),
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not update. Try again."),
    });
    const remove = useMutation({
        mutationFn: (id: string) => api.delete(`/promos/${id}`),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["promos"] }); toast.success("Promotion deleted"); },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not delete. Try again."),
    });

    if (editing) return <Editor promo={editing === "new" ? null : editing} onDone={() => setEditing(null)} />;

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="max-w-xl text-sm text-gray-600">Promotions appear on the website&apos;s Promos page and on its home page. The website shows no prices, so type a discount % (or any badge text) and it appears on each part.</p>
                <button onClick={() => setEditing("new")} className="rounded-xl bg-[#ff3d00] px-4 py-2.5 text-sm font-bold text-white"><Plus size={14} className="mr-1 inline" aria-hidden />New promotion</button>
            </div>
            {isLoading ? (
                <div className="admin-card p-6 text-sm text-gray-500">Loading promotions…</div>
            ) : isError ? (
                <div className="admin-card p-6"><p className="font-semibold text-gray-800">Promotions could not be loaded.</p><button onClick={() => refetch()} className="glass-btn mt-3 text-sm">Try again</button></div>
            ) : (data ?? []).length === 0 ? (
                <div className="admin-card p-8 text-center">
                    <Tag className="mx-auto text-gray-400" size={28} aria-hidden />
                    <p className="mt-2 font-semibold text-gray-800">No promotions yet.</p>
                    <p className="mt-1 text-sm text-gray-500">Press &ldquo;New promotion&rdquo;, choose some parts and the website shows them on its Promos page and home page.</p>
                </div>
            ) : (
                (data ?? []).map((p) => (
                    <div key={p.id} className="admin-card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                        <div className="min-w-0">
                            <p className="font-bold text-gray-900">{p.title}{p.badge ? <span className="ml-2 rounded-full bg-orange-50 px-2 py-0.5 text-xs font-bold text-orange-700">{p.badge}</span> : null}</p>
                            <p className="text-gray-500">{p.part_slugs.length} {p.part_slugs.length === 1 ? "part" : "parts"}{p.ends_at ? ` · ends ${new Date(p.ends_at).toLocaleDateString("en-KE", { dateStyle: "medium" })}` : ""} · {p.is_active ? "Showing on the website" : "Hidden"}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <button onClick={() => patch.mutate({ id: p.id, body: { is_active: !p.is_active } })} className="glass-btn text-xs">{p.is_active ? "Hide" : "Show"}</button>
                            <button onClick={() => setEditing(p)} className="glass-btn text-xs">Edit</button>
                            <button
                                onClick={() => { if (window.confirm(`Delete the promotion "${p.title}"? This cannot be undone.`)) remove.mutate(p.id); }}
                                aria-label={`Delete ${p.title}`}
                                className="rounded-lg p-2 text-gray-400 hover:bg-red-50 hover:text-red-600"
                            ><Trash2 size={15} aria-hidden /></button>
                        </div>
                    </div>
                ))
            )}
        </div>
    );
}
