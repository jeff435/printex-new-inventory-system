"use client";
import { useState, useEffect, useRef, Suspense } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, productsApi, uploadsApi, suppliersApi } from "@/lib/api";
import { useRouter, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { ArrowLeft, Upload, X, Loader2 } from "lucide-react";

const emptyForm = {
    name: "", sku: "", part_number: "", slug: "", description: "", short_description: "",
    price_kes: "", buying_price_usd: "", category_id: "", brand_id: "",
    unit: "pieces", unit_value: "", thumbnail_url: "", status: "ACTIVE",
};

const inp = "w-full px-3.5 py-2.5 text-sm bg-white/70 backdrop-blur-sm border border-white/70 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400 placeholder-gray-400";
const inpDisabled = "w-full px-3.5 py-2.5 text-sm bg-gray-100 border border-gray-200 rounded-xl text-gray-500 cursor-not-allowed";

// Defined at module scope (not inside ProductFormContent) so React sees the
// same component type across renders instead of a brand-new one on every
// keystroke. Redefining it inline was remounting every input on each
// render, which dropped focus after each character and made typing feel
// like it only accepted one letter at a time.
function FormField({
    label, k, type = "text", ph = "", disabled = false, value, onChange,
}: {
    label: string; k: string; type?: string; ph?: string; disabled?: boolean;
    value: string; onChange: (k: string, value: string) => void;
}) {
    return (
        <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">{label}</label>
            <input
                type={type}
                value={value}
                disabled={disabled}
                onChange={(e) => onChange(k, e.target.value)}
                placeholder={ph}
                className={disabled ? inpDisabled : inp}
            />
        </div>
    );
}

function ProductFormContent() {
    const router = useRouter();
    const queryClient = useQueryClient();
    const searchParams = useSearchParams();
    const editId = searchParams.get("edit");
    const isEditing = Boolean(editId);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const [uploading, setUploading] = useState(false);
    const [form, setForm] = useState(emptyForm);
    // Supplier tags for this product — each row is { supplier_id, price_usd }.
    // Separate from `form` since it's a list, not a flat field.
    const [productSuppliers, setProductSuppliers] = useState<{ supplier_id: string; price_usd: string }[]>([]);
    const [slugTouched, setSlugTouched] = useState(false);

    const { data: categoriesData } = useQuery({ queryKey: ["categories"], queryFn: () => api.get("/categories").then((r) => r.data) });
    const { data: brandsData } = useQuery({ queryKey: ["brands"], queryFn: () => api.get("/brands").then((r) => r.data) });
    const { data: suppliersData } = useQuery({ queryKey: ["suppliers-all"], queryFn: () => suppliersApi.list().then((r) => r.data) });

    const { data: existingProduct, isLoading: loadingProduct } = useQuery({
        queryKey: ["admin-product", editId],
        queryFn: () => productsApi.get(editId as string).then((r) => r.data),
        enabled: isEditing,
    });

    // Pre-fill the form once the existing product loads
    useEffect(() => {
        if (!existingProduct) return;
        setForm({
            name: existingProduct.name ?? "",
            sku: existingProduct.sku ?? "",
            part_number: existingProduct.part_number ?? "",
            slug: existingProduct.slug ?? "",
            description: existingProduct.description ?? "",
            short_description: existingProduct.short_description ?? "",
            price_kes: existingProduct.price_kes ? (existingProduct.price_kes / 100).toString() : "",
            buying_price_usd: existingProduct.buying_price_usd != null ? (existingProduct.buying_price_usd / 100).toString() : "",
            category_id: existingProduct.category?.id ?? "",
            brand_id: existingProduct.brand?.id ?? "",
            unit: "pieces",
            unit_value: existingProduct.unit_value?.toString() ?? "",
            thumbnail_url: existingProduct.thumbnail_url ?? "",
            status: (existingProduct.status ?? "active").toUpperCase(),
        });
        setProductSuppliers(
            (existingProduct.suppliers ?? []).map((s: any) => ({
                supplier_id: s.supplier_id,
                price_usd: s.price_usd != null ? (s.price_usd / 100).toString() : "",
            }))
        );
        setSlugTouched(true); // don't clobber the loaded slug from the name auto-slugify effect
    }, [existingProduct]);

    // Auto-slugify from name — only while creating, and only until the user (or the
    // prefill above) has touched the slug, so editing an existing product never
    // silently rewrites its slug (which would break any links already pointing to it).
    useEffect(() => {
        if (isEditing || slugTouched) return;
        if (form.name) {
            setForm((f) => ({ ...f, slug: form.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") }));
        }
    }, [form.name, isEditing, slugTouched]);

    const createMutation = useMutation({
        mutationFn: (payload: Record<string, unknown>) => api.post("/products", payload),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["admin-products"] }); toast.success("Product created!"); router.push("/admin/products"); },
        onError: (err: any) => toast.error((err.response?.data?.detail || err.response?.data?.message) || "Failed to create product"),
    });

    const updateMutation = useMutation({
        mutationFn: (payload: Record<string, unknown>) => api.patch(`/products/${editId}`, payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["admin-products"] });
            queryClient.invalidateQueries({ queryKey: ["admin-product", editId] });
            toast.success("Product updated!");
            router.push("/admin/products");
        },
        onError: (err: any) => toast.error((err.response?.data?.detail || err.response?.data?.message) || "Failed to update product"),
    });

    const saving = createMutation.isPending || updateMutation.isPending;

    const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = ""; // allow re-selecting the same file later
        if (!file) return;

        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
            toast.error("Please choose a JPEG, PNG or WEBP image");
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            toast.error("Image must be smaller than 5MB");
            return;
        }

        setUploading(true);
        try {
            const { data } = await uploadsApi.image(file, "products");
            setForm((f) => ({ ...f, thumbnail_url: data.url }));
            toast.success("Image uploaded");
        } catch (err: any) {
            toast.error(err.response?.data?.message || "Failed to upload image");
        } finally {
            setUploading(false);
        }
    };

    const handleSubmit = () => {
        if (!form.name || !form.price_kes) { toast.error("Name and price are required"); return; }

        const suppliersPayload = productSuppliers
            .filter((s) => s.supplier_id)
            .map((s) => ({
                supplier_id: s.supplier_id,
                price_usd: s.price_usd ? Math.round(parseFloat(s.price_usd) * 100) : null,
            }));

        if (isEditing) {
            // SKU and slug are immutable once created, so they're excluded here
            updateMutation.mutate({
                name: form.name,
                part_number: form.part_number || null,
                description: form.description || null,
                short_description: form.short_description || null,
                price_kes: Math.round(parseFloat(form.price_kes) * 100),
                buying_price_usd: form.buying_price_usd ? Math.round(parseFloat(form.buying_price_usd) * 100) : null,
                category_id: form.category_id || null,
                brand_id: form.brand_id || null,
                unit: "pieces",
                unit_value: form.unit_value ? parseFloat(form.unit_value) : null,
                thumbnail_url: form.thumbnail_url || "",
                status: form.status,
                suppliers: suppliersPayload,
            });
        } else {
            createMutation.mutate({
                // sku and slug are deliberately omitted: the server generates
                // the SKU (PX-<category>-00001) and de-duplicates the slug.
                // Sending a client-invented SKU is what produced duplicate-key
                // 409s when two people added parts at the same time.
                name: form.name, part_number: form.part_number || null,
                description: form.description || null,
                short_description: form.short_description || null,
                price_kes: Math.round(parseFloat(form.price_kes) * 100),
                buying_price_usd: form.buying_price_usd ? Math.round(parseFloat(form.buying_price_usd) * 100) : null,
                category_id: form.category_id || null,
                brand_id: form.brand_id || null,
                unit: "pieces",
                unit_value: form.unit_value ? parseFloat(form.unit_value) : null,
                thumbnail_url: form.thumbnail_url || null,
                status: form.status,
                suppliers: suppliersPayload,
            });
        }
    };

    const setField = (k: string, value: string) => setForm((f) => ({ ...f, [k]: value }));

    if (isEditing && loadingProduct) {
        return (
            <div className="max-w-2xl flex items-center gap-2 text-gray-500 text-sm py-12">
                <Loader2 size={16} className="animate-spin" /> Loading product...
            </div>
        );
    }

    return (
        <div className="max-w-4xl space-y-5">
            <div className="flex items-center gap-3">
                <button onClick={() => router.back()} className="glass-icon-btn w-9 h-9"><ArrowLeft size={15} /></button>
                <h1 className="text-xl font-bold text-gray-900">{isEditing ? "Edit Product" : "Add New Product"}</h1>
            </div>

            <div className="glass-card p-6 space-y-4">
                <h2 className="font-semibold text-gray-800">Basic Info</h2>
                <FormField label="Product Name *" k="name" ph="e.g. Brookside Milk 500ml" value={form.name} onChange={setField} />
                <FormField label="Part Number" k="part_number" ph="e.g. F4.020.292" value={form.part_number} onChange={setField} />
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">SKU</label>
                    <div className={inpDisabled}>
                        {form.sku || "Assigned automatically when you save"}
                    </div>
                    <p className="text-xs text-gray-400 mt-1">
                        {isEditing
                            ? "A part's SKU never changes once it's been created."
                            : "Generated from the category you pick below — e.g. PX-A-00001."}
                    </p>
                </div>
                <FormField label="Slug" k="slug" ph="Leave blank to use the product name" disabled={isEditing} value={form.slug} onChange={setField} />
                {isEditing && <p className="text-xs text-gray-400 -mt-2">The slug can't be changed after a product is created — links already point at it.</p>}
                <FormField label="Short Description" k="short_description" ph="One-line summary" value={form.short_description} onChange={setField} />
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">Description</label>
                    <textarea value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="Full product description..." rows={3} className={`${inp} resize-none`} />
                </div>
            </div>

            <div className="glass-card p-6 space-y-4">
                <h2 className="font-semibold text-gray-800">Pricing</h2>
                <FormField label="Price (KES) *" k="price_kes" type="number" ph="e.g. 65" value={form.price_kes} onChange={setField} />
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">Buying Price (USD)</label>
                    <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-gray-400">USD</span>
                        <input
                            type="number" step="0.01"
                            value={form.buying_price_usd}
                            onChange={(e) => setField("buying_price_usd", e.target.value)}
                            placeholder="e.g. 30.00"
                            className={`${inp} pl-12`}
                        />
                    </div>
                    <p className="text-xs text-gray-400 mt-1">
                        Purchase cost in US Dollars — a separate figure from the KES selling price above, with no currency conversion between them.
                    </p>
                </div>
                <p className="text-xs text-gray-400">Enter prices in KES (e.g. 65 for KES 65.00).</p>

                <h2 className="font-semibold text-gray-800 pt-2">Suppliers</h2>
                <p className="text-xs text-gray-400 -mt-3">
                    Tag who can supply this part, and their price in USD (optional) — independent of whether you've ever actually bought it from them yet.
                </p>
                <div className="space-y-2">
                    {productSuppliers.map((row, idx) => (
                        <div key={idx} className="flex gap-2">
                            <select
                                value={row.supplier_id}
                                onChange={(e) => setProductSuppliers((prev) => prev.map((r, i) => i === idx ? { ...r, supplier_id: e.target.value } : r))}
                                className={`${inp} flex-1`}
                            >
                                <option value="">Select supplier {idx + 1}</option>
                                {(suppliersData ?? []).map((s: any) => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                ))}
                            </select>
                            <div className="relative w-32">
                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-gray-400">USD</span>
                                <input
                                    type="number" step="0.01" placeholder="Price"
                                    value={row.price_usd}
                                    onChange={(e) => setProductSuppliers((prev) => prev.map((r, i) => i === idx ? { ...r, price_usd: e.target.value } : r))}
                                    className={`${inp} pl-11`}
                                />
                            </div>
                            <button
                                type="button"
                                onClick={() => setProductSuppliers((prev) => prev.filter((_, i) => i !== idx))}
                                className="p-2 text-gray-400 hover:text-red-500"
                            ><X size={15} /></button>
                        </div>
                    ))}
                    {productSuppliers.length < 3 && (
                        <button
                            type="button"
                            onClick={() => setProductSuppliers((prev) => [...prev, { supplier_id: "", price_usd: "" }])}
                            className="text-xs text-blue-600 hover:underline"
                        >+ Add supplier {productSuppliers.length + 1}</button>
                    )}
                </div>
            </div>

            <div className="glass-card p-6 space-y-4">
                <h2 className="font-semibold text-gray-800">Classification</h2>
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">Category</label>
                    <select value={form.category_id} onChange={(e) => setForm((f) => ({ ...f, category_id: e.target.value }))} className={inp}>
                        <option value="">Select category</option>
                        {[...(categoriesData || [])].sort((a: any, b: any) => (a.name ?? "").localeCompare(b.name ?? "", undefined, { sensitivity: "base", numeric: true })).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                </div>
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">Brand</label>
                    <select value={form.brand_id} onChange={(e) => setForm((f) => ({ ...f, brand_id: e.target.value }))} className={inp}>
                        <option value="">Select brand</option>
                        {(brandsData || []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1.5">Unit</label>
                        <div className={inpDisabled}>Pieces</div>
                    </div>
                    <FormField label="Unit Value" k="unit_value" type="number" ph="e.g. 500" value={form.unit_value} onChange={setField} />
                </div>
            </div>

            <div className="glass-card p-6 space-y-4">
                <h2 className="font-semibold text-gray-800">Media & Status</h2>

                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">Product Image</label>
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={handleFileSelect}
                    />
                    {form.thumbnail_url ? (
                        <div className="flex items-center gap-3">
                            <div className="w-20 h-20 rounded-xl overflow-hidden bg-gray-100 border border-white/70 flex-shrink-0">
                                <img src={form.thumbnail_url} alt="Product preview" className="w-full h-full object-cover" />
                            </div>
                            <div className="flex flex-col gap-2">
                                <button
                                    type="button"
                                    onClick={() => fileInputRef.current?.click()}
                                    disabled={uploading}
                                    className="glass-btn-ghost px-4 py-2 text-xs disabled:opacity-50"
                                >
                                    Replace image
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setForm((f) => ({ ...f, thumbnail_url: "" }))}
                                    className="flex items-center gap-1 text-xs text-red-500 hover:text-red-600"
                                >
                                    <X size={12} /> Remove
                                </button>
                            </div>
                        </div>
                    ) : (
                        <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={uploading}
                            className="w-full flex flex-col items-center justify-center gap-2 py-8 rounded-xl border-2 border-dashed border-gray-300 hover:border-blue-400 hover:bg-blue-50/40 transition-colors disabled:opacity-60"
                        >
                            {uploading ? (
                                <>
                                    <Loader2 size={20} className="animate-spin text-blue-500" />
                                    <span className="text-xs text-gray-500">Uploading...</span>
                                </>
                            ) : (
                                <>
                                    <Upload size={20} className="text-gray-400" />
                                    <span className="text-xs text-gray-500">Click to upload JPEG, PNG or WEBP (max 5MB)</span>
                                </>
                            )}
                        </button>
                    )}
                </div>

                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">Status</label>
                    <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))} className={inp}>
                        <option value="ACTIVE">Active</option>
                        <option value="INACTIVE">Inactive</option>
                        <option value="DISCONTINUED">Discontinued</option>
                    </select>
                </div>
            </div>

            <div className="flex gap-3 pb-8">
                <button onClick={handleSubmit} disabled={saving || uploading} className="glass-btn px-8 py-3 text-sm disabled:opacity-50 disabled:cursor-not-allowed">
                    {saving ? (isEditing ? "Saving..." : "Creating...") : (isEditing ? "Save Changes" : "Create Product")}
                </button>
                <button onClick={() => router.back()} className="glass-btn-ghost px-6 py-3 text-sm">Cancel</button>
            </div>
        </div>
    );
}

export default function ProductFormPage() {
    return (
        <Suspense>
            <ProductFormContent />
        </Suspense>
    );
}