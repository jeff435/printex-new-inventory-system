"use client";
/**
 * A small yes / no window for actions that are easy to press by mistake
 * ("Are you sure you want to continue?"). It says what will happen, and the
 * safe answer ("No, go back") is the one that has focus. Escape or a tap
 * outside also goes back.
 */
import { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";

export default function ConfirmDialog({
    open, title, children, confirmLabel = "Yes, continue", cancelLabel = "No, go back",
    tone = "default", busy = false, onConfirm, onCancel,
}: {
    open: boolean;
    title: string;
    children?: React.ReactNode;
    confirmLabel?: string;
    cancelLabel?: string;
    tone?: "default" | "danger";
    busy?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    const cancelRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!open) return;
        cancelRef.current?.focus();
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, onCancel]);

    if (!open) return null;
    const yes = tone === "danger" ? "bg-red-600 hover:bg-red-700" : "bg-[#14151a] hover:bg-black";

    return (
        <div className="fixed inset-0 z-[1100] flex items-end justify-center p-3 sm:items-center" role="alertdialog" aria-modal="true" aria-label={title}>
            <button type="button" aria-label="Go back" onClick={onCancel} className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
            <div className="relative w-full max-w-sm rounded-3xl bg-white p-5 text-gray-900 shadow-2xl">
                <h2 className="text-base font-bold">{title}</h2>
                {children && <div className="mt-1.5 text-sm text-gray-600">{children}</div>}
                <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <button ref={cancelRef} type="button" onClick={onCancel} disabled={busy}
                        className="min-h-[44px] rounded-2xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50">
                        {cancelLabel}
                    </button>
                    <button type="button" onClick={onConfirm} disabled={busy}
                        className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-2xl px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50 ${yes}`}>
                        {busy && <Loader2 size={14} className="animate-spin" />} {confirmLabel}
                    </button>
                </div>
            </div>
        </div>
    );
}
