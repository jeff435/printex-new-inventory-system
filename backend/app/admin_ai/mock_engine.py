"""
The "always works" assistant. No API key, no network call to any AI
provider — it reads what you typed, works out the intent, and calls the SAME
real tool functions in admin_ai.tools that the Gemini/Groq/xAI-powered loop
uses, then formats the result as plain text.

It is deliberately simple and honest about being simple: it can't hold a
nuanced multi-turn conversation the way a real LLM can, but every number and
fact it reports is real, live data from your own database — never fabricated —
and it never depends on a third-party service being up, configured, or paid
for. Anything it doesn't recognise as a command is treated as a PART SEARCH, so
typing just "solenoid valve" or "M2.184.1111" works.
"""
import re
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin_ai import tools as t
from app.core.redis import redis_get, redis_set

HELP_TEXT = (
    "Ask me in plain words, for example:\n"
    "• \"do we have rubber sucker 35?\" / \"M2.184.1111\" / \"solenoid valve\" — find a part, with live stock\n"
    "• \"price of control valve\" — price (directors & admins)\n"
    "• \"what's running low?\" / \"out of stock\" — parts that need re-ordering\n"
    "• \"stats\" — stock and proforma overview\n"
    "• \"invoices\" — recent proforma invoices\n"
    "• \"issues\" — scan for data problems\n"
    "• \"add product <name>, sku <SKU>, price <number>\" — create a part\n"
    "• \"remember that …\" — I'll keep that preference\n"
    "\nOffline mode needs no AI key — it reads your system's real data directly. "
    "For open-ended web or supplier research, switch the model picker to Gemini, Groq or xAI once configured."
)

_STATUS_LABEL = {"in_stock": "in stock", "low_stock": "LOW", "out_of_stock": "OUT OF STOCK"}


def _fmt_kes(v) -> str:
    return f"KSh {v:,.2f}"


def _line(p: dict) -> str:
    pn = f" · {p['part_number']}" if p.get("part_number") else ""
    stock = f"{p['quantity_on_hand']} on hand ({_STATUS_LABEL.get(p['stock_status'], p['stock_status'])})"
    price = ""
    if p.get("price_kes") is not None:
        price = " · " + (_fmt_kes(p["price_kes"]) if p["price_kes"] else "not priced yet")
    return f"  • {p['name']}{pn} — {stock}{price}"


def _format_search(data: dict, query: str) -> str:
    results = data["results"]
    if not results:
        return (
            f"I couldn't find anything for \"{query}\" in the catalogue. Try a shorter name "
            "(\"sucker\", \"valve\"), a part number, or part of one."
        )
    head = f"Found {data['total_matches']} match(es) for \"{query}\""
    if not data.get("matched_every_word"):
        head += " (closest matches — no part contained every word)"
    lines = [head + ":"] + [_line(p) for p in results]
    if data["total_matches"] > len(results):
        lines.append(f"  …and {data['total_matches'] - len(results)} more — narrow it down with a size or part number.")
    top = results[0]
    if top.get("functionality") or top.get("what_it_does"):
        lines.append("\nWhat the first one does: " + (top.get("what_it_does") or "") + (" " + top["functionality"] if top.get("functionality") else ""))
    elif top.get("description"):
        lines.append(f"\nAbout the first one: {top['description']}")
    if data.get("similar_parts"):
        lines.append("\nSimilar parts:")
        lines += [_line(p) for p in data["similar_parts"]]
    lines.append(f"\nOpen it in the catalogue: {top['open_in_app']}")
    return "\n".join(lines)


_SEARCH_PREFIX = re.compile(
    r"^(?:please\s+)?(?:can you\s+)?(?:do we (?:have|stock)|have we got|is there|are there|got any|"
    r"how many|what(?:'s| is| are)? (?:the )?(?:price|cost|stock)(?: of| for)?|price (?:of|for)|stock (?:of|for)|"
    r"find|search(?: for)?|look ?up|lookup|show(?: me)?|check|tell me about|do you have)\s+",
    re.IGNORECASE,
)


_IMG_KEY = "admin_ai_imgs:{}"


def _format_images(data: dict, label: str) -> str:
    c = data.get("candidates") or []
    if not c:
        return data.get("note") or f"I couldn't find photos for {label}."
    lines = [f"Photos found for {label}:"]
    for i, x in enumerate(c, 1):
        lines.append(f"\n{i}. {x['title'] or 'Photo'} — {x['source']} · {x['license']}")
        lines.append(f"![photo {i}]({x['thumbnail']})")
        if x.get("page"):
            lines.append(f"Source: {x['page']}")
    lines.append(f"\nTo attach one, say \"use photo 2 for {label}\". Only keep photos you have the right to use.")
    if data.get("note"):
        lines.append(data["note"])
    return "\n".join(lines)


def _fmt_set(res: dict) -> str:
    if res.get("error"):
        extra = ""
        if res.get("matches"):
            extra = "\n" + "\n".join(f"• {m['name']} ({m['sku']}{' · ' + m['part_number'] if m['part_number'] else ''})" for m in res["matches"])
        return f"Couldn't attach that: {res['error']}{extra}"
    return (f"Done — {res['part']} ({res['part_number'] or res['sku']}) now uses that photo as its main picture.\n"
            f"![new photo]({res['image']})\nOpen it: {res['open']}")


async def _image_commands(raw: str, db, user_id):
    """find photo / use photo N / use image URL — returns a reply or None."""
    key = _IMG_KEY.format(user_id or "anon")

    m = re.search(r"\b(?:set|use|attach|add|put)\s+(?:this\s+)?(?:image|photo|picture|pic)\s+(https?://\S+)\s+(?:for|to|on)\s+(.+)", raw, re.I)
    if m:
        return _fmt_set(await t.set_part_image(db, part=m.group(2).strip(" .?!\"'"), image_url=m.group(1)))

    m = re.search(r"\b(?:set|use|attach|add|put|choose|pick)\s+(?:image|photo|picture|pic|option|number|no\.?|#)?\s*#?(\d{1,2})\b(?:\s+(?:for|to|on)\s+(.+))?", raw, re.I)
    if m and re.search(r"photo|image|picture|pic|option|number|#|\bno\b", raw, re.I):
        state = await redis_get(key) or {}
        cands = state.get("candidates") or []
        n = int(m.group(1))
        part = (m.group(2) or state.get("part") or "").strip(" .?!\"'")
        if not cands:
            return "I don't have a photo list yet — ask me to \"find photo of <part>\" first."
        if n < 1 or n > len(cands):
            return f"Pick a number between 1 and {len(cands)}."
        if not part:
            return "Which part is it for? Say \"use photo %d for <part name or number>\"." % n
        c = cands[n - 1]
        return _fmt_set(await t.set_part_image(db, part=part, image_url=c["url"], source_page=c.get("page", "")))

    m = re.search(r"\b(?:find|search|get|look\s*for|show|fetch)\s+(?:me\s+)?(?:an?\s+|the\s+|some\s+)?(?:image|photo|picture|pic)s?\s*(?:of|for)?\s+(.+)", raw, re.I)
    if m:
        ref = m.group(1).strip(" .?!\"'")
        prod, _opts = await t._resolve_part(db, ref)
        from app.admin_ai.images import clean_part_query
        q = clean_part_query(prod.name, prod.part_number) if prod else ref
        data = await t.find_part_images(q)
        label = (prod.part_number or prod.sku) if prod else ref
        await redis_set(key, {"candidates": data.get("candidates", []), "part": label}, ttl=3600)
        return _format_images(data, label)
    return None


async def run_mock(message: str, db: AsyncSession, user_id: str | None = None) -> str:
    raw = message.strip()
    msg = raw.lower()

    if any(w in msg for w in ("help", "what can you do", "capabilities")):
        return HELP_TEXT

    if re.fullmatch(r"(hi|hello|hey|hola|sasa|habari|morning|good morning|good afternoon|good evening)[!. ]*", msg):
        return "Hi! I'm in offline mode, so I answer from your live system data. Try \"do we have rubber sucker?\" or \"what's running low?\" — type \"help\" for more."

    if any(w in msg for w in ("thank", "thanks", "cheers")):
        return "You're welcome!"

    m = re.search(r"remember (?:that\s+)?(.+)", raw, re.IGNORECASE)
    if m and user_id:
        content = m.group(1).strip()
        await t.save_memory(db, user_id=user_id, content=content)
        return f"Got it, I'll remember: \"{content}\". It's saved, and a real AI model will use it in future conversations."

    # ── photos: find on the web / attach to a part ─────────────────────────
    img_reply = await _image_commands(raw, db, user_id)
    if img_reply is not None:
        return img_reply

    # ── stock alerts ────────────────────────────────────────────────────────
    if re.search(r"out of stock|ran out|run out|sold out|zero stock", msg):
        data = await t.list_low_stock(db, user_id=user_id, kind="out")
        if not data["total"]:
            return "Nothing is out of stock right now."
        return f"{data['total']} part(s) are out of stock:\n" + "\n".join(_line(p) for p in data["parts"])
    if re.search(r"low stock|running low|reorder|re-order|restock|running out|need(?:s)? (?:ordering|re-?stocking)", msg):
        data = await t.list_low_stock(db, user_id=user_id, kind="both")
        if not data["total"]:
            return "Everything is comfortably stocked."
        shown = len(data["parts"])
        extra = f"\n  …and {data['total'] - shown} more." if data["total"] > shown else ""
        return f"{data['total']} part(s) are low or out of stock (lowest first):\n" + "\n".join(_line(p) for p in data["parts"]) + extra

    # ── overview numbers ────────────────────────────────────────────────────
    if re.search(r"\b(stats?|statistics|dashboard|overview|summary|how are we doing)\b", msg):
        d = await t.get_dashboard_stats(db, user_id=user_id)
        lines = [
            f"Parts in the catalogue: {d['parts_in_catalogue']}",
            f"  • In stock: {d['in_stock_parts']}   • Low: {d['low_stock_parts']}   • Out: {d['out_of_stock_parts']}",
            f"Units on hand: {d['total_units_on_hand']:,}",
        ]
        if "total_stock_value_kes" in d:
            lines.append(f"Stock value (selling price): {_fmt_kes(d['total_stock_value_kes'])}")
            if d.get("parts_without_a_selling_price"):
                lines.append(f"Parts with no selling price yet: {d['parts_without_a_selling_price']}")
        pis = d["proforma_invoices_by_status"]
        lines.append(
            "Proforma invoices ("
            + d["scope_of_proformas"] + "): "
            + (", ".join(f"{k} {v}" for k, v in pis.items()) if pis else "none yet")
        )
        return "\n".join(lines)

    if re.search(r"invoice|proforma|quote|quotation", msg):
        data = await t.get_invoices_summary(db, user_id=user_id)
        rows = data["recent_proforma_invoices"]
        if not rows:
            return "No proforma invoices found yet."
        lines = ["Recent proforma invoices:"]
        for pi in rows[:6]:
            amt = f" — {_fmt_kes(pi['total_kes'])}" if "total_kes" in pi else ""
            lines.append(f"  • {pi['pi_number']} — {pi['customer']} — {pi['status']}{amt}")
        return "\n".join(lines)

    if "payment" in msg:
        data = await t.get_payments_summary(db, user_id=user_id)
        if "error" in data:
            return data["error"]
        if not data["breakdown"]:
            return f"No payments recorded in the last {data['days']} days."
        lines = [f"Payments in the last {data['days']} days:"]
        for row in data["breakdown"]:
            lines.append(f"  • {row['method']} / {row['status']}: {row['count']} — {_fmt_kes(row['total_kes'])}")
        return "\n".join(lines)

    if re.search(r"\b(errors?|issues?|problems?|broken|data quality)\b", msg):
        data = await t.detect_data_errors(db)
        return "\n".join(f"• {i}" for i in data["issues"])

    # ── add a part ──────────────────────────────────────────────────────────
    if re.search(r"\badd\b", msg) and re.search(r"\b(product|part)\b", msg):
        name_m = re.search(r"add (?:product|part)\s+([^,]+)", raw, re.IGNORECASE)
        sku_m = re.search(r"sku[:\s]+([a-z0-9\-_]+)", raw, re.IGNORECASE)
        price_m = re.search(r"price[:\s]+([\d.]+)", raw, re.IGNORECASE)
        if not (name_m and sku_m and price_m):
            return (
                "To add a part, give me all three in one message, e.g.:\n"
                "\"add product Rubber Sucker 40 x 13 x 1 mm, sku PX-RS-40, price 350\""
            )
        result = await t.add_product(db, name=name_m.group(1).strip(), sku=sku_m.group(1).strip(), price_kes=float(price_m.group(1)))
        if "error" in result:
            return f"Couldn't add that: {result['error']}"
        return f"Added \"{result['name']}\" ({result['sku']}) at {_fmt_kes(result['price_kes'])}."

    if "alibaba" in msg:
        return "Alibaba search needs API credentials configured first (ALIBABA_APP_KEY/SECRET) — offline mode only reads your own system's data."
    if "google" in msg or "web search" in msg:
        return "Web search needs Google API credentials configured first (GOOGLE_SEARCH_API_KEY/CX) — offline mode only reads your own system's data."

    # ── everything else is a part search ────────────────────────────────────
    query = _SEARCH_PREFIX.sub("", raw).strip(" ?!.\"'")
    in_stock_only = bool(re.search(r"\bin stock\b|\bavailable\b", msg))
    data = await t.search_products(db, query or raw, user_id=user_id, in_stock_only=in_stock_only)
    if data["results"]:
        return _format_search(data, query or raw)
    return (
        f"I couldn't match \"{raw}\" to a part or a command. Try a part name or number "
        "(\"sucker\", \"M2.184.1111\"), or type \"help\" to see what I can do."
    )
