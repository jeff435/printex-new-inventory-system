"use client";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, Loader2 } from "lucide-react";
import { api, productsApi, suppliersApi } from "@/lib/api";
import PartThumb from "@/components/admin/PartThumb";

export const nf = new Intl.NumberFormat("en-KE");

export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
    return <section className={`rounded-[24px] bg-white p-5 shadow-[0_1px_2px_rgba(20,21,26,.05)] ${className}`}>{children}</section>;
}

export function SectionTitle({ step, title, hint }: { step?: number; title: string; hint?: string }) {
    return (
        <div className="flex flex-wrap items-start gap-3">
            {step !== undefined && (
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#ff3d00] text-xs font-bold text-white">{step}</span>
            )}
            <div className="min-w-0">
                <h2 className="text-[17px] font-semibold text-gray-900">{title}</h2>
                {hint && <p className="mt-0.5 text-xs leading-relaxed text-gray-500">{hint}</p>}
            </div>
        </div>
    );
}

export const inputCls =
    "rounded-2xl border border-gray-200 bg-white px-3.5 py-2.5 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:border-gray-900";

export function useSuppliers() {
    return useQuery({
        queryKey: ["suppliers"],
        queryFn: () => suppliersApi.list().then((r) => r.data as any[]),
    });
}

export function useBranches() {
    return useQuery({
        queryKey: ["branches-for-purchases"],
        queryFn: () => api.get("/branches").then((r) => r.data as any[]),
    });
}

/**
 * Search the whole inventory by part number or name. Shows the photo, name
 * and number of each match; picking one calls onPick with the full product.
 */
export function PartSearch({
    onPick, placeholder = "Search by part number or name…", clearOnPick = true,
}: {
    onPick: (p: any) => void;
    placeholder?: string;
    clearOnPick?: boolean;
}) {
    const [text, setText] = useState("");
    const [debounced, setDebounced] = useState("");
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const t = setTimeout(() => setDebounced(text.trim()), 250);
        return () => clearTimeout(t);
    }, [text]);
    useEffect(() => {
        const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
        document.addEventListener("mousedown", close);
        return () => document.removeEventListener("mousedown", close);
    }, []);

    const res = useQuery({
        queryKey: ["po-part-search", debounced],
        queryFn: () => productsApi.list({ search: debounced, limit: 8 }).then((r) => r.data),
        enabled: debounced.length >= 2,
    });
    const items: any[] = res.data?.items ?? [];

    return (
        <div ref={box} className="relative">
            <div className="relative">
                <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                    value={text}
                    onChange={(e) => { setText(e.target.value); setOpen(true); }}
                    onFocus={() => setOpen(true)}
                    placeholder={placeholder}
                    className={`${inputCls} w-full pl-10`}
                />
                {res.isFetching && <Loader2 size={14} className="absolute right-3.5 top-1/2 -translate-y-1/2 animate-spin text-gray-400" />}
            </div>
            {open && debounced.length >= 2 && (
                <div className="absolute z-30 mt-1.5 max-h-80 w-full overflow-y-auto rounded-2xl border border-gray-200 bg-white p-1 shadow-xl">
                    {items.length === 0 && !res.isFetching && <p className="px-3 py-4 text-center text-sm text-gray-400">No part matches “{debounced}”.</p>}
                    {items.map((p) => (
                        <button
                            key={p.id}
                            type="button"
                            onClick={() => { onPick(p); setOpen(false); if (clearOnPick) setText(""); else setText(p.part_number || p.name); }}
                            className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-gray-100"
                        >
                            <PartThumb src={p.thumbnail_url} alt={p.name} className="h-11 w-11 rounded-xl" />
                            <span className="min-w-0">
                                <span className="block truncate text-sm font-medium text-gray-900">{p.name}</span>
                                <span className="block truncate font-mono text-[11px] text-gray-400">{p.part_number ?? p.sku}</span>
                            </span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
