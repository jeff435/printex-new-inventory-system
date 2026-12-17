"use client";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAdminBranchStore, usePendingPiStore, useAuthStore } from "@/stores";
import toast from "react-hot-toast";
import {
    Plus, Search, Pencil, Package, FileText, LayoutGrid, List, X, ChevronLeft, ChevronRight,
    Power, Tag, Ruler, Boxes, Cog, Check,
} from "lucide-react";
import Link from "next/link";
import PartThumb, { imageItems, imageLabel } from "@/components/admin/PartThumb";
import { kshFromUsd, useUsdRate } from "@/lib/usdRate";
import ConfirmDialog from "@/components/admin/ConfirmDialog";
import SelectionBanner from "@/components/admin/SelectionBanner";
import { useLongPress } from "@/lib/useLongPress";

const INK = "#14151a";
const ACCENT = "#ff3d00";

const STOCK_BADGE: Record<string, { label: string; cls: string }> = {
    in_stock: { label: "In stock", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
    low_stock: { label: "Low", cls: "bg-amber-50 text-amber-700 ring-amber-200" },
    out_of_stock: { label: "Out of stock", cls: "bg-red-50 text-red-600 ring-red-200" },
};

const STOCK_FILTERS = [
    { id: "all", label: "All" },
    { id: "in_stock", label: "In stock" },
    { id: "low_stock", label: "Low" },
    { id: "out_of_stock", label: "Out" },
];

const kes = (cents: number | null | undefined) =>
    cents ? `KSh ${(cents / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}` : "Not priced yet";

/** "$3.5" from USD cents; "" when the part has no buying price. */
const usd = (cents: number | null | undefined) =>
    cents == null ? "" : `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

function StockBadge({ status, qty }: { status: string; qty?: number }) {
    const b = STOCK_BADGE[status] ?? STOCK_BADGE.out_of_stock;
    return (
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${b.cls}`}>
            {b.label}{qty != null && status !== "out_of_stock" ? ` · ${qty}` : ""}
        </span>
    );
}

/** Image that tilts toward the pointer — the "alive" feel on cards and in the viewer. */
/** Stable 0–99 number from a string, so a part keeps the same crop on every visit. */
function hash100(s: string) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h % 100;
}

function TiltImage({ src, alt, strength = 8, className = "", variant }: { src?: string | null; alt: string; strength?: number; className?: string; variant?: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const [failed, setFailed] = useState(false);
    // Many parts of one type share a photo of that type; a different crop per
    // part keeps the grid from looking like the same picture repeated.
    const h = variant && src?.includes("/parts/photos/") ? hash100(variant) : null;
    const imgStyle = h === null ? undefined : {
        objectPosition: `${15 + (h * 7) % 70}% ${15 + (h * 13) % 70}%`,
        transform: `scale(${1.12 + (h % 25) / 100})`,
    };
    const move = (e: React.PointerEvent) => {
        const el = ref.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5;
        const y = (e.clientY - r.top) / r.height - 0.5;
        el.style.transform = `perspective(700px) rotateY(${x * strength}deg) rotateX(${-y * strength}deg) scale(1.03)`;
    };
    const reset = () => { if (ref.current) ref.current.style.transform = ""; };
    return (
        <div className={`overflow-hidden ${className}`} onPointerMove={move} onPointerLeave={reset}>
            <div ref={ref} className="h-full w-full transition-transform duration-200 ease-out will-change-transform">
                {src && !failed ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} style={imgStyle} className="h-full w-full object-cover" />
                ) : (
                    <div className="flex h-full w-full items-center justify-center bg-[#f1f2f4] text-[#a0a4ab]"><Package size={28} /></div>
                )}
            </div>
        </div>
    );
}

function PartDrawer({
    partId, onClose, canManage, canSeeCost, onAddToPi, onToggle, isSelected,
}: {
    partId: string; onClose: () => void; canManage: boolean; canSeeCost: boolean;
    onAddToPi: (p: any) => void; onToggle: (p: any) => void; isSelected: boolean;
}) {
    const [active, setActive] = useState(0);
    const usdRate = useUsdRate(canSeeCost);
    const { data: p, isLoading } = useQuery({
        queryKey: ["admin-product", partId],
        queryFn: () => api.get(`/products/${partId}`).then((r) => r.data),
    });

    useEffect(() => { setActive(0); }, [partId]);
    useEffect(() => {
        const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", h);
        return () => window.removeEventListener("keydown", h);
    }, [onClose]);

    const items = p ? imageItems(p) : [];
    const imgs = items.map((i) => i.url);
    const current = items[active];
    const tags: string[] = (p?.tags ?? []).map((t: any) => (typeof t === "string" ? t : t?.name)).filter(Boolean);

    return (
        <div className="fixed inset-0 z-[70] flex justify-end">
            <button aria-label="Close" onClick={onClose} className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" />
            <aside className="relative flex h-full w-full max-w-[520px] flex-col overflow-y-auto bg-white shadow-2xl">
                <button onClick={onClose} className="absolute right-4 top-4 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-[#14151a] shadow ring-1 ring-black/5 hover:bg-white">
                    <X size={16} />
                </button>
                {isLoading || !p ? (
                    <div className="space-y-4 p-6">
                        <div className="aspect-square animate-pulse rounded-3xl bg-[#f1f2f4]" />
                        <div className="h-6 w-2/3 animate-pulse rounded bg-[#f1f2f4]" />
                        <div className="h-20 animate-pulse rounded bg-[#f1f2f4]" />
                    </div>
                ) : (
                    <>
                        <div className="bg-gradient-to-b from-[#f1f2f4] to-white p-5 pb-2">
                            <TiltImage src={imgs[active]} alt={p.name} strength={10} className="aspect-square w-full rounded-3xl bg-white shadow-sm ring-1 ring-black/5" />
                            {imgs.length > 1 && (
                                <div className="mt-3 flex gap-2">
                                    {imgs.map((u, i) => (
                                        <button
                                            key={u + i}
                                            onClick={() => setActive(i)}
                                            className={`group relative h-16 w-16 overflow-hidden rounded-2xl ring-2 transition ${i === active ? "ring-[#ff3d00]" : "ring-transparent hover:ring-black/10"}`}
                                            title={imageLabel(u)}
                                        >
                                            <PartThumb src={u} alt={`${p.name} ${i + 1}`} className="h-full w-full" />
                                        </button>
                                    ))}
                                    <span className="ml-1 self-center text-xs text-[#6b7078]">{imgs[active] ? imageLabel(imgs[active]) : ""}</span>
                                </div>
                            )}
                            {current?.alt && imgs[active]?.includes("/parts/photos/") && (
                                <p className="mt-2 px-1 text-[11px] leading-snug text-[#8b8f97]">
                                    A photo of this type of part, not the exact item.{" "}
                                    {current.credit_url ? (
                                        <a href={current.credit_url} target="_blank" rel="noreferrer" className="underline">
                                            {current.alt.replace(/^.*representative photo \(/, "").replace(/\)$/, "")}
                                        </a>
                                    ) : null}
                                </p>
                            )}
                        </div>

                        <div className="space-y-5 p-6 pt-3">
                            <div>
                                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                                    <StockBadge status={p.stock_status ?? "out_of_stock"} qty={p.quantity_on_hand} />
                                    {p.category?.name && <span className="rounded-full bg-[#f1f2f4] px-2 py-0.5 text-[11px] font-medium text-[#4b5058]">{p.category.name}</span>}
                                    {p.status !== "active" && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium capitalize text-gray-500">{p.status}</span>}
                                </div>
                                <h2 className="text-2xl font-bold leading-tight" style={{ color: INK }}>{p.name}</h2>
                                <div className="mt-2 flex flex-wrap gap-2 text-xs">
                                    {p.part_number && <span className="rounded-lg bg-blue-50 px-2 py-1 font-mono text-blue-700">Part no. {p.part_number}</span>}
                                    <span className="rounded-lg bg-[#f1f2f4] px-2 py-1 font-mono text-[#4b5058]">SKU {p.sku}</span>
                                </div>
                            </div>

                            <div className="flex items-end justify-between rounded-2xl p-4 text-white" style={{ background: INK }}>
                                <div>
                                    <p className="text-xs text-white/60">Selling price</p>
                                    <p className="text-2xl font-bold">{kes(p.price_kes)}</p>
                                </div>
                                {canSeeCost && p.buying_price_usd != null && (
                                    <div className="text-right">
                                        <p className="text-xs text-white/60">Buying cost</p>
                                        <p className="text-base font-semibold">${(p.buying_price_usd / 100).toLocaleString()}</p>
                                        <p className="text-xs text-white/70">{usdRate !== undefined && `≈ ${kshFromUsd(p.buying_price_usd / 100, usdRate)}`}</p>
                                    </div>
                                )}
                            </div>

                            {(p.functionality || p.short_description) && (
                                <div className="rounded-2xl border border-[#ffd9cc] bg-[#fff6f2] p-4">
                                    <h3 className="mb-1 flex items-center gap-1.5 text-sm font-semibold" style={{ color: INK }}>
                                        <Cog size={14} className="text-[#ff3d00]" /> What it does
                                    </h3>
                                    {p.short_description && <p className="text-sm font-medium" style={{ color: INK }}>{p.short_description}</p>}
                                    {p.functionality && <p className="mt-1.5 text-sm leading-relaxed text-[#4b5058]">{p.functionality}</p>}
                                </div>
                            )}

                            {(p.description || p.short_description) && (
                                <div>
                                    <h3 className="mb-1 text-sm font-semibold" style={{ color: INK }}>About this part</h3>
                                    <p className="text-sm leading-relaxed text-[#4b5058]">{p.description || p.short_description}</p>
                                </div>
                            )}

                            <dl className="grid grid-cols-2 gap-3 text-sm">
                                {p.unit && (
                                    <div className="rounded-2xl bg-[#f7f7f8] p-3">
                                        <dt className="flex items-center gap-1 text-xs text-[#8b8f97]"><Ruler size={12} /> Unit</dt>
                                        <dd className="mt-0.5 font-medium capitalize" style={{ color: INK }}>{p.unit_value ? `${p.unit_value} ` : ""}{p.unit}</dd>
                                    </div>
                                )}
                                <div className="rounded-2xl bg-[#f7f7f8] p-3">
                                    <dt className="flex items-center gap-1 text-xs text-[#8b8f97]"><Boxes size={12} /> On hand</dt>
                                    <dd className="mt-0.5 font-medium" style={{ color: INK }}>{p.quantity_on_hand ?? 0} units</dd>
                                </div>
                            </dl>

                            {tags.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                    {tags.map((t) => (
                                        <span key={t} className="inline-flex items-center gap-1 rounded-full border border-[#e6e8eb] px-2.5 py-1 text-xs text-[#4b5058]">
                                            <Tag size={10} /> {t}
                                        </span>
                                    ))}
                                </div>
                            )}

                            <div className="flex flex-wrap gap-2 pt-1">
                                <button onClick={() => onAddToPi(p)} className="flex flex-1 items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold text-white" style={{ background: isSelected ? "#16a34a" : ACCENT }}>
                                    {isSelected ? <><Check size={16} /> Selected for proforma — tap to remove</> : <><FileText size={16} /> Select for proforma invoice</>}
                                </button>
                                {canManage && (
                                    <>
                                        <Link href={`/admin/products/new?edit=${p.id}`} className="flex items-center justify-center gap-2 rounded-2xl border border-[#e6e8eb] px-4 py-3 text-sm font-semibold hover:bg-[#f7f7f8]" style={{ color: INK }}>
                                            <Pencil size={15} /> Edit
                                        </Link>
                                        <button onClick={() => onToggle(p)} className="flex items-center justify-center gap-2 rounded-2xl border border-[#e6e8eb] px-4 py-3 text-sm font-semibold hover:bg-[#f7f7f8]" style={{ color: INK }}>
                                            <Power size={15} /> {p.status === "active" ? "Deactivate" : "Activate"}
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>
                    </>
                )}
            </aside>
        </div>
    );
}

function ProductsInner() {
    const queryClient = useQueryClient();
    const router = useRouter();
    const params = useSearchParams();
    const { addParts } = usePendingPiStore();
    const { user } = useAuthStore();
    useAdminBranchStore(); // keep the store subscribed so branch switches re-render

    const canManage = user?.role === "super_admin" || user?.role === "director" || user?.role === "secretary";
    // Same as the original parts table: every staff role saw the buying cost.
    const canSeeCost = canManage;
    const usdRate = useUsdRate(canSeeCost);

    // Parts ticked for a proforma invoice. Kept across searches and pages, so
    // you can search, tick, search again, tick, and review everything at the end.
    const [selected, setSelected] = useState<Record<string, any>>({});
    const [reviewOpen, setReviewOpen] = useState(false);
    const selectedList = Object.values(selected);
    // Selection mode: switched on by a long press on a phone or tablet, by the
    // "Select several parts" button, or by Ctrl/Shift-click on a computer. While
    // it is on, tapping a part ticks it instead of opening it.
    const [selectMode, setSelectMode] = useState(false);
    const [askClear, setAskClear] = useState(false);
    const selecting = selectMode || selectedList.length > 0;
    const [isTouch, setIsTouch] = useState(false);
    useEffect(() => { setIsTouch(window.matchMedia("(hover: none) and (pointer: coarse)").matches); }, []);
    const press = useLongPress();

    const [search, setSearch] = useState(params.get("search") ?? "");
    const [debounced, setDebounced] = useState(search);
    const [stock, setStock] = useState(params.get("stock") ?? "all");
    const [statusFilter, setStatusFilter] = useState("all");
    const [categoryId, setCategoryId] = useState<string>(params.get("category") ?? "");
    const [view, setView] = useState<"grid" | "list">("grid");
    const [page, setPage] = useState(1);
    const [openId, setOpenId] = useState<string | null>(params.get("open"));

    // Remember the viewing style; default to the list on very narrow screens' sibling (grid reads better on phones too).
    useEffect(() => {
        const v = localStorage.getItem("px-catalogue-view");
        if (v === "grid" || v === "list") setView(v);
    }, []);
    useEffect(() => { localStorage.setItem("px-catalogue-view", view); }, [view]);
    useEffect(() => {
        const t = setTimeout(() => { setDebounced(search); setPage(1); }, 250);
        return () => clearTimeout(t);
    }, [search]);
    // The header search box navigates here with ?search=…; follow it.
    useEffect(() => {
        const s = params.get("search");
        if (s !== null && s !== search) setSearch(s);
        const o = params.get("open");
        if (o) setOpenId(o);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [params]);

    const { data: cats } = useQuery({
        queryKey: ["admin-categories-chips"],
        queryFn: () => api.get("/categories").then((r) => r.data),
        staleTime: 5 * 60_000,
    });
    const categories: any[] = useMemo(() => {
        const raw = Array.isArray(cats) ? cats : cats?.items ?? [];
        // Register order (A, B, C ...) exactly as the server sends it.
        return raw.filter((c: any) => c && c.name);
    }, [cats]);

    const { data, isLoading, isError, error, isFetching } = useQuery({
        queryKey: ["admin-products", debounced, stock, statusFilter, categoryId, page],
        queryFn: () =>
            api.get("/products", {
                params: {
                    search: debounced || undefined,
                    stock_status: stock === "all" ? undefined : stock,
                    status: statusFilter === "all" ? undefined : statusFilter,
                    category_id: categoryId || undefined,
                    page,
                    limit: 24,
                },
            }).then((r) => r.data),
        placeholderData: (prev) => prev,
    });

    const toggleMutation = useMutation({
        mutationFn: ({ id, status }: { id: string; status: string }) => api.patch(`/products/${id}`, { status }),
        onSuccess: (_d, v) => {
            queryClient.invalidateQueries({ queryKey: ["admin-products"] });
            queryClient.invalidateQueries({ queryKey: ["admin-product", v.id] });
            toast.success("Status updated");
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || err.response?.data?.message || "Update failed"),
    });

    const products: any[] = data?.items ?? [];
    const totalPages = data?.pages ?? 1;

    // Tick / untick a part. Nothing is sent to an invoice until the review is confirmed.
    const handleSelect = (p: any) =>
        setSelected((prev) => {
            if (prev[p.id]) {
                const { [p.id]: _gone, ...rest } = prev;
                return rest;
            }
            return {
                ...prev,
                [p.id]: {
                    id: p.id, name: p.name, sku: p.sku, part_number: p.part_number, price_kes: p.price_kes,
                    thumbnail_url: p.thumbnail_url, buying_price_usd: p.buying_price_usd,
                },
            };
        });
    const removeSelected = (id: string) =>
        setSelected((prev) => {
            const { [id]: _gone, ...rest } = prev;
            return rest;
        });
    // Closing the review automatically once the last part is removed.
    useEffect(() => { if (selectedList.length === 0) setReviewOpen(false); }, [selectedList.length]);
    useEffect(() => {
        if (!reviewOpen) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setReviewOpen(false); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [reviewOpen]);
    const confirmSelected = () => {
        if (selectedList.length === 0) return;
        addParts(selectedList.map((p) => ({ product_id: p.id, name: p.name, sku: p.sku, part_number: p.part_number, price_kes: p.price_kes })));
        toast.success(`${selectedList.length} part${selectedList.length === 1 ? "" : "s"} added — opening Proforma Invoice`);
        setSelected({});
        setSelectMode(false);
        setReviewOpen(false);
        router.push("/admin/proforma-invoices?fromProducts=1");
    };
    const handleToggle = (p: any) =>
        toggleMutation.mutate({ id: p.id, status: p.status === "active" ? "inactive" : "active" });

    // A long press starts selecting with that part ticked.
    const startSelecting = (p: any) => { setSelectMode(true); if (!selected[p.id]) handleSelect(p); };
    // A tap or click on a part: tick it while selecting, otherwise open it.
    const tapPart = (p: any, e?: React.MouseEvent) => {
        if (press.consumed()) return;
        if (selecting) { handleSelect(p); return; }
        if (e && (e.ctrlKey || e.metaKey || e.shiftKey)) { startSelecting(p); return; }
        setOpenId(p.id);
    };
    const stopSelecting = () => { setSelected({}); setSelectMode(false); setAskClear(false); };
    const rowRing = (p: any) => (selected[p.id] ? "outline outline-2 outline-green-500" : "");
    const tick = (p: any) => (
        <span aria-hidden className={`flex h-6 w-6 items-center justify-center rounded-md border-2 ${selected[p.id] ? "border-green-600 bg-green-600 text-white" : "border-[#c4c7cd] bg-white"}`}>
            {selected[p.id] && <Check size={14} />}
        </span>
    );

    const filtersActive = !!(debounced || stock !== "all" || statusFilter !== "all" || categoryId);

    return (
        <div className="space-y-4">
            {/* Toolbar */}
            <div className="rounded-3xl bg-white p-3 shadow-sm ring-1 ring-black/5 sm:p-4">
                <div className="flex flex-wrap items-center gap-2">
                    <div className="relative min-w-[200px] flex-1">
                        <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#8b8f97]" />
                        <input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Search by name, part number or SKU…"
                            className="w-full rounded-2xl border border-[#e6e8eb] bg-[#f7f7f8] py-2.5 pl-10 pr-9 text-sm text-[#14151a] placeholder:text-[#a0a4ab] focus:border-[#ff3d00] focus:outline-none focus:ring-2 focus:ring-[#ff3d00]/20"
                        />
                        {search && (
                            <button onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-[#8b8f97] hover:text-[#14151a]" aria-label="Clear search"><X size={14} /></button>
                        )}
                    </div>

                    <div className="flex rounded-2xl bg-[#f1f2f4] p-1">
                        {STOCK_FILTERS.map((f) => (
                            <button
                                key={f.id}
                                onClick={() => { setStock(f.id); setPage(1); }}
                                className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${stock === f.id ? "bg-[#14151a] text-white shadow" : "text-[#4b5058] hover:text-[#14151a]"}`}
                            >{f.label}</button>
                        ))}
                    </div>

                    <select
                        value={statusFilter}
                        onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
                        className="rounded-2xl border border-[#e6e8eb] bg-white px-3 py-2.5 text-xs font-medium text-[#4b5058] focus:outline-none focus:ring-2 focus:ring-[#ff3d00]/20"
                        aria-label="Listing status"
                    >
                        <option value="all">Any listing</option>
                        <option value="active">Active</option>
                        <option value="inactive">Inactive</option>
                        <option value="discontinued">Discontinued</option>
                    </select>

                    <div className="flex rounded-2xl bg-[#f1f2f4] p-1">
                        <button onClick={() => setView("grid")} aria-label="Grid view" className={`rounded-xl p-2 ${view === "grid" ? "bg-white shadow" : "text-[#8b8f97]"}`}><LayoutGrid size={15} /></button>
                        <button onClick={() => setView("list")} aria-label="List view" className={`rounded-xl p-2 ${view === "list" ? "bg-white shadow" : "text-[#8b8f97]"}`}><List size={15} /></button>
                    </div>

                    {canManage && (
                        <Link href="/admin/products/new" className="flex flex-shrink-0 items-center gap-1.5 rounded-2xl px-4 py-2.5 text-sm font-semibold text-white" style={{ background: INK }}>
                            <Plus size={15} /> Add part
                        </Link>
                    )}
                </div>

                {categories.length > 0 && (
                    <div className="no-scrollbar -mx-1 mt-3 flex gap-2 overflow-x-auto px-1 pb-1">
                        <button
                            onClick={() => { setCategoryId(""); setPage(1); }}
                            className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold ring-1 transition ${!categoryId ? "bg-[#ff3d00] text-white ring-[#ff3d00]" : "bg-white text-[#4b5058] ring-[#e6e8eb] hover:ring-[#14151a]/30"}`}
                        >All parts</button>
                        {categories.map((c: any) => (
                            <button
                                key={c.id}
                                onClick={() => { setCategoryId(categoryId === c.id ? "" : c.id); setPage(1); }}
                                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold ring-1 transition ${categoryId === c.id ? "bg-[#ff3d00] text-white ring-[#ff3d00]" : "bg-white text-[#4b5058] ring-[#e6e8eb] hover:ring-[#14151a]/30"}`}
                            >{c.code ? `${c.code} · ` : ""}{c.name}</button>
                        ))}
                    </div>
                )}
            </div>

            {selecting && (
                <SelectionBanner count={selectedList.length} touch={isTouch} onReview={() => setReviewOpen(true)}
                    onDone={() => (selectedList.length > 0 ? setAskClear(true) : stopSelecting())} />
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[#6b7078]">
                <span>
                    {data ? `${data.total.toLocaleString()} part${data.total === 1 ? "" : "s"}` : "Loading…"}
                    {isFetching && !isLoading ? " · updating…" : ""}
                    {!selecting && <span className="ml-2 text-[#8b8f97]">{isTouch ? "Press and hold a part to select several." : "Tick the boxes, or press Select several, to pick many parts for one invoice."}</span>}
                </span>
                {!selecting && canManage && products.length > 0 && (
                    <button type="button" onClick={() => setSelectMode(true)} className="flex min-h-[36px] items-center gap-1.5 rounded-full bg-white px-3.5 text-xs font-semibold text-[#14151a] ring-1 ring-[#e6e8eb] hover:ring-[#14151a]/30">
                        <Check size={13} /> Select several parts
                    </button>
                )}
                {filtersActive && (
                    <button
                        onClick={() => { setSearch(""); setStock("all"); setStatusFilter("all"); setCategoryId(""); setPage(1); }}
                        className="font-semibold text-[#ff3d00] hover:underline"
                    >Clear filters</button>
                )}
            </div>

            {isLoading ? (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                    {Array.from({ length: 8 }).map((_, i) => <div key={i} className="aspect-[4/5] animate-pulse rounded-3xl bg-[#eceef0]" />)}
                </div>
            ) : isError ? (
                <div className="rounded-3xl bg-white p-14 text-center ring-1 ring-black/5">
                    <Package size={32} className="mx-auto mb-3 text-red-300" />
                    <p className="text-sm font-medium text-red-500">Couldn't load parts</p>
                    <p className="mt-1 text-xs text-[#8b8f97]">
                        {(error as any)?.response?.data?.detail || (error as any)?.message || "Check that the backend is running."}
                    </p>
                </div>
            ) : products.length === 0 ? (
                <div className="rounded-3xl bg-white p-14 text-center ring-1 ring-black/5">
                    <Package size={32} className="mx-auto mb-3 text-[#c4c7cd]" />
                    <p className="text-sm text-[#6b7078]">{filtersActive ? "No parts match those filters." : "No parts yet."}</p>
                </div>
            ) : view === "grid" ? (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                    {products.map((p) => (
                        <div key={p.id} {...press.bind(() => startSelecting(p))}
                            className={`group relative select-none overflow-hidden rounded-3xl bg-white shadow-sm ring-1 ring-black/5 transition [-webkit-touch-callout:none] hover:-translate-y-0.5 hover:shadow-lg ${rowRing(p)}`}>
                            <button onClick={(e) => tapPart(p, e)} className="block w-full text-left">
                                <div className="relative">
                                    <TiltImage src={p.thumbnail_url} alt={p.name} variant={p.id} className="aspect-square w-full bg-[#f1f2f4]" />
                                    <div className="absolute left-2.5 top-2.5"><StockBadge status={p.stock_status} qty={p.quantity_on_hand} /></div>
                                    {selecting && <div className="absolute right-2.5 top-2.5">{tick(p)}</div>}
                                    <span className="absolute bottom-2.5 left-2.5 max-w-[85%] truncate rounded-lg bg-black/70 px-2 py-1 font-mono text-[11px] font-semibold text-white backdrop-blur">
                                        {p.part_number || p.sku}
                                    </span>
                                </div>
                                <div className="p-3.5">
                                    {p.category_name && <p className="mb-0.5 text-[11px] font-medium uppercase tracking-wide text-[#8b8f97]">{p.category_name}</p>}
                                    <p className="line-clamp-2 text-sm font-semibold leading-snug text-[#14151a]">{p.name}</p>
                                    {p.part_number && <p className="mt-1 truncate font-mono text-[11px] text-[#6b7078]">{p.part_number}</p>}
                                    {p.short_description && <p className="mt-1.5 line-clamp-2 text-[12px] leading-snug text-[#6b7078]" title={p.short_description}>{p.short_description}</p>}
                                    <p className="mt-2 text-sm font-bold" style={{ color: p.price_kes ? INK : "#a0a4ab" }}>{kes(p.price_kes)}</p>
                                    {canSeeCost && p.buying_price_usd != null && p.buying_price_usd > 0 && (
                                        <p className="mt-0.5 text-[11px] font-semibold text-orange-500" title="Buying price in US dollars">
                                            Buying {usd(p.buying_price_usd)}
                                            {usdRate !== undefined && <span className="font-normal text-[#8b8f97]"> ≈ {kshFromUsd(p.buying_price_usd / 100, usdRate)}</span>}
                                        </p>
                                    )}
                                </div>
                            </button>
                            <button
                                onClick={() => handleSelect(p)}
                                title={selected[p.id] ? "Selected — tap to remove" : "Select for proforma invoice"}
                                aria-label={selected[p.id] ? `Remove ${p.name} from the proforma selection` : `Select ${p.name} for a proforma invoice`}
                                aria-pressed={!!selected[p.id]}
                                className="absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-full text-white shadow-md transition"
                                style={{ background: selected[p.id] ? "#16a34a" : ACCENT }}
                            >{selected[p.id] ? <Check size={16} /> : <FileText size={15} />}</button>
                        </div>
                    ))}
                </div>
            ) : (
                <div className="overflow-hidden rounded-3xl bg-white shadow-sm ring-1 ring-black/5">
                    <ul className="divide-y divide-[#eef0f2]">
                        {products.map((p) => (
                            <li key={p.id} {...press.bind(() => startSelecting(p))}
                                className={`flex select-none items-center gap-3 px-3 py-2.5 [-webkit-touch-callout:none] hover:bg-[#fafafa] sm:px-4 ${selected[p.id] ? "bg-green-50" : ""}`}>
                                {selecting && tick(p)}
                                <button onClick={(e) => tapPart(p, e)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                                    <PartThumb src={p.thumbnail_url} alt={p.name} className="h-12 w-12 rounded-2xl" />
                                    <span className="min-w-0">
                                        <span className="block truncate text-sm font-semibold text-[#14151a]">{p.name}</span>
                                        <span className="block truncate font-mono text-[11px] text-[#6b7078]">{p.part_number || p.sku}{p.category_name ? ` · ${p.category_name}` : ""}</span>
                                        {p.short_description && <span className="block truncate text-[12px] text-[#8b8f97]">{p.short_description}</span>}
                                    </span>
                                </button>
                                <div className="hidden sm:block"><StockBadge status={p.stock_status} qty={p.quantity_on_hand} /></div>
                                <div className="w-28 text-right">
                                    <p className="text-sm font-bold text-[#14151a]">{kes(p.price_kes)}</p>
                                    {canSeeCost && p.buying_price_usd != null && p.buying_price_usd > 0 && (
                                        <p className="text-[11px] font-semibold text-orange-500" title="Buying price in US dollars">Buying {usd(p.buying_price_usd)}</p>
                                    )}
                                </div>
                                <button
                                    onClick={() => handleSelect(p)}
                                    title={selected[p.id] ? "Selected — tap to remove" : "Select for proforma invoice"}
                                    aria-pressed={!!selected[p.id]}
                                    className={`flex h-8 w-8 items-center justify-center rounded-full ${selected[p.id] ? "bg-green-600 text-white" : "bg-[#f1f2f4] text-[#ff3d00] hover:bg-[#ff3d00] hover:text-white"}`}
                                >{selected[p.id] ? <Check size={15} /> : <FileText size={14} />}</button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {totalPages > 1 && (
                <div className="flex items-center justify-center gap-3 pt-1">
                    <button disabled={page === 1} onClick={() => setPage(page - 1)} className="flex h-9 w-9 items-center justify-center rounded-full bg-white ring-1 ring-black/10 disabled:opacity-40" aria-label="Previous page"><ChevronLeft size={16} /></button>
                    <span className="text-xs font-medium text-[#4b5058]">Page {page} of {totalPages}</span>
                    <button disabled={page === totalPages} onClick={() => setPage(page + 1)} className="flex h-9 w-9 items-center justify-center rounded-full bg-white ring-1 ring-black/10 disabled:opacity-40" aria-label="Next page"><ChevronRight size={16} /></button>
                </div>
            )}

            {openId && (
                <PartDrawer
                    partId={openId}
                    onClose={() => setOpenId(null)}
                    canManage={canManage}
                    canSeeCost={canSeeCost}
                    onAddToPi={handleSelect}
                    isSelected={!!selected[openId]}
                    onToggle={handleToggle}
                />
            )}

            {/* Selection bar — appears once at least one part is ticked */}
            {selectedList.length > 0 && !reviewOpen && (
                <div className="fixed inset-x-0 bottom-4 z-[60] flex justify-center px-3 print:hidden">
                    <div className="flex w-full max-w-xl items-center gap-3 rounded-3xl border border-white/30 bg-[#14151a]/80 p-2.5 pl-4 text-white shadow-2xl backdrop-blur-xl">
                        <FileText size={16} className="shrink-0 text-[#ff7a4d]" />
                        <p className="min-w-0 flex-1 truncate text-sm font-semibold">
                            {selectedList.length} part{selectedList.length === 1 ? "" : "s"} selected
                            <span className="ml-1 hidden font-normal text-white/60 sm:inline">— keep choosing, or review</span>
                        </p>
                        <button onClick={() => setAskClear(true)} className="rounded-full px-3 py-2 text-xs font-semibold text-white/70 hover:text-white">Clear</button>
                        <button onClick={() => setReviewOpen(true)} className="rounded-full px-4 py-2 text-sm font-semibold text-white" style={{ background: ACCENT }}>
                            Review &amp; create
                        </button>
                    </div>
                </div>
            )}

            <ConfirmDialog open={askClear} tone="danger" title="Clear your chosen parts?"
                confirmLabel="Yes, clear them" onConfirm={stopSelecting} onCancel={() => setAskClear(false)}>
                {selectedList.length} chosen part{selectedList.length === 1 ? "" : "s"} will be dropped and no invoice is made. You can start choosing again at any time.
            </ConfirmDialog>

            {/* "Are you satisfied?" review — glass window listing every chosen part */}
            {reviewOpen && selectedList.length > 0 && (
                <div className="fixed inset-0 z-[80] flex items-end justify-center p-3 sm:items-center print:hidden" role="dialog" aria-modal="true" aria-label="Review selected parts">
                    <button aria-label="Keep choosing" onClick={() => setReviewOpen(false)} className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
                    <div className="relative flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-white/25 bg-white/80 text-[#14151a] shadow-2xl backdrop-blur-2xl">
                        <div className="px-5 pb-2 pt-5">
                            <h2 className="text-lg font-bold">Are you satisfied with these parts?</h2>
                            <p className="mt-0.5 text-sm text-[#4b5058]">
                                These {selectedList.length} part{selectedList.length === 1 ? "" : "s"} will be added to a new proforma invoice. Remove any you don&apos;t want, or go back to add more.
                            </p>
                        </div>
                        <ul className="min-h-0 flex-1 divide-y divide-black/5 overflow-y-auto px-3">
                            {selectedList.map((p) => (
                                <li key={p.id} className="flex items-center gap-3 px-2 py-2.5">
                                    <PartThumb src={p.thumbnail_url} alt={p.name} className="h-12 w-12 rounded-2xl" />
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-sm font-semibold">{p.name}</p>
                                        <p className="truncate font-mono text-[11px] text-[#6b7078]">{p.part_number || p.sku}</p>
                                    </div>
                                    <div className="text-right">
                                        <p className="text-sm font-bold">{kes(p.price_kes)}</p>
                                        {canSeeCost && p.buying_price_usd != null && p.buying_price_usd > 0 && (
                                            <p className="text-[11px] font-semibold text-orange-500">Buying {usd(p.buying_price_usd)}</p>
                                        )}
                                    </div>
                                    <button onClick={() => removeSelected(p.id)} aria-label={`Remove ${p.name}`} className="rounded-full p-1.5 text-[#8b8f97] hover:bg-black/5 hover:text-red-600"><X size={15} /></button>
                                </li>
                            ))}
                        </ul>
                        <div className="flex flex-col-reverse gap-2 border-t border-black/5 p-4 sm:flex-row sm:justify-end">
                            <button onClick={() => setReviewOpen(false)} className="rounded-2xl border border-black/10 bg-white/60 px-4 py-2.5 text-sm font-semibold hover:bg-white">
                                No, keep choosing
                            </button>
                            <button onClick={confirmSelected} className="rounded-2xl px-5 py-2.5 text-sm font-semibold text-white" style={{ background: ACCENT }}>
                                Yes, create proforma invoice
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function AdminProductsPage() {
    return (
        <Suspense fallback={<div className="h-40 animate-pulse rounded-3xl bg-[#eceef0]" />}>
            <ProductsInner />
        </Suspense>
    );
}
