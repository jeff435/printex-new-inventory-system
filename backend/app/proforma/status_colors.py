"""One colour per proforma status, shared by every export so a printed or
spreadsheet register reads the same way as the app: grey = draft, blue = sent,
teal = accepted, green = paid, amber = expired, red = void."""

# status -> (strong colour for the status cell, soft tint for a whole row), hex without '#'
STATUS_COLORS = {
    "draft":     ("94A3B8", "F1F5F9"),
    "sent":      ("3B82F6", "DBEAFE"),
    "accepted":  ("14B8A6", "CCFBF1"),
    "paid":      ("16A34A", "DCFCE7"),
    "converted": ("16A34A", "DCFCE7"),  # retired name for paid
    "expired":   ("F59E0B", "FEF3C7"),
    "void":      ("EF4444", "FEE2E2"),
}


def status_key(inv) -> str:
    s = inv.status.value if hasattr(inv.status, "value") else str(inv.status)
    return s.lower()


def status_colors(inv) -> tuple[str, str]:
    return STATUS_COLORS.get(status_key(inv), ("94A3B8", "F1F5F9"))


def status_label(inv) -> str:
    k = status_key(inv)
    return "Paid" if k == "converted" else k.title()
