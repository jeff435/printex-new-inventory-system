import asyncio
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from app.config import settings
from app.database import create_tables, apply_sql_migrations
from app.core.redis import get_redis, redis_close
from app.core.exceptions import AppException, app_exception_handler, request_validation_error_handler
# Routers
from app.auth.router import router as auth_router
from app.products.router import router as products_router
from app.products.router import inventory_router, categories_router, brands_router
from app.payroll.router import router as payroll_router
from app.orders.router import router as orders_router
from app.payments.router import router as payments_router
from app.loyalty.router import router as loyalty_router
from app.wallet.router import router as wallet_router
from app.favorites.router import router as favorites_router
from app.ratings.router import router as ratings_router
from app.delivery.router import router as delivery_router
from app.branches.router import router as branches_router
from app.uploads.router import router as uploads_router
from app.chat.router import router as chat_router
from app.admin_ai.router import router as admin_ai_router
from app.proforma.router import router as proforma_router
from app.public_catalogue.router import router as public_catalogue_router
from app.public_catalogue.orders import public_router as public_orders_router
from app.public_catalogue.orders import staff_router as web_orders_router
from app.public_catalogue.rider_portal import public_router as rider_portal_public_router
from app.public_catalogue.rider_portal import staff_router as rider_portal_staff_router
from app.public_catalogue.customer_accounts import router as customer_accounts_router
from app.public_catalogue.order_messages import public_router as order_messages_public_router
from app.public_catalogue.order_messages import staff_router as order_messages_staff_router
from app.public_catalogue.services import public_router as services_public_router
from app.public_catalogue.services import staff_router as services_staff_router
from app.public_catalogue.promos import public_router as public_promos_router
from app.public_catalogue.promos import staff_router as promos_router
from app.proforma.debts import router as debts_router
from app.analytics.router import router as analytics_router
from app.purchases.router import (
    router as purchases_router,
    suppliers_router as suppliers_router,
    expenses_router as expenses_router,
)

# Model registration — these modules define tables but expose no router yet.
# They must still be imported before create_tables() so SQLAlchemy registers
# them on Base.metadata and can resolve relationships that point at them
# (Order.customer would fail to configure otherwise).
from app.customers import models as _customer_models  # noqa: F401
from app.products import models as _product_models    # noqa: F401


async def _database_setup() -> bool:
    """Apply SQL migrations, then fill part artwork/descriptions (fill-blanks
    only, so real photos and hand-written text are never overwritten).
    Returns False if the database could not be reached."""
    try:
        await apply_sql_migrations()
    except Exception as exc:  # noqa: BLE001
        print(
            "❌ DATABASE UNREACHABLE — API is up but every data request will fail. "
            "Check DATABASE_URL on the host (Supabase project paused/deleted, or "
            "the pooler user/host/region does not match). "
            f"Reason: {type(exc).__name__}: {exc}"
        )
        return False
    try:
        # Safety net for part payments (Debts page): make sure the table exists even
        # if migration 029 could not run for any reason. A no-op when it exists.
        from app.database import engine
        from app.proforma.models import ProformaPayment
        async with engine.begin() as conn:
            await conn.run_sync(lambda c: ProformaPayment.__table__.create(c, checkfirst=True))
    except Exception as exc:  # noqa: BLE001
        print(f"⚠️  proforma_payments table check failed: {exc}")
    try:
        # One-time (recorded in data_imports): the December 2026 stock register —
        # new parts under their register letters, counted stock, prices, ledger.
        from app.scripts.import_stock_register_2026 import import_stock_register_2026
        n = await import_stock_register_2026()
        if n:
            print(f"📦 Stock register Dec 2026: {n} parts added/updated")
    except Exception as exc:  # noqa: BLE001
        print(f"⚠️  stock register import skipped: {exc}")
    try:
        # One-time: columns J–T of the handwritten stock register (photographed pages).
        from app.scripts.import_stock_register_2026_jt import import_stock_register_2026_jt
        n = await import_stock_register_2026_jt()
        if n:
            print(f"📦 Stock register J–T: {n} parts added/updated")
    except Exception as exc:  # noqa: BLE001
        print(f"⚠️  stock register J–T import skipped: {exc}")
    try:
        # One-time (recorded in data_imports): the Oct–Dec 2026 proforma
        # invoices and the November fuel summary. Deleted rows stay deleted.
        from app.scripts.import_proformas_2026 import import_proformas_2026
        n = await import_proformas_2026()
        if n:
            print(f"🧾 Imported {n} proforma invoices / fuel expenses")
    except Exception as exc:  # noqa: BLE001
        print(f"⚠️  proforma import skipped: {exc}")
    try:
        # One-time: the earlier proformas (Mar, Jul–Nov 2026), final versions only.
        from app.scripts.import_proformas_2026_full import import_proformas_2026_full
        n = await import_proformas_2026_full()
        if n:
            print(f"🧾 Imported {n} earlier proforma invoices")
    except Exception as exc:  # noqa: BLE001
        print(f"⚠️  earlier proforma import skipped: {exc}")
    try:
        from app.scripts.apply_part_media import apply_part_media
        n = await apply_part_media()
        if n:
            print(f"🖼️  Filled media/description on {n} parts")
    except Exception as exc:  # noqa: BLE001
        print(f"⚠️  part media skipped: {exc}")
    try:
        from app.scripts.import_price_list import import_price_list
        n = await import_price_list()
        if n:
            print(f"💲 Price list: added/filled {n} parts (KES + USD)")
    except Exception as exc:  # noqa: BLE001
        print(f"⚠️  price list import skipped: {exc}")
    return True


async def _retry_database_setup():
    """The database was down at boot. Keep trying (30s, backing off to 5 min)
    so that when it comes back — project restored, URL fixed — migrations and
    part media are applied without anyone having to restart the service."""
    delay = 30
    while True:
        await asyncio.sleep(delay)
        if await _database_setup():
            print("✅ Database is back — migrations and part media applied")
            return
        delay = min(delay * 2, 300)


async def _setup_in_background():
    """Run the database setup after the API is already up. If the database cannot be reached, keep
    retrying (see _retry_database_setup). Never lets an error escape and take the server down."""
    try:
        if await _database_setup():
            print("✅ Database setup finished")
        else:
            await _retry_database_setup()
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        print(f"⚠️  database setup stopped: {type(exc).__name__}: {exc}")


async def _keep_pool_warm():
    """Keeps a few database connections open and exercised, so a request never
    has to wait for a brand-new connection to a remote database (several round
    trips) — and the hosting platform's idle timeout never closes them all."""
    from app.database import warm_pool
    while True:
        await warm_pool(6)
        await asyncio.sleep(180)


@asynccontextmanager
async def lifespan(app: FastAPI):
    print("🚀 Starting Printex Engineers API...")
    if settings.APP_ENV == "development":
        try:
            await create_tables()
        except Exception as exc:  # noqa: BLE001
            print(f"⚠️  create_tables skipped (database unreachable?): {type(exc).__name__}")
    # Runs in every environment (not just "development") — see the comment on
    # apply_sql_migrations() in app/database.py. If the database can't be
    # reached don't crash-loop the service: stay up so /health answers and the
    # log says what to fix, and keep retrying in the background.
    # The migrations and one-time imports (dozens of files, each a round trip to the remote database)
    # used to run HERE, before the API answered anything, so every wake-up or redeploy kept all users
    # waiting a minute or more. They are idempotent and only add things, so they now run in the
    # background while the API is already serving: the server is ready in a few seconds.
    retry_task = asyncio.create_task(_setup_in_background())
    await get_redis()
    warm_task = asyncio.create_task(_keep_pool_warm())
    print("✅ Ready (database setup continues in the background)")
    yield
    warm_task.cancel()
    retry_task.cancel()
    await redis_close()
    print("🛑 Shutdown complete")

app = FastAPI(
    title="Printex Engineers API",
    description="Printing press spare parts e-commerce and inventory management platform",
    version="1.0.0",
    docs_url="/api/docs",
    redoc_url="/api/redoc",
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)

# ── Middleware ────────────────────────────────────────────────────────────────
# Compress JSON/text responses (inventory, products and analytics lists shrink
# to a fraction of their size, which matters most on phones and slow links).
# Added first so it sits inside CORS.
app.add_middleware(GZipMiddleware, minimum_size=800, compresslevel=5)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins_list,
    # In development, staff open the admin panel from many different
    # laptops and phones on the same office network — each browser sends a
    # different origin (http://192.168.x.x:3000, http://10.0.x.x:3000, ...)
    # that can't be listed ahead of time in ALLOWED_ORIGINS. This regex
    # accepts any private-network origin on port 3000 so those devices
    # aren't silently rejected by CORS while everything still requires a
    # valid login. It has no effect in production, where APP_ENV != "development"
    # and only the explicit ALLOWED_ORIGINS list is honoured.
    # In production this used to be None, which meant ONLY the exact strings in
    # ALLOWED_ORIGINS were accepted. Vercel gives every branch and every commit
    # its own preview hostname (printex-abc123-you.vercel.app), none of which
    # can be listed ahead of time — so every preview deploy failed CORS on the
    # login request and looked like "the backend is down". The production
    # branch matches *.vercel.app; the stable domain should still be listed
    # explicitly in ALLOWED_ORIGINS.
    allow_origin_regex=(
        (
            r"^https?://(localhost|127\.0\.0\.1|"
            r"(10(?:\.\d{1,3}){3})|"
            r"(192\.168(?:\.\d{1,3}){2})|"
            r"(172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2})"
            r")(:\d+)?$"
        )
        if settings.APP_ENV == "development"
        else r"^https://[a-z0-9-]+\.vercel\.app$"
    ),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # Browsers ask permission (a "preflight" request) before every API call from
    # another origin. Letting them remember the answer for 2 hours removes one
    # whole round trip from most calls.
    max_age=7200,
)

# ── Exception handlers ────────────────────────────────────────────────────────
app.add_exception_handler(AppException, app_exception_handler)
# Normalizes FastAPI/Pydantic's own built-in validation errors (every
# Field(ge=, gt=, min_length=...) constraint across the app) into the same
# {detail: str, message: str} shape as AppException above — see the handler's
# own docstring for why this matters for every toast.error(...) call in the
# frontend.
from fastapi.exceptions import RequestValidationError
app.add_exception_handler(RequestValidationError, request_validation_error_handler)

# Database unreachable (deleted/paused Supabase project, wrong DATABASE_URL,
# network drop). Handled here — inside the CORS middleware — so the browser gets
# a readable 503 with CORS headers. An unhandled exception is turned into a bare
# 500 *outside* CORS, which the browser reports as a network failure ("cannot
# reach server") and hides the real cause.
import socket as _socket
import asyncpg as _asyncpg
from fastapi import Request as _Request
from fastapi.responses import JSONResponse as _JSONResponse
from sqlalchemy import exc as _sa_exc

_DB_DOWN_ERRORS = (
    _sa_exc.OperationalError,
    _sa_exc.InterfaceError,
    _asyncpg.exceptions.InternalServerError,
    _asyncpg.exceptions.InvalidPasswordError,
    _asyncpg.exceptions.InvalidAuthorizationSpecificationError,
    _asyncpg.exceptions.CannotConnectNowError,
    _asyncpg.exceptions.ConnectionDoesNotExistError,
    ConnectionError,
    _socket.gaierror,
)


async def _database_unavailable_handler(request: _Request, exc: Exception):
    print(f"❌ Database unavailable on {request.method} {request.url.path}: {type(exc).__name__}: {exc}")
    msg = "The service is temporarily unavailable (database connection problem). Please try again shortly."
    return _JSONResponse(
        status_code=503,
        content={"success": False, "code": "DATABASE_UNAVAILABLE", "detail": msg, "message": msg},
    )


for _exc_type in _DB_DOWN_ERRORS:
    app.add_exception_handler(_exc_type, _database_unavailable_handler)

# ── Routers ───────────────────────────────────────────────────────────────────
API_PREFIX = "/api/v1"
app.include_router(auth_router,       prefix=API_PREFIX)
app.include_router(categories_router, prefix=API_PREFIX)
app.include_router(brands_router,     prefix=API_PREFIX)
app.include_router(products_router,   prefix=API_PREFIX)
app.include_router(inventory_router,  prefix=API_PREFIX)
app.include_router(orders_router,     prefix=API_PREFIX)
app.include_router(payments_router,   prefix=API_PREFIX)
app.include_router(loyalty_router,    prefix=API_PREFIX)
app.include_router(wallet_router,     prefix=API_PREFIX)
app.include_router(favorites_router,  prefix=API_PREFIX)
app.include_router(ratings_router,    prefix=API_PREFIX)
app.include_router(delivery_router,   prefix=API_PREFIX)
app.include_router(branches_router,   prefix=API_PREFIX)
app.include_router(uploads_router,    prefix=API_PREFIX)
app.include_router(chat_router, prefix=API_PREFIX)
app.include_router(admin_ai_router, prefix=API_PREFIX)
app.include_router(proforma_router, prefix=API_PREFIX)
app.include_router(public_catalogue_router, prefix=API_PREFIX)
app.include_router(public_orders_router, prefix=API_PREFIX)
app.include_router(web_orders_router, prefix=API_PREFIX)
app.include_router(rider_portal_public_router, prefix=API_PREFIX)
app.include_router(rider_portal_staff_router, prefix=API_PREFIX)
app.include_router(customer_accounts_router, prefix=API_PREFIX)
app.include_router(order_messages_public_router, prefix=API_PREFIX)
app.include_router(order_messages_staff_router, prefix=API_PREFIX)
app.include_router(services_public_router, prefix=API_PREFIX)
app.include_router(services_staff_router, prefix=API_PREFIX)
app.include_router(public_promos_router, prefix=API_PREFIX)
app.include_router(promos_router, prefix=API_PREFIX)
app.include_router(debts_router, prefix=API_PREFIX)
app.include_router(analytics_router, prefix=API_PREFIX)
# These three were fully built (see app/purchases/router.py) but never wired
# up here, so /purchases, /suppliers and /expenses all 404'd and the
# analytics summary's expenses/purchases figures could never be anything
# but zero. Registering them is what makes those numbers real.
app.include_router(purchases_router, prefix=API_PREFIX)
app.include_router(suppliers_router, prefix=API_PREFIX)
app.include_router(expenses_router, prefix=API_PREFIX)
app.include_router(payroll_router, prefix=API_PREFIX)

# ── Locally stored uploads (used when cloud storage isn't configured) ────────
from fastapi.staticfiles import StaticFiles
from app.uploads.router import MEDIA_DIR
MEDIA_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/media", StaticFiles(directory=str(MEDIA_DIR)), name="media")

# ── Health check ──────────────────────────────────────────────────────────────


@app.get("/health", tags=["Health"])
async def health():
    from app.database import MIGRATION_PROBLEMS
    return {"status": "ok", "env": settings.APP_ENV, "version": "1.0.0",
            **({"migration_problems": list(MIGRATION_PROBLEMS)} if MIGRATION_PROBLEMS else {})}


@app.get("/health/ai", tags=["Health"])
async def health_ai():
    """Is the assistant's Gemini key set and accepted by Google? Never exposes the key."""
    from app.admin_ai.providers import probe_gemini
    return {"gemini": await probe_gemini()}


@app.get(f"{API_PREFIX}/health", tags=["Health"])
async def health_v1():
    return {"status": "ok", "env": settings.APP_ENV, "version": "1.0.0"}


@app.get("/", tags=["Health"])
async def root():
    return {"name": settings.APP_NAME, "docs": "/api/docs", "health": "/health"}