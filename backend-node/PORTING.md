# Node.js backend: how it compares with Python

A rewrite of `../backend` (Python/FastAPI) so it can run under cPanel's
"Setup Node.js App" (set-up steps: `CPANEL.md`). **The Python backend stays live
until the Node one has been tried on the real host.**

179 of the 180 live endpoints are ported. `/payments/mpesa/debug-auth` is left
out on purpose.

## Testing

`bash test/run.sh [suite]` (needs the project's Docker containers) runs every
suite, or the one named. Each suite copies the local database twice, runs one API
on each copy, sends both the same requests and reports every difference in
answers, stored rows and PDF/Excel content.

Outside services (SMS, email, payments, storage, search) have their keys blanked,
so the tests never contact them. For the assistant suite both APIs talk to a
stand-in AI model on this computer (`test/lib/fakeModel.js`).

| Area | Suite | Last result |
|---|---|---|
| Auth, users and staff, branches, categories, brands, products, inventory | `core` | 135 same, 0 different |
| Payroll, including PDF, Excel, payslips and timesheets | `payroll` | 78 same, 0 different |
| Proforma invoices, including stock movements, PDF, Excel and the register | `proforma` | 71 same, 0 different |
| Suppliers, purchase orders, goods received, expenses | `purchasing` | 73 same, 0 different |
| Photo uploads, inventory export to Excel and PDF | `files` | 21 same, 0 different |
| Analytics, stock and demand reports, including charts in Excel and PDF | `analytics` | 123 same, 0 different |
| Online shop: orders, payments, loyalty, wallet, favourites, ratings, deliveries | `shop` | 174 same, 0 different |
| Admin assistant, customer chat, invoice reading | `assistant` | 351 same, 0 different |

## Not tested

- Real AI services (Groq, xAI, Gemini, Ollama), photo search and download from
  public sites, Google search.
- Real payments (Safaricom, Flutterwave), SMS (Africa's Talking), email.
- Uploads to R2 (the request signature matches boto3's).
- The comparison suites with a Node 18 server. On Node 18.20 (Linux) only a clean
  install and a smoke test were run: the app loads, PDF, WebP, XLSX and the file
  store work. The suites ran on Node 24.
- A real cPanel host.

The online shop cannot be reached by customers: public sign-up and Google
sign-in are switched off, in both versions.

## Not ported

- Python's one-time start-up imports (stock register, proformas, part media,
  price list). They have already been applied to the existing database.
- Redis. The assistant keeps its short-lived data in files under `DATA_DIR`.

## Where Node deliberately differs from Python

- Categories with a sub-category: Python answers 500; Node returns them.
- Creating a part with price 0: Python answers 500; Node marks it "needs pricing".
  The assistant can therefore add a part without a price.
- Stock, payroll and proforma changes use database transactions and row locks.
- After a proforma status change Python answers with the previous "recorded by"
  name; Node answers with the current one.
- Goods-received "Checked" column: Python prints a solid black square (its font
  has no empty box); Node draws an empty box that can be ticked.
- Inventory export: Python's "Low Stock" and "Out of Stock" sheets are always
  empty, the counts 0 and no row coloured (it compares lower-case statuses with
  capitals). Node fills them.
- Analytics totals (quantity x price) are summed as 64-bit numbers. Python uses
  32-bit ones outside the dashboard, so once one line passes about KSh 21 million
  its summary, top parts, goods received and stock value answers are errors (500).
- Stock value PDF: Python's TOTAL row is white text on pale grey; Node's is dark.
- PDFs print a minus sign as a dash (the built-in font has no minus), and the
  demand report's legend squares are drawn shapes.
- `/payments/mpesa/debug-auth` shows parts of the M-Pesa keys to anyone, without
  sign-in. Not ported.
- Marking an order delivered or cancelled, or answering a substitution: Python
  saves the change and then answers 500. Node answers with the order.
- The card webhook is refused when no webhook secret is set (Python would accept
  an empty signature). An M-Pesa callback without a request id is ignored
  (Python matches it against card payments).
- No text message is attempted when no Africa's Talking key is set.
- A photo taken sideways is turned upright (Python drops the orientation tag).
- Changing a part's category through the assistant: Python crashes and saves
  nothing; Node makes the change.
- Reading an uploaded PDF invoice: Python answers 500, because `pdfplumber` is
  missing from its requirements; Node reads it.
- A long customer chat is cut so the history sent to the model starts with a
  customer message.
- Photo downloads by the assistant only connect to public internet addresses and
  refuse oversized images.

## Known issues copied from Python, not yet decided

- Restock/adjust/set answers include `buying_price_usd` for secretaries (the
  product list removes it).
- Online shop: the M-Pesa callback is not checked with Safaricom; wallet top-ups
  collect no money; loyalty points used on an order are not taken off the
  balance; the same part on two lines of an order can be over-reserved; setting
  an order to delivered twice takes the stock off twice.

## Dependency warnings

`npm audit` reports problems in packages pulled in by `exceljs` (`glob`,
`unzipper`, `uuid`) and by `jimp` (`zod`). The only fix offered for the first
group is a much older `exceljs`. The app only writes spreadsheets and gives
neither package oversized input from users.
