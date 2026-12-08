# Printex Engineers â€” Inventory & Sales System

Internal parts-inventory and invoicing system for Printex Engineers Limited,
Nairobi â€” administrator, director, and secretary staff only. Built on an
open-source e-commerce skeleton (FastAPI + Next.js), since fully rebranded
and adapted for a staff-only parts inventory and sales workflow â€” see
[ORIGINAL_SKELETON_SETUP_GUIDE.md](ORIGINAL_SKELETON_SETUP_GUIDE.md) for
background on the underlying stack.

**Never set up a project like this before?**
Read **[BEGINNER_GUIDE.md](BEGINNER_GUIDE.md)** â€” it explains every click and
every command in plain language, assuming no prior experience.

**Comfortable with Docker and the terminal?**
Read **[SETUP_GUIDE.md](SETUP_GUIDE.md)** â€” the same journey, condensed.

```bash
./scripts/bootstrap.sh
```

| | |
|---|---|
| Staff sign-in | http://localhost:3000/login |
| Admin | http://localhost:3000/admin |
| API docs | http://localhost:8000/api/docs |

There is no public storefront â€” every route redirects to staff sign-in.
Registration and Google sign-in are disabled; staff accounts are created by
an administrator/director from `/admin`.

### First-time admin account

The very first super_admin has to be created once, directly against the
database, with the bootstrap script (see `app/scripts/create_admin.py`):

```bash
docker compose exec backend python -m app.scripts.create_admin \
    --name "Nevis Jeff" \
    --email "nevisjeff05@gmail.com" \
    --password "<choose-a-strong-password>"
```

Safe to re-run â€” it promotes an existing account to super_admin and resets
its password rather than erroring on a duplicate.

---

## Running it with Docker

```bash
docker compose -p printex-system up -d --build
```

* Use `-p printex-system` â€” it reuses the existing database volume
  (`printex-system_pgdata`). Another project name starts an empty database.
* SQL files in `backend/migrations/` run automatically, in order, on every
  backend start (they are all idempotent). The backend also fills in any part
  that has no picture/description yet (`app/scripts/apply_part_media.py`).
* The frontend polls for file changes (`WATCHPACK_POLLING`), so edits show up
  without restarting the container on Windows/macOS.

## Install it as an app (phone or laptop)

The site is a PWA. Sign in and use the **Install app** button in the top bar
(Chrome/Edge/Android), or on iPhone: Share â†’ *Add to Home Screen*.
Browsers only offer installation on `localhost` or over **HTTPS** â€” a plain
`http://192.168â€¦` address on a phone will work as a website but not install.

## Part pictures, descriptions, "4D" view

Every part has a studio render, a technical blueprint view and a description.
They are generated illustrations (not photographs of the exact part) so every
part always has something accurate-looking to show:

```bash
python scripts/generate_part_media.py        # rewrites frontend/public/parts/*.svg + part_media.json
docker compose exec backend python -m app.scripts.apply_part_media --force   # push to the database
```

Real photos: open a part â†’ *Edit* and upload. Without cloud storage (R2) the
photo is saved under `backend/media/` and served at `/media/â€¦`; set the `R2_*`
variables in `backend/.env` to use Cloudflare R2 instead.

## Who sees what

| | Administrator | Director | Secretary |
|---|---|---|---|
| Overview statistics | everything | everything | stock + their own proformas only (no money) |
| Parts: selling price | yes | yes | yes |
| Parts: buying cost (USD) | yes | yes | **no** (not sent by the API) |
| Proforma invoices | all | all | only the ones they raised |
| Payments / analytics pages | yes | yes | no |
| Assistant | all data | all data | stock, parts, own proformas; no prices or payments |

## Assistant (bottom-right button)

Works offline with no AI key: it reads the live database to answer "do we have
rubber sucker 35?", "M2.184.1111", "what's running low?", "stats", "invoices".
Add `GEMINI_API_KEY` / `GROQ_API_KEY` / `XAI_API_KEY` in `backend/.env` for
open-ended chat; web/Alibaba search additionally needs the Google/Alibaba keys.

---

## Stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, Tailwind v4, TanStack Query, Zustand |
| Backend | FastAPI, SQLAlchemy 2 async, Python 3.12 |
| Database | PostgreSQL 16 |
| Cache | Redis 7 |
| Payments | M-Pesa Daraja, Flutterwave |

---

## Two currencies, no exchange rate

Printex buys parts abroad in **US Dollars** and sells them locally in **Kenya
Shillings**. The register records both as independent figures â€” the shilling
price is *not* a converted dollar price.

```
products.buying_price_usd   USD cents   cost, admin-only
products.price_kes          KES cents   sale price, shown to customers
```

There is no conversion anywhere in this system and none should be added.
Converting one into the other would silently destroy the real margin. Both are
integer minor units to avoid float rounding.

---

## Customers are not users

`users` are people who sign in. `customers` are billing parties on an invoice,
and most are walk-in trade who will never have an account.

Orders carry both: `customer_id` is who is billed, `user_id` is who raised the
document. A signed-in shopper gets a customer record linked back by `user_id`,
so their online and counter purchases share one balance.

---

## Invoices vs quotations

Both are rows in `orders`, separated by `order_type`. The difference decides
whether stock moves:

| | Quotation | Invoice |
|---|---|---|
| Stock validated | no | yes |
| Stock deducted | no | yes |
| Customer balance | untouched | increased until paid |

Totals are computed in this order â€” VAT is charged on the discounted figure:

```
subtotal = Î£(qty Ã— unit_price)
discount = subtotal Ã— discount_pct / 100
vat      = (subtotal âˆ’ discount) Ã— vat_rate / 100
total    = subtotal âˆ’ discount + vat + delivery_fee
```

`vat_rate` is stored per order, so a reprint shows the rate actually charged
even after the statutory rate changes.

---

## Stock movements

`stock_movements` is an append-only ledger. Every change to stock on hand writes
a row with a reason (`GOODS_RECEIVED`, `SALE`, `RETURN`, `STOCK_TAKE`, `DAMAGE`,
`OPENING_BALANCE`) and the resulting balance.

The previous system changed stock in two places and recorded neither, so a wrong
figure could never be explained. Mistakes here are corrected by writing an
opposing movement, never by editing history.

---

## Layout

```
backend/
  app/
    auth/          users, branches, addresses
    customers/     billing parties          â† added for Printex
    products/      parts, categories, inventory, stock movements
    orders/        invoices, quotations, payments
    payments/      M-Pesa, Flutterwave
    delivery/      rider tracking
    scripts/
      seed_printex.py       imports the parts register
      printex_parts.json    134 parts, transcribed
  migrations/      guarded SQL â€” see SETUP_GUIDE Part 3
frontend/
  app/             App Router pages (storefront + /admin)
  components/      shared and v2 design-system components
  lib/api.ts       axios client with token refresh
  stores/          zustand
docs/              the transcribed register (xlsx + pdf)
scripts/
  bootstrap.sh     one-command first run
```

---

## What was carried over from the old system

Kept: the invoice/quotation split, VAT and discount ordering, customer
auto-creation and balances, M-Pesa STK push, rider delivery tracking, categories.

Dropped: suppliers, employees, attendance, purchases, expenses. Inbound stock is
now handled by the stock-movement ledger instead of purchase orders.

Removed: the hardcoded `amountKsh / 130.0` exchange rate in the old
`formatPrice`, replaced by the two independent currency fields above.
# printex-new-inventory-system

## Assistant, photos and stock analytics

- **Turn on the AI (free):** get a key at https://aistudio.google.com/apikey, put `GEMINI_API_KEY=...` in `backend/.env` (and in Render's Environment tab for the live site), then restart the backend. Until then the assistant runs in *offline mode* using your live data — part search, stock, invoices, stats, adding parts.
- **Part photos from the internet:** ask the assistant *"find photo of 66.028.405"*, then *"use photo 2 for 66.028.405"* (or *"use image https://… for SM74 Bellows"*). Without keys it searches openly licensed sources (Wikimedia Commons, Openverse). For supplier/marketplace photos of exact part numbers add `GOOGLE_SEARCH_API_KEY` and `GOOGLE_SEARCH_CX` (a Programmable Search Engine with *Image search* on). Only keep photos you have the right to use — the source page is saved as the credit link.
- **Your own photos in bulk:** drop files named by part number (`66.028.405.jpg`) into `backend/part_photos_inbox/`, then run `docker exec printex-backend python -m app.scripts.import_part_photos` (add `--dry-run` to preview).
- **Stock Analytics** (admin and director): sidebar → *Stock Analytics* — stock movement, stock value, category split, last activity and a part-stock table.
