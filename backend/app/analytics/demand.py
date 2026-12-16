"""
Customer demand analysis — "who is buying what, and what sells most".

Built purely from the proforma invoices in the system (one query, a few hundred
lines, worked out in memory — it answers in milliseconds).

Three things make a proforma line comparable with the others:

* the PART it is   -> its part number when it has one, otherwise its cleaned
                      description ("Rubber suckers 32x13x0.8mm" stays its own part);
* the FAMILY it is -> the kind of part ("Rubber & lifting suckers", "Pneumatic valves"),
                      so "which kind of part do customers buy most" has an answer even
                      though every quote words the same part a little differently;
* the MACHINE it is for -> SM74, CD102, XL105 ... read out of the wording.

Services (labour hours, repairs) are kept apart from parts so they never inflate
the part counts.
"""
import re
from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal
from typing import Iterable, Optional

CENTS = Decimal(100)

# ── Part families ─────────────────────────────────────────────────────────────
# First match wins, so the more specific rules sit above the general ones.
FAMILY_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("Pneumatic & control valves", ("valve", "pneumatic cylinder")),
    ("Carbon vanes & blades", ("carbon vane", "carbon blade")),
    ("Wash-up blades & cloth", ("wash-up", "wash up", "washup")),
    ("Grippers & gripper tips", ("gripper",)),
    ("Springs", ("spring",)),
    ("Suckers & nozzles", ("sucker", "nozzle")),
    ("Sheet separators", ("separator",)),
    ("Blankets & blanket tools", ("blanket",)),
    ("Belts & suction tapes", ("belt", "suction tape", "tapes")),
    ("Filters & filter mats", ("filter",)),
    ("Compressors, oil & grease", ("compressor", "grease", "oil")),
    ("Motors", ("motor",)),
    ("Sensors, switches & electronics", ("sensor", "limit switch", "emergency button", "encoder", "circuit board", "switch")),
    ("Screws & fixings", ("screw", "bolt")),
    ("Gears, shafts & drive parts", ("gear", "shaft", "pulley", "spindle", "journal", "bushing", "flange", "cam follower", "torsional", "bellows", "pin")),
    ("Protective films & foils", ("protective film", "protective foil", "foil", "film")),
    ("Water trough backing", ("trough backing", "backing")),
    ("Delivery fans & wheels", ("fan", "wheel")),
    ("Knives, cutting & polar parts", ("cutting stick", "knife", "polar", "shear key", "disc for")),
    ("Super blue nets", ("super blue",)),
    ("Pumps & diaphragms", ("pump", "diaphram", "diaphragm")),
    ("Complete assemblies", ("assembly",)),
    ("Stops, rules & guides", ("stop", "pull rule", "gauge paper", "impression jacket", "jacket")),
]

# Machine models, as the wording writes them (SM74, CD 102, XL105 ...).
MACHINE_RE = re.compile(r"\b(sm|cd|xl|pm|gto)\s?-?(\d{2,3})\b", re.I)
_NOISE_RE = re.compile(
    r"\([^)]*\)|\b(original|new|used|second-hand|spare|parts?|consumables?|cpl|complete|assembly|"
    r"sets?|pairs?|box|bag|rolls?|reference|only|made in \w+|germany)\b|[:,]", re.I)
_NUM_RE = re.compile(r"\b\d[\d.,/x×*\-]*\s?(mm|cm|m|kg|gm|g|litre|l|hz|vac|va|w|min|pa|a)?\b", re.I)


def clean_name(description: str) -> str:
    """'CD74 carbon vanes 245x145x4mm' -> 'carbon vanes' (no machine, size or filler)."""
    s = (description or "").lower()
    s = _NOISE_RE.sub(" ", s)
    s = MACHINE_RE.sub(" ", s)
    s = _NUM_RE.sub(" ", s)
    s = re.sub(r"\b(d\.s|n\.d\.s)\b", " ", s)
    s = re.sub(r"[^a-z\- ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def family_of(description: str) -> str:
    s = (description or "").lower()
    for family, keys in FAMILY_RULES:
        if any(k in s for k in keys):
            return family
    name = clean_name(description)
    return name.title() if name else "Other"


def machine_of(description: str) -> Optional[str]:
    m = MACHINE_RE.search(description or "")
    if m:
        return f"{m.group(1).upper()}{m.group(2)}"
    low = (description or "").lower()
    if "stahl" in low:
        return "Stahl folder"
    if "polar" in low:
        return "Polar cutter"
    return None


_UNNAMED_RE = re.compile(r"^\(?\s*(client|customer)?\s*(not stated|unknown|n/?a|none)\s*\)?$", re.I)


def is_unnamed(name: str) -> bool:
    """A placeholder such as "(Client Not Stated)" - real money, but not a real company."""
    return bool(_UNNAMED_RE.match((name or "").strip()))


def customer_key(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip()).upper()


def _kes(cents) -> float:
    return float((Decimal(cents or 0) / CENTS).quantize(Decimal("0.01")))


def _num(x) -> float:
    return float(x or 0)


def _iso(d) -> Optional[str]:
    return d.isoformat() if isinstance(d, date) else None


def _later(a, b):
    """The later of two optional dates."""
    return b if a is None or (b is not None and b > a) else a


def _item_key(desc: str, pn: str) -> str:
    return pn or ("DESC:" + (clean_name(desc) + "|" + re.sub(r"\s+", " ", (desc or "").lower().strip())))


def _service_key(desc: str) -> str:
    return clean_name(desc) or (desc or "").strip().lower() or "service"


def summarise_lines(lines: Iterable) -> dict:
    """One company's lines -> what it buys most / least and the services it has had.
    lines: (kind, description, part_number, quantity, line_total_kes)
    Parts are ranked by units bought (value breaks a tie)."""
    parts: dict[str, dict] = {}
    services: dict[str, dict] = {}
    for kind, desc, pn, qty, total in lines:
        qty, total = _num(qty), int(total or 0)
        if (kind or "PART").upper() == "SERVICE":
            s = services.setdefault(_service_key(desc), {"label": (desc or "").strip() or "Service", "hours": 0.0, "value": 0})
            s["hours"] += qty
            s["value"] += total
            continue
        pnorm = (pn or "").strip().upper()
        p = parts.setdefault(_item_key(desc, pnorm), {"label": (desc or "").strip() or (pnorm or "Part"),
                                                      "part_number": pnorm or None, "units": 0.0, "value": 0})
        p["units"] += qty
        p["value"] += total
    ranked = sorted(parts.values(), key=lambda p: (-p["units"], -p["value"], p["label"]))
    shape = lambda p: {"label": p["label"], "part_number": p["part_number"], "units": round(p["units"], 2), "value": _kes(p["value"])}
    return {
        "parts": len(ranked),
        "most": shape(ranked[0]) if ranked else None,
        "least": shape(ranked[-1]) if len(ranked) > 1 else None,
        "services": [{"label": s["label"], "hours": round(s["hours"], 2), "value": _kes(s["value"])}
                     for s in sorted(services.values(), key=lambda s: (-s["value"], s["label"]))],
    }


def build_demand(rows: Iterable, top: int = 15) -> dict:
    """rows: (invoice_id, customer_name, invoice_day, kind, description, part_number, quantity, line_total_kes
    [, pi_number, status])"""
    parts: dict[str, dict] = {}
    families: dict[str, dict] = {}
    machines: dict[str, dict] = {}
    customers: dict[str, dict] = {}
    months: dict[str, dict] = defaultdict(lambda: {"parts_kes": 0, "services_kes": 0, "invoices": set()})
    invoices_all: set = set()

    for row in rows:
        inv_id, cust, day, kind, desc, pn, qty, total = row[:8]
        pi_number = row[8] if len(row) > 8 else None
        status = row[9] if len(row) > 9 else None
        if hasattr(status, "value"):
            status = status.value
        ck = customer_key(cust)
        qty = _num(qty)
        total = int(total or 0)
        invoices_all.add(inv_id)
        c = customers.setdefault(ck, {
            "customer": ck, "invoices": set(), "units": 0.0, "parts_kes": 0, "services_kes": 0,
            "service_hours": 0.0, "families": Counter(), "family_units": Counter(), "last": None,
            "pmap": {}, "smap": {}, "inv_info": {},
        })
        c["invoices"].add(inv_id)
        c["inv_info"].setdefault(inv_id, {"pi_number": pi_number, "date": day, "status": str(status or "").lower() or None})
        if day and (c["last"] is None or day > c["last"]):
            c["last"] = day
        mkey = day.strftime("%Y-%m") if isinstance(day, date) else "unknown"
        m = months[mkey]
        m["invoices"].add(inv_id)

        if (kind or "PART").upper() == "SERVICE":
            c["services_kes"] += total
            c["service_hours"] += qty
            m["services_kes"] += total
            sv = c["smap"].setdefault(_service_key(desc), {
                "label": (desc or "").strip() or "Service", "hours": 0.0, "value": 0, "invoices": set(), "last": None})
            sv["hours"] += qty
            sv["value"] += total
            sv["invoices"].add(inv_id)
            sv["last"] = _later(sv["last"], day if isinstance(day, date) else None)
            continue

        c["parts_kes"] += total
        c["units"] += qty
        m["parts_kes"] += total

        pnorm = (pn or "").strip().upper()
        pkey = _item_key(desc, pnorm)
        cp = c["pmap"].setdefault(pkey, {
            "part_number": pnorm or None, "labels": Counter(), "family": family_of(desc), "machine": machine_of(desc),
            "units": 0.0, "value": 0, "invoices": set(), "last": None})
        cp["labels"][(desc or "").strip()] += 1
        cp["units"] += qty
        cp["value"] += total
        cp["invoices"].add(inv_id)
        cp["last"] = _later(cp["last"], day if isinstance(day, date) else None)
        p = parts.setdefault(pkey, {
            "part_number": pnorm or None, "descriptions": Counter(), "family": family_of(desc),
            "machine": machine_of(desc), "units": 0.0, "value": 0, "customers": set(), "invoices": set(),
        })
        p["descriptions"][(desc or "").strip()] += 1
        p["units"] += qty
        p["value"] += total
        p["customers"].add(ck)
        p["invoices"].add(inv_id)
        if not p["machine"]:
            p["machine"] = machine_of(desc)

        fam = family_of(desc)
        f = families.setdefault(fam, {"family": fam, "units": 0.0, "value": 0, "customers": set(), "invoices": set(), "parts": set(), "by_customer": Counter()})
        f["units"] += qty
        f["value"] += total
        f["customers"].add(ck)
        f["invoices"].add(inv_id)
        f["parts"].add(pkey)
        f["by_customer"][ck] += qty
        c["families"][fam] += total
        c["family_units"][fam] += qty

        mach = machine_of(desc)
        if mach:
            mm = machines.setdefault(mach, {"machine": mach, "units": 0.0, "value": 0, "customers": set()})
            mm["units"] += qty
            mm["value"] += total
            mm["customers"].add(ck)

    total_parts_value = sum(c["parts_kes"] for c in customers.values())
    total_value = total_parts_value + sum(c["services_kes"] for c in customers.values())

    # Families bought by at least two companies = proven demand; used to suggest
    # what a customer who has not bought it yet might be offered.
    popular = sorted(((f["family"], len(f["customers"]), f["value"]) for f in families.values() if len(f["customers"]) >= 2),
                     key=lambda t: (-t[1], -t[2]))

    cust_rows = []
    for c in sorted(customers.values(), key=lambda x: -(x["parts_kes"] + x["services_kes"])):
        spent = c["parts_kes"] + c["services_kes"]
        fams = c["families"].most_common(3)
        cust_rows.append({
            "customer": c["customer"],
            "unnamed": is_unnamed(c["customer"]),
            "invoices": len(c["invoices"]),
            "units": round(c["units"], 2),
            "parts_value": _kes(c["parts_kes"]),
            "services_value": _kes(c["services_kes"]),
            "service_hours": round(c["service_hours"], 2),
            "total_value": _kes(spent),
            "share_pct": round(100 * spent / total_value, 1) if total_value else 0,
            "avg_invoice": _kes(spent / max(1, len(c["invoices"]))),
            "last_invoice": c["last"].isoformat() if c["last"] else None,
            "top_families": [{"family": n, "value": _kes(v), "units": round(c["family_units"][n], 2)} for n, v in fams],
            "could_offer": [] if is_unnamed(c["customer"]) else [n for n, _, _ in popular if n not in c["families"]][:3],
        })

    # Company by company: every part and service each one has bought, most -> least.
    company_buying = []
    for row in cust_rows:
        c = customers[row["customer"]]
        plist = sorted((
            {"label": p["labels"].most_common(1)[0][0] or (p["part_number"] or "Part"), "part_number": p["part_number"],
             "family": p["family"], "machine": p["machine"], "units": round(p["units"], 2), "value": _kes(p["value"]),
             "times": len(p["invoices"]), "last": _iso(p["last"])}
            for p in c["pmap"].values()), key=lambda r: (-r["units"], -r["value"], r["label"]))
        slist = sorted((
            {"label": s["label"], "hours": round(s["hours"], 2), "value": _kes(s["value"]),
             "times": len(s["invoices"]), "last": _iso(s["last"])}
            for s in c["smap"].values()), key=lambda r: (-r["value"], r["label"]))
        inv_list = sorted(({"pi_number": i["pi_number"], "date": _iso(i["date"]), "status": i["status"]}
                           for i in c["inv_info"].values()), key=lambda r: (r["date"] or "", r["pi_number"] or ""))
        dates = [i["date"] for i in inv_list if i["date"]]
        company_buying.append({
            "customer": row["customer"], "unnamed": row["unnamed"], "invoices": len(inv_list),
            "first_date": dates[0] if dates else None, "last_date": dates[-1] if dates else None,
            "parts_value": row["parts_value"], "services_value": row["services_value"], "total_value": row["total_value"],
            "parts": plist, "services": slist, "invoice_list": inv_list,
            "most_bought": plist[0] if plist else None,
            "least_bought": plist[-1] if len(plist) > 1 else None,
        })

    part_rows = []
    for k, p in parts.items():
        label = p["descriptions"].most_common(1)[0][0]
        part_rows.append({
            "part_number": p["part_number"], "label": label, "family": p["family"], "machine": p["machine"],
            "units": round(p["units"], 2), "value": _kes(p["value"]),
            "customers": len(p["customers"]), "invoices": len(p["invoices"]),
            "buyers": sorted(p["customers"])[:6],
            "all_buyers": sorted(p["customers"]),
        })
    by_value = sorted(part_rows, key=lambda r: (-r["value"], r["label"]))[:top]
    by_units = sorted(part_rows, key=lambda r: (-r["units"], r["label"]))[:top]
    by_reach = sorted([r for r in part_rows if r["customers"] >= 2], key=lambda r: (-r["customers"], -r["value"]))[:top]

    fam_rows = sorted((
        {"family": f["family"], "units": round(f["units"], 2), "value": _kes(f["value"]),
         "customers": len(f["customers"]), "invoices": len(f["invoices"]), "parts": len(f["parts"]),
         "top_buyer": f["by_customer"].most_common(1)[0][0] if f["by_customer"] else None}
        for f in families.values()), key=lambda r: (-r["value"], r["family"]))

    # customer x family grid for the heat-map (top companies by spend x top families by value)
    top_c = [r["customer"] for r in cust_rows if not r["unnamed"]][:8]
    top_f = [r["family"] for r in fam_rows[:8]]
    grid = [{"customer": cn, "cells": [
        {"family": fn, "units": round(customers[cn]["family_units"].get(fn, 0), 2),
         "value": _kes(customers[cn]["families"].get(fn, 0))} for fn in top_f]} for cn in top_c]

    # Everything, for the downloadable reports (the screen only needs the top few).
    named_all = [r["customer"] for r in cust_rows if not r["unnamed"]]
    all_f = [r["family"] for r in fam_rows]
    full_grid = {"families": all_f, "rows": [{"customer": cn, "cells": [
        {"family": fn, "units": round(customers[cn]["family_units"].get(fn, 0), 2),
         "value": _kes(customers[cn]["families"].get(fn, 0))} for fn in all_f]} for cn in named_all]}
    all_parts = sorted(part_rows, key=lambda r: (-r["value"], r["label"]))

    month_rows = [{"month": k, "parts_value": _kes(v["parts_kes"]), "services_value": _kes(v["services_kes"]),
                   "invoices": len(v["invoices"])} for k, v in sorted(months.items()) if k != "unknown"]

    mach_rows = sorted(({"machine": m["machine"], "units": round(m["units"], 2), "value": _kes(m["value"]),
                         "customers": len(m["customers"])} for m in machines.values()),
                       key=lambda r: (-r["value"], r["machine"]))

    insights = []
    if fam_rows:
        f = fam_rows[0]
        insights.append(f"{f['family']} bring in the most: KSh {f['value']:,.0f} across {f['customers']} "
                        f"compan{'y' if f['customers'] == 1 else 'ies'} ({f['units']:,.0f} units).")
        fu = max(fam_rows, key=lambda r: r["units"])
        if fu["family"] != f["family"]:
            insights.append(f"By quantity, {fu['family']} are the most requested: {fu['units']:,.0f} units.")
    if by_value:
        p = by_value[0]
        insights.append(f"Highest-earning single part: {p['label']}{' (' + p['part_number'] + ')' if p['part_number'] else ''} "
                        f"— KSh {p['value']:,.0f}.")
    if by_reach:
        p = by_reach[0]
        insights.append(f"Most widely bought part: {p['label']} — wanted by {p['customers']} different companies.")
    named = [r for r in cust_rows if not r["unnamed"]]
    if named:
        c = named[0]
        insights.append(f"{c['customer']} is the biggest client: {c['share_pct']}% of everything quoted"
                        + (f", mostly {c['top_families'][0]['family'].lower()}." if c["top_families"] else "."))
        if len(named) >= 3:
            top3 = sum(r["share_pct"] for r in named[:3])
            insights.append(f"The top 3 companies make up {top3:.0f}% of the value — the rest is spread across "
                            f"{len(named) - 3} others.")
    if mach_rows:
        insights.append(f"Most parts are for the {mach_rows[0]['machine']} "
                        f"(KSh {mach_rows[0]['value']:,.0f} across {mach_rows[0]['customers']} compan"
                        f"{'y' if mach_rows[0]['customers'] == 1 else 'ies'}).")

    return {
        "totals": {
            "invoices": len(invoices_all), "customers": len(customers),
            "part_units": round(sum(c["units"] for c in customers.values()), 2),
            "parts_value": _kes(total_parts_value),
            "services_value": _kes(sum(c["services_kes"] for c in customers.values())),
            "service_hours": round(sum(c["service_hours"] for c in customers.values()), 2),
            "total_value": _kes(total_value),
            "distinct_parts": len(parts), "families": len(families),
        },
        "families": fam_rows[:12],
        "top_parts_by_value": by_value,
        "top_parts_by_units": by_units,
        "widely_bought": by_reach,
        "customers": cust_rows[:20],
        "grid": {"families": top_f, "rows": grid},
        "machines": mach_rows[:10],
        "monthly": month_rows,
        "insights": insights,
        "company_buying": company_buying,
        "all": {"parts": all_parts, "customers": cust_rows, "families": fam_rows, "grid": full_grid},
    }
