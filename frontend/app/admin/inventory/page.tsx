"use client";
import { Fragment, useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { api, inventoryPdfBlob } from "@/lib/api";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { useRouter } from "next/navigation";
import { useAdminBranchStore, useAuthStore, usePendingPiStore } from "@/stores";
import ConfirmDialog from "@/components/admin/ConfirmDialog";
import SelectionBanner from "@/components/admin/SelectionBanner";
import { useLongPress } from "@/lib/useLongPress";
import toast from "react-hot-toast";
import PartThumb from "@/components/admin/PartThumb";
import InventoryAnalytics from "@/components/admin/InventoryAnalytics";
import { kshFromUsd, useUsdRate } from "@/lib/usdRate";
import { Search, Plus, Minus, Printer, FileSpreadsheet, Loader2, Check, ChevronLeft, ChevronRight } from "lucide-react";

type StockStatus = "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK";

const STOCK_STYLE: Record<StockStatus, string> = {
    IN_STOCK: "bg-green-100 text-green-700",
    LOW_STOCK: "bg-yellow-100 text-yellow-700",
    OUT_OF_STOCK: "bg-red-100 text-red-600",
};

const STOCK_LABEL: Record<StockStatus, string> = {
    IN_STOCK: "In stock",
    LOW_STOCK: "Low stock",
    OUT_OF_STOCK: "Out of stock",
};

const INP = "px-3 py-2.5 text-sm bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400 text-gray-800 placeholder:text-gray-400";

function downloadBlob(blob: Blob, filename: string) {
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
}

/**
 * "On hand" you can simply type over. Change 8 to 10 (or 8 to 3) and that exact
 * number is saved: when you press Enter, click away, pause for 2 seconds, or leave
 * the page. The server works out the difference itself, so the stock ledger still
 * shows who set it and by how much.
 */
function OnHandCell({ item, branchId, onSaved }: { item: any; branchId: string; onSaved: (fresh: any) => void }) {
    const current: number = item.quantity_on_hand;
    const [draft, setDraft] = useState(String(current));
    const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
    const dirty = useRef(false);
    const inFlight = useRef(false);
    const queued = useRef<string | null>(null);   // a newer number typed while a save was still running
    const currentRef = useRef(current);
    currentRef.current = current;
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Follow the server (other people's changes, the 10s refresh) unless the
    // person is in the middle of typing.
    useEffect(() => { if (!dirty.current) setDraft(String(current)); }, [current]);

    // Sends the exact number typed ("set stock to 10"), never a difference worked
    // out here - so a repeated save, or someone else changing the part from another
    // phone/laptop meanwhile, can't push the stock to a random figure.
    const save = async (text: string) => {
        if (timer.current) { clearTimeout(timer.current); timer.current = null; }
        const target = parseInt(text, 10);
        if (text.trim() === "" || isNaN(target) || target < 0) {
            dirty.current = false; setDraft(String(currentRef.current)); return;
        }
        if (inFlight.current) { queued.current = text; return; }
        if (target === currentRef.current) { dirty.current = false; setState("idle"); return; }
        inFlight.current = true;
        setState("saving");
        try {
            const res = await api.post(`/inventory/set/${item.product_id}/${branchId}`, null, { params: { quantity: target, note: "Set from inventory page" } });
            setDraft(String(res.data?.quantity_on_hand ?? target));
            setState("saved");
            onSaved(res.data);
            setTimeout(() => setState("idle"), 1800);
        } catch (err: any) {
            setDraft(String(currentRef.current));
            setState("idle");
            toast.error((err.response?.data?.detail || err.response?.data?.message) || "Couldn't save the stock");
        } finally {
            inFlight.current = false;
            const next = queued.current;
            queued.current = null;
            if (next !== null) { void save(next); } else { dirty.current = false; }
        }
    };

    // Anything typed but not yet saved is saved when you leave this row's page
    // or switch tabs/apps, so a number is never silently dropped.
    const saveRef = useRef(save);
    saveRef.current = save;
    useEffect(() => {
        const flush = () => { if (dirty.current && !inFlight.current) void saveRef.current(draftRef.current); };
        const onHide = () => { if (document.visibilityState === "hidden") flush(); };
        document.addEventListener("visibilitychange", onHide);
        // Closing or reloading the tab cancels ordinary requests, so send this one with
        // keepalive. It is safe to repeat: it sets the exact number.
        const flushHard = () => {
            if (!dirty.current) return;
            const n = parseInt(draftRef.current, 10);
            if (isNaN(n) || n < 0 || n === currentRef.current) return;
            try {
                fetch(`${api.defaults.baseURL}/inventory/set/${item.product_id}/${branchId}?quantity=${n}&note=${encodeURIComponent("Set from inventory page")}`, {
                    method: "POST", keepalive: true,
                    headers: { Authorization: `Bearer ${localStorage.getItem("access_token") ?? ""}` },
                }).catch(() => {});
            } catch { /* nothing more can be done while the page is closing */ }
        };
        window.addEventListener("pagehide", flushHard);
        return () => {
            document.removeEventListener("visibilitychange", onHide);
            window.removeEventListener("pagehide", flushHard);
            if (timer.current) clearTimeout(timer.current);
            flush();
        };
    }, []);

    return (
        <div className="inline-flex items-center justify-center gap-1.5">
            <input
                type="number" min="0" inputMode="numeric"
                aria-label={`On hand for ${item.product?.name ?? "part"}`}
                value={draft}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                    dirty.current = true; setDraft(e.target.value); setState("idle");
                    // Saves by itself 2s after you stop typing (safe: it sends the exact number).
                    if (timer.current) clearTimeout(timer.current);
                    const v = e.target.value;
                    timer.current = setTimeout(() => { if (!inFlight.current) void save(v); }, 2000);
                }}
                onBlur={() => { if (dirty.current && !inFlight.current) save(draft); }}
                onKeyDown={(e) => {
                    if (e.key === "Enter") { (e.target as HTMLInputElement).blur(); }
                    if (e.key === "Escape") { dirty.current = false; setDraft(String(currentRef.current)); (e.target as HTMLInputElement).blur(); }
                }}
                className="w-20 rounded-xl border border-gray-200 bg-white px-2 py-1.5 text-center text-sm font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-400 print:border-0"
            />
            <span className="w-4 print:hidden">
                {state === "saving" && <Loader2 size={13} className="animate-spin text-gray-400" />}
                {state === "saved" && <Check size={14} className="text-green-600" />}
                {state === "idle" && draft !== String(current) && <span className="block h-2 w-2 rounded-full bg-amber-400" title="Not saved yet - press Enter" />}
            </span>
        </div>
    );
}

const PAGE_SIZE = 50;
const VIEW_KEY = "printex-inventory-view";
const nf = new Intl.NumberFormat("en-US");

export default function AdminInventoryPage() {
    const queryClient = useQueryClient();
    const { selectedBranchId } = useAdminBranchStore();
    const role = useAuthStore((s) => s.user?.role);
    const showUsd = role === "super_admin" || role === "director";           // stock-value totals
    const showPartUsd = showUsd || role === "secretary";                       // each part's buying price
    const usdRate = useUsdRate(showPartUsd);
    const router = useRouter();
    const { addParts } = usePendingPiStore();
    // Picking parts for a proforma invoice (same as the Parts catalogue): a long
    // press on a phone, Ctrl/Shift-click or "Select several parts" on a computer.
    // Chosen parts are collected, then added to a new invoice after a yes / no.
    const [picked, setPicked] = useState<Record<string, any>>({});
    const [pickMode, setPickMode] = useState(false);
    const [askCreate, setAskCreate] = useState(false);
    const [askDrop, setAskDrop] = useState(false);
    const pickedList = Object.values(picked);
    const picking = pickMode || pickedList.length > 0;
    const [isTouch, setIsTouch] = useState(false);
    useEffect(() => { setIsTouch(window.matchMedia("(hover: none) and (pointer: coarse)").matches); }, []);
    const press = useLongPress();
    const [search, setSearch] = useState("");
    const [filter, setFilter] = useState("all");
    // "" = every category, "A".."Z" = one register category, "other" = older price-list parts.
    const [letter, setLetter] = useState("");
    const [page, setPage] = useState(1);
    // Rows you just edited. They stay on screen where they were even if the edit
    // makes them drop out of the current filter (e.g. adding stock to a "Low stock" row).
    const [pinned, setPinned] = useState<Record<string, { item: any; index: number }>>({});

    // Where you were (category, page, search, stock filter) is kept in the address
    // bar and for this browser tab, so an update, a refresh, or coming back from
    // another page puts you straight back on the same page of the same category.
    // Links such as the dashboard's "Low" / "Out" buttons (?status=LOW_STOCK) still win.
    const [restored, setRestored] = useState(false);
    const pendingPage = useRef<number | null>(null);
    useEffect(() => {
        const sp = new URLSearchParams(window.location.search);
        let saved: Record<string, string> = {};
        try { saved = JSON.parse(sessionStorage.getItem(VIEW_KEY) || "{}") || {}; } catch { /* ignore */ }
        const fromUrl = ["status", "search", "letter", "page"].some((k) => sp.has(k));
        const get = (k: string) => (fromUrl ? sp.get(k) : saved[k]) ?? "";
        const st = get("status").toUpperCase();
        if (st === "IN_STOCK" || st === "LOW_STOCK" || st === "OUT_OF_STOCK") setFilter(st);
        const q = get("search");
        if (q) setSearch(q);
        const l = get("letter").toUpperCase();
        if (l === "OTHER" || /^[A-Z]$/.test(l)) setLetter(l === "OTHER" ? "other" : l);
        const pg = parseInt(get("page"), 10);
        if (pg > 1) pendingPage.current = pg;
        setRestored(true);
    }, []);

    // A new search, filter, category or branch starts again from page 1 - but the
    // very first pass after restoring keeps the page you were on.
    const viewKey = `${search}|${filter}|${selectedBranchId}|${letter}`;
    const lastViewKey = useRef<string | null>(null);
    useEffect(() => {
        if (!restored || selectedBranchId === null) return;
        if (lastViewKey.current === null) {
            lastViewKey.current = viewKey;
            if (pendingPage.current) { setPage(pendingPage.current); pendingPage.current = null; }
            return;
        }
        if (lastViewKey.current !== viewKey) {
            lastViewKey.current = viewKey;
            setPage(1);
            setPinned({});
        }
    }, [restored, selectedBranchId, viewKey]);
    useEffect(() => { setPinned({}); }, [page]);

    // Write the current view back to the address bar + this tab's memory.
    useEffect(() => {
        if (!restored) return;
        const sp = new URLSearchParams(window.location.search);
        const put = (k: string, v: string | null) => { if (v) sp.set(k, v); else sp.delete(k); };
        const view = {
            letter: letter === "other" ? "other" : letter,
            search: search || "",
            status: filter === "all" ? "" : filter,
            page: page > 1 ? String(page) : "",
        };
        (Object.keys(view) as (keyof typeof view)[]).forEach((k) => put(k, view[k] || null));
        const qs = sp.toString();
        window.history.replaceState(window.history.state, "", qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
        try { sessionStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* ignore */ }
    }, [restored, letter, search, filter, page]);
    const [adjustQtys, setAdjustQtys] = useState<Record<string, string>>({});
    const [exporting, setExporting] = useState(false);

    const filters = {
        branch_id: selectedBranchId || undefined,
        search: search || undefined,
        stock_status: filter === "all" ? undefined : filter,
        register_column: letter || undefined,
    };

    // The A-Z tabs: parts / units / value per register letter, for the same
    // branch, search and status as the table (so a tab's count = what opens).
    const lettersQuery = useQuery({
        queryKey: ["admin-inventory-letters", search, filter, selectedBranchId],
        queryFn: () =>
            api.get("/inventory/letters", {
                params: { branch_id: selectedBranchId || undefined, search: search || undefined, stock_status: filter === "all" ? undefined : filter },
            }).then((r) => r.data),
        enabled: restored && selectedBranchId !== null,
        placeholderData: keepPreviousData,
        refetchInterval: 10_000,
        refetchOnWindowFocus: true,
    });
    // Choosing a category brings the parts table into view, wherever you are on the page.
    const pickLetter = (l: string) => {
        setLetter(l);
        setTimeout(() => document.getElementById("inventory-table")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    };
    const letterRows: any[] = lettersQuery.data?.letters ?? [];
    const letterInfo = (l: string) => letterRows.find((r) => r.letter === l);
    const current = letter ? letterInfo(letter) : null;

    const { data, isLoading } = useQuery({
        queryKey: ["admin-inventory", search, filter, selectedBranchId, letter, page],
        queryFn: () =>
            api.get("/inventory", {
                params: { limit: PAGE_SIZE, page, ...filters },
            }).then((r) => r.data),
        enabled: restored && selectedBranchId !== null,
        placeholderData: keepPreviousData,   // keep the old page on screen while the next loads
        // Two people on two different laptops/phones can be looking at the
        // same branch at once. Without this, whoever adjusted stock sees it
        // update instantly (via invalidateQueries below) but everyone else's
        // screen stays stale until they manually refresh. Polling every 15s
        // plus refetching whenever a device's tab/app regains focus keeps
        // every screen close to live without needing a websocket server.
        refetchInterval: 10_000,
        refetchOnWindowFocus: true,
    });

    // Manual add (+) or deduct (-) — one button press moves stock by
    // whatever quantity is typed, in that direction, and the backend logs
    // it in the stock_movements ledger so it's clear later who added or
    // removed how much and when. Every staff role (including secretary)
    // keeps the same access it already had — this merge doesn't change it.
    const [pendingProductId, setPendingProductId] = useState<string | null>(null);

    const serverItems: any[] = data?.items ?? [];
    const serverItemsRef = useRef<any[]>([]);
    serverItemsRef.current = serverItems;

    // After any stock edit: show the saved numbers at once (no flicker back to the
    // old value while the list reloads), pin the row where it is, and refresh the
    // list plus the A-Z counts.
    const applyEdit = (fresh: any) => {
        if (!fresh?.id) return;
        const patch = {
            quantity_on_hand: fresh.quantity_on_hand,
            quantity_reserved: fresh.quantity_reserved,
            stock_status: fresh.stock_status,
        };
        queryClient.setQueriesData({ queryKey: ["admin-inventory"] }, (old: any) =>
            old?.items ? { ...old, items: old.items.map((i: any) => (i.id === fresh.id ? { ...i, ...patch } : i)) } : old);
        const idx = serverItemsRef.current.findIndex((i) => i.id === fresh.id);
        if (idx >= 0) {
            const base = serverItemsRef.current[idx];
            setPinned((p) => ({ ...p, [fresh.id]: { item: { ...base, ...patch }, index: idx } }));
        }
        queryClient.invalidateQueries({ queryKey: ["admin-inventory"] });
        queryClient.invalidateQueries({ queryKey: ["admin-inventory-letters"] });
    };

    const adjustMutation = useMutation({
        mutationFn: ({ productId, delta }: { productId: string; delta: number }) =>
            api.post(`/inventory/adjust/${productId}/${selectedBranchId}`, null, {
                params: { delta },
            }),
        onMutate: (vars) => setPendingProductId(vars.productId),
        onSuccess: (res, vars) => {
            applyEdit(res.data);
            toast.success(vars.delta > 0 ? "Stock added" : "Stock deducted");
            setAdjustQtys((p) => ({ ...p, [vars.productId]: "" }));
        },
        onError: (err: any) => toast.error((err.response?.data?.detail || err.response?.data?.message) || "Stock update failed"),
        onSettled: () => setPendingProductId(null),
    });

    const serverIds = new Set(serverItems.map((i) => i.id));
    const items: any[] = [...serverItems];
    Object.values(pinned)
        .filter((p) => !serverIds.has(p.item.id))
        .sort((a, b) => a.index - b.index)
        .forEach((p) => items.splice(Math.min(p.index, items.length), 0, p.item));
    const total: number = data?.total ?? serverItems.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const firstShown = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
    const lastShown = (page - 1) * PAGE_SIZE + serverItems.length;
    // Page numbers to show: first, last and a window around the current page.
    const pageNumbers = Array.from({ length: totalPages }, (_, i) => i + 1)
        .filter((n) => n === 1 || n === totalPages || Math.abs(n - page) <= 2)
        .reduce<(number | "…")[]>((acc, n) => {
            const prev = acc[acc.length - 1];
            if (typeof prev === "number" && n - prev > 1) acc.push("…");
            acc.push(n);
            return acc;
        }, []);

    // A restored or stale page number past the end (the list got shorter) steps back to the last page.
    useEffect(() => {
        if (data && page > totalPages) setPage(totalPages);
    }, [data, page, totalPages]);

    const handlePrint = () => window.print();

    const handleExportExcel = async () => {
        setExporting(true);
        try {
            const res = await api.get("/inventory/export/excel", { params: filters, responseType: "blob" });
            const filename = `printex-inventory-${new Date().toISOString().slice(0, 10)}.xlsx`;
            downloadBlob(res.data, filename);
            toast.success("Inventory report downloaded");
        } catch (err: any) {
            // responseType: "blob" means an error body also arrives as a Blob —
            // read it as text first so the real failure reason surfaces.
            let message = "Failed to export report";
            const data = err?.response?.data;
            if (data instanceof Blob) {
                try {
                    const text = await data.text();
                    message = JSON.parse(text)?.detail || message;
                } catch {
                    // body wasn't JSON — keep the generic message
                }
            } else if (data?.detail) {
                message = data.detail;
            }
            toast.error(message);
        } finally {
            setExporting(false);
        }
    };

    const togglePick = (item: any) => {
        const p = item.product;
        if (!p) return;
        setPicked((prev) => {
            if (prev[p.id]) { const { [p.id]: _gone, ...rest } = prev; return rest; }
            return { ...prev, [p.id]: { id: p.id, name: p.name, sku: p.sku, part_number: p.part_number, price_kes: p.price_kes } };
        });
    };
    const startPicking = (item: any) => { setPickMode(true); if (item.product && !picked[item.product.id]) togglePick(item); };
    const stopPicking = () => { setPicked({}); setPickMode(false); setAskDrop(false); };
    const confirmPicked = () => {
        if (pickedList.length === 0) return;
        addParts(pickedList.map((p) => ({ product_id: p.id, name: p.name, sku: p.sku, part_number: p.part_number, price_kes: p.price_kes })));
        toast.success(`${pickedList.length} part${pickedList.length === 1 ? "" : "s"} added - opening Proforma Invoice`);
        setPicked({}); setPickMode(false); setAskCreate(false);
        router.push("/admin/proforma-invoices?fromProducts=1");
    };
    const canPick = role === "super_admin" || role === "director" || role === "secretary";

    return (
        <div className="space-y-4">
            {picking && (
                <SelectionBanner count={pickedList.length} touch={isTouch} onReview={() => setAskCreate(true)}
                    onDone={() => (pickedList.length > 0 ? setAskDrop(true) : stopPicking())} />
            )}
            <ConfirmDialog open={askCreate} title="Create a proforma invoice with these parts?" confirmLabel="Yes, create the invoice"
                onConfirm={confirmPicked} onCancel={() => setAskCreate(false)}>
                <ul className="max-h-48 list-disc space-y-0.5 overflow-y-auto pl-4">
                    {pickedList.map((p) => <li key={p.id}>{p.name}</li>)}
                </ul>
                <p className="mt-2">They are added as lines on a new invoice. Nothing is saved or taken off the shelf until you save and mark it.</p>
            </ConfirmDialog>
            <ConfirmDialog open={askDrop} tone="danger" title="Drop your chosen parts?" confirmLabel="Yes, drop them"
                onConfirm={stopPicking} onCancel={() => setAskDrop(false)}>
                {pickedList.length} chosen part{pickedList.length === 1 ? "" : "s"} will be dropped and no invoice is made.
            </ConfirmDialog>
            {/* Print-only heading */}
            <div className="hidden print:block mb-2">
                <h1 className="text-xl font-bold text-gray-900">Printex Inventory Report</h1>
                <p className="text-xs text-gray-500">Generated {new Date().toLocaleString()}</p>
            </div>

            {/* Categories A-Z: click a letter to see only that category's parts */}
            <div className="admin-card p-3 print:hidden" data-testid="letter-tabs">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
                    <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Categories</p>
                    <p className="text-[11px] text-gray-400">
                        {lettersQuery.data ? `${nf.format(lettersQuery.data.total_parts)} parts · ${nf.format(lettersQuery.data.total_units)} units` : ""}
                    </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                    <button
                        onClick={() => pickLetter("")}
                        aria-pressed={letter === ""}
                        className={`flex h-12 min-w-[64px] flex-col items-center justify-center rounded-xl px-3 text-xs font-bold transition ${letter === "" ? "bg-[#14151a] text-white shadow" : "bg-gray-100 text-gray-700 hover:bg-gray-200"}`}
                    >
                        All
                        <span className={`text-[10px] font-medium ${letter === "" ? "text-white/70" : "text-gray-400"}`}>{lettersQuery.data ? nf.format(lettersQuery.data.total_parts) : "–"}</span>
                    </button>
                    {letterRows.map((r) => {
                        const active = letter === r.letter;
                        const empty = r.parts === 0;
                        return (
                            <button
                                key={r.letter}
                                onClick={() => pickLetter(active ? "" : r.letter)}
                                disabled={empty && !active}
                                aria-pressed={active}
                                title={`${r.name ?? ""} · ${r.parts} parts · ${nf.format(r.units)} units`}
                                className={`flex h-12 flex-col items-center justify-center rounded-xl text-sm font-bold transition ${r.letter === "other" ? "min-w-[64px] px-3" : "w-11"} ${active ? "bg-[#ff3d00] text-white shadow" : empty ? "bg-gray-50 text-gray-300 cursor-not-allowed" : "bg-gray-100 text-gray-800 hover:bg-gray-200"}`}
                            >
                                {r.letter === "other" ? "Other" : r.letter}
                                <span className={`text-[10px] font-medium ${active ? "text-white/80" : "text-gray-400"}`}>{r.parts}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Analytics dashboard: health, weekly movement, categories, fast movers, replenishment radar */}
            <InventoryAnalytics
                branchId={selectedBranchId}
                onPickPart={(sku) => {
                    setSearch(sku);
                    setFilter("all");
                    document.getElementById("inventory-table")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
            />

            {/* Toolbar */}
            <div id="inventory-table" className="admin-toolbar flex items-center gap-3 flex-wrap print:hidden">
                <div className="relative flex-1 min-w-[200px]">
                    <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                    <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search by part number, name, or SKU..."
                        className={`w-full pl-9 pr-4 ${INP}`}
                    />
                </div>
                <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    className={INP}
                >
                    <option value="all">All stock</option>
                    <option value="IN_STOCK">In stock</option>
                    <option value="LOW_STOCK">Low stock</option>
                    <option value="OUT_OF_STOCK">Out of stock</option>
                </select>
                <button
                    onClick={handlePrint}
                    className="glass-btn-ghost text-sm flex items-center gap-1.5 flex-shrink-0"
                    title="Print this view"
                >
                    <Printer size={15} />
                    Print
                </button>
                <button
                    onClick={handleExportExcel}
                    disabled={exporting}
                    className="glass-btn text-sm flex items-center gap-1.5 flex-shrink-0 disabled:opacity-50"
                    title="Download as Excel"
                >
                    {exporting ? <Loader2 size={15} className="animate-spin" /> : <FileSpreadsheet size={15} />}
                    {exporting ? "Exporting..." : "Export to Excel"}
                </button>
                <SharePdfButton getPdf={() => inventoryPdfBlob(filters)}
                    filename={`printex-inventory-${new Date().toISOString().slice(0, 10)}.pdf`} title="Printex inventory" iconSize={15}
                    className="flex items-center gap-1.5 flex-shrink-0 rounded-xl bg-[#e7f8ee] px-4 py-2 text-sm font-semibold text-[#0b6b3a] hover:bg-[#d5f2e1] disabled:opacity-60" />
            </div>

            {current && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl admin-card bg-white px-4 py-2.5 text-xs text-gray-600">
                    <span className="text-sm font-bold text-[#14151a]">
                        {current.letter === "other" ? "Other" : `Category ${current.letter}`}{current.name ? ` — ${current.name}` : ""}
                    </span>
                    <span>{current.parts} parts</span>
                    <span>{nf.format(current.units)} units</span>
                    {current.value_kes !== undefined && (
                        <span className="flex items-center gap-1.5">
                            <span className="rounded-full bg-lime-100 px-1.5 py-0.5 text-[10px] font-bold text-lime-700">KES</span>
                            <b className="text-[#14151a]">KSh {nf.format(Math.round(current.value_kes))}</b> at selling price
                        </span>
                    )}
                    {showUsd && current.cost_usd !== undefined && (
                        <span className="flex items-center gap-1.5">
                            <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-700">USD</span>
                            <b className="text-[#14151a]">${new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(current.cost_usd)}</b> at cost
                            {usdRate !== undefined && <span className="font-semibold text-emerald-700">≈ {kshFromUsd(current.cost_usd, usdRate)}</span>}
                        </span>
                    )}
                </div>
            )}

            {!picking && canPick && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-gray-500 print:hidden">
                    <span>{isTouch ? "Press and hold a part to select several for one invoice." : "Select several parts to put on one proforma invoice."}</span>
                    <button type="button" onClick={() => setPickMode(true)} className="flex min-h-[36px] items-center gap-1.5 rounded-full bg-white px-3.5 text-xs font-semibold text-gray-900 ring-1 ring-gray-200 hover:ring-gray-400">
                        <Check size={13} /> Select several parts
                    </button>
                </div>
            )}

            {/* Table */}
            {isLoading || !restored ? (
                <div className="space-y-2">
                    {[1, 2, 3, 4, 5].map((i) => (
                        <div key={i} className="h-16 bg-gray-100 animate-pulse rounded-2xl" />
                    ))}
                </div>
            ) : !selectedBranchId && selectedBranchId !== "" ? (
                <div className="admin-card p-12 text-center text-gray-400 text-sm">
                    Select a branch from the header to view inventory.
                </div>
            ) : items.length === 0 ? (
                <div className="admin-card p-12 text-center text-gray-400 text-sm">
                    No inventory records found.
                </div>
            ) : (
                <div className="admin-card overflow-hidden print:shadow-none print:border-0">
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-gray-100 bg-gray-50/80">
                                    <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Product</th>
                                    <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">{showPartUsd ? "Price (KES) + USD" : "Price (KES)"}</th>
                                    <th className="text-center px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">On Hand</th>
                                    <th className="text-center px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Reserved</th>
                                    <th className="text-center px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Available</th>
                                    <th className="text-center px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Status</th>
                                    <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide print:hidden">Add / Deduct</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {items.map((item: any, idx: number) => {
                                    const available = Math.max(0, item.quantity_on_hand - item.quantity_reserved);
                                    const status = String(item.stock_status).toUpperCase() as StockStatus;
                                    // In the "All" view the rows run A, B, C ... so a heading marks where each category starts.
                                    const rowLetter: string = item.product?.register_column ?? "other";
                                    const prevLetter: string | undefined = idx > 0 ? (items[idx - 1].product?.register_column ?? "other") : undefined;
                                    const heading = !letter && rowLetter !== prevLetter ? letterInfo(rowLetter) : null;
                                    return (
                                        <Fragment key={item.id}>
                                        {heading && (
                                            <tr className="bg-gray-50">
                                                <td colSpan={7} className="px-4 py-2 text-xs font-bold uppercase tracking-wide text-gray-600">
                                                    <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#14151a] text-[11px] text-white">{rowLetter === "other" ? "•" : rowLetter}</span>
                                                    {heading.name ?? (rowLetter === "other" ? "Older price-list parts" : `Category ${rowLetter}`)}
                                                    <span className="ml-2 font-medium normal-case tracking-normal text-gray-400">{heading.parts} parts · {nf.format(heading.units)} units</span>
                                                </td>
                                            </tr>
                                        )}
                                        <tr {...(canPick ? press.bind(() => startPicking(item)) : {})}
                                            onClick={(e) => {
                                                if (!canPick) return;
                                                // Typing a quantity or pressing + / - is not choosing the part.
                                                if ((e.target as HTMLElement).closest("input,button,select,textarea,a")) return;
                                                if (press.consumed()) return;
                                                if (picking) togglePick(item);
                                                else if (e.ctrlKey || e.metaKey || e.shiftKey) startPicking(item);
                                            }}
                                            className={`transition-colors [-webkit-touch-callout:none] ${picked[item.product?.id] ? "bg-green-50" : !serverIds.has(item.id) ? "bg-amber-50/70" : "hover:bg-blue-50/40"}`}>
                                            <td className="px-4 py-3">
                                                <div className="flex items-center gap-3">
                                                    {picking && (
                                                        <span aria-hidden className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-2 ${picked[item.product?.id] ? "border-green-600 bg-green-600 text-white" : "border-gray-300 bg-white"}`}>
                                                            {picked[item.product?.id] && <Check size={14} />}
                                                        </span>
                                                    )}
                                                    <PartThumb src={item.product?.thumbnail_url} alt={item.product?.name ?? "Part"} className="h-11 w-11 rounded-xl" />
                                                    <div className="min-w-0">
                                                        <p className="font-medium text-gray-900 line-clamp-1">{item.product?.name}</p>
                                                        <p className="text-xs text-gray-400 font-mono">
                                                            {item.product?.part_number ? `${item.product.part_number} · ` : ""}{item.product?.sku}
                                                        </p>
                                                        {!serverIds.has(item.id) && (
                                                            <p className="text-[10px] font-medium text-amber-600">Updated — no longer matches this filter, kept here until you change the view</p>
                                                        )}
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="px-4 py-3 text-right whitespace-nowrap text-gray-700">
                                                {item.product?.price_kes ? `KSh ${(item.product.price_kes / 100).toLocaleString("en-KE", { maximumFractionDigits: 2 })}` : <span className="text-gray-400">—</span>}
                                                {/^met(re|er)s?$/i.test(item.product?.unit ?? "") && item.product?.price_kes ? <span className="text-xs text-gray-500"> / m</span> : null}
                                                {showPartUsd && item.product?.buying_price_usd != null && item.product.buying_price_usd > 0 && (
                                                    <span className="ml-2 text-xs font-extrabold text-orange-500" title="Buying price in US dollars">
                                                        ${(item.product.buying_price_usd / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
                                                        {/^met(re|er)s?$/i.test(item.product?.unit ?? "") ? " / m" : ""}
                                                    </span>
                                                )}
                                                {showPartUsd && usdRate !== undefined && item.product?.buying_price_usd != null && item.product.buying_price_usd > 0 && (
                                                    <span className="block text-[11px] text-gray-500" title="Buying price converted to shillings">
                                                        buy ≈ {kshFromUsd(item.product.buying_price_usd / 100, usdRate)}
                                                        {/^met(re|er)s?$/i.test(item.product?.unit ?? "") ? " / m" : ""}
                                                    </span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 text-center font-bold text-gray-900">
                                                <OnHandCell item={item} branchId={item.branch_id} onSaved={applyEdit} />
                                            </td>
                                            <td className="px-4 py-3 text-center text-gray-500">{item.quantity_reserved}</td>
                                            <td className="px-4 py-3 text-center font-bold text-gray-900">{available}</td>
                                            <td className="px-4 py-3 text-center">
                                                <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${STOCK_STYLE[status] ?? "bg-gray-100 text-gray-500"}`}>
                                                    {STOCK_LABEL[status] ?? status}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 print:hidden">
                                                {selectedBranchId === "" ? (
                                                    <p className="text-right text-xs text-gray-400">Pick a branch to adjust stock</p>
                                                ) : (
                                                <div className="flex items-center justify-end gap-2">
                                                    <input
                                                        type="number"
                                                        min="1"
                                                        value={adjustQtys[item.product_id] ?? ""}
                                                        onChange={(e) =>
                                                            setAdjustQtys((p) => ({ ...p, [item.product_id]: e.target.value }))
                                                        }
                                                        placeholder="Qty"
                                                        className="w-16 px-2 py-1.5 text-sm text-center bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400 text-gray-800 placeholder:text-gray-400"
                                                    />
                                                    <button
                                                        onClick={() => {
                                                            const qty = parseInt(adjustQtys[item.product_id] ?? "0");
                                                            if (!qty || qty < 1) { toast.error("Enter a valid quantity"); return; }
                                                            adjustMutation.mutate({ productId: item.product_id, delta: qty });
                                                        }}
                                                        disabled={pendingProductId === item.product_id}
                                                        className="glass-icon-btn glass-icon-btn-accent w-8 h-8 disabled:opacity-40"
                                                        title="Add stock"
                                                    >
                                                        <Plus size={13} />
                                                    </button>
                                                    <button
                                                        onClick={() => {
                                                            const qty = parseInt(adjustQtys[item.product_id] ?? "0");
                                                            if (!qty || qty < 1) { toast.error("Enter a valid quantity"); return; }
                                                            if (qty > item.quantity_on_hand) {
                                                                toast.error(`Only ${item.quantity_on_hand} on hand`);
                                                                return;
                                                            }
                                                            adjustMutation.mutate({ productId: item.product_id, delta: -qty });
                                                        }}
                                                        disabled={pendingProductId === item.product_id}
                                                        className="glass-icon-btn w-8 h-8 disabled:opacity-40 text-red-500"
                                                        title="Deduct stock"
                                                    >
                                                        <Minus size={13} />
                                                    </button>
                                                </div>
                                                )}
                                            </td>
                                        </tr>
                                        </Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-t border-gray-100 bg-gray-50/60 print:hidden">
                        <p className="text-xs text-gray-400">Showing {firstShown}–{lastShown} of {total} parts</p>
                        {totalPages > 1 && (
                            <div className="flex items-center gap-1">
                                <button disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"
                                    className="flex h-8 w-8 items-center justify-center rounded-full bg-white ring-1 ring-black/10 disabled:opacity-40"><ChevronLeft size={15} /></button>
                                {pageNumbers.map((n, i) => n === "…" ? (
                                    <span key={`gap-${i}`} className="px-1 text-xs text-gray-400">…</span>
                                ) : (
                                    <button key={n} onClick={() => setPage(n)} aria-current={n === page ? "page" : undefined}
                                        className={`h-8 min-w-8 rounded-full px-2 text-xs font-medium ${n === page ? "bg-[#14151a] text-white" : "bg-white text-[#4b5058] ring-1 ring-black/10 hover:bg-gray-50"}`}>{n}</button>
                                ))}
                                <button disabled={page >= totalPages} onClick={() => setPage(page + 1)} aria-label="Next page"
                                    className="flex h-8 w-8 items-center justify-center rounded-full bg-white ring-1 ring-black/10 disabled:opacity-40"><ChevronRight size={15} /></button>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
