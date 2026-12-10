"use client";
import Link from "next/link";
import { openCookieSettings } from "@/lib/cookieConsent";

const KEPT = [
    ["Sign-in", "Keeps you signed in, with your name and role."],
    ["Your choices", "Branch, light or dark theme, list views and this cookie choice."],
    ["Work in progress", "Items you have gathered for a document, and the chat window's history."],
    ["App files", "A copy of the offline page, so the installed app opens without a connection."],
];

export default function CookiePage() {
    return (
        <main className="min-h-screen bg-[#f4f5f9] px-4 py-10 text-[#14151a]">
            <div className="mx-auto max-w-2xl space-y-6 rounded-3xl bg-white p-6 shadow-sm sm:p-10">
                <header>
                    <h1 className="text-2xl font-bold">Cookies and stored data</h1>
                    <p className="mt-2 text-sm text-[#4b5058]">What this system keeps on your phone or computer, and what you can switch off.</p>
                </header>

                <section>
                    <h2 className="font-semibold">Needed to work (always on)</h2>
                    <dl className="mt-2 divide-y divide-[#eceef0] text-sm">
                        {KEPT.map(([name, what]) => (
                            <div key={name} className="py-2 sm:flex sm:gap-4">
                                <dt className="w-40 shrink-0 font-medium">{name}</dt>
                                <dd className="text-[#4b5058]">{what}</dd>
                            </div>
                        ))}
                    </dl>
                </section>

                <section>
                    <h2 className="font-semibold">Optional (off unless you allow them)</h2>
                    <p className="mt-2 text-sm text-[#4b5058]">
                        <b>Analytics</b> counts how the pages are used (Google Analytics). <b>Marketing</b> measures adverts (Meta Pixel).
                        Neither runs unless you switch it on.
                    </p>
                </section>

                <div className="flex flex-wrap gap-3">
                    <button type="button" onClick={openCookieSettings} className="rounded-full bg-[#14151a] px-5 py-2.5 text-sm font-semibold text-white">Cookie settings</button>
                    <Link href="/admin" className="rounded-full border border-[#e3e5e8] px-5 py-2.5 text-sm font-semibold">Back to the system</Link>
                </div>
                <p className="text-xs text-[#6b7078]">We ask once and remember your answer for a year. Clearing your browser&apos;s data makes it ask again.</p>
            </div>
        </main>
    );
}
