"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { Bot, X, Send, Paperclip, Loader2, PackageMinus, BarChart3, FileText, ImagePlus, ExternalLink, PackagePlus, ClipboardList } from "lucide-react";
import toast from "react-hot-toast";
import Link from "next/link";

type Msg = { role: "user" | "assistant"; content: string; at: number };
type Provider = "groq" | "xai" | "gemini" | "ollama" | "mock";

// `ask` is sent straight away; `fill` just drops a starter sentence into the box for the user to finish.
const QUICK: { label: string; ask?: string; fill?: string; icon: React.ElementType }[] = [
    { label: "What's running low?", ask: "What's running low?", icon: PackageMinus },
    { label: "What should I re-order first?", ask: "What should I re-order first?", icon: ClipboardList },
    { label: "Add stock to a part", fill: "Add 10 units to ", icon: PackagePlus },
    { label: "Raise a proforma invoice", fill: "Create an invoice for : 2 x ", icon: FileText },
    { label: "Stock & invoice stats", ask: "Show me stats", icon: BarChart3 },
    { label: "Find a part photo", fill: "Find photo of ", icon: ImagePlus },
];

const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** **bold** -> bold (replies are plain text, but models sometimes still use it). */
function Bold({ text }: { text: string }) {
    return (
        <>
            {text.split(/(\*\*[^*]+\*\*)/g).map((seg, i) =>
                seg.startsWith("**") && seg.endsWith("**") && seg.length > 4
                    ? <strong key={i}>{seg.slice(2, -2)}</strong>
                    : <span key={i}>{seg}</span>
            )}
        </>
    );
}

/** Renders a reply: ![photo](url) → picture, /admin/… → in-app link, https://… → external link. */
function Rich({ text, onNavigate }: { text: string; onNavigate: () => void }) {
    const lines = text.split("\n");
    return (
        <>
            {lines.map((line, li) => {
                const img = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
                if (img) {
                    return (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img key={li} src={img[2]} alt={img[1]} loading="lazy"
                            className="my-1.5 h-36 w-full rounded-2xl bg-[#f1f2f4] object-cover" />
                    );
                }
                const parts = line.split(/(\/admin\/[^\s)]+|https?:\/\/[^\s)]+)/g);
                return (
                    <Fragment key={li}>
                        {parts.map((part, i) =>
                            part.startsWith("/admin/") ? (
                                <Link key={i} href={part} onClick={onNavigate} className="font-semibold text-[#ff3d00] underline underline-offset-2">
                                    open part ↗
                                </Link>
                            ) : /^https?:\/\//.test(part) ? (
                                <a key={i} href={part} target="_blank" rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 break-all font-medium text-[#ff3d00] underline underline-offset-2">
                                    source <ExternalLink size={11} />
                                </a>
                            ) : (
                                <Bold key={i} text={part} />
                            )
                        )}
                        {li < lines.length - 1 && "\n"}
                    </Fragment>
                );
            })}
        </>
    );
}

// The second, privileged "AI": it only mounts inside AdminShellClient (already
// gated to super_admin / director / secretary) and talks to POST /admin-ai,
// which re-checks the same roles server-side via require_staff.
export default function AdminAIWidget() {
    const [isOpen, setIsOpen] = useState(false);
    // Is this a phone / tablet (Android, iOS, iPadOS) or a laptop / desktop? Decided once on the device.
    const [device, setDevice] = useState<"desktop" | "phone">("desktop");
    useEffect(() => {
        const ua = navigator.userAgent || "";
        const iPadOS = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
        const touchOnly = typeof window.matchMedia === "function" && window.matchMedia("(hover: none) and (pointer: coarse)").matches;
        setDevice(/Android|iPhone|iPad|iPod|Mobile/i.test(ua) || iPadOS || touchOnly ? "phone" : "desktop");
    }, []);
    const [messages, setMessages] = useState<Msg[]>([]);
    const [input, setInput] = useState("");
    const [sessionId, setSessionId] = useState<string | null>(null);
    const [provider, setProvider] = useState<Provider>("mock");
    const [providers, setProviders] = useState<Record<Provider, { available: boolean }> | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [uploading, setUploading] = useState(false);
    const scrollRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const queryClient = useQueryClient();

    useEffect(() => {
        if (isOpen && !providers) {
            api.get("/admin-ai/providers").then((r) => {
                setProviders(r.data);
                // Best available model first; the offline assistant is the safe default.
                if (r.data.gemini?.available) setProvider("gemini");
                else if (r.data.groq?.available) setProvider("groq");
                else if (r.data.xai?.available) setProvider("xai");
                else if (r.data.ollama?.available) setProvider("ollama");
            }).catch(() => {});
        }
    }, [isOpen, providers]);

    useEffect(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    }, [messages, isLoading]);

    const send = async (override?: string) => {
        const trimmed = (override ?? input).trim();
        if (!trimmed || isLoading) return;
        setMessages((m) => [...m, { role: "user", content: trimmed, at: Date.now() }]);
        setInput("");
        setIsLoading(true);
        try {
            const res = await api.post("/admin-ai", { message: trimmed, session_id: sessionId, provider });
            setSessionId(res.data.session_id);
            // The server falls back to the offline assistant if the chosen model isn't configured.
            if (res.data.provider && res.data.provider !== provider) setProvider(res.data.provider);
            setMessages((m) => [...m, { role: "assistant", content: res.data.reply, at: Date.now() }]);
            // The assistant may have created or changed a payroll: show it straight away.
            queryClient.invalidateQueries({ queryKey: ["payroll"] });
        } catch (err: any) {
            const d = err.response?.data?.detail ?? err.response?.data?.message;
            const status = err.response?.status;
            // Say what actually happened, so a problem can be told apart: no answer at all (the server is
            // waking up or unreachable) versus the server answering with an error (its code is shown).
            const detail = typeof d === "string" && d ? d
                : status ? `The assistant's server answered with an error (code ${status}). Please try again in a moment; if it keeps happening, tell the administrator this code.`
                : "Couldn't reach the server. It may be waking up (this can take up to a minute) or your connection dropped. Please try again.";
            setMessages((m) => [...m, { role: "assistant", content: String(detail), at: Date.now() }]);
        } finally {
            setIsLoading(false);
        }
    };

    const handleFileUpload = async (file: File) => {
        if (provider === "mock") {
            toast.error("Reading invoices needs a real AI model — set up Gemini, Groq or xAI first.");
            return;
        }
        setUploading(true);
        setMessages((m) => [...m, { role: "user", content: `📄 Uploaded: ${file.name}`, at: Date.now() }]);
        try {
            const form = new FormData();
            form.append("file", file);
            form.append("provider", provider);
            form.append("auto_create", "false");
            const res = await api.post("/admin-ai/extract-invoice", form, { headers: { "Content-Type": "multipart/form-data" } });
            const parts = res.data.preview || [];
            const body = parts.length === 0
                ? "I couldn't find any part lines in that invoice."
                : `Found ${parts.length} part(s) in that invoice:\n\n${parts.map((p: any, i: number) => `${i + 1}. ${p.name}${p.part_number ? ` (${p.part_number})` : ""} — KSh ${p.price_kes} × ${p.quantity || 1}`).join("\n")}\n\nSay "add all of these" if you'd like me to create them in the catalogue, or tell me which ones to skip.`;
            setMessages((m) => [...m, { role: "assistant", content: body, at: Date.now() }]);
        } catch (err: any) {
            toast.error(err.response?.data?.detail || "Couldn't read that invoice");
        } finally {
            setUploading(false);
        }
    };

    const modelName = provider === "mock" ? "Offline assistant" : provider === "xai" ? "xAI Grok" : provider === "ollama" ? "Local model" : provider[0].toUpperCase() + provider.slice(1);
    const last = messages[messages.length - 1];
    const photoCount = last?.role === "assistant" ? (last.content.match(/!\[photo \d+\]/g) || []).length : 0;

    return (
        // Bottom-right; on a phone the open panel nearly fills the screen above the browser chrome.
        // pointer-events-none on the wrapper so the empty space around the bot never blocks the buttons underneath.
        <div data-device={device} className="pointer-events-none fixed bottom-3 right-3 z-40 flex flex-col items-end gap-3 sm:bottom-5 sm:right-5">
            {isOpen && (
                <div
                    className="pointer-events-auto flex h-[min(660px,calc(100dvh-6rem))] w-[420px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-[30px] border border-white/70 shadow-[0_24px_60px_-12px_rgba(20,21,26,.35)]"
                    style={{ background: "linear-gradient(160deg,#dcdaf7 0%,#eef0fb 38%,#fbefe8 100%)" }}
                >
                    {/* header */}
                    <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
                        <div className="flex items-center gap-2.5">
                            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#14151a] text-white"><Bot size={17} /></span>
                            <div className="leading-tight">
                                <p className="text-sm font-semibold text-[#14151a]">Printex Assistant</p>
                                <p className="flex items-center gap-1.5 text-[11px] text-[#6b7078]">
                                    <i className={`inline-block h-1.5 w-1.5 rounded-full ${provider === "mock" ? "bg-amber-500" : "bg-emerald-500"}`} />
                                    {modelName}
                                </p>
                            </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                            <select
                                value={provider}
                                onChange={(e) => setProvider(e.target.value as Provider)}
                                aria-label="Choose model"
                                className="rounded-full border border-white/80 bg-white/70 px-2.5 py-1 text-[11px] font-medium text-[#14151a] outline-none"
                            >
                                <option value="gemini">Gemini{providers && !providers.gemini?.available ? " (not set up)" : ""}</option>
                                <option value="groq">Groq{providers && !providers.groq?.available ? " (not set up)" : ""}</option>
                                <option value="xai">xAI Grok{providers && !providers.xai?.available ? " (not set up)" : ""}</option>
                                <option value="ollama">Local model{providers && !providers.ollama?.available ? " (not set up)" : ""}</option>
                                <option value="mock">Offline (no key needed)</option>
                            </select>
                            <button onClick={() => setIsOpen(false)} aria-label="Close assistant" className="rounded-full bg-white/70 p-1.5 text-[#14151a] hover:bg-white"><X size={15} /></button>
                        </div>
                    </div>

                    {/* conversation */}
                    <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-2">
                        {messages.length === 0 && (
                            <div className="space-y-3 pt-1">
                                <div className="rounded-3xl bg-white/80 px-4 py-3 text-sm text-[#14151a]">
                                    Hi! I can <b>do</b> things, not just answer: add or remove stock, change a part&apos;s details or price, add categories, raise proforma invoices, and tell you what to re-order.
                                    Or type a part name or number (“rubber sucker 35”, “M2.184.1111”) to check live stock.
                                    {provider === "mock" && (
                                        <span className="mt-1.5 block text-[11px] text-[#6b7078]">
                                            Offline mode: answers come straight from your system&apos;s data. Add a free Gemini key on the server for open-ended questions.
                                        </span>
                                    )}
                                </div>
                                <ul className="space-y-1.5">
                                    {QUICK.map(({ label, ask, fill, icon: Icon }) => (
                                        <li key={label}>
                                            <button onClick={() => (ask ? send(ask) : setInput(fill ?? ""))}
                                                className="flex w-full items-center gap-3 rounded-2xl bg-white/70 px-3.5 py-2.5 text-left text-sm font-medium text-[#14151a] hover:bg-white">
                                                <Icon size={16} className="text-[#ff3d00]" /> {label}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {messages.map((m, i) => (
                            <div key={i} className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}>
                                {m.role === "assistant" ? (
                                    <div className="flex max-w-[92%] items-start gap-2">
                                        <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#14151a] text-white"><Bot size={12} /></span>
                                        <div className="min-w-0 whitespace-pre-wrap break-words rounded-3xl rounded-tl-lg bg-white px-3.5 py-2.5 text-sm leading-relaxed text-[#14151a] shadow-sm">
                                            <Rich text={m.content} onNavigate={() => setIsOpen(false)} />
                                        </div>
                                    </div>
                                ) : (
                                    <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-3xl rounded-tr-lg bg-[#14151a] px-3.5 py-2.5 text-sm text-white">
                                        {m.content}
                                    </div>
                                )}
                                <span className="mt-0.5 px-1 text-[10px] text-[#8b8f97]">{hhmm(m.at)}</span>
                            </div>
                        ))}
                        {photoCount > 0 && !isLoading && (
                            <div className="flex flex-wrap gap-1.5 pl-8">
                                {Array.from({ length: photoCount }, (_, n) => (
                                    <button key={n} onClick={() => send(`use photo ${n + 1}`)}
                                        className="rounded-full bg-[#14151a] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2a2d35]">
                                        Use photo {n + 1}
                                    </button>
                                ))}
                            </div>
                        )}
                        {isLoading && (
                            <div className="flex items-center gap-2 pl-8 text-xs text-[#6b7078]">
                                <Loader2 size={13} className="animate-spin" /> Thinking…
                            </div>
                        )}
                    </div>

                    {/* input */}
                    <div className="p-3">
                        <div className="flex items-end gap-2 rounded-[22px] bg-white px-2 py-2 shadow-sm">
                            <input
                                ref={fileInputRef} type="file" accept="application/pdf" className="hidden"
                                onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileUpload(f); e.target.value = ""; }}
                            />
                            <button
                                onClick={() => fileInputRef.current?.click()}
                                disabled={uploading}
                                title="Upload a supplier invoice (PDF)"
                                aria-label="Upload a supplier invoice"
                                className="rounded-full p-2 text-[#8b8f97] hover:bg-[#f1f2f4] hover:text-[#14151a] disabled:opacity-40"
                            >
                                {uploading ? <Loader2 size={16} className="animate-spin" /> : <Paperclip size={16} />}
                            </button>
                            <textarea
                                value={input}
                                onChange={(e) => setInput(e.target.value)}
                                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                                placeholder="Ask anything…"
                                rows={1}
                                className="max-h-28 flex-1 resize-none bg-transparent px-1 py-2 text-sm outline-none placeholder:text-[#a0a4ab]"
                            />
                            <button onClick={() => send()} disabled={isLoading || !input.trim()} aria-label="Send"
                                className="flex h-9 w-9 items-center justify-center rounded-full bg-[#14151a] text-white disabled:opacity-40">
                                <Send size={15} />
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <button
                onClick={() => setIsOpen((v) => !v)}
                aria-label={isOpen ? "Close AI assistant" : "AI assistant"}
                title="AI assistant"
                className={`group pointer-events-auto flex touch-manipulation items-center justify-center rounded-full bg-[#14151a] text-white shadow-lg hover:bg-[#23252c] ${
                    device === "phone" ? "h-11 w-11 opacity-90" : "h-11 min-w-11 px-3"
                }`}
            >
                <Bot size={device === "phone" ? 18 : 19} />
                {/* Desktop only: the words appear while the pointer is over the bot. */}
                {device === "desktop" && !isOpen && (
                    <span className="max-w-0 overflow-hidden whitespace-nowrap text-sm font-semibold opacity-0 transition-all duration-200 group-hover:ml-2 group-hover:max-w-[8rem] group-hover:opacity-100 group-focus-visible:ml-2 group-focus-visible:max-w-[8rem] group-focus-visible:opacity-100">
                        AI assistant
                    </span>
                )}
            </button>
        </div>
    );
}
