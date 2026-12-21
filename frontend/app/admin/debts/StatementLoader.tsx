"use client";
/**
 * Load statements of account onto the Debts page.
 *
 * Step 1  Give it the statement: drop a file in, paste (text, a copied table or a
 *         screenshot), take a photo, or attach a file. Word, Excel, PDF, WPS,
 *         pictures and text all work. The server reads it (and uses the AI only when
 *         plain reading is not enough) and returns the invoices it found.
 * Step 2  Check them against the paper statement. Warnings say what to look at, and
 *         any line can be corrected in the box.
 * Step 3  Choose whether the debts already on the page go back to drafts, then load.
 *
 * Reading saves nothing. Loading is all-or-nothing and nothing is ever deleted.
 * Colours come from the .stmt-* rules in globals.css, which have a light and a dark
 * set, so every word stays readable in both themes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle, Camera, Check, FileSpreadsheet, FileText, FileUp, HelpCircle, Image as ImageIcon,
    Loader2, Paperclip, Upload, X,
} from "lucide-react";
import toast from "react-hot-toast";
import { debtsApi } from "@/lib/api";
import { shrinkImage } from "@/lib/attachments";

type Line = { n: number; company: string; no: string; date: string; cents: number };
type Bad = { n: number; text: string; why: string };
type Picked = { id: string; file: File };
type Found = { company: string; pi_number: string; invoice_date: string; amount_kes: number };
type ReadResult = {
    lines: Found[];
    already_loaded: Found[];
    warnings: string[];
    method: "rules" | "ai";
    files: string[];
};

const MAX_FILES = 4;
const MAX_BYTES = 10 * 1024 * 1024;

const kes = (cents: number) =>
    `KSh ${((cents || 0) / 100).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function parseDate(raw: string): string | null {
    const s = raw.trim();
    let y = 0, m = 0, d = 0;
    let x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
    if (x) { y = +x[1]; m = +x[2]; d = +x[3]; }
    else {
        x = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(s);
        if (!x) return null;
        d = +x[1]; m = +x[2]; y = +x[3];
    }
    const t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function parseAmount(raw: string): number | null {
    const s = raw.replace(/kes|ksh/gi, "").replace(/\s/g, "").replace(/,/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    const cents = Math.round(parseFloat(s) * 100);
    return cents > 0 && cents <= 2_000_000_000 ? cents : null;
}

/** Lines of "company | invoice number | date | amount" (a tab works too) -> checked rows. */
export function parseStatements(text: string): { lines: Line[]; bad: Bad[] } {
    const lines: Line[] = [];
    const bad: Bad[] = [];
    const seen = new Set<string>();
    text.split(/\r?\n/).forEach((raw, i) => {
        if (!raw.trim()) return;
        const n = i + 1;
        const parts = raw.split(/\t|\|/).map((p) => p.trim());
        if (parts.length !== 4) return void bad.push({ n, text: raw, why: "needs 4 parts: company | invoice number | date | amount" });
        const [company, no, d, amt] = parts;
        if (!company) return void bad.push({ n, text: raw, why: "the company name is empty. Type it at the start of the line" });
        if (!no) return void bad.push({ n, text: raw, why: "the invoice number is empty" });
        if (no.length > 20) return void bad.push({ n, text: raw, why: "the invoice number is longer than 20 characters" });
        const date = parseDate(d);
        if (!date) return void bad.push({ n, text: raw, why: `"${d}" is not a date. Use 2026-10-19 or 19/10/2026` });
        const cents = parseAmount(amt);
        if (!cents) return void bad.push({ n, text: raw, why: `"${amt}" is not an amount. Type digits only, like 112,752.00` });
        const key = no.toLowerCase();
        if (seen.has(key)) return void bad.push({ n, text: raw, why: `invoice number ${no} is already on an earlier line` });
        seen.add(key);
        lines.push({ n, company: company.replace(/\s+/g, " "), no, date, cents });
    });
    return { lines, bad };
}

const toText = (rows: Found[]) =>
    rows.map((r) => `${r.company} | ${r.pi_number} | ${r.invoice_date} | ${(r.amount_kes / 100).toFixed(2)}`).join("\n");

const sizeText = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function FileIcon({ file }: { file: File }) {
    if (file.type.startsWith("image/")) return <ImageIcon size={16} aria-hidden />;
    if (/\.(xlsx?|xlsm|csv|tsv|ods|et)$/i.test(file.name)) return <FileSpreadsheet size={16} aria-hidden />;
    return <FileText size={16} aria-hidden />;
}

export default function StatementLoader({ open, onClose }: { open: boolean; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [files, setFiles] = useState<Picked[]>([]);
    const [pasted, setPasted] = useState("");
    const [company, setCompany] = useState("");
    const [preparing, setPreparing] = useState(false);
    const [over, setOver] = useState(false);
    const [help, setHelp] = useState(false);
    const [result, setResult] = useState<ReadResult | null>(null);
    const [edit, setEdit] = useState("");
    const [clearOld, setClearOld] = useState(true);
    const fileInput = useRef<HTMLInputElement>(null);
    const cameraInput = useRef<HTMLInputElement>(null);
    const filesRef = useRef<Picked[]>([]);
    filesRef.current = files;

    const { lines, bad } = useMemo(() => parseStatements(edit), [edit]);
    const byCompany = useMemo(() => {
        const m = new Map<string, { name: string; count: number; cents: number }>();
        for (const l of lines) {
            const k = l.company.toLowerCase();
            const e = m.get(k) ?? { name: l.company, count: 0, cents: 0 };
            m.set(k, { name: e.name, count: e.count + 1, cents: e.cents + l.cents });
        }
        return [...m.values()];
    }, [lines]);
    const total = lines.reduce((s, l) => s + l.cents, 0);

    const addFiles = useCallback(async (list: File[]) => {
        if (!list.length) return;
        if (filesRef.current.length + list.length > MAX_FILES) {
            toast.error(`You can add up to ${MAX_FILES} files at a time. Remove one first.`);
            return;
        }
        setPreparing(true);
        const added: Picked[] = [];
        for (const f of list) {
            try {
                if (f.type.startsWith("image/")) {
                    added.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, file: await shrinkImage(f, 2200) });
                } else if (f.size > MAX_BYTES) {
                    toast.error(`${f.name} is larger than 10 MB. Add a smaller file, or a photo of it.`);
                } else if (f.size === 0) {
                    toast.error(`${f.name} is empty.`);
                } else {
                    added.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, file: f });
                }
            } catch {
                toast.error(`Couldn't open ${f.name}. Try a JPEG or PNG photo.`);
            }
        }
        setFiles((p) => [...p, ...added].slice(0, MAX_FILES));
        setPreparing(false);
    }, []);

    // Ctrl+V anywhere in the window: pictures and files are added, plain text goes in the paste box.
    useEffect(() => {
        if (!open) return;
        const onPaste = (e: ClipboardEvent) => {
            const pickedUp = Array.from(e.clipboardData?.files ?? []);
            if (pickedUp.length) {
                e.preventDefault();
                void addFiles(pickedUp);
                return;
            }
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT")) return; // the box handles it itself
            const text = e.clipboardData?.getData("text") ?? "";
            if (text.trim()) {
                e.preventDefault();
                setPasted((p) => (p.trim() ? `${p.replace(/\s+$/, "")}\n${text}` : text));
            }
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
        document.addEventListener("paste", onPaste);
        document.addEventListener("keydown", onKey);
        return () => { document.removeEventListener("paste", onPaste); document.removeEventListener("keydown", onKey); };
    }, [open, addFiles, onClose]);

    const reset = () => {
        setFiles([]); setPasted(""); setCompany(""); setResult(null); setEdit(""); setClearOld(true); setHelp(false);
    };

    const read = useMutation({
        mutationFn: () => {
            const form = new FormData();
            files.forEach((f) => form.append("files", f.file, f.file.name));
            form.append("text", pasted);
            form.append("company", company);
            return debtsApi.readStatement(form).then((r) => r.data as ReadResult);
        },
        onSuccess: (r) => {
            setResult(r);
            setEdit(toText(r.lines));
            if (!r.lines.length && r.already_loaded.length) toast("Every invoice in this statement is already in the system.");
        },
        onError: (e: any) => {
            const d = e?.response?.data?.detail;
            toast.error(typeof d === "string" && d ? d : "Couldn't read that. Check your internet and try again, or paste the invoices as lines.");
        },
    });

    const save = useMutation({
        mutationFn: () => debtsApi.loadStatement({
            invoices: lines.map((l) => ({ customer_name: l.company, pi_number: l.no, invoice_date: l.date, total_kes: l.cents })),
            clear_old: clearOld,
        }).then((r) => r.data),
        onSuccess: (r: any) => {
            for (const key of ["debts", "dashboard", "proforma"]) queryClient.invalidateQueries({ queryKey: [key] });
            toast.success(`${r.created} invoices loaded (${kes(r.total_kes)})${r.drafted ? `; ${r.drafted} old ones moved to drafts` : ""}`);
            reset();
            onClose();
        },
        onError: (e: any) => {
            const d = e?.response?.data?.detail;
            toast.error(typeof d === "string" && d ? d : "Couldn't load the statements. Nothing was changed. Check the list and try again.");
        },
    });

    if (!open) return null;

    const busy = read.isPending || save.isPending || preparing;
    const nothingYet = !files.length && !pasted.trim();
    const readWhy = preparing ? "Getting your photo ready…" : nothingYet ? "Drop a file here, paste, or take a photo first." : "";
    const loadWhy = !result ? "Read the statement first (step 1)."
        : bad.length ? "Fix the lines marked in red (step 2) to continue."
        : !lines.length ? "There are no new invoices to load." : "";

    const go = () => {
        const msg = `Load ${lines.length} invoices totalling ${kes(total)}?` +
            (clearOld ? "\n\nThe invoices that are owed right now will first go back to drafts, so the Debts page shows only these. Nothing is deleted." : "") +
            "\n\nIf any line is wrong, nothing is changed.";
        if (window.confirm(msg)) save.mutate();
    };

    const dragsFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const onDrop = (e: React.DragEvent) => {
        if (!dragsFiles(e)) return;
        e.preventDefault();
        setOver(false);
        void addFiles(Array.from(e.dataTransfer?.files ?? []));
    };

    return (
        <div className="stmt-ui stmt-back fixed inset-0 z-[999] flex items-start justify-center p-3 sm:items-center sm:p-6"
            role="dialog" aria-modal="true" aria-label="Load statements of account" data-testid="statement-loader"
            onDragOver={(e) => { if (dragsFiles(e)) { e.preventDefault(); setOver(true); } }}
            onDragLeave={(e) => { if (e.currentTarget === e.target) setOver(false); }}
            onDrop={onDrop}>
            <div className="stmt-card mt-4 flex max-h-[92svh] w-full max-w-3xl flex-col rounded-2xl sm:mt-0">
                <div className="stmt-line flex flex-shrink-0 items-center justify-between gap-3 border-b px-5 py-4">
                    <h3 className="flex items-center gap-2 text-base font-semibold"><FileUp size={18} aria-hidden /> Load statements of account</h3>
                    <div className="flex items-center gap-1">
                        <button type="button" onClick={() => setHelp((h) => !h)} aria-expanded={help} className="stmt-ghost flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium">
                            <HelpCircle size={15} aria-hidden /> How does this work?
                        </button>
                        <button type="button" onClick={onClose} aria-label="Close" className="stmt-ghost rounded-lg p-1.5"><X size={18} /></button>
                    </div>
                </div>

                <div className="space-y-6 overflow-y-auto p-5">
                    {help && (
                        <div className="stmt-soft rounded-xl p-4 text-sm leading-relaxed" role="note">
                            <p className="mb-2 font-semibold">In short: give it the company&apos;s statement, check what it found, press Load.</p>
                            <ol className="list-decimal space-y-1.5 pl-5">
                                <li><b>Give it the statement.</b> Drag a file into the box, press Ctrl+V to paste a copied table or a screenshot, take a photo, or attach a file. Word, Excel, PDF, WPS, pictures and text all work. Up to {MAX_FILES} files at a time, 10 MB each.</li>
                                <li><b>Press &quot;Read the statement&quot;.</b> The system finds every unpaid invoice: company, invoice number, date and the amount with VAT. Nothing is saved yet.</li>
                                <li><b>Check it against your paper statement.</b> The totals are shown, warnings tell you what to look at, and you can correct any line in the box.</li>
                                <li><b>Press Load.</b> Each invoice appears on the Debts page. Invoices that are already in the system are left out, nothing is deleted, and if any line is wrong nothing is changed.</li>
                            </ol>
                        </div>
                    )}

                    {/* STEP 1 */}
                    <section aria-labelledby="stmt-s1">
                        <h4 id="stmt-s1" className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className="stmt-num">1</span> Step 1 of 3 · Give it the statement</h4>
                        <div className={`stmt-drop rounded-2xl p-5 text-center ${over ? "is-over" : ""}`}>
                            <Upload size={26} className="mx-auto mb-2" aria-hidden />
                            <p className="text-sm font-semibold">Drop the statement here</p>
                            <p className="stmt-mut mx-auto mt-1 max-w-md text-xs leading-relaxed">
                                Word, Excel, PDF, WPS, a picture or a text file. You can also press <b>Ctrl+V</b> to paste a screenshot or a copied table.
                            </p>
                            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                                <button type="button" onClick={() => fileInput.current?.click()} disabled={busy || files.length >= MAX_FILES} className="stmt-btn flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-medium">
                                    <Paperclip size={15} aria-hidden /> Attach a file
                                </button>
                                <button type="button" onClick={() => cameraInput.current?.click()} disabled={busy || files.length >= MAX_FILES} className="stmt-btn flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-medium">
                                    <Camera size={15} aria-hidden /> Take a photo
                                </button>
                            </div>
                            <p className="stmt-mut mt-2 text-[11px]">On a phone, &quot;Take a photo&quot; opens the camera. Hold it flat and keep the whole table in view.</p>
                            <input ref={fileInput} type="file" multiple className="hidden" aria-label="Attach statement files"
                                onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
                            <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" aria-label="Take a photo of the statement"
                                onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
                        </div>

                        {(files.length > 0 || preparing) && (
                            <ul className="mt-3 space-y-2" aria-label="Files added">
                                {files.map((f) => (
                                    <li key={f.id} className="stmt-soft flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm">
                                        <FileIcon file={f.file} />
                                        <span className="min-w-0 flex-1 truncate font-medium">{f.file.name}</span>
                                        <span className="stmt-mut flex-shrink-0 text-xs">{sizeText(f.file.size)}</span>
                                        <button type="button" disabled={busy} onClick={() => setFiles((p) => p.filter((x) => x.id !== f.id))}
                                            aria-label={`Remove ${f.file.name}`} className="stmt-ghost rounded-md p-1"><X size={15} /></button>
                                    </li>
                                ))}
                                {preparing && <li className="stmt-mut flex items-center gap-2 text-xs"><Loader2 size={14} className="animate-spin" /> Getting your photo ready…</li>}
                            </ul>
                        )}

                        <div className="mt-4">
                            <label htmlFor="stmt-paste" className="mb-1 block text-xs font-medium">Or paste the text here <span className="stmt-mut font-normal">(optional)</span></label>
                            <textarea id="stmt-paste" value={pasted} onChange={(e) => setPasted(e.target.value)} rows={4} spellCheck={false}
                                placeholder={"Paste a copied table or the lines of a statement, for example:\n7/08/2026   1431   398,637.40   Not paid"}
                                className="stmt-input w-full rounded-xl px-3 py-2.5 font-mono text-xs leading-relaxed" />
                        </div>

                        <div className="mt-3">
                            <label htmlFor="stmt-company" className="mb-1 block text-xs font-medium">Company name <span className="stmt-mut font-normal">(only if the statement doesn&apos;t show it)</span></label>
                            <input id="stmt-company" value={company} onChange={(e) => setCompany(e.target.value)} maxLength={200} placeholder="e.g. Carton Experts Ltd"
                                className="stmt-input w-full rounded-xl px-3 py-2.5 text-sm" />
                        </div>

                        <div className="mt-4 flex flex-wrap items-center gap-3">
                            <button type="button" disabled={busy || nothingYet} onClick={() => read.mutate()}
                                className="stmt-primary flex items-center gap-2 whitespace-nowrap rounded-xl px-5 py-2.5 text-sm font-semibold">
                                {read.isPending ? <Loader2 size={16} className="animate-spin" /> : <FileUp size={16} aria-hidden />}
                                {read.isPending ? "Reading…" : result ? "Read it again" : "Read the statement"}
                            </button>
                            {read.isPending && <p className="stmt-mut text-xs" role="status">This can take up to a minute for a photo. Please wait.</p>}
                            {!read.isPending && readWhy && <p className="stmt-mut text-xs" role="status">{readWhy}</p>}
                        </div>
                    </section>

                    {/* STEP 2 */}
                    {result && (
                        <section aria-labelledby="stmt-s2">
                            <h4 id="stmt-s2" className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className="stmt-num">2</span> Step 2 of 3 · Check what was found</h4>

                            <p className="stmt-mut mb-2 text-xs leading-relaxed">
                                {result.method === "ai"
                                    ? "The AI read your statement. AI can make mistakes, so compare every company total with the paper statement."
                                    : "Read directly from your statement. Compare the totals below with the paper statement before you load."}
                            </p>

                            {result.warnings.length > 0 && (
                                <div className="stmt-warn mb-3 rounded-xl p-3 text-xs leading-relaxed" role="alert">
                                    <p className="mb-1 flex items-center gap-1.5 font-semibold"><AlertTriangle size={14} aria-hidden /> Please look at this</p>
                                    <ul className="list-disc space-y-1 pl-5">{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                                </div>
                            )}

                            {result.already_loaded.length > 0 && (
                                <div className="stmt-soft mb-3 rounded-xl p-3 text-xs leading-relaxed">
                                    <b>{result.already_loaded.length} invoice{result.already_loaded.length > 1 ? "s are" : " is"} already in the system</b> and {result.already_loaded.length > 1 ? "were" : "was"} left out so nothing is loaded twice:{" "}
                                    <span className="stmt-mut">{result.already_loaded.slice(0, 12).map((r) => r.pi_number).join(", ")}{result.already_loaded.length > 12 ? `, and ${result.already_loaded.length - 12} more` : ""}</span>
                                </div>
                            )}

                            {bad.length > 0 && (
                                <div className="stmt-bad mb-3 rounded-xl p-3 text-xs" role="alert">
                                    <p className="mb-1 flex items-center gap-1.5 font-semibold"><AlertTriangle size={14} aria-hidden /> {bad.length} line{bad.length > 1 ? "s" : ""} to fix</p>
                                    <ul className="space-y-1">
                                        {bad.slice(0, 8).map((b) => <li key={b.n}>Line {b.n}: {b.why}</li>)}
                                        {bad.length > 8 && <li>…and {bad.length - 8} more.</li>}
                                    </ul>
                                </div>
                            )}

                            {lines.length > 0 && (
                                <div className="stmt-box overflow-hidden rounded-xl">
                                    {byCompany.map((c) => (
                                        <div key={c.name} className="stmt-row flex items-center justify-between gap-3 px-3 py-2 text-sm">
                                            <span className="flex min-w-0 items-center gap-1.5">
                                                <Check size={14} className="stmt-okc flex-shrink-0" aria-hidden />
                                                <span className="truncate font-medium">{c.name}</span>
                                                <span className="stmt-mut flex-shrink-0 text-xs">{c.count} invoice{c.count > 1 ? "s" : ""}</span>
                                            </span>
                                            <b className="flex-shrink-0">{kes(c.cents)}</b>
                                        </div>
                                    ))}
                                    <div className="stmt-soft flex items-center justify-between px-3 py-2 text-sm font-semibold">
                                        <span>{lines.length} invoice{lines.length > 1 ? "s" : ""} to load</span><span>{kes(total)}</span>
                                    </div>
                                </div>
                            )}

                            <div className="mt-3">
                                <label htmlFor="stmt-edit" className="mb-1 block text-xs font-medium">
                                    The list. Fix any line here, one invoice per line: company | invoice number | date | amount
                                </label>
                                <textarea id="stmt-edit" value={edit} onChange={(e) => setEdit(e.target.value)} rows={Math.min(12, Math.max(4, lines.length + bad.length + 1))} spellCheck={false}
                                    className="stmt-input w-full rounded-xl px-3 py-2.5 font-mono text-xs leading-relaxed" />
                                <p className="stmt-mut mt-1 text-[11px] leading-relaxed">The amount is what the company owes on that invoice, VAT included. Delete a line to leave that invoice out.</p>
                            </div>
                        </section>
                    )}

                    {/* STEP 3 */}
                    <section aria-labelledby="stmt-s3">
                        <h4 id="stmt-s3" className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className="stmt-num">3</span> Step 3 of 3 · The debts already on the page</h4>
                        <label className={`stmt-choice flex cursor-pointer items-start gap-3 rounded-xl p-3 text-sm ${clearOld ? "is-on" : ""}`}>
                            <input type="checkbox" checked={clearOld} onChange={(e) => setClearOld(e.target.checked)} className="mt-0.5 h-4 w-4 flex-shrink-0" />
                            <span>
                                <b className="flex items-center gap-1.5">{clearOld && <Check size={14} aria-hidden />} Take the current debts off this page first.</b>
                                <span className="stmt-mut block text-xs leading-relaxed">They go back to drafts on the Proforma page. Nothing is deleted and you can send them again later. Leave this unticked to add these invoices to what is already there.</span>
                            </span>
                        </label>
                    </section>
                </div>

                <div className="stmt-line flex flex-shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
                    {!save.isPending && loadWhy && <p className="stmt-mut mr-auto text-xs" role="status">{loadWhy}</p>}
                    <button type="button" onClick={onClose} className="stmt-ghost rounded-lg px-3 py-2 text-sm">Cancel</button>
                    <button type="button" disabled={busy || !!loadWhy} onClick={go}
                        className="stmt-primary flex items-center gap-1.5 whitespace-nowrap rounded-xl px-5 py-2.5 text-sm font-semibold">
                        {save.isPending ? <Loader2 size={15} className="animate-spin" /> : <FileUp size={15} aria-hidden />}
                        {save.isPending ? "Loading…" : lines.length ? `Load ${lines.length} invoice${lines.length > 1 ? "s" : ""}` : "Load invoices"}
                    </button>
                </div>
            </div>
        </div>
    );
}
