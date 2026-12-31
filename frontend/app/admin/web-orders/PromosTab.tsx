"use client";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, uploadsApi } from "@/lib/api";
import toast from "react-hot-toast";
import { ImagePlus, Loader2, Plus, Search, Sparkles, Tag, Trash2, Wrench, X } from "lucide-react";

type Promo = {
    id: string; title: string; blurb: string | null; badge: string | null; part_slugs: string[]; service_ids?: string[];
    starts_at: string | null; ends_at: string | null; is_active: boolean; sort_order: number;
};
type Found = { slug: string; name: string; part_number: string | null; thumbnail_url?: string | null };
type Service = {
    id: string; slug: string; title: string; machine: string | null; summary: string | null; description: string | null;
    image_url: string | null; is_active: boolean; sort_order: number;
};

const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);
const errText = (err: any, fallback: string) => {
    const d = err?.response?.data;
    return (typeof d?.message === "string" && d.message) || (typeof d?.detail === "string" && d.detail) || fallback;
};
const DISCOUNTS = [10, 15, 20, 25, 30, 50];
const field = "mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-normal text-gray-900";

function Thumb({ src, size = 36 }: { src?: string | null; size?: number }) {
    return src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" style={{ width: size, height: size }} className="shrink-0 rounded-md bg-white object-contain ring-1 ring-gray-200" />
    ) : (
        <span style={{ width: size, height: size }} className="flex shrink-0 items-center justify-center rounded-md bg-gray-100 text-gray-400"><Tag size={14} aria-hidden /></span>
    );
}

// ── Services: what Printex does (installation, repairs...), with a picture and an AI-written description ──────

function ServiceEditor({ service, onDone }: { service: Service | null; onDone: () => void }) {
    const queryClient = useQueryClient();
    const fileInput = useRef<HTMLInputElement>(null);
    const [title, setTitle] = useState(service?.title ?? "");
    const [machine, setMachine] = useState(service?.machine ?? "");
    const [notes, setNotes] = useState("");
    const [summary, setSummary] = useState(service?.summary ?? "");
    const [description, setDescription] = useState(service?.description ?? "");
    const [image, setImage] = useState<string | null>(service?.image_url ?? null);
    const [active, setActive] = useState(service?.is_active ?? true);
    const [uploading, setUploading] = useState(false);
    const [writing, setWriting] = useState(false);

    const pick = async (file: File | undefined) => {
        if (!file) return;
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) { toast.error("Choose a JPEG, PNG or WEBP picture."); return; }
        if (file.size > 5 * 1024 * 1024) { toast.error("That picture is over 5 MB. Choose a smaller one."); return; }
        setUploading(true);
        try {
            const r = await uploadsApi.image(file, "services");
            setImage(r.data.url);
        } catch (err: any) {
            toast.error(errText(err, "Could not upload the picture. Try again."));
        } finally {
            setUploading(false);
            if (fileInput.current) fileInput.current.value = "";
        }
    };

    const write = async () => {
        if (title.trim().length < 3) { toast.error("Type the service name first, for example Installation of the SM 52."); return; }
        if ((summary.trim() || description.trim()) && !window.confirm("Replace the text you already have with a new suggestion?")) return;
        setWriting(true);
        try {
            const r = await api.post("/services/draft", { title: title.trim(), machine: machine.trim() || null, notes: notes.trim() || null });
            setSummary(String(r.data.summary ?? ""));
            setDescription(String(r.data.description ?? ""));
            if (r.data.source === "template") toast("The AI is not available right now, so I filled in a simple starter text. Edit it as you like.", { icon: "✍️" });
            else toast.success("Written. Read it and change anything you like.");
        } catch (err: any) {
            toast.error(errText(err, "Could not write the description. You can type it yourself."));
        } finally {
            setWriting(false);
        }
    };

    const save = useMutation({
        mutationFn: () => {
            const body = { title: title.trim(), machine: machine.trim(), summary: summary.trim(), description: description.trim(), image_url: image ?? "", is_active: active };
            return service ? api.patch(`/services/${service.id}`, body) : api.post("/services", body);
        },
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["services"] }); toast.success(service ? "Service saved" : "Service added"); onDone(); },
        onError: (err: any) => toast.error(errText(err, "Could not save the service. Check the fields and try again.")),
    });
    const why = title.trim().length < 3 ? "Give the service a name" : "";

    return (
        <div className="admin-card space-y-4 p-5">
            <h3 className="font-bold text-gray-900">{service ? "Edit service" : "New service"}</h3>
            <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
                <label className="text-xs font-semibold text-gray-600">Service name
                    <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} placeholder="Installation of the SM 52" className={field} />
                </label>
                <label className="text-xs font-semibold text-gray-600">Machine (optional)
                    <input value={machine} onChange={(e) => setMachine(e.target.value)} maxLength={100} placeholder="SM 52" className={field} />
                </label>
            </div>

            <div>
                <p className="text-xs font-semibold text-gray-600">Picture</p>
                <div className="mt-1 flex flex-wrap items-center gap-3">
                    {image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={image} alt="" className="h-24 w-36 rounded-xl object-cover ring-1 ring-gray-200" />
                    ) : (
                        <span className="flex h-24 w-36 items-center justify-center rounded-xl bg-gray-100 text-gray-400"><Wrench size={28} aria-hidden /></span>
                    )}
                    <div className="space-y-2">
                        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => void pick(e.target.files?.[0])} className="sr-only" id="service-photo" />
                        <button type="button" onClick={() => fileInput.current?.click()} disabled={uploading} className="glass-btn text-sm">
                            {uploading ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <ImagePlus size={14} aria-hidden />} {image ? "Change picture" : "Add a picture"}
                        </button>
                        {image && <button type="button" onClick={() => setImage(null)} className="block text-xs font-semibold text-gray-500 hover:text-red-600">Remove picture</button>}
                        <p className="max-w-xs text-xs text-gray-500">For example engineers at work on a press. JPEG, PNG or WEBP, up to 5 MB.</p>
                    </div>
                </div>
            </div>

            <div className="rounded-xl bg-orange-50 p-4">
                <p className="flex items-center gap-1.5 text-sm font-bold text-orange-900"><Sparkles size={15} aria-hidden /> Let the AI write it</p>
                <p className="mt-1 text-xs text-orange-900/80">Type the service name (and the machine), then press the button. It writes a short hook and a description for your customers. You can change every word.</p>
                <label className="mt-2 block text-xs font-semibold text-orange-900">Anything it should mention? (optional)
                    <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="for example: includes alignment and test prints" className={`${field} bg-white`} />
                </label>
                <button type="button" onClick={() => void write()} disabled={writing} className="mt-3 rounded-xl bg-[#14151a] px-4 py-2 text-sm font-bold text-white disabled:opacity-60">
                    {writing ? <><Loader2 size={14} className="mr-1 inline animate-spin" aria-hidden />Writing…</> : <><Sparkles size={14} className="mr-1 inline" aria-hidden />Write the description</>}
                </button>
            </div>

            <label className="block text-xs font-semibold text-gray-600">One line that hooks the customer
                <input value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={300} className={field} />
                <span className="mt-0.5 block text-right text-[11px] font-normal text-gray-400">{summary.length}/300</span>
            </label>
            <label className="block text-xs font-semibold text-gray-600">Description shown on the service page
                <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} rows={9} className={field} />
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="h-4 w-4" /> Show this service on the website
            </label>

            <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => save.mutate()} disabled={save.isPending || uploading || Boolean(why)} title={why || undefined} className="rounded-xl bg-[#ff3d00] px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">{save.isPending ? "Saving…" : "Save service"}</button>
                <button onClick={onDone} className="glass-btn text-sm">Cancel</button>
                {why && <span className="text-xs text-gray-500">{why}.</span>}
            </div>
        </div>
    );
}

function ServicesPanel() {
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState<Service | "new" | null>(null);
    const { data, isLoading, isError, refetch } = useQuery<Service[]>({ queryKey: ["services"], queryFn: () => api.get("/services").then((r) => r.data) });
    const patch = useMutation({
        mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api.patch(`/services/${id}`, body),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ["services"] }),
        onError: (err: any) => toast.error(errText(err, "Could not update. Try again.")),
    });
    const remove = useMutation({
        mutationFn: (id: string) => api.delete(`/services/${id}`),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["services"] }); queryClient.invalidateQueries({ queryKey: ["promos"] }); toast.success("Service deleted"); },
        onError: (err: any) => toast.error(errText(err, "Could not delete. Try again.")),
    });

    if (editing) return <ServiceEditor service={editing === "new" ? null : editing} onDone={() => setEditing(null)} />;
    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="max-w-xl text-sm text-gray-600">Services are the work you do for customers: installation, repairs, servicing. Each gets its own page on the website. You can feature any service in a promotion.</p>
                <button onClick={() => setEditing("new")} className="rounded-xl bg-[#ff3d00] px-4 py-2.5 text-sm font-bold text-white"><Plus size={14} className="mr-1 inline" aria-hidden />New service</button>
            </div>
            {isLoading ? (
                <div className="admin-card p-6 text-sm text-gray-500">Loading services…</div>
            ) : isError ? (
                <div className="admin-card p-6"><p className="font-semibold text-gray-800">Services could not be loaded.</p><button onClick={() => refetch()} className="glass-btn mt-3 text-sm">Try again</button></div>
            ) : (data ?? []).length === 0 ? (
                <div className="admin-card p-8 text-center">
                    <Wrench className="mx-auto text-gray-400" size={28} aria-hidden />
                    <p className="mt-2 font-semibold text-gray-800">No services yet.</p>
                    <p className="mt-1 text-sm text-gray-500">Press &ldquo;New service&rdquo;, type for example &ldquo;Installation of the SM 52&rdquo;, add a picture and let the AI write the description.</p>
                </div>
            ) : (
                (data ?? []).map((s) => (
                    <div key={s.id} className="admin-card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                        <div className="flex min-w-0 items-center gap-3">
                            {s.image_url ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={s.image_url} alt="" className="h-14 w-20 shrink-0 rounded-lg object-cover ring-1 ring-gray-200" />
                            ) : (
                                <span className="flex h-14 w-20 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-400"><Wrench size={20} aria-hidden /></span>
                            )}
                            <div className="min-w-0">
                                <p className="truncate font-bold text-gray-900">{s.title}</p>
                                <p className="truncate text-gray-500">{s.machine ? `${s.machine} · ` : ""}{s.is_active ? "Showing on the website" : "Hidden"}</p>
                            </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <button onClick={() => patch.mutate({ id: s.id, body: { is_active: !s.is_active } })} className="glass-btn text-xs">{s.is_active ? "Hide" : "Show"}</button>
                            <button onClick={() => setEditing(s)} className="glass-btn text-xs">Edit</button>
                            <button
                                onClick={() => { if (window.confirm(`Delete the service "${s.title}"? It also leaves any promotion that features it. This cannot be undone.`)) remove.mutate(s.id); }}
                                aria-label={`Delete ${s.title}`}
                                className="rounded-lg p-2 text-gray-400 hover:bg-red-50 hover:text-red-600"
                            ><Trash2 size={15} aria-hidden /></button>
                        </div>
                    </div>
                ))
            )}
        </div>
    );
}

// ── Promotions: parts and services put on offer ──────────────────────────────────────────────────────────────

function Editor({ promo, onDone }: { promo: Promo | null; onDone: () => void }) {
    const queryClient = useQueryClient();
    const [title, setTitle] = useState(promo?.title ?? "");
    const [blurb, setBlurb] = useState(promo?.blurb ?? "");
    const [badge, setBadge] = useState(promo?.badge ?? "");
    const [starts, setStarts] = useState(toLocal(promo?.starts_at ?? null));
    const [ends, setEnds] = useState(toLocal(promo?.ends_at ?? null));
    const [chosen, setChosen] = useState<Found[]>((promo?.part_slugs ?? []).map((s) => ({ slug: s, name: s.replace(/-/g, " "), part_number: null })));
    const [serviceIds, setServiceIds] = useState<string[]>(promo?.service_ids ?? []);
    const [term, setTerm] = useState("");
    const [results, setResults] = useState<Found[]>([]);
    const [searching, setSearching] = useState(false);
    const [searched, setSearched] = useState("");
    const { data: services } = useQuery<Service[]>({ queryKey: ["services"], queryFn: () => api.get("/services").then((r) => r.data) });

    // When editing, look up the real names and photos of the parts already on the offer.
    useEffect(() => {
        if (!promo || promo.part_slugs.length === 0) return;
        let gone = false;
        Promise.all(promo.part_slugs.map((s) => api.get(`/public/parts/${encodeURIComponent(s)}`).then((r) => r.data as Found).catch(() => null))).then((all) => {
            if (gone) return;
            const byslug = new Map(all.filter((x): x is Found => Boolean(x)).map((x) => [x.slug, x]));
            setChosen((cur) => cur.map((c) => (byslug.has(c.slug) ? { slug: c.slug, name: byslug.get(c.slug)!.name, part_number: byslug.get(c.slug)!.part_number, thumbnail_url: byslug.get(c.slug)!.thumbnail_url } : c)));
        });
        return () => { gone = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Search as you type (after a short pause), no need to press the button.
    useEffect(() => {
        const q = term.trim();
        if (q.length < 2) { setResults([]); setSearched(""); return; }
        let gone = false;
        const id = window.setTimeout(async () => {
            setSearching(true);
            try {
                const r = await api.get("/public/parts", { params: { search: q, limit: 8 } });
                if (!gone) { setResults(r.data.items); setSearched(q); }
            } catch {
                if (!gone) toast.error("Could not search the parts. Try again.");
            } finally {
                if (!gone) setSearching(false);
            }
        }, 350);
        return () => { gone = true; window.clearTimeout(id); };
    }, [term]);

    const discount = (() => { const m = /^(\d{1,2})% off$/.exec(badge.trim()); return m ? Number(m[1]) : null; })();

    const save = useMutation({
        mutationFn: () => {
            const body = {
                title: title.trim(), blurb: blurb.trim(), badge: badge.trim(), part_slugs: chosen.map((c) => c.slug), service_ids: serviceIds,
                starts_at: fromLocal(starts), ends_at: fromLocal(ends),
            };
            return promo ? api.patch(`/promos/${promo.id}`, { ...body, clear_dates: !starts && !ends }) : api.post("/promos", body);
        },
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["promos"] }); toast.success(promo ? "Promotion saved" : "Promotion added. It is now on the website."); onDone(); },
        onError: (err: any) => toast.error(errText(err, "Could not save the promotion. Check the fields and try again.")),
    });

    const why = title.trim().length < 2 ? "Give the promotion a title" : chosen.length === 0 && serviceIds.length === 0 ? "Add at least one part or service" : "";
    const picked = (services ?? []).filter((s) => serviceIds.includes(s.id));
    const previewImage = chosen[0]?.thumbnail_url ?? picked[0]?.image_url ?? null;
    const previewName = chosen[0]?.name ?? picked[0]?.title ?? "Your part or service";

    return (
        <div className="admin-card space-y-5 p-5">
            <h3 className="font-bold text-gray-900">{promo ? "Edit promotion" : "New promotion"}</h3>

            <div className="grid gap-5 lg:grid-cols-[1fr_15rem]">
                <div className="space-y-4">
                    <label className="block text-xs font-semibold text-gray-600">Title
                        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="for example Pneumatic valves, this week" className={field} />
                    </label>

                    <div>
                        <p className="text-xs font-semibold text-gray-600">Discount shown on each item</p>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                            {DISCOUNTS.map((n) => (
                                <button key={n} type="button" onClick={() => setBadge(discount === n ? "" : `${n}% off`)} aria-pressed={discount === n}
                                    className={`rounded-full px-3 py-1.5 text-xs font-bold ${discount === n ? "bg-[#ff3d00] text-white" : "bg-gray-100 text-gray-700 hover:bg-gray-200"}`}>{n}% off</button>
                            ))}
                            <input value={badge} onChange={(e) => setBadge(e.target.value)} maxLength={40} placeholder="or type: Online exclusive" aria-label="Badge text" className="min-w-[10rem] flex-1 rounded-lg border border-gray-200 px-3 py-1.5 text-sm" />
                        </div>
                        <p className="mt-1 text-[11px] text-gray-500">The website shows no prices. This badge is the offer customers see.</p>
                    </div>

                    <label className="block text-xs font-semibold text-gray-600">One line for customers
                        <input value={blurb} onChange={(e) => setBlurb(e.target.value)} maxLength={300} className={field} />
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="text-xs font-semibold text-gray-600">Starts (optional)
                            <input type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} className={field} />
                        </label>
                        <label className="text-xs font-semibold text-gray-600">Ends (optional)
                            <input type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} className={field} />
                        </label>
                    </div>
                </div>

                <aside aria-label="How it looks on the website" className="self-start rounded-2xl bg-gray-50 p-3">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500">How it looks on the website</p>
                    <div className="relative mt-2 aspect-[1/0.9] overflow-hidden rounded-2xl bg-gray-100">
                        {previewImage ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={previewImage} alt="" className="h-full w-full bg-white object-contain p-2" />
                        ) : (
                            <span className="flex h-full items-center justify-center text-gray-300"><Tag size={36} aria-hidden /></span>
                        )}
                        {(badge.trim() || title.trim()) && <span className="absolute left-2 top-2 max-w-[75%] truncate rounded-full bg-[#ff3d00] px-3 py-1 text-xs font-bold text-white">{badge.trim() || title.trim()}</span>}
                    </div>
                    <p className="mt-2 truncate text-sm font-semibold text-gray-900">{previewName}</p>
                    <p className="text-[11px] text-gray-500">{chosen.length} {chosen.length === 1 ? "part" : "parts"} · {serviceIds.length} {serviceIds.length === 1 ? "service" : "services"}</p>
                </aside>
            </div>

            <div>
                <p className="text-xs font-semibold text-gray-600">Parts on offer</p>
                <div className="relative mt-1">
                    <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden />
                    <input
                        value={term}
                        onChange={(e) => setTerm(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
                        placeholder="Start typing a part name or number, for example pneumatic valve"
                        aria-label="Search parts to add"
                        className="w-full rounded-lg border border-gray-200 py-2 pl-9 pr-9 text-sm"
                    />
                    {searching && <Loader2 size={14} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-gray-400" aria-hidden />}
                </div>
                {results.length > 0 && (
                    <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200 text-sm">
                        {results.map((p) => {
                            const has = chosen.some((c) => c.slug === p.slug);
                            return (
                                <li key={p.slug} className="flex items-center justify-between gap-3 px-3 py-2">
                                    <span className="flex min-w-0 items-center gap-3"><Thumb src={p.thumbnail_url} /><span className="min-w-0 truncate">{p.name}{p.part_number ? <span className="text-gray-500"> · {p.part_number}</span> : null}</span></span>
                                    <button type="button" disabled={has} onClick={() => setChosen((c) => [...c, p])} className="glass-btn shrink-0 text-xs disabled:opacity-50">{has ? "Added" : <><Plus size={12} aria-hidden /> Add</>}</button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {results.length === 0 && searched && !searching && <p className="mt-2 text-xs text-gray-500">No part matches &ldquo;{searched}&rdquo;. Try another word or the part number.</p>}
                {chosen.length > 0 ? (
                    <ul className="mt-3 flex flex-wrap gap-2">
                        {chosen.map((c) => (
                            <li key={c.slug} className="inline-flex items-center gap-2 rounded-full bg-orange-50 py-1 pl-1 pr-1 text-xs font-semibold text-orange-800">
                                <Thumb src={c.thumbnail_url} size={24} />
                                {c.name}
                                <button type="button" onClick={() => setChosen((all) => all.filter((x) => x.slug !== c.slug))} aria-label={`Remove ${c.name}`} className="rounded-full p-1 hover:bg-orange-100"><X size={12} aria-hidden /></button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="mt-2 text-xs text-gray-500">Search for a part, then press Add. It then shows on the Promos page and in the Promos row on the home page, with the picture of the part and your badge.</p>
                )}
            </div>

            <div>
                <p className="text-xs font-semibold text-gray-600">Services on offer</p>
                {(services ?? []).filter((s) => s.is_active || serviceIds.includes(s.id)).length === 0 ? (
                    <p className="mt-1 text-xs text-gray-500">No services yet. Close this and open the Services tab to add one, for example &ldquo;Installation of the SM 52&rdquo;.</p>
                ) : (
                    <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                        {(services ?? []).filter((s) => s.is_active || serviceIds.includes(s.id)).map((s) => {
                            const on = serviceIds.includes(s.id);
                            return (
                                <li key={s.id}>
                                    <button type="button" aria-pressed={on} onClick={() => setServiceIds((cur) => (on ? cur.filter((x) => x !== s.id) : [...cur, s.id]))}
                                        className={`flex w-full items-center gap-3 rounded-xl border-2 p-2 text-left text-sm ${on ? "border-[#ff3d00] bg-orange-50" : "border-gray-200 bg-white hover:border-gray-300"}`}>
                                        {s.image_url ? (
                                            // eslint-disable-next-line @next/next/no-img-element
                                            <img src={s.image_url} alt="" className="h-12 w-16 shrink-0 rounded-lg object-cover" />
                                        ) : (
                                            <span className="flex h-12 w-16 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-400"><Wrench size={18} aria-hidden /></span>
                                        )}
                                        <span className="min-w-0 flex-1"><span className="block truncate font-semibold text-gray-900">{s.title}</span><span className="block truncate text-xs text-gray-500">{s.machine || "Service"}{!s.is_active ? " · hidden" : ""}</span></span>
                                        <span className={`shrink-0 text-xs font-bold ${on ? "text-[#ff3d00]" : "text-gray-400"}`}>{on ? "Added" : "Add"}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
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

function PromotionsPanel() {
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState<Promo | "new" | null>(null);
    const { data, isLoading, isError, refetch } = useQuery<Promo[]>({ queryKey: ["promos"], queryFn: () => api.get("/promos").then((r) => r.data) });

    const patch = useMutation({
        mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api.patch(`/promos/${id}`, body),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ["promos"] }),
        onError: (err: any) => toast.error(errText(err, "Could not update. Try again.")),
    });
    const remove = useMutation({
        mutationFn: (id: string) => api.delete(`/promos/${id}`),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["promos"] }); toast.success("Promotion deleted"); },
        onError: (err: any) => toast.error(errText(err, "Could not delete. Try again.")),
    });

    if (editing) return <Editor promo={editing === "new" ? null : editing} onDone={() => setEditing(null)} />;

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="max-w-xl text-sm text-gray-600">Promotions appear on the website&apos;s Promos page, in the home page banners and in the Promos row. Put parts and services on offer; the picture comes from the part or the service.</p>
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
                    <p className="mt-1 text-sm text-gray-500">Press &ldquo;New promotion&rdquo;, choose some parts or services and the website shows them on its Promos page and home page.</p>
                </div>
            ) : (
                (data ?? []).map((p) => {
                    const sc = p.service_ids?.length ?? 0;
                    return (
                        <div key={p.id} className="admin-card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                            <div className="min-w-0">
                                <p className="font-bold text-gray-900">{p.title}{p.badge ? <span className="ml-2 rounded-full bg-orange-50 px-2 py-0.5 text-xs font-bold text-orange-700">{p.badge}</span> : null}</p>
                                <p className="text-gray-500">
                                    {p.part_slugs.length} {p.part_slugs.length === 1 ? "part" : "parts"}{sc > 0 ? ` · ${sc} ${sc === 1 ? "service" : "services"}` : ""}
                                    {p.ends_at ? ` · ends ${new Date(p.ends_at).toLocaleDateString("en-KE", { dateStyle: "medium" })}` : ""} · {p.is_active ? "Showing on the website" : "Hidden"}
                                </p>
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
                    );
                })
            )}
        </div>
    );
}

// Offers and services shown on the Sales website.
export default function PromosTab() {
    const [view, setView] = useState<"promos" | "services">("promos");
    const tab = (id: "promos" | "services", label: string, Icon: React.ElementType) => (
        <button type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-bold ${view === id ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-800"}`}>
            <Icon size={14} aria-hidden /> {label}
        </button>
    );
    return (
        <div className="space-y-4">
            <div role="tablist" aria-label="Promotions or services" className="inline-flex gap-1 rounded-xl bg-gray-100 p-1">
                {tab("promos", "Promotions", Tag)}
                {tab("services", "Services", Wrench)}
            </div>
            {view === "promos" ? <PromotionsPanel /> : <ServicesPanel />}
        </div>
    );
}
