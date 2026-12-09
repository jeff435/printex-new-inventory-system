"""Tell a service line from a part line by its wording.

Used when lines arrive as plain text (the historical imports) and for the
one-off backfill in migration 017. Staff can always change a line's kind in
the invoice form; this is only the starting guess. Keep the pattern in step
with the UPDATE in backend/migrations/017_proforma_payments_and_line_kinds.sql.
"""
import re

_SERVICE_RE = re.compile(
    r"(\(hrs\)|\bhrs?\b|repair|overtime|labour|servic|relocation|refilling|"
    r"restore operations|mechanical works|electrical works|machine check)",
    re.IGNORECASE,
)


def infer_line_kind(description: str) -> str:
    return "SERVICE" if _SERVICE_RE.search(description or "") else "PART"
