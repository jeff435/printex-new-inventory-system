"use client";
/**
 * Customer demand — which parts and part families customers buy most, which
 * companies buy them, and what each company could be offered next.
 * Directors and the administrator only (the server refuses anyone else).
 * Built from the proforma invoices in the system.
 */
import { useMemo, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { analyticsApi } from "@/lib/api";
import SharePdfButton from "@/components/admin/SharePdfButton";
import {
    ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Cell,
    AreaChart, Area, Legend,
} from "recharts";
import { Sparkles, Users, Boxes, Loader2, Wrench, Receipt, Building2, Target, Printer, FileText, FileSpreadsheet } from "lucide-react";
import toast from "react-hot-toast";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";

// One accent hue for magnitude, one contrasting hue for the second series.
const ORANGE = "#ff3d00";
const ORANGE_SOFT = "#ff9b7a";
const BLUE = "#2563eb";
const INK = "#14151a";
const MUTED = "#8b8f97";
const GRID = "#eef0f2";

const nf = new Intl.NumberFormat("en-US");
const kesFull = (n: number) => `KSh ${nf.format(Math.round(n))}`;
const compact = (n: number) =>
    n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}K` : String(Math.round(n));
const short = (s: string, n = 26) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/^\((.*)\)$/, "$1");
const monthLabel = (m: string) => {
    const [y, mo] = m.split("-");
    return new Date(Number(y), Number(mo) - 1, 1).toLocaleString("en-US", { month: "short", year: "2-digit" });
};

const PERIODS: { id: string; label: string; days: number | null }[] = [
    { id: "all", label: "All time", days: null },
    { id: "90", label: "90 days", days: 90 },
    { id: "30", label: "30 days", days: 30 },
];

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
    return <div className={`bg-white p-5 sm:p-6 rounded-2xl shadow-sm border border-gray-100 ${className}`}>{children}</div>;
}

function Seg({ value, options, onChange }: { value: string; options: { id: string; label: string }[]; onChange: (v: string) => void }) {
    return (
        <div className="inline-flex rounded-xl bg-gray-100 p-0.5 text-xs font-semibold">
            {options.map((o) => (
                <button key={o.id} onClick={() => onChange(o.id)} aria-pressed={value === o.id}
                    className={`flex items-center gap-1 rounded-[10px] border px-3 py-1.5 transition ${value === o.id ? "border-gray-900 bg-white text-gray-900 shadow-sm" : "border-transparent text-gray-500 hover:text-gray-800"}`}>
                    {value === o.id && <span aria-hidden="true">✓</span>}
                    {o.label}
                </button>
            ))}
        </div>
    );
}

function Tile({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: string; sub?: string }) {
    return (
        <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm">
            <div className="mb-2 flex items-center gap-2 text-xs font-medium text-gray-500">{icon}{label}</div>
            <p className="text-xl font-extrabold tabular-nums text-gray-900">{value}</p>
            {sub && <p className="mt-0.5 text-[11px] text-gray-400">{sub}</p>}
        </div>
    );
}

function ChartTip({ active, payload, label, money = true, unitLabel }: any) {
    if (!active || !payload?.length) return null;
    const row = payload[0].payload;
    return (
        <div className="max-w-[260px] rounded-xl bg-[#14151a] px-3 py-2 text-xs text-white shadow-xl">
            <p className="mb-1 font-semibold">{row.fullLabel ?? label}</p>
            {payload.map((p: any) => (
                <p key={p.dataKey} className="flex justify-between gap-4 text-white/80">
                    <span>{p.name}</span>
                    <b className="text-white">{money ? kesFull(p.value) : `${nf.format(p.value)} ${unitLabel ?? ""}`}</b>
                </p>
            ))}
            {row.extra && <p className="mt-1 border-t border-white/10 pt-1 text-white/60">{row.extra}</p>}
        </div>
    );
}

const niceDay = (iso?: string | null) => {
    if (!iso) return "—";
    const d = new Date(`${iso}T00:00:00`);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};

/** Company by company: the part each one buys most and least, every other part and service, and the invoices with dates. */
function CompanyButtons({ company, params }: { company: string; params: Record<string, unknown> }) {
    const [busy, setBusy] = useState<null | "pdf" | "print" | "excel">(null);
    const p = useMemo(() => ({ ...params, company }), [params, company]);
    const slug = company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "company";
    const stamp = new Date().toISOString().slice(0, 10);
    const run = async (kind: "pdf" | "print" | "excel") => {
        setBusy(kind);
        try {
            if (kind === "excel") { downloadBlob(await analyticsApi.demandCompanyExcelBlob(p), `printex-${slug}-purchases-${stamp}.xlsx`); toast.success("Excel downloaded"); }
            else if (kind === "pdf") { downloadBlob(await analyticsApi.demandCompanyPdfBlob(p), `printex-${slug}-purchases-${stamp}.pdf`); toast.success("PDF downloaded"); }
            else printPdfBlob(await analyticsApi.demandCompanyPdfBlob(p));
        } catch (err: any) {
            let msg = "Couldn't create the report";
            const body = err?.response?.data;
            if (body instanceof Blob) { try { msg = JSON.parse(await body.text())?.detail || msg; } catch { /* keep generic */ } }
            toast.error(msg);
        } finally { setBusy(null); }
    };
    const btn = "flex items-center gap-1.5 rounded-full bg-gray-100 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-200 disabled:opacity-50";
    const spin = (k: string, icon: React.ReactNode) => (busy === k ? <Loader2 size={13} className="animate-spin" /> : icon);
    return (
        <div className="flex flex-wrap items-center gap-2" data-testid="company-buttons">
            <button type="button" className={btn} disabled={busy !== null} onClick={() => run("pdf")}>{spin("pdf", <FileText size={13} />)} Save PDF</button>
            <button type="button" className={btn} disabled={busy !== null} onClick={() => run("print")}>{spin("print", <Printer size={13} />)} Print</button>
            <button type="button" className={btn} disabled={busy !== null} onClick={() => run("excel")}>{spin("excel", <FileSpreadsheet size={13} />)} Excel</button>
            <SharePdfButton getPdf={() => analyticsApi.demandCompanyPdfBlob(p)} filename={`printex-${slug}-purchases-${stamp}.pdf`}
                title={`${titleCase(company)} - what it buys - Printex Engineers`} />
        </div>
    );
}

function CompanyBuying({ companies, params }: { companies: any[]; params: Record<string, unknown> }) {
    const [q, setQ] = useState("");
    const [open, setOpen] = useState<string | null>(null);
    const [all, setAll] = useState(false);
    const needle = q.trim().toLowerCase();
    const list = companies.filter((c) => !needle || c.customer.toLowerCase().includes(needle)
        || c.parts.some((p: any) => `${p.label} ${p.part_number ?? ""}`.toLowerCase().includes(needle))
        || c.services.some((s: any) => s.label.toLowerCase().includes(needle)));
    const shown = all ? list : list.slice(0, 12);

    return (
        <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h3 className="text-sm font-bold text-gray-900">Company by company — what each one buys</h3>
                    <p className="text-xs text-gray-500">The part each company buys most and least, every other part and service it has had, and its invoices with dates. Included in the PDF, print, Excel and share.</p>
                </div>
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a company, part or service" aria-label="Search companies"
                    className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-orange-300 sm:w-64" />
            </div>
            {list.length === 0 && <p className="py-8 text-center text-xs text-gray-400">{companies.length ? "Nothing matches that search." : "No quoted invoices yet."}</p>}
            <ul className="mt-3 space-y-2">
                {shown.map((c: any) => {
                    const isOpen = open === c.customer;
                    return (
                        <li key={c.customer} className="overflow-hidden rounded-2xl border border-gray-100">
                            <button type="button" onClick={() => setOpen(isOpen ? null : c.customer)} aria-expanded={isOpen}
                                className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 bg-gray-50 px-4 py-3 text-left hover:bg-gray-100">
                                <span className="min-w-0 flex-1 basis-48">
                                    <span className="block text-sm font-bold text-gray-900">{titleCase(c.customer)}{c.unnamed && <span className="ml-1 text-[10px] font-medium text-gray-400">(no company name)</span>}</span>
                                    <span className="block text-[11px] text-gray-500">{c.invoices} invoice{c.invoices === 1 ? "" : "s"} · {niceDay(c.first_date)} to {niceDay(c.last_date)}</span>
                                </span>
                                <span className="min-w-0 flex-1 basis-60 text-[11px] leading-relaxed">
                                    {c.most_bought
                                        ? <span className="block"><b className="text-orange-700">Buys most:</b> {c.most_bought.label} <span className="text-gray-500">({nf.format(c.most_bought.units)} units)</span></span>
                                        : <span className="block text-gray-500">Services only</span>}
                                    {c.least_bought && <span className="block"><b className="text-sky-700">Buys least:</b> {c.least_bought.label} <span className="text-gray-500">({nf.format(c.least_bought.units)} units)</span></span>}
                                </span>
                                <span className="text-right text-sm font-extrabold tabular-nums text-gray-900">{kesFull(c.total_value)}</span>
                            </button>
                            <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 bg-gray-50 px-4 py-2">
                                <span className="text-[11px] font-semibold text-gray-500">{titleCase(c.customer)}:</span>
                                <CompanyButtons company={c.customer} params={params} />
                            </div>
                            {isOpen && (
                                <div className="space-y-3 px-4 py-3">
                                    {c.parts.length > 0 && (
                                        <div className="overflow-x-auto">
                                            <table className="w-full min-w-[620px] text-xs">
                                                <thead><tr className="border-b border-gray-100 text-left text-gray-400">
                                                    <th className="pb-1.5 font-medium">Part bought</th><th className="pb-1.5 font-medium">Part no.</th>
                                                    <th className="pb-1.5 text-right font-medium">Units</th><th className="pb-1.5 text-right font-medium">Value (KSh)</th>
                                                    <th className="pb-1.5 text-right font-medium">Times</th><th className="pb-1.5 pl-3 font-medium">Last quoted</th><th />
                                                </tr></thead>
                                                <tbody>
                                                    {c.parts.map((p: any, i: number) => {
                                                        const tag = c.parts.length > 1 ? (i === 0 ? "Most" : i === c.parts.length - 1 ? "Least" : "") : "";
                                                        return (
                                                            <tr key={`${p.part_number ?? p.label}-${i}`} className={`border-b border-gray-50 last:border-0 ${tag === "Most" ? "bg-orange-50" : tag === "Least" ? "bg-sky-50" : ""}`}>
                                                                <td className="py-1.5 pr-2">{p.label}<span className="block text-[10px] text-gray-400">{p.family}{p.machine ? ` · ${p.machine}` : ""}</span></td>
                                                                <td className="py-1.5 font-mono">{p.part_number ?? "—"}</td>
                                                                <td className="py-1.5 text-right tabular-nums">{nf.format(p.units)}</td>
                                                                <td className="py-1.5 text-right tabular-nums">{nf.format(Math.round(p.value))}</td>
                                                                <td className="py-1.5 text-right tabular-nums">{p.times}</td>
                                                                <td className="py-1.5 pl-3">{niceDay(p.last)}</td>
                                                                <td className="py-1.5 pl-2 text-right">{tag && <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${tag === "Most" ? "bg-orange-200 text-orange-800" : "bg-sky-200 text-sky-800"}`}>{tag === "Most" ? "Buys most" : "Buys least"}</span>}</td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                    {c.services.length > 0 && (
                                        <div>
                                            <p className="mb-1 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-blue-700"><Wrench size={11} /> Services</p>
                                            <ul className="divide-y divide-gray-50 text-xs">
                                                {c.services.map((s: any, i: number) => (
                                                    <li key={`${s.label}-${i}`} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                                                        <span>{s.label} <span className="text-gray-400">· {nf.format(s.hours)} h · {s.times}× · last {niceDay(s.last)}</span></span>
                                                        <b className="tabular-nums">{kesFull(s.value)}</b>
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}
                                    <div>
                                        <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-gray-500">Proforma invoices</p>
                                        <div className="flex flex-wrap gap-1.5">
                                            {c.invoice_list.map((i: any, n: number) => (
                                                <span key={`${i.pi_number}-${n}`} className="rounded-full bg-gray-100 px-2.5 py-1 text-[11px] text-gray-700">
                                                    <b className="font-mono">{i.pi_number ?? "?"}</b> · {niceDay(i.date)}{i.status ? ` · ${i.status}` : ""}
                                                </span>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            {list.length > 12 && (
                <button type="button" onClick={() => setAll((v) => !v)} className="mt-3 w-full rounded-xl bg-gray-100 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-200">
                    {all ? "Show fewer companies" : `Show all ${list.length} companies`}
                </button>
            )}
        </Card>
    );
}

export default function DemandAnalytics() {
    const [scope, setScope] = useState<"all" | "paid">("all");
    const [period, setPeriod] = useState("all");
    const [metric, setMetric] = useState<"value" | "units">("value");

    const params = useMemo(() => {
        const days = PERIODS.find((p) => p.id === period)?.days ?? null;
        const out: Record<string, unknown> = { paid_only: scope === "paid" || undefined };
        if (days) {
            const s = new Date();
            s.setDate(s.getDate() - days);
            s.setHours(0, 0, 0, 0);
            out.start = s.toISOString();
        }
        return out;
    }, [scope, period]);

    const { data, isLoading, isError, isFetching } = useQuery({
        queryKey: ["analytics-demand", params],
        queryFn: () => analyticsApi.demand(params).then((r) => r.data),
        placeholderData: keepPreviousData,   // the old numbers stay on screen while a new filter loads
        staleTime: 15_000,
        refetchInterval: 30_000,             // another device's new quotation appears within ~30s
        refetchOnWindowFocus: true,
    });

    // Print / PDF / Excel carry the same filters as the screen but hold the FULL
    // lists (every part, company and part family), highlighted the way the charts are.
    const [busy, setBusy] = useState<null | "print" | "pdf" | "excel">(null);
    const run = async (kind: "print" | "pdf" | "excel") => {
        setBusy(kind);
        try {
            const stamp = new Date().toISOString().slice(0, 10);
            if (kind === "excel") {
                downloadBlob(await analyticsApi.demandExcelBlob(params), `printex-customer-demand-${stamp}.xlsx`);
                toast.success("Excel report downloaded");
            } else if (kind === "pdf") {
                const res = await analyticsApi.demandPdfBlob(params);
                downloadBlob(res, `printex-customer-demand-${stamp}.pdf`);
                toast.success("PDF report downloaded");
            } else {
                printPdfBlob(await analyticsApi.demandPdfBlob(params));
            }
        } catch (err: any) {
            let msg = "Couldn't create the report";
            const body = err?.response?.data;
            if (body instanceof Blob) { try { msg = JSON.parse(await body.text())?.detail || msg; } catch { /* keep generic */ } }
            toast.error(msg);
        } finally {
            setBusy(null);
        }
    };

    const t = data?.totals;
    const famBars = useMemo(() => (data?.families ?? []).slice(0, 10).map((f: any) => ({
        name: short(f.family, 30), fullLabel: f.family, value: f[metric], units: f.units, kes: f.value,
        extra: `${f.customers} compan${f.customers === 1 ? "y" : "ies"} · ${nf.format(f.units)} units · ${f.parts} different parts`,
    })).sort((a: any, b: any) => b.value - a.value), [data, metric]);

    const partRows: any[] = (metric === "value" ? data?.top_parts_by_value : data?.top_parts_by_units) ?? [];
    const partBars = useMemo(() => partRows.slice(0, 10).map((p) => ({
        name: short(p.part_number ? `${p.part_number} · ${p.label}` : p.label, 34),
        fullLabel: p.part_number ? `${p.label} (${p.part_number})` : p.label,
        value: p[metric], extra: `${p.customers} compan${p.customers === 1 ? "y" : "ies"} · ${nf.format(p.units)} units · ${kesFull(p.value)}`,
    })), [partRows, metric]);

    const custBars = useMemo(() => (data?.customers ?? []).slice(0, 10).map((c: any) => ({
        name: short(titleCase(c.customer), 26), fullLabel: titleCase(c.customer),
        parts: c.parts_value, services: c.services_value,
        extra: `${c.invoices} invoice${c.invoices === 1 ? "" : "s"} · ${c.share_pct}% of all quoted value`,
    })), [data]);

    const monthly = useMemo(() => (data?.monthly ?? []).map((m: any) => ({ ...m, label: monthLabel(m.month) })), [data]);
    const machines = useMemo(() => (data?.machines ?? []).slice(0, 8).map((m: any) => ({
        name: m.machine, value: m.value, extra: `${nf.format(m.units)} units · ${m.customers} compan${m.customers === 1 ? "y" : "ies"}`,
    })), [data]);

    const maxCell = useMemo(() => {
        let mx = 0;
        (data?.grid?.rows ?? []).forEach((r: any) => r.cells.forEach((c: any) => { mx = Math.max(mx, c.value); }));
        return mx || 1;
    }, [data]);

    const isEmpty = !isLoading && (!t || t.invoices === 0);

    return (
        <div className="space-y-5" data-testid="demand-analytics">
            {/* Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
                        <Target size={18} className="text-[#ff3d00]" /> Customer demand — who buys what
                        {isFetching && !isLoading && <Loader2 size={14} className="animate-spin text-gray-400" />}
                    </h2>
                    <p className="text-xs text-gray-500">
                        Worked out from the proforma invoices in the system. Drafts and voided quotes are left out.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Seg value={scope} onChange={(v) => setScope(v as any)}
                        options={[{ id: "all", label: "All quotations" }, { id: "paid", label: "Paid only" }]} />
                    <Seg value={period} onChange={setPeriod} options={PERIODS.map((p) => ({ id: p.id, label: p.label }))} />
                    <Seg value={metric} onChange={(v) => setMetric(v as any)}
                        options={[{ id: "value", label: "By value (KSh)" }, { id: "units", label: "By units" }]} />
                    <div className="flex items-center gap-1.5">
                        {([
                            ["print", "Print", Printer, "Print this report (full parts list)"],
                            ["pdf", "PDF", FileText, "Download as PDF"],
                            ["excel", "Excel", FileSpreadsheet, "Download as Excel — every part, company and family"],
                        ] as const).map(([k, label, Icon, tip]) => (
                            <button key={k} onClick={() => run(k)} disabled={busy !== null || isEmpty} title={tip}
                                className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${k === "excel" ? "bg-[#14151a] text-white hover:bg-black" : "bg-white text-gray-800 ring-1 ring-gray-200 hover:ring-gray-400"}`}>
                                {busy === k ? <Loader2 size={13} className="animate-spin" /> : <Icon size={13} />} {label}
                            </button>
                        ))}
                        <SharePdfButton getPdf={() => analyticsApi.demandPdfBlob(params)} disabled={isEmpty}
                            filename={`printex-customer-demand-${new Date().toISOString().slice(0, 10)}.pdf`} title="Printex customer demand" />
                    </div>
                </div>
            </div>

            {isLoading && !data ? (
                <div className="space-y-3">{[1, 2, 3].map((i) => <div key={i} className="h-40 animate-pulse rounded-2xl bg-gray-100" />)}</div>
            ) : isError ? (
                <Card><p className="text-sm text-red-600">Couldn't load customer demand. Check you are signed in as a director or the administrator.</p></Card>
            ) : isEmpty ? (
                <Card>
                    <p className="py-10 text-center text-sm text-gray-500">
                        {scope === "paid" ? "No paid proforma invoices in this period yet — switch to “All quotations” to see what customers have asked for." : "No proforma invoices in this period."}
                    </p>
                </Card>
            ) : (
                <>
                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                        <Tile icon={<Building2 size={14} />} label="Companies" value={nf.format(t.customers)} sub={`${nf.format(t.invoices)} invoices`} />
                        <Tile icon={<Boxes size={14} />} label="Part units quoted" value={nf.format(t.part_units)} sub={`${nf.format(t.distinct_parts)} different parts · ${t.families} families`} />
                        <Tile icon={<Receipt size={14} />} label="Parts value" value={kesFull(t.parts_value)} />
                        <Tile icon={<Wrench size={14} />} label="Services value" value={kesFull(t.services_value)} sub={`${nf.format(t.service_hours)} hours`} />
                        <Tile icon={<Users size={14} />} label="Total quoted" value={kesFull(t.total_value)} sub={scope === "paid" ? "paid invoices" : "sent, accepted, paid & expired"} />
                    </div>

                    {data.insights?.length > 0 && (
                        <Card>
                            <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-gray-900"><Sparkles size={15} className="text-[#ff3d00]" /> What stands out</h3>
                            <ul className="grid gap-2 sm:grid-cols-2">
                                {data.insights.map((s: string, i: number) => (
                                    <li key={i} className="rounded-xl bg-[#f7f7f8] px-3.5 py-2.5 text-[13px] leading-snug text-gray-700">{s}</li>
                                ))}
                            </ul>
                        </Card>
                    )}

                    <div className="grid gap-5 lg:grid-cols-2">
                        <Card>
                            <h3 className="text-sm font-bold text-gray-900">Which kind of part sells most</h3>
                            <p className="mb-3 text-xs text-gray-500">Part families, {metric === "value" ? "by value quoted" : "by units quoted"}</p>
                            <div style={{ height: Math.max(220, famBars.length * 34 + 30) }}>
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={famBars} layout="vertical" margin={{ left: 0, right: 16, top: 0, bottom: 0 }}>
                                        <CartesianGrid horizontal={false} stroke={GRID} />
                                        <XAxis type="number" tickFormatter={metric === "value" ? compact : (v) => nf.format(v)} tick={{ fontSize: 11, fill: MUTED }} axisLine={false} tickLine={false} />
                                        <YAxis type="category" dataKey="name" width={170} tick={{ fontSize: 11, fill: "#374151" }} axisLine={false} tickLine={false} />
                                        <Tooltip cursor={{ fill: "#f3f4f6" }} content={<ChartTip money={metric === "value"} unitLabel="units" />} />
                                        <Bar dataKey="value" name={metric === "value" ? "Value" : "Units"} radius={[0, 4, 4, 0]} barSize={18}>
                                            {famBars.map((_: any, i: number) => <Cell key={i} fill={i === 0 ? ORANGE : ORANGE_SOFT} />)}
                                        </Bar>
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        </Card>

                        <Card>
                            <h3 className="text-sm font-bold text-gray-900">Which companies buy the most</h3>
                            <p className="mb-3 text-xs text-gray-500">Top companies by value quoted — parts and services</p>
                            <div style={{ height: Math.max(220, custBars.length * 34 + 50) }}>
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={custBars} layout="vertical" margin={{ left: 0, right: 16, top: 0, bottom: 0 }}>
                                        <CartesianGrid horizontal={false} stroke={GRID} />
                                        <XAxis type="number" tickFormatter={compact} tick={{ fontSize: 11, fill: MUTED }} axisLine={false} tickLine={false} />
                                        <YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 11, fill: "#374151" }} axisLine={false} tickLine={false} />
                                        <Tooltip cursor={{ fill: "#f3f4f6" }} content={<ChartTip />} />
                                        <Legend iconType="circle" wrapperStyle={{ fontSize: 11 }} />
                                        <Bar dataKey="parts" name="Parts" stackId="a" fill={ORANGE} barSize={18} />
                                        <Bar dataKey="services" name="Services" stackId="a" fill={BLUE} radius={[0, 4, 4, 0]} barSize={18} />
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        </Card>
                    </div>

                    <Card>
                        <h3 className="text-sm font-bold text-gray-900">Best-selling specific parts</h3>
                        <p className="mb-3 text-xs text-gray-500">Each part number (or exact wording where a quote has no number) · {metric === "value" ? "by value" : "by units"}</p>
                        <div className="grid gap-5 lg:grid-cols-2">
                            <div style={{ height: Math.max(220, partBars.length * 32 + 30) }}>
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={partBars} layout="vertical" margin={{ left: 0, right: 16, top: 0, bottom: 0 }}>
                                        <CartesianGrid horizontal={false} stroke={GRID} />
                                        <XAxis type="number" tickFormatter={metric === "value" ? compact : (v) => nf.format(v)} tick={{ fontSize: 11, fill: MUTED }} axisLine={false} tickLine={false} />
                                        <YAxis type="category" dataKey="name" width={200} tick={{ fontSize: 10.5, fill: "#374151" }} axisLine={false} tickLine={false} />
                                        <Tooltip cursor={{ fill: "#f3f4f6" }} content={<ChartTip money={metric === "value"} unitLabel="units" />} />
                                        <Bar dataKey="value" name={metric === "value" ? "Value" : "Units"} radius={[0, 4, 4, 0]} barSize={16}>
                                            {partBars.map((_: any, i: number) => <Cell key={i} fill={i === 0 ? ORANGE : ORANGE_SOFT} />)}
                                        </Bar>
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="w-full text-xs">
                                    <thead>
                                        <tr className="border-b border-gray-100 text-left text-gray-400">
                                            <th className="pb-2 font-medium">Part</th><th className="pb-2 font-medium">Machine</th>
                                            <th className="pb-2 text-right font-medium">Units</th><th className="pb-2 text-right font-medium">Value</th><th className="pb-2 text-right font-medium">Cos.</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-50">
                                        {partRows.slice(0, 10).map((p, i) => (
                                            <tr key={i}>
                                                <td className="py-2 pr-2">
                                                    <p className="font-medium text-gray-800">{short(p.label, 42)}</p>
                                                    <p className="font-mono text-[10.5px] text-gray-400">{p.part_number ?? "no part number on the quote"}</p>
                                                </td>
                                                <td className="py-2 pr-2 text-gray-500">{p.machine ?? "—"}</td>
                                                <td className="py-2 text-right tabular-nums">{nf.format(p.units)}</td>
                                                <td className="py-2 text-right tabular-nums font-semibold">{nf.format(Math.round(p.value))}</td>
                                                <td className="py-2 text-right tabular-nums">{p.customers}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </Card>

                    <div className="grid gap-5 lg:grid-cols-3">
                        <Card className="lg:col-span-2">
                            <h3 className="text-sm font-bold text-gray-900">Quoted value over time</h3>
                            <p className="mb-3 text-xs text-gray-500">By invoice month — is demand rising or falling?</p>
                            <div className="h-64">
                                <ResponsiveContainer width="100%" height="100%">
                                    <AreaChart data={monthly} margin={{ left: 0, right: 12, top: 8, bottom: 0 }}>
                                        <defs>
                                            <linearGradient id="gParts" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={ORANGE} stopOpacity={0.35} /><stop offset="100%" stopColor={ORANGE} stopOpacity={0.02} /></linearGradient>
                                            <linearGradient id="gServ" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={BLUE} stopOpacity={0.3} /><stop offset="100%" stopColor={BLUE} stopOpacity={0.02} /></linearGradient>
                                        </defs>
                                        <CartesianGrid vertical={false} stroke={GRID} />
                                        <XAxis dataKey="label" tick={{ fontSize: 11, fill: MUTED }} axisLine={false} tickLine={false} />
                                        <YAxis tickFormatter={compact} tick={{ fontSize: 11, fill: MUTED }} axisLine={false} tickLine={false} width={44} />
                                        <Tooltip content={<ChartTip />} />
                                        <Legend iconType="circle" wrapperStyle={{ fontSize: 11 }} />
                                        <Area type="monotone" dataKey="parts_value" name="Parts" stroke={ORANGE} strokeWidth={2} fill="url(#gParts)" dot={{ r: 3, fill: ORANGE, stroke: "#fff", strokeWidth: 2 }} />
                                        <Area type="monotone" dataKey="services_value" name="Services" stroke={BLUE} strokeWidth={2} fill="url(#gServ)" dot={{ r: 3, fill: BLUE, stroke: "#fff", strokeWidth: 2 }} />
                                    </AreaChart>
                                </ResponsiveContainer>
                            </div>
                        </Card>
                        <Card>
                            <h3 className="text-sm font-bold text-gray-900">Which machines need parts</h3>
                            <p className="mb-3 text-xs text-gray-500">Value quoted per machine model</p>
                            <div style={{ height: Math.max(200, machines.length * 30 + 20) }}>
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={machines} layout="vertical" margin={{ left: 0, right: 12, top: 0, bottom: 0 }}>
                                        <CartesianGrid horizontal={false} stroke={GRID} />
                                        <XAxis type="number" tickFormatter={compact} tick={{ fontSize: 11, fill: MUTED }} axisLine={false} tickLine={false} />
                                        <YAxis type="category" dataKey="name" width={64} tick={{ fontSize: 11, fill: "#374151" }} axisLine={false} tickLine={false} />
                                        <Tooltip cursor={{ fill: "#f3f4f6" }} content={<ChartTip />} />
                                        <Bar dataKey="value" name="Value" radius={[0, 4, 4, 0]} barSize={16}>
                                            {machines.map((_: any, i: number) => <Cell key={i} fill={i === 0 ? ORANGE : ORANGE_SOFT} />)}
                                        </Bar>
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        </Card>
                    </div>

                    {/* Company x part-family heat map */}
                    <Card>
                        <h3 className="text-sm font-bold text-gray-900">Who buys which kind of part</h3>
                        <p className="mb-3 text-xs text-gray-500">Value quoted — the darker the square, the more that company buys of that kind of part. Blank = none yet.</p>
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[720px] border-separate border-spacing-1 text-[11px]">
                                <thead>
                                    <tr>
                                        <th className="w-44 text-left font-medium text-gray-400">Company</th>
                                        {data.grid.families.map((f: string) => (
                                            <th key={f} className="px-1 pb-1 text-center align-bottom font-medium leading-tight text-gray-500">{short(f, 22)}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.grid.rows.map((r: any) => (
                                        <tr key={r.customer}>
                                            <td className="truncate pr-2 font-semibold text-gray-800" title={r.customer}>{short(titleCase(r.customer), 26)}</td>
                                            {r.cells.map((c: any) => {
                                                const k = c.value / maxCell;
                                                return (
                                                    <td key={c.family} title={`${titleCase(r.customer)} · ${c.family}: ${kesFull(c.value)} (${nf.format(c.units)} units)`}
                                                        className="h-9 rounded-md text-center font-semibold tabular-nums"
                                                        style={{ background: c.value ? `rgba(255,61,0,${0.1 + 0.85 * Math.sqrt(k)})` : "#f7f7f8", color: k > 0.5 ? "#fff" : INK }}>
                                                        {c.value ? compact(c.value) : ""}
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </Card>

                    {/* Companies: targets */}
                    <Card>
                        <h3 className="text-sm font-bold text-gray-900">Clients and what to offer them</h3>
                        <p className="mb-3 text-xs text-gray-500">“Could offer” = kinds of part that at least two other companies buy and this one has not bought yet.</p>
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[760px] text-xs">
                                <thead>
                                    <tr className="border-b border-gray-100 text-left text-gray-400">
                                        <th className="pb-2 font-medium">Company</th><th className="pb-2 text-right font-medium">Invoices</th>
                                        <th className="pb-2 text-right font-medium">Quoted (KSh)</th><th className="pb-2 pl-4 font-medium">Share</th>
                                        <th className="pb-2 font-medium">Buys mostly</th><th className="pb-2 font-medium">Could offer</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-50">
                                    {data.customers.map((c: any) => (
                                        <tr key={c.customer} className="align-top">
                                            <td className="py-2.5 pr-3">
                                                <p className="font-semibold text-gray-900">{titleCase(c.customer)}</p>
                                                <p className="text-[10.5px] text-gray-400">{c.last_invoice ? `last invoice ${c.last_invoice}` : ""}{c.service_hours ? ` · ${nf.format(c.service_hours)} service hrs` : ""}</p>
                                            </td>
                                            <td className="py-2.5 text-right tabular-nums">{c.invoices}</td>
                                            <td className="py-2.5 text-right tabular-nums font-semibold">{nf.format(Math.round(c.total_value))}</td>
                                            <td className="py-2.5 pl-4">
                                                <div className="flex items-center gap-2">
                                                    <div className="h-1.5 w-20 overflow-hidden rounded-full bg-gray-100"><div className="h-full rounded-full" style={{ width: `${Math.min(100, c.share_pct)}%`, background: ORANGE }} /></div>
                                                    <span className="tabular-nums text-gray-500">{c.share_pct}%</span>
                                                </div>
                                            </td>
                                            <td className="py-2.5 pr-3">
                                                <div className="flex flex-wrap gap-1">{c.top_families.map((f: any) => (
                                                    <span key={f.family} className="rounded-full bg-orange-50 px-2 py-0.5 text-[10.5px] font-medium text-orange-700">{f.family}</span>
                                                ))}{c.top_families.length === 0 && <span className="text-gray-400">services only</span>}</div>
                                            </td>
                                            <td className="py-2.5">
                                                <div className="flex flex-wrap gap-1">{c.could_offer.map((f: string) => (
                                                    <span key={f} className="rounded-full bg-sky-50 px-2 py-0.5 text-[10.5px] font-medium text-sky-700">{f}</span>
                                                ))}{c.could_offer.length === 0 && <span className="text-gray-300">—</span>}</div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </Card>

                    <CompanyBuying companies={data.company_buying ?? []} params={params} />

                    {data.widely_bought?.length > 0 && (
                        <Card>
                            <h3 className="text-sm font-bold text-gray-900">Parts several companies want</h3>
                            <p className="mb-3 text-xs text-gray-500">The same part asked for by two or more companies — safest to keep in stock.</p>
                            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                {data.widely_bought.slice(0, 9).map((p: any, i: number) => (
                                    <div key={i} className="rounded-xl bg-[#f7f7f8] px-3.5 py-3">
                                        <p className="text-[13px] font-semibold text-gray-800">{short(p.label, 40)}</p>
                                        <p className="font-mono text-[10.5px] text-gray-400">{p.part_number ?? "no part number"}</p>
                                        <p className="mt-1 text-[11px] text-gray-600"><b>{p.customers}</b> companies · {nf.format(p.units)} units · KSh {nf.format(Math.round(p.value))}</p>
                                        <p className="mt-0.5 text-[10.5px] text-gray-400">{p.buyers.map(titleCase).join(", ")}</p>
                                    </div>
                                ))}
                            </div>
                        </Card>
                    )}
                </>
            )}
        </div>
    );
}
