"use client";
/**
 * Categories — grouped A → Z by letter, showing only letters that have a category.
 * A category you add lands under its own letter immediately (and the letter
 * appears if it's the first one for it). Same ink / orange look as the rest of
 * the app. Open to all three staff roles.
 */
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { Plus, Trash2, Pencil, X, Check, Search, Tags } from "lucide-react";

const inp = "w-full rounded-2xl border border-[#e6e8eb] bg-white px-3.5 py-2.5 text-sm text-[#14151a] outline-none placeholder:text-[#a0a4ab] focus:border-[#ff3d00] focus:ring-2 focus:ring-[#ff3d00]/15";
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** "Bellows, Diaphragms…" -> "B". Anything that doesn't start with a letter goes under "#". */
function letterOf(name: string): string {
    const first = (name ?? "").trim().charAt(0).toUpperCase();
    return /[A-Z]/.test(first) ? first : "#";
}

export default function AdminCategoriesPage() {
    const queryClient = useQueryClient();
    const [showForm, setShowForm] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
    const [form, setForm] = useState({ name: "", slug: "", parent_id: "" });
    const [editName, setEditName] = useState("");
    const [q, setQ] = useState("");

    const { data: categories, isLoading } = useQuery({
        queryKey: ["admin-categories"],
        queryFn: () => api.get("/categories").then((r) => r.data),
    });

    function refreshCategories() {
        for (const key of ["admin-categories", "admin-categories-chips", "categories"]) queryClient.invalidateQueries({ queryKey: [key] });
    }
    const errMsg = (err: any, fallback: string) => (err.response?.data?.detail || err.response?.data?.message) || fallback;

    const createMutation = useMutation({
        mutationFn: (payload: Record<string, unknown>) => api.post("/categories", payload),
        onSuccess: (res: any) => {
            // Show it straight away in its A–Z place, then let the refetch confirm.
            queryClient.setQueryData(["admin-categories"], (old: any) => (res?.data?.id ? [...(old || []), res.data] : old));
            refreshCategories(); toast.success("Category added");
            setShowForm(false); setForm({ name: "", slug: "", parent_id: "" });
        },
        onError: (err: any) => toast.error(errMsg(err, "Failed")),
    });
    const updateMutation = useMutation({
        mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) => api.patch(`/categories/${id}`, payload),
        onSuccess: () => { refreshCategories(); toast.success("Updated"); setEditingId(null); },
        onError: (err: any) => toast.error(errMsg(err, "Failed")),
    });
    const deleteMutation = useMutation({
        mutationFn: (id: string) => api.delete(`/categories/${id}`),
        onSuccess: () => { refreshCategories(); toast.success("Deleted"); setConfirmDelete(null); },
        onError: (err: any) => toast.error(errMsg(err, "Cannot delete — category may have products")),
    });

    const all: any[] = useMemo(
        () => [...(categories || [])].sort((a: any, b: any) => collator.compare(a.name ?? "", b.name ?? "")),
        [categories],
    );
    const topLevel = all.filter((c) => !c.parent_id);

    // Only letters that actually have a category, in A → Z order.
    const groups = useMemo(() => {
        const needle = q.trim().toLowerCase();
        const map = new Map<string, any[]>();
        for (const c of all) {
            if (needle && !`${c.name} ${c.slug ?? ""}`.toLowerCase().includes(needle)) continue;
            const l = letterOf(c.name);
            map.set(l, [...(map.get(l) ?? []), c]);
        }
        return [...map.entries()].sort(([a], [b]) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)));
    }, [all, q]);

    const jump = (l: string) => document.getElementById(`cat-letter-${l}`)?.scrollIntoView({ behavior: "smooth", block: "start" });

    return (
        <div className="mx-auto max-w-[1100px] space-y-4 pb-10">
            <div className="flex flex-wrap items-end justify-between gap-3 px-1">
                <div>
                    <h1 className="text-[28px] font-semibold leading-tight text-[#14151a] sm:text-[34px]">Categories</h1>
                    <p className="text-sm text-[#8b8f97]">{all.length} categor{all.length === 1 ? "y" : "ies"}, listed A to Z</p>
                </div>
                <button onClick={() => setShowForm(!showForm)}
                    className="flex items-center gap-2 rounded-2xl bg-[#14151a] px-4 py-2.5 text-sm font-semibold text-white">
                    <Plus size={15} /> Add category
                </button>
            </div>

            {showForm && (
                <section className="space-y-3 rounded-[26px] bg-white p-5">
                    <h2 className="text-[15px] font-semibold text-[#14151a]">New category</h2>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[#6b7078]">Name *</label>
                            <input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Aprons & Rollers" className={inp} autoFocus />
                        </div>
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[#6b7078]">Slug (auto)</label>
                            <input value={form.slug} onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))} placeholder="aprons-rollers" className={inp} />
                        </div>
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[#6b7078]">Parent category</label>
                        <select value={form.parent_id} onChange={(e) => setForm((f) => ({ ...f, parent_id: e.target.value }))} className={inp}>
                            <option value="">None (top-level)</option>
                            {topLevel.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                    </div>
                    <div className="flex gap-2 pt-1">
                        <button
                            onClick={() => {
                                if (!form.name.trim()) { toast.error("Name required"); return; }
                                const slug = form.slug || form.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                                createMutation.mutate({ name: form.name.trim(), slug, parent_id: form.parent_id || null });
                            }}
                            disabled={createMutation.isPending}
                            className="rounded-2xl bg-[#ff3d00] px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                        >{createMutation.isPending ? "Adding…" : "Add category"}</button>
                        <button onClick={() => setShowForm(false)} className="rounded-2xl bg-[#f1f2f4] px-5 py-2.5 text-sm font-semibold text-[#4b5058]">Cancel</button>
                    </div>
                </section>
            )}

            {/* Search + A–Z jump bar: only letters that exist */}
            {all.length > 0 && (
                <section className="rounded-[26px] bg-white p-4">
                    <div className="flex flex-wrap items-center gap-3">
                        <label className="flex min-w-[220px] flex-1 items-center gap-2 rounded-full bg-[#f1f2f4] px-4 py-2.5 text-sm">
                            <Search size={14} className="text-[#8b8f97]" />
                            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search categories"
                                className="w-full bg-transparent outline-none placeholder:text-[#a0a4ab]" />
                        </label>
                        <div className="flex flex-wrap gap-1.5" aria-label="Jump to letter">
                            {groups.map(([l]) => (
                                <button key={l} onClick={() => jump(l)}
                                    className="h-9 w-9 rounded-full bg-[#f1f2f4] text-sm font-semibold text-[#14151a] transition hover:bg-[#14151a] hover:text-white">{l}</button>
                            ))}
                        </div>
                    </div>
                </section>
            )}

            {isLoading ? (
                <div className="space-y-3">{[1, 2, 3].map((i) => <div key={i} className="h-24 animate-pulse rounded-[26px] bg-white" />)}</div>
            ) : groups.length === 0 ? (
                <div className="rounded-[26px] bg-white p-12 text-center text-sm text-[#9ca0a8]">
                    {all.length === 0 ? "No categories yet." : "No category matches your search."}
                </div>
            ) : (
                groups.map(([letter, cats]) => (
                    <section key={letter} id={`cat-letter-${letter}`} className="scroll-mt-4 rounded-[26px] bg-white p-4 sm:p-5">
                        <div className="flex gap-4">
                            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#14151a] text-2xl font-semibold text-white sm:h-16 sm:w-16 sm:text-3xl">{letter}</div>
                            <ul className="min-w-0 flex-1 divide-y divide-[#f1f2f4]">
                                {cats.map((cat: any) => (
                                    <li key={cat.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                                        {editingId === cat.id ? (
                                            <>
                                                <input value={editName} onChange={(e) => setEditName(e.target.value)} className={inp + " !py-2"} autoFocus
                                                    onKeyDown={(e) => { if (e.key === "Enter" && editName.trim()) updateMutation.mutate({ id: cat.id, payload: { name: editName.trim() } }); if (e.key === "Escape") setEditingId(null); }} />
                                                <button aria-label="Save" onClick={() => editName.trim() && updateMutation.mutate({ id: cat.id, payload: { name: editName.trim() } })}
                                                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#ff3d00] text-white"><Check size={15} /></button>
                                                <button aria-label="Cancel" onClick={() => setEditingId(null)}
                                                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f1f2f4] text-[#4b5058]"><X size={15} /></button>
                                            </>
                                        ) : (
                                            <>
                                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#fff1ec] text-[#ff3d00]"><Tags size={15} /></span>
                                                <div className="min-w-0 flex-1">
                                                    <p className="truncate text-sm font-semibold text-[#14151a]">{cat.name}</p>
                                                    <p className="truncate text-xs text-[#a0a4ab]">/{cat.slug}{cat.parent_id && <span className="ml-2 rounded-full bg-[#ece9fb] px-2 py-0.5 text-[10px] font-semibold text-[#6a5bc4]">sub-category</span>}</p>
                                                </div>
                                                <button aria-label={`Rename ${cat.name}`} onClick={() => { setEditingId(cat.id); setEditName(cat.name); }}
                                                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f1f2f4] text-[#4b5058] hover:bg-[#14151a] hover:text-white"><Pencil size={14} /></button>
                                                {confirmDelete === cat.id ? (
                                                    <div className="flex shrink-0 items-center gap-1">
                                                        <button onClick={() => deleteMutation.mutate(cat.id)} className="rounded-full bg-red-500 px-3 py-1.5 text-xs font-semibold text-white">Delete</button>
                                                        <button onClick={() => setConfirmDelete(null)} className="rounded-full px-2 py-1.5 text-xs text-[#6b7078]">Cancel</button>
                                                    </div>
                                                ) : (
                                                    <button aria-label={`Delete ${cat.name}`} onClick={() => setConfirmDelete(cat.id)}
                                                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f1f2f4] text-red-500 hover:bg-red-500 hover:text-white"><Trash2 size={14} /></button>
                                                )}
                                            </>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </section>
                ))
            )}
        </div>
    );
}
