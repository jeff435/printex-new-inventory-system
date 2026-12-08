"use client";
/**
 * Tell the system which parts each supplier buys for us — by part number /
 * code, or by searching the inventory. The system remembers, and the order
 * builder above then suggests that supplier's parts when they run low.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, X, Tag } from "lucide-react";
import toast from "react-hot-toast";
import { suppliersApi } from "@/lib/api";
import { Card, SectionTitle, PartSearch, inputCls, useSuppliers } from "./shared";

export default function SupplierCodes({ supplierId, setSupplierId }: { supplierId: string; setSupplierId: (v: string) => void }) {
    const qc = useQueryClient();
    const suppliers = useSuppliers();
    const [codes, setCodes] = useState("");
    const [missing, setMissing] = useState<string[]>([]);

    const tagged = useQuery({
        queryKey: ["supplier-tagged", supplierId],
        queryFn: () => suppliersApi.taggedParts(supplierId).then((r) => r.data as any[]),
        enabled: !!supplierId,
    });

    const refresh = () => {
        qc.invalidateQueries({ queryKey: ["supplier-tagged", supplierId] });
        qc.invalidateQueries({ queryKey: ["supplier-tags"] });
        qc.invalidateQueries({ queryKey: ["supplier-tagged-parts", supplierId] });
    };

    const tag = useMutation({
        mutationFn: (data: { codes?: string[]; product_ids?: string[] }) => suppliersApi.tagParts(supplierId, data).then((r) => r.data),
        onSuccess: (r: any) => {
            refresh();
            setMissing(r.not_found ?? []);
            const added = r.tagged?.length ?? 0, had = r.already_tagged?.length ?? 0;
            if (added) toast.success(`${added} part${added === 1 ? "" : "s"} saved for this supplier`);
            else if (had) toast("Those parts were already saved for this supplier");
            else if ((r.not_found ?? []).length) toast.error("No part matched those codes");
            if (!(r.not_found ?? []).length) setCodes("");
        },
        onError: (e: any) => toast.error(e?.response?.data?.detail || "Couldn't save those parts"),
    });
    const untag = useMutation({
        mutationFn: (productId: string) => suppliersApi.untagPart(supplierId, productId),
        onSuccess: refresh,
        onError: () => toast.error("Couldn't remove that part"),
    });

    const supplier = (suppliers.data ?? []).find((s) => s.id === supplierId);

    return (
        <Card>
            <SectionTitle title="Which supplier buys which parts (set up once)" hint="Save each supplier's parts by code once. The system remembers them and suggests that supplier whenever those parts run low." />

            <label className="mt-4 block max-w-sm">
                <span className="mb-1 block text-xs font-semibold text-gray-600">Supplier</span>
                <select value={supplierId} onChange={(e) => { setSupplierId(e.target.value); setMissing([]); }} className={`${inputCls} w-full`}>
                    <option value="">Choose a supplier…</option>
                    {(suppliers.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
            </label>

            {!supplierId ? (
                <p className="mt-4 text-sm text-gray-500">Choose a supplier to see and add their parts.</p>
            ) : (
                <div className="mt-4 grid gap-5 lg:grid-cols-2">
                    <div>
                        <p className="mb-1.5 text-sm font-semibold text-gray-900">Add by part number / code</p>
                        <textarea
                            value={codes} onChange={(e) => setCodes(e.target.value)} rows={3}
                            placeholder={"One per line or separated by commas, e.g.\nL2.030.412F, PTX-B014"}
                            className={`${inputCls} w-full font-mono`}
                        />
                        <button
                            onClick={() => codes.trim() && tag.mutate({ codes: [codes] })}
                            disabled={!codes.trim() || tag.isPending}
                            className="mt-2 flex items-center gap-1.5 rounded-2xl bg-gray-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                        >
                            {tag.isPending ? <Loader2 size={14} className="animate-spin" /> : <Tag size={14} />} Save for {supplier?.name ?? "supplier"}
                        </button>
                        {missing.length > 0 && (
                            <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-700">
                                Not found in the inventory: <b className="font-mono">{missing.join(", ")}</b>. Check the spelling and try again.
                            </p>
                        )}
                        <p className="mb-1.5 mt-5 text-sm font-semibold text-gray-900">…or search the inventory</p>
                        <PartSearch onPick={(p) => tag.mutate({ product_ids: [p.id] })} placeholder="Search a part to save for this supplier…" />
                    </div>

                    <div>
                        <p className="mb-1.5 text-sm font-semibold text-gray-900">
                            Saved for {supplier?.name} <span className="font-normal text-gray-400">({tagged.data?.length ?? 0})</span>
                        </p>
                        {tagged.isLoading ? (
                            <div className="h-24 animate-pulse rounded-2xl bg-black/5" />
                        ) : (tagged.data ?? []).length === 0 ? (
                            <p className="rounded-2xl border border-dashed border-gray-200 px-4 py-6 text-center text-sm text-gray-500">No parts saved for this supplier yet.</p>
                        ) : (
                            <div className="flex max-h-56 flex-wrap gap-2 overflow-y-auto pr-1">
                                {(tagged.data ?? []).map((p) => (
                                    <span key={p.product_id} title={p.name} className="flex items-center gap-1.5 rounded-full bg-gray-100 py-1 pl-3 pr-1.5 text-xs text-gray-700">
                                        <span className="font-mono font-semibold">{p.part_number ?? p.sku}</span>
                                        <span className="max-w-[120px] truncate text-gray-500">{p.name}</span>
                                        <button onClick={() => untag.mutate(p.product_id)} aria-label={`Remove ${p.name}`} className="rounded-full p-0.5 text-gray-400 hover:bg-red-100 hover:text-red-600"><X size={12} /></button>
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </Card>
    );
}
