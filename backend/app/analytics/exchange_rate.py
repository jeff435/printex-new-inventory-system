"""Shillings per US dollar, for DISPLAY ONLY.

Buying prices are recorded in USD and selling prices in KES, and neither is ever
rewritten with this rate. It only answers "what is that dollar figure in
shillings?" on screen and in the reports. The table is created and seeded by
migrations/023_usd_to_kes_rate.sql.
"""
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

_KEY = "usd_to_kes_rate"
DEFAULT_RATE = Decimal("130.20")


async def get_rate(db: AsyncSession) -> tuple[Decimal, object]:
    """(rate, when it was last set)."""
    row = (await db.execute(
        text("SELECT value, updated_at FROM app_settings WHERE key = :k"), {"k": _KEY})).first()
    if row is None:
        return DEFAULT_RATE, None
    return Decimal(row[0]), row[1]


async def set_rate(db: AsyncSession, rate: Decimal) -> Decimal:
    rate = rate.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    await db.execute(text(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (:k, :v, now()) "
        "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()"),
        {"k": _KEY, "v": str(rate)})
    await db.commit()
    return rate


def to_kes(usd, rate: Decimal) -> float:
    return float((Decimal(str(usd or 0)) * rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
