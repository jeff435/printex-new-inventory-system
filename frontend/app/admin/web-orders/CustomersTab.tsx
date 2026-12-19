"use client";
import { useMemo, useState } from "react";
import { Mail, Phone, Search } from "lucide-react";
import { type WebOrder, phoneKey, when } from "./types";

// Who has ordered from the website: customers grouped by phone number, busiest first.
export default function CustomersTab({ orders }: { orders: WebOrder[] }) {
    const [q, setQ] = useState("");

    const customers = useMemo(() => {
        const map = new Map<string, { name: string; phone: string; email: string | null; company: string | null; orders: WebOrder[] }>();
        for (const o of orders) {
            const key = phoneKey(o.phone) || o.id;
            const found = map.get(key);
            if (found) {
                found.orders.push(o);
                if (!found.email && o.email) found.email = o.email;
            } else {
                map.set(key, { name: o.customer_name, phone: o.phone, email: o.email, company: o.company, orders: [o] });
            }
        }
        return Array.from(map.values()).sort((a, b) => b.orders.length - a.orders.length || b.orders[0].created_at.localeCompare(a.orders[0].created_at));
    }, [orders]);

    const term = q.trim().toLowerCase();
    const shown = term ? customers.filter((c) => `${c.name} ${c.phone} ${c.email ?? ""} ${c.company ?? ""}`.toLowerCase().includes(term)) : customers;

    return (
        <div className="space-y-4">
            <div className="relative max-w-sm">
                <label htmlFor="cust-search" className="sr-only">Search customers</label>
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden />
                <input id="cust-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone or email" className="w-full rounded-xl border border-gray-200 bg-white py-2.5 pl-9 pr-3 text-sm" />
            </div>
            {shown.length === 0 ? (
                <div className="admin-card p-8 text-center text-sm text-gray-500">{customers.length === 0 ? "Nobody has ordered from the website yet." : "No customer matches that search."}</div>
            ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                    {shown.map((c) => {
                        const parts = c.orders.reduce((n, o) => n + o.items.reduce((m, i) => m + i.quantity, 0), 0);
                        return (
                            <div key={phoneKey(c.phone) || c.orders[0].id} className="admin-card space-y-2 p-4 text-sm">
                                <div className="flex items-start justify-between gap-3">
                                    <div>
                                        <p className="font-bold text-gray-900">{c.name}</p>
                                        {c.company && <p className="text-gray-500">{c.company}</p>}
                                    </div>
                                    <span className="rounded-full bg-orange-50 px-2.5 py-1 text-xs font-bold text-orange-700">{c.orders.length} {c.orders.length === 1 ? "order" : "orders"}</span>
                                </div>
                                <p className="flex flex-wrap gap-x-4 gap-y-1">
                                    <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} className="inline-flex items-center gap-1 text-blue-600 hover:underline"><Phone size={13} aria-hidden /> {c.phone}</a>
                                    {c.email && <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1 text-blue-600 hover:underline"><Mail size={13} aria-hidden /> {c.email}</a>}
                                </p>
                                <p className="text-gray-500">{parts} parts in total · last order {when(c.orders[0].created_at)}</p>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
