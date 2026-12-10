"""
Inventory insights: the numbers behind the analytics dashboard at the top of the
Inventory page (and the assistant's `get_inventory_insights` tool).

One source of truth, same rules as the rest of the analytics layer:
  * status uses stock_report's rule (available = max(0, on_hand - reserved);
    out <= 0, low <= reorder point), so a tile here never disagrees with a badge
    in the table below it;
  * "moved out" / "received" count every ledger movement except the opening
    balance imported from the paper register (that is not trading activity);
  * secretaries never get a price, a cost or a stock value.

Everything is computed over the last WEEKS rolling 7-day windows (window 0 is the
most recent). Rules of thumb used for the radar are spelled out in the code so
they can be explained to the owner, not hidden in the UI.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import Integer, case, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.analytics import stock_report
from app.products.models import StockMovement, StockMovementReason

NAIROBI = timezone(timedelta(hours=3))
WEEKS = 8
_WEEK_SECONDS = 7 * 24 * 3600
RECENT_WEEKS = 4  # "last 4 weeks" = the demand window for sell-through / cover


def _week_labels(now: datetime, weeks: int) -> list[str]:
    """Oldest -> newest label (the start day of each rolling 7-day window)."""
    out = []
    for i in range(weeks - 1, -1, -1):
        start = (now - timedelta(days=7 * (i + 1))).astimezone(NAIROBI)
        out.append(f"{start.day} {start.strftime('%b')}")
    return out


def movement_statement(weeks: int = WEEKS, branch_id: Optional[str] = None):
    """Per product and per rolling week: units moved out, units received, last move time."""
    idx = cast(
        func.floor(func.extract("epoch", func.now() - StockMovement.created_at) / _WEEK_SECONDS),
        Integer,
    ).label("idx")
    stmt = (
        select(
            StockMovement.product_id.label("pid"),
            idx,
            func.coalesce(func.sum(case((StockMovement.quantity_delta < 0, -StockMovement.quantity_delta), else_=0)), 0).label("out"),
            func.coalesce(func.sum(case((StockMovement.quantity_delta > 0, StockMovement.quantity_delta), else_=0)), 0).label("inn"),
            func.max(StockMovement.created_at).label("last"),
        )
        .where(
            StockMovement.created_at >= func.now() - timedelta(days=7 * weeks),
            StockMovement.reason != StockMovementReason.OPENING_BALANCE,
        )
        .group_by(StockMovement.product_id, idx)
    )
    if branch_id:
        stmt = stmt.where(StockMovement.branch_id == branch_id)
    return stmt


def _missing_details(rows: list[dict], show_price: bool) -> tuple[dict, list, list]:
    """What has not been filled in: no part number, no selling price (KES), no
    buying price (USD). Returns (totals, per category, the parts themselves).
    Everything about buying cost is left out unless `show_price`."""
    keys = ["part_number", "price"] + (["cost"] if show_price else [])
    totals = {k: {"missing": 0, "missing_in_stock": 0} for k in keys}
    cats: dict[str, dict] = {}
    gaps = []
    for r in rows:
        missing = {
            "part_number": not (r["part_number"] or "").strip(),
            "price": not r["has_price"],
        }
        if show_price:
            missing["cost"] = not r["has_cost"]

        c = cats.setdefault(r["category"], {
            "name": r["category"], "letter": r["letter"], "parts": 0,
            **{f"missing_{k}": 0 for k in keys},
            **({"value_kes": 0.0, "cost_usd": 0.0} if show_price else {}),
        })
        c["letter"] = c["letter"] or r["letter"]
        c["parts"] += 1
        if show_price:
            c["value_kes"] += r.get("stock_value_kes") or 0
            c["cost_usd"] += r.get("stock_cost_usd") or 0

        for k in keys:
            if missing[k]:
                totals[k]["missing"] += 1
                totals[k]["missing_in_stock"] += 1 if r["quantity_on_hand"] > 0 else 0
                c[f"missing_{k}"] += 1

        if any(missing.values()):
            gaps.append({
                "product_id": r["product_id"], "name": r["name"], "sku": r["sku"],
                "part_number": r["part_number"], "category": r["category"], "unit": r["unit"],
                "thumbnail_url": r["thumbnail_url"], "on_hand": r["quantity_on_hand"],
                **{f"missing_{k}": missing[k] for k in keys},
                **({"price_kes": r["price_kes"], "buying_price_usd": r["buying_price_usd"]} if show_price else {}),
            })

    if show_price:
        for c in cats.values():
            c["value_kes"] = round(c["value_kes"], 2)
            c["cost_usd"] = round(c["cost_usd"], 2)
    by_category = sorted(cats.values(), key=lambda c: (c["letter"] is None, len(c["letter"] or ""), c["letter"] or "", c["name"].lower()))
    # Parts with the most stock on the shelf first: those distort the totals most.
    gaps.sort(key=lambda g: (-g["on_hand"], g["name"].lower()))
    return {"total": len(rows), **totals}, by_category, gaps


def assemble(rows: list[dict], moves: list, show_price: bool, weeks: int = WEEKS) -> dict:
    now = datetime.now(timezone.utc)
    cnt = stock_report.counts(rows)

    # ── movements -> per-part weekly series (oldest -> newest) and totals ───
    series: dict[str, list[int]] = {}
    recent_out: dict[str, int] = {}
    recent_in: dict[str, int] = {}
    last_move: dict[str, datetime] = {}
    week_out = [0] * weeks
    week_in = [0] * weeks
    for pid, idx, out, inn, last in moves:
        if idx is None or idx < 0 or idx >= weeks:
            continue
        slot = weeks - 1 - int(idx)
        s = series.setdefault(pid, [0] * weeks)
        s[slot] += int(out or 0)
        week_out[slot] += int(out or 0)
        week_in[slot] += int(inn or 0)
        if idx < RECENT_WEEKS:
            recent_out[pid] = recent_out.get(pid, 0) + int(out or 0)
            recent_in[pid] = recent_in.get(pid, 0) + int(inn or 0)
        if last is not None:
            if last.tzinfo is None:
                last = last.replace(tzinfo=timezone.utc)
            if pid not in last_move or last > last_move[pid]:
                last_move[pid] = last

    labels = _week_labels(now, weeks)
    weekly = [{"label": labels[i], "received": week_in[i], "out": week_out[i]} for i in range(weeks)]

    kpis = {
        "parts": cnt["total"],
        "units": cnt["units"],
        "in_stock": cnt["in_stock"],
        "low_stock": cnt["low_stock"],
        "out_of_stock": cnt["out_of_stock"],
        "attention": cnt["attention"],
        "health_pct": round(100 * cnt["in_stock"] / cnt["total"]) if cnt["total"] else 0,
        "moved_out_4w": sum(week_out[weeks - RECENT_WEEKS:]),
        "received_4w": sum(week_in[weeks - RECENT_WEEKS:]),
    }
    if show_price and "value_kes" in cnt:
        kpis["value_kes"] = cnt["value_kes"]
        kpis["cost_usd"] = cnt["cost_usd"]

    # ── stock by category (top 8 by units) ──────────────────────────────────
    cats: dict[str, dict] = {}
    for r in rows:
        c = cats.setdefault(r["category"], {"name": r["category"], "parts": 0, "units": 0, "attention": 0, "value_kes": 0.0})
        c["parts"] += 1
        c["units"] += r["quantity_on_hand"]
        c["attention"] += 0 if r["status"] == "in_stock" else 1
        c["value_kes"] += r.get("stock_value_kes") or 0
    categories = sorted(cats.values(), key=lambda c: (-c["units"], c["name"].lower()))[:8]
    for c in categories:
        if show_price:
            c["value_kes"] = round(c["value_kes"], 2)
        else:
            c.pop("value_kes", None)

    completeness, by_category, gaps = _missing_details(rows, show_price)

    # ── per-part intelligence ───────────────────────────────────────────────
    def enrich(r: dict) -> dict:
        pid = r["product_id"]
        on_hand = r["quantity_on_hand"]
        out4 = recent_out.get(pid, 0)
        # Sell-through: share of what was available over the window that left.
        # Cover: how many days today's stock lasts at the last-4-weeks pace.
        sell_through = round(100 * out4 / (out4 + on_hand)) if (out4 + on_hand) > 0 else 0
        cover = round(on_hand / (out4 / (RECENT_WEEKS * 7)), 0) if out4 > 0 else None
        # Suggested re-order: bring stock up to the larger of twice the reorder
        # point and one month of demand.
        target = max(r["reorder_point"] * 2, out4)
        suggested = max(target - on_hand, 0)
        last = last_move.get(pid)
        return {
            "product_id": pid, "name": r["name"], "part_number": r["part_number"], "sku": r["sku"],
            "category": r["category"], "thumbnail_url": r["thumbnail_url"],
            "status": r["status"], "on_hand": on_hand, "reorder_point": r["reorder_point"],
            "out_4w": out4, "in_4w": recent_in.get(pid, 0),
            "series": series.get(pid, [0] * weeks),
            "sell_through_pct": sell_through, "cover_days": int(cover) if cover is not None else None,
            "suggested_qty": suggested,
            "last_moved": last.astimezone(NAIROBI).isoformat() if last else None,
        }

    enriched = [enrich(r) for r in rows]

    movers = sorted((e for e in enriched if e["out_4w"] > 0), key=lambda e: (-e["out_4w"], e["name"].lower()))[:6]

    # Radar = what to act on first: out of stock, low stock, or in stock but
    # lasting under two weeks at the current pace. Parts customers are actually
    # taking come first (lost sales cost the most), soonest-to-run-dry first;
    # then the parts with no recent demand, out before low.
    def urgent(e: dict) -> bool:
        return e["status"] != "in_stock" or (e["cover_days"] is not None and e["cover_days"] <= 14)

    rank = {"out_of_stock": 0, "low_stock": 1, "in_stock": 2}
    radar = sorted(
        (e for e in enriched if urgent(e)),
        key=lambda e: (
            0 if e["out_4w"] > 0 else 1,
            e["cover_days"] if e["cover_days"] is not None else 9999,
            rank[e["status"]],
            -e["out_4w"],
            e["name"].lower(),
        ),
    )[:12]

    return {
        "generated_at": now.isoformat(),
        "window_weeks": weeks,
        "recent_weeks": RECENT_WEEKS,
        "kpis": kpis,
        "weekly": weekly,
        "categories": categories,
        "completeness": completeness,
        "by_category": by_category,
        "gaps": gaps,
        "movers": movers,
        "radar": radar,
    }


async def build(db: AsyncSession, show_price: bool, branch_id: Optional[str] = None, weeks: int = WEEKS) -> dict:
    rows = await stock_report.build_rows(db, show_price, branch_id)
    moves = (await db.execute(movement_statement(weeks, branch_id))).all()
    return assemble(rows, moves, show_price, weeks)
