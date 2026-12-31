"use client";
/**
 * The record of who has been into the riders' page, for the administrator, director and secretary: who is inside
 * right now, and a list of every sign-up, sign-in and return, newest first, with the device used (phone, tablet or
 * laptop), its system and browser. A wrong PIN is also written, so a stranger trying a rider's phone number shows up.
 */
import { Laptop, Loader2, Smartphone, Tablet, TriangleAlert } from "lucide-react";
import { when } from "./types";
import { type AccessLine, deviceLabel, useRiderActivity, useRiderStatus } from "./riderData";

const EVENT: Record<string, { text: string; tone: string }> = {
    registered: { text: "Created an account", tone: "bg-blue-100 text-blue-800" },
    signed_in: { text: "Signed in", tone: "bg-green-100 text-green-800" },
    opened: { text: "Came back (still signed in)", tone: "bg-gray-100 text-gray-700" },
    bad_pin: { text: "Wrong PIN", tone: "bg-red-100 text-red-800" },
};

function DeviceIcon({ d }: { d: string | null }) {
    const Icon = d === "computer" ? Laptop : d === "tablet" ? Tablet : Smartphone;
    return <Icon size={14} aria-hidden />;
}

export default function RiderActivity() {
    const status = useRiderStatus();
    const log = useRiderActivity(80);
    const inside = (status.data ?? []).filter((r) => r.online);

    return (
        <div className="space-y-4" data-testid="rider-activity">
            <section className="admin-card space-y-2 p-5">
                <h2 className="font-bold text-gray-900">Inside the system right now</h2>
                {status.isLoading ? <p className="text-sm text-gray-500">Loading…</p> : inside.length === 0 ? (
                    <p className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">No rider is online at the moment.</p>
                ) : (
                    <ul className="divide-y divide-gray-100 text-sm">
                        {inside.map((r) => (
                            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                                <span className="flex items-center gap-2 font-semibold text-gray-900"><span className="h-2 w-2 animate-pulse rounded-full bg-green-500" aria-hidden /> {r.name} <span className="font-normal text-gray-500">· {r.phone}</span></span>
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-700"><DeviceIcon d={r.device} /> {deviceLabel(r.device)}{r.platform ? ` · ${r.platform}` : ""}{r.browser ? ` · ${r.browser}` : ""}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="admin-card space-y-2 p-5">
                <h2 className="font-bold text-gray-900">Who has been in</h2>
                <p className="text-sm text-gray-500">Newest first. Kept for 90 days.</p>
                {log.isLoading ? <p className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="animate-spin" size={14} aria-hidden /> Loading…</p> : log.isError ? (
                    <p className="text-sm text-red-600">Could not load the record. <button className="font-semibold underline" onClick={() => log.refetch()}>Try again</button></p>
                ) : (log.data ?? []).length === 0 ? (
                    <p className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">Nobody has been in yet. When a rider scans the QR code and signs up, it shows here.</p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[34rem] text-left text-sm">
                            <thead>
                                <tr className="border-b border-gray-200 text-xs uppercase text-gray-500">
                                    <th className="py-2 pr-3 font-semibold">When</th>
                                    <th className="py-2 pr-3 font-semibold">Rider</th>
                                    <th className="py-2 pr-3 font-semibold">What</th>
                                    <th className="py-2 font-semibold">Device</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(log.data as AccessLine[]).map((l) => {
                                    const e = EVENT[l.event] ?? { text: l.event, tone: "bg-gray-100 text-gray-700" };
                                    return (
                                        <tr key={l.id} className="border-b border-gray-100 align-top">
                                            <td className="whitespace-nowrap py-2 pr-3 text-gray-600">{when(l.at)}</td>
                                            <td className="py-2 pr-3"><span className="font-semibold text-gray-900">{l.name || "Unknown"}</span>{l.phone && <span className="block text-xs text-gray-500">{l.phone}</span>}</td>
                                            <td className="py-2 pr-3"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${e.tone}`}>{e.text}</span></td>
                                            <td className="py-2">
                                                <span className="inline-flex items-center gap-1.5 font-semibold text-gray-800"><DeviceIcon d={l.device} /> {deviceLabel(l.device)}</span>
                                                <span className="block text-xs text-gray-500">{[l.platform, l.browser].filter(Boolean).join(" · ")}</span>
                                                {l.in_app && <span className="mt-0.5 inline-flex items-center gap-1 text-xs font-semibold text-amber-700"><TriangleAlert size={12} aria-hidden /> Opened inside another app</span>}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </div>
    );
}
