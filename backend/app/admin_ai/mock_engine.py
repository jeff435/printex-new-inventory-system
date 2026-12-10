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
import contextvars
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
    "• \"add product <name>, price <number>\" — create a part (SKU is automatic)\n"
    "• \"add 20 units to <part>\" / \"remove 5 <part>\" / \"set <part> to 40\" — change stock\n"
    "• \"set price of <part> to 1500\" — change a selling price (directors & admins)\n"
    "• \"create category <name>\" / \"categories\" — add or list categories\n"
    "• \"create invoice for <customer>: 2 x <part>, 5 x <part>\" — raise a proforma invoice\n"
    "• \"mark PI-000012 as sent\" — change an invoice's status\n"
    "• \"re-order list\" / \"analytics\" — what to buy next and how stock is moving\n"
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



# ── actions (offline mode performs the same tasks as the AI model) ───────────
# In "strict" mode (the instant path used before the AI model — see fast_reply)
# a command is only carried out when it is completely unambiguous. Anything
# unclear — a pronoun like "the first one", several matching parts, an error —
# is handed to the AI model instead, which has the conversation to work from.
_STRICT: contextvars.ContextVar[bool] = contextvars.ContextVar("printex_mock_strict", default=False)


class _Defer(Exception):
    """Strict mode: not safe to answer instantly — let the AI model handle it."""


_PRONOUN_REF = re.compile(
    r"^(?:the\s+)?(?:first|second|third|last|previous|same|that|this|it|them|those|these|one)(?:\s+(?:one|part|item))?$", re.I)


def _clean_ref(text: str) -> str:
    ref = (text or "").strip(" .?!,;:\"'")
    if _STRICT.get() and (not ref or _PRONOUN_REF.match(ref)):
        raise _Defer()
    return ref


def _fmt_action(res: dict) -> str:
    if _STRICT.get() and res.get("error"):
        raise _Defer()
    if res.get("error"):
        extra = ""
        if res.get("matches"):
            extra = "\n" + "\n".join(f"  • {m['name']} — {m['sku']}{' · ' + m['part_number'] if m['part_number'] else ''}" for m in res["matches"])
            extra += "\nTell me which one (the SKU is the surest)."
        return f"{res['error']}{extra}"
    if res.get("message"):
        return res["message"]
    if "before" in res and "after" in res:
        word = {"out_of_stock": "OUT OF STOCK", "low_stock": "LOW", "in_stock": "in stock"}.get(res.get("stock_status"), "")
        return (f"Done — {res['part']} ({res.get('part_number') or res['sku']}): {res['before']} → {res['after']} on hand "
                f"({res['change']:+d}){' · ' + word if word else ''}.")
    if "changed" in res:
        lines = [f"Updated {res['part']} ({res['sku']}):"]
        for k, v in res["changed"].items():
            lines.append(f"  • {k.replace('_', ' ')}: {v['from']} → {v['to']}")
        return "\n".join(lines)
    if "pi_number" in res and "lines" in res:
        lines = [f"Created {res['pi_number']} for {res['customer']} — total {_fmt_kes(res['total_kes'])} incl. VAT {_fmt_kes(res['vat_kes'])}."]
        lines += [f"  • {int(l['quantity']) if float(l['quantity']).is_integer() else l['quantity']} × {l['part']}" for l in res["lines"]]
        lines += [f"⚠ {w}" for w in res.get("warnings", [])]
        lines.append(res["stock_note"])
        return "\n".join(lines)
    if "pi_number" in res:
        return f"{res['pi_number']}: {res['from']} → {res['to']}. {res.get('note', '')}".strip()
    if "category" in res:
        return f"Created category {res['letter']} — {res['category']}."
    if res.get("created"):
        extra = f" Opening stock: {res['opening_stock']}." if res.get("opening_stock") is not None else ""
        return f"Added \"{res['name']}\" (SKU {res['sku']}){' at ' + _fmt_kes(res['price_kes']) if res.get('price_kes') else ''}.{extra}" + (f" {res['note']}" if res.get("note") else "")
    return "Done."


async def _action_commands(raw: str, msg: str, db, user_id):
    """Stock / price / category / invoice commands. Returns a reply, or None when the text isn't one."""
    from app.admin_ai import actions as act

    if not user_id:
        return None

    # categories
    m = re.match(r"^(?:please\s+)?(?:add|create|make|new)\s+(?:a\s+)?(?:new\s+)?categor(?:y|ies)\s*[:\-]?\s*(.+)$", raw, re.I)
    if m:
        return _fmt_action(await act.create_category(db, user_id, _clean_ref(m.group(1))))
    if re.fullmatch(r"(?:show |list |what are (?:the |our )?)?(?:my |our |all )?categories[?!. ]*", msg):
        data = await act.list_categories(db)
        return "Categories:\n" + "\n".join(f"  {c['letter']} — {c['name']} ({c['parts']} parts)" for c in data["categories"])

    # new part
    m = re.match(r"^(?:please\s+)?(?:add|create)\s+(?:a\s+)?(?:new\s+)?(?:product|part)\s+(.+)$", raw, re.I)
    if m:
        rest = m.group(1)
        price_m = re.search(r"(?:,|\s)\s*price\s*(?:of|is|:)?\s*(?:ksh|kes)?\s*([\d,]+(?:\.\d+)?)", rest, re.I)
        sku_m = re.search(r"(?:,|\s)\s*sku\s*[:=]?\s*([A-Za-z0-9\-_]+)", rest, re.I)
        cat_m = re.search(r"(?:,|\s)\s*(?:in\s+)?category\s*[:=]?\s*([^,]+)", rest, re.I)
        name = re.split(r"\s*,|\s+price\b|\s+sku\b|\s+category\b|\s+in category\b", rest, 1, flags=re.I)[0]
        return _fmt_action(await t.add_product(
            db, name=_clean_ref(name), sku=sku_m.group(1) if sku_m else None,
            price_kes=float(price_m.group(1).replace(",", "")) if price_m else 0, user_id=user_id,
            category=_clean_ref(cat_m.group(1)) if cat_m else None))

    # invoice status
    m = re.search(r"\b(?:mark|set|change|make)\s+(?:proforma\s+|invoice\s+)?(?:pi[-\s]?)?(\d{1,6})\s+(?:as\s+|to\s+)?(draft|sent|accepted|paid|expired|void)\b", raw, re.I)
    if not m:
        m = re.search(r"\b(void|cancel)\s+(?:proforma\s+|invoice\s+)?(?:pi[-\s]?)?(\d{1,6})\b", raw, re.I)
        if m:
            return _fmt_action(await act.set_invoice_status(db, user_id, m.group(2), "void"))
    else:
        return _fmt_action(await act.set_invoice_status(db, user_id, m.group(1), m.group(2)))

    # raise an invoice:  create invoice for ACME: 2 x part, 3 x part
    m = re.match(r"^(?:please\s+)?(?:create|raise|make|generate|prepare|draft)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:proforma\s+)?(?:invoice|pi)\s+for\s+(.+?)\s*(?::|\bwith\b|\bof\b|\bfor the following\b|-)\s*(.+)$", raw, re.I)
    if m:
        customer, lines_text = _clean_ref(m.group(1)), m.group(2)
        items = []
        for chunk in re.split(r"\s*(?:,|;|\band\b|\n)\s*", lines_text):
            lm = re.match(r"^\s*(\d+(?:\.\d+)?)\s*(?:x|×|units?|pcs|pieces)?\s*(?:of\s+)?(.+?)\s*$", chunk, re.I)
            if lm and _clean_ref(lm.group(2)):
                items.append({"part": _clean_ref(lm.group(2)), "quantity": float(lm.group(1))})
        if not items:
            return "Tell me the parts and quantities, e.g. \"create invoice for Acme Ltd: 2 x rubber sucker, 5 x solenoid valve\"."
        disc_m = re.search(r"(\d+(?:\.\d+)?)\s*%\s*discount", raw, re.I)
        return _fmt_action(await act.create_proforma_invoice(
            db, user_id, customer, items, discount_pct=float(disc_m.group(1)) if disc_m else 0))

    # price
    m = re.search(r"\b(?:set|change|update|make)\s+(?:the\s+)?(buying\s+|usd\s+|cost\s+)?price\s+(?:of|for)\s+(.+?)\s+(?:to|at|=)\s*(?:ksh|kes|usd|\$)?\s*([\d,]+(?:\.\d+)?)\s*(usd|dollars?|\$)?\s*$", raw, re.I)
    if m:
        value = float(m.group(3).replace(",", ""))
        usd = bool(m.group(1)) or bool(m.group(4))
        kwargs = {"buying_price_usd": value} if usd else {"price_kes": value}
        return _fmt_action(await act.update_part(db, user_id, _clean_ref(m.group(2)), **kwargs))

    # stock: set exact count
    m = re.search(r"\b(?:set|make|change|update)\s+(?:the\s+)?(?:stock|count|quantity|qty)?\s*(?:of\s+)?(.+?)\s+(?:stock\s+)?(?:to|=)\s*(\d+)\s*(?:units?|pcs|pieces)?\s*$", raw, re.I)
    if m and not re.search(r"price|category|name", m.group(1), re.I):
        return _fmt_action(await act.adjust_stock(db, user_id, _clean_ref(m.group(1)), set_to=int(m.group(2))))
    m = re.search(r"\b(?:we (?:counted|have)|stock of|count of)\s+(.+?)\s+(?:is|=|as)\s*(\d+)\b", raw, re.I)
    if m:
        return _fmt_action(await act.adjust_stock(db, user_id, _clean_ref(m.group(1)), set_to=int(m.group(2))))

    # stock: add / receive
    m = re.match(r"^(?:please\s+)?(?:add|put|receive[d]?|restock|got|stock up)\s+(\d+)\s*(?:units?|pcs|pieces|of)?\s*(?:of\s+|to\s+|for\s+|on\s+)?(.+)$", raw, re.I)
    if m:
        received = bool(re.match(r"^(?:please\s+)?(?:receive|restock|got|stock up)", raw, re.I))
        return _fmt_action(await act.adjust_stock(
            db, user_id, _clean_ref(re.sub(r"\s+(?:to|in|into)\s+stock$", "", m.group(2), flags=re.I)), change=int(m.group(1)),
            reason="received" if received else "correction"))
    # stock: remove
    m = re.match(r"^(?:please\s+)?(?:remove|deduct|take out|take|subtract|minus|sold|used?)\s+(\d+)\s*(?:units?|pcs|pieces|of)?\s*(?:of\s+|from\s+)?(.+)$", raw, re.I)
    if m:
        return _fmt_action(await act.adjust_stock(db, user_id, _clean_ref(re.sub(r"\s+from\s+stock$", "", m.group(2), flags=re.I)), change=-int(m.group(1))))

    # history
    m = re.search(r"\b(?:history|movements?)\s+(?:of|for)\s+(.+)$", raw, re.I)
    if m:
        data = await act.get_part_history(db, user_id, _clean_ref(m.group(1)))
        if data.get("error"):
            return _fmt_action(data)
        if not data["movements"]:
            return f"No stock movements recorded for {data['part']} yet."
        return f"Recent movements for {data['part']}:\n" + "\n".join(
            f"  • {x['when'][:16].replace('T', ' ')} · {x['change']:+d} → {x['after']} · {x['reason']}{(' · ' + x['note']) if x.get('note') else ''}" for x in data["movements"])

    # analytics / re-order list
    if re.search(r"re-?order list|what (?:should|do) (?:i|we) (?:re-?order|buy|order)|analytics|insights|fast(?:est)? movers?|best sellers?", msg)             and (not _STRICT.get() or len(msg.split()) <= 7):
        d = await t.get_inventory_insights(db, user_id=user_id)
        k = d["kpis"]
        lines = [f"Stock health: {k['health_pct']}% of {k['parts']} parts are in stock — {k['low_stock']} low, {k['out_of_stock']} out.",
                 f"Last 4 weeks: {k['moved_out_4w']:,} units moved out, {k['received_4w']:,} received."]
        if d["movers"]:
            lines.append("Fastest movers:")
            lines += [f"  • {m['name']} — {m['out_4w']} out in 4 weeks, {m['on_hand']} left" for m in d["movers"][:5]]
        if d["radar"]:
            lines.append("Re-order first:")
            lines += [f"  • {r['name']} — {r['on_hand']} on hand (reorder at {r['reorder_point']}){', ' + str(r['cover_days']) + ' days of cover' if r['cover_days'] is not None else ''} → suggest {r['suggested_qty']}" for r in d["radar"][:8]]
        return "\n".join(lines)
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

    # ── do things: stock, prices, categories, invoices ─────────────────────
    action_reply = await _action_commands(raw, msg, db, user_id)
    if action_reply is not None:
        return action_reply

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
        data = await t.list_low_stock(db, user_id=user_id, kind="both", limit=10)
        if not data["total"]:
            return "Everything is comfortably stocked."
        shown = len(data["parts"])
        extra = (f"\n  …and {data['total'] - shown} more. See them all on the Inventory page (filter: Low stock / Out of stock), "
                 "or ask \"what should I re-order first?\" for the priority list.") if data["total"] > shown else ""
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


_FAST_READS = [
    re.compile(r"(?:(?:show|list|give me|what(?:'s| is| are)?|which)\s+)?(?:(?:all|the|my|our|me)\s+)*(?:parts?\s+|items?\s+)?(?:(?:that\s+)?(?:are\s+)?running\s+low|low(?:\s+(?:on\s+)?stock)?(?:\s+parts?)?|(?:that\s+)?need(?:s|ing)?\s+(?:re-?ordering|re-?stocking))"),
    re.compile(r"(?:(?:show|list|give me|what(?:'s| is| are)?|which)\s+)?(?:(?:all|the|my|our|me)\s+)*(?:parts?\s+|items?\s+)?(?:(?:that\s+)?(?:are\s+)?out\s+of\s+stock|sold\s+out)"),
    re.compile(r"(?:show\s+(?:me\s+)?(?:the\s+)?|give me\s+(?:the\s+)?)?(?:stats?|statistics|dashboard|overview|summary)(?:\s+please)?"),
    re.compile(r"(?:show\s+(?:me\s+)?|list\s+)?(?:the\s+)?(?:recent\s+|latest\s+)?(?:proforma\s+)?invoices"),
]


_CREATE_PAYROLL = re.compile(
    r"(?:please |can you |could you )?(?:create|make|prepare|generate|produce|start|do)(?: me)?(?: a| the)?(?: new)?"
    r" payroll(?: (?:for|of))?(?: the month of)?(?P<month>[a-z0-9 \-]*?)(?: please)?[.?!]?")


async def _payroll_command(msg: str, db: AsyncSession, user_id: str) -> str | None:
    """'Create the payroll for December' works even when no AI model is reachable."""
    from app.payroll import assistant

    found = _CREATE_PAYROLL.fullmatch(" ".join(msg.split()))
    if not found:
        return None
    try:
        assistant.parse_month(found.group("month"))
    except ValueError:
        return None
    result = await assistant.create_payroll(db, user_id, found.group("month"))
    if result.get("error"):
        return str(result["error"])
    missing = result["no_day_rate_yet"]
    return (f"Done. The {result['month']} payroll is saved as a draft with {result['people']} people. "
            f"Open it on the Payroll page ({result['open_in_app']}), fill in days and leave, check the preview, "
            "then finalise." + (f" No day rate or wage yet for {len(missing)} of them." if missing else ""))


async def fast_reply(message: str, db: AsyncSession, user_id: str | None) -> str | None:
    """The instant path. Clear commands (change stock, set a price, add a category or
    part, raise or update an invoice, show history / analytics / low stock / stats)
    run straight against the database in a fraction of a second — no waiting on an
    AI model — and the reply states exactly what changed. Returns None whenever the
    request is open-ended, ambiguous or fails, so the AI model answers it instead
    (it has the whole conversation, e.g. "add 20 to the first one")."""
    raw = (message or "").strip()
    if not user_id or not raw or len(raw) > 400:
        return None
    msg = raw.lower()
    token = _STRICT.set(True)
    try:
        reply = await _payroll_command(msg, db, user_id)
        if reply is None:
            reply = await _action_commands(raw, msg, db, user_id)
        if reply is not None:
            return reply
        plain = re.sub(r"[^a-z' ]", " ", msg)
        plain = " ".join(plain.split())
        if len(plain.split()) <= 9 and any(p.fullmatch(plain) for p in _FAST_READS):
            return await run_mock(raw, db, user_id)
        return None
    except _Defer:
        try:
            await db.rollback()
        except Exception:  # noqa: BLE001
            pass
        return None
    finally:
        _STRICT.reset(token)
