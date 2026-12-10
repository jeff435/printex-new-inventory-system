"use client";
/**
 * "Share" next to every PDF / Excel / Print: sends the PDF itself to WhatsApp,
 * Gmail or any other app on the device.
 *
 * Phones and tablets: the device's own share sheet opens with the PDF attached.
 * Computers (or browsers that can't attach a file): a small panel with the
 * share sheet where available, or Download plus WhatsApp / Gmail to attach it.
 * Nothing is uploaded anywhere by this button - the person chooses where it goes.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Loader2, Mail, MessageCircle, Share2, X } from "lucide-react";
import toast from "react-hot-toast";

type PdfSource = () => Promise<{ data: Blob }>;

const canSend = (file: File) =>
    typeof navigator !== "undefined" && typeof navigator.share === "function" && !!navigator.canShare?.({ files: [file] });

function save(file: File) {
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function SharePdfButton({ getPdf, filename, title, className, label = "Share", iconSize = 13, disabled }: {
    getPdf: PdfSource; filename: string; title: string;
    className?: string; label?: string | null; iconSize?: number; disabled?: boolean;
}) {
    const [busy, setBusy] = useState(false);
    const [ready, setReady] = useState<File | null>(null);

    async function send(file: File) {
        try {
            await navigator.share({ files: [file], title });
            setReady(null);
        } catch (err: any) {
            // AbortError = the person closed the share sheet. Anything else (usually
            // the tap being "too old" after a slow download) gets the panel, where
            // a fresh tap on Send always works.
            if (err?.name !== "AbortError") setReady(file);
        }
    }

    async function start() {
        setBusy(true);
        try {
            const res = await getPdf();
            const file = new File([res.data], filename, { type: "application/pdf" });
            const touch = window.matchMedia("(pointer: coarse)").matches;
            if (touch && canSend(file)) await send(file);
            else setReady(file);
        } catch {
            toast.error("Couldn't prepare the PDF. Please try again.");
        } finally {
            setBusy(false);
        }
    }

    return (
        <>
            <button type="button" onClick={start} disabled={busy || disabled} title="Share the PDF" aria-label={`Share ${title} as PDF`}
                data-share={filename}
                className={className ?? "flex items-center gap-1.5 rounded-full bg-[#e7f8ee] px-3.5 py-2 text-xs font-semibold text-[#0b6b3a] hover:bg-[#d5f2e1] disabled:opacity-60"}>
                {busy ? <Loader2 size={iconSize} className="animate-spin" /> : <Share2 size={iconSize} />}
                {label}
            </button>
            {ready && <SharePanel file={ready} title={title} onSend={() => send(ready)} onClose={() => setReady(null)} />}
        </>
    );
}

function SharePanel({ file, title, onSend, onClose }: { file: File; title: string; onSend: () => void; onClose: () => void }) {
    const native = canSend(file);
    useEffect(() => {
        const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", esc);
        return () => window.removeEventListener("keydown", esc);
    }, [onClose]);

    // WhatsApp Web and Gmail can't be handed a file by a web page: save it first,
    // then open them so it can be attached.
    function attach(url: string, where: string) {
        save(file);
        window.open(url, "_blank", "noopener");
        toast.success(`PDF downloaded. Attach "${file.name}" in ${where}.`, { duration: 8000 });
    }
    const subject = encodeURIComponent(title);
    const row = "flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold";

    // Portal: the button often sits inside a scrolling table or card that would clip the panel.
    return createPortal(
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 p-3 sm:items-center print:hidden" onClick={onClose}>
            <div role="dialog" aria-modal="true" aria-label="Share PDF" data-testid="share-panel"
                className="w-full max-w-sm rounded-3xl bg-white p-4 text-[#14151a] shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <div className="mb-3 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <p className="text-base font-bold">Share PDF</p>
                        <p className="truncate text-xs text-[#6b7078]">{file.name} · {Math.max(1, Math.round(file.size / 1024))} KB</p>
                    </div>
                    <button type="button" onClick={onClose} aria-label="Close" className="rounded-full bg-[#f1f2f4] p-1.5"><X size={16} /></button>
                </div>
                <div className="space-y-2">
                    {native && (
                        <button type="button" onClick={onSend} className={`${row} bg-[#14151a] text-white`}>
                            <Share2 size={17} /> Send to an app (WhatsApp, email…)
                        </button>
                    )}
                    <button type="button" onClick={() => attach("https://web.whatsapp.com/", "WhatsApp")} className={`${row} bg-[#e7f8ee] text-[#0b6b3a]`}>
                        <MessageCircle size={17} /> WhatsApp
                    </button>
                    <button type="button" onClick={() => attach(`https://mail.google.com/mail/?view=cm&fs=1&su=${subject}`, "Gmail")} className={`${row} bg-[#fdecea] text-[#a52714]`}>
                        <Mail size={17} /> Gmail
                    </button>
                    <button type="button" onClick={() => { save(file); toast.success("PDF downloaded"); }} className={`${row} bg-[#f1f2f4]`}>
                        <Download size={17} /> Download the PDF
                    </button>
                </div>
                {!native && <p className="mt-3 text-[11px] leading-relaxed text-[#6b7078]">WhatsApp and Gmail open after the PDF is saved — attach the saved file there.</p>}
            </div>
        </div>,
        document.body,
    );
}
