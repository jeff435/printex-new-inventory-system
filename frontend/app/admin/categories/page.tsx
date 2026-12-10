"use client";
/**
 * Categories - in register order: A, B, C, D ... The letter is the category's
 * place in the sequence (the same lettered columns as the parts register). A
 * category you add takes the next letter; the up/down arrows change its place.
 * Same ink / orange look as the rest of the app. Open to all three staff roles.
 */
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { Plus, Trash2, Pencil, X, Check, Search, ChevronUp, ChevronDown } from "lucide-react";

const inp = "w-full rounded-2xl border border-[#e6e8eb] bg-white px-3.5 py-2.5 text-sm text-[#14151a] outline-none placeholder:text-[#a0a4ab] focus:border-[#ff3d00] focus:ring-2 focus:ring-[#ff3d00]/15";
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
            // Show it straight away at the end of the sequence, then let the refetch confirm.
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
    const moveMutation = useMutation({
        mutationFn: ({ id, direction }: { id: string; direction: "up" | "down" }) => api.post(`/categories/${id}/move`, null, { params: { direction } }),
        onSuccess: (res: any) => { if (Array.isArray(res?.data)) queryClient.setQueryData(["admin-categories"], res.data); refreshCategories(); },
        onError: (err: any) => toast.error(errMsg(err, "Couldn't move it")),
    });
    const deleteMutation = useMutation({
        mutationFn: (id: string) => api.delete(`/categories/${id}`),
        onSuccess: () => { refreshCategories(); toast.success("Deleted"); setConfirmDelete(null); },
        onError: (err: any) => toast.error(errMsg(err, "Cannot delete — category may have products")),
    });

    // Exactly as the server returns them: register order (A, B, C ...), never re-sorted by name.
    const all: any[] = useMemo(() => [...(categories || [])], [categories]);
    const topLevel = all.filter((c) => !c.parent_id);
    const shown = useMemo(() => {
        const needle = q.trim().toLowerCase();
        return needle ? all.filter((c) => `${c.code ?? ""} ${c.name} ${c.slug ?? ""}`.toLowerCase().includes(needle)) : all;
    }, [all, q]);

    return (
        <div className="mx-auto max-w-[1100px] space-y-4 pb-10">
            <div className="flex flex-wrap items-end justify-between gap-3 px-1">
                <div>
                    <h1 className="text-[28px] font-semibold leading-tight text-[#14151a] sm:text-[34px]">Categories</h1>
                    <p className="text-sm text-[#8b8f97]">{all.length} categor{all.length === 1 ? "y" : "ies"} in register order - a new one takes the next letter</p>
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
                            {topLevel.map((c: any) => <option key={c.id} value={c.id}>{c.code} - {c.name}</option>)}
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

            {all.length > 0 && (
                <section className="rounded-[26px] bg-white p-4">
                    <label className="flex items-center gap-2 rounded-full bg-[#f1f2f4] px-4 py-2.5 text-sm">
                        <Search size={14} className="text-[#8b8f97]" />
                        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search categories"
                            className="w-full bg-transparent outline-none placeholder:text-[#a0a4ab]" />
                    </label>
                </section>
            )}

            {isLoading ? (
                <div className="space-y-3">{[1, 2, 3].map((i) => <div key={i} className="h-20 animate-pulse rounded-[26px] bg-white" />)}</div>
            ) : shown.length === 0 ? (
                <div className="rounded-[26px] bg-white p-12 text-center text-sm text-[#9ca0a8]">
                    {all.length === 0 ? "No categories yet." : "No category matches your search."}
                </div>
            ) : (
                <section className="rounded-[26px] bg-white p-3 sm:p-4">
                    <ul className="divide-y divide-[#f1f2f4]">
                        {shown.map((cat: any, idx: number) => (
                            <li key={cat.id} className="flex items-center gap-3 py-3">
                                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#14151a] text-xl font-semibold text-white" aria-label={`Category ${cat.code}`}>{cat.code}</span>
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
                                        <div className="min-w-0 flex-1">
                                            <p className="break-words text-sm font-semibold text-[#14151a] sm:truncate sm:text-[15px]">{cat.name}</p>
                                            <p className="truncate text-xs text-[#a0a4ab]">/{cat.slug}</p>
                                            {cat.children?.length > 0 && (
                                                <ul className="mt-1 space-y-0.5 border-l-2 border-[#f1f2f4] pl-3">
                                                    {cat.children.map((ch: any) => <li key={ch.id} className="truncate text-xs text-[#6b7078]">{ch.name}</li>)}
                                                </ul>
                                            )}
                                        </div>
                                        {!q && (
                                            <span className="flex shrink-0 flex-col">
                                                <button aria-label={`Move ${cat.name} up`} disabled={idx === 0 || moveMutation.isPending}
                                                    onClick={() => moveMutation.mutate({ id: cat.id, direction: "up" })}
                                                    className="flex h-5 w-8 items-center justify-center rounded-t-lg bg-[#f1f2f4] text-[#4b5058] hover:bg-[#14151a] hover:text-white disabled:opacity-30"><ChevronUp size={14} /></button>
                                                <button aria-label={`Move ${cat.name} down`} disabled={idx === shown.length - 1 || moveMutation.isPending}
                                                    onClick={() => moveMutation.mutate({ id: cat.id, direction: "down" })}
                                                    className="mt-px flex h-5 w-8 items-center justify-center rounded-b-lg bg-[#f1f2f4] text-[#4b5058] hover:bg-[#14151a] hover:text-white disabled:opacity-30"><ChevronDown size={14} /></button>
                                            </span>
                                        )}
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
                </section>
            )}
        </div>
    );
}
