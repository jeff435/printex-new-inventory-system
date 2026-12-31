import asyncio
import logging
from pathlib import Path

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy import Column, DateTime, func
from app.config import settings

logger = logging.getLogger(__name__)

# Supabase's TRANSACTION-mode pooler (port 6543, pgbouncer) cannot hold asyncpg's
# server-side prepared statements — leaving the cache on gives "prepared
# statement ... does not exist" errors under load. Turning it off costs an extra
# network round trip per query, so it is switched off ONLY for that mode.
# The SESSION-mode pooler (port 5432 on *.pooler.supabase.com) and a direct
# connection both support prepared statements, and keeping the cache on there
# roughly halves the round trips on every query — prefer one of those URLs.
_connect_args: dict = {}
if ":6543/" in settings.DATABASE_URL or "pgbouncer=true" in settings.DATABASE_URL:
    _connect_args = {"statement_cache_size": 0, "prepared_statement_cache_size": 0}

# Async engine
#
# SPEED NOTE — the database and this API live in different regions, so every
# statement that crosses the wire costs a full network round trip (often
# 100-250 ms). Per-request overhead is therefore the thing to cut:
#   * pool_pre_ping=True sent an extra "SELECT 1" before EVERY request. It is
#     replaced by pool_recycle, which retires connections before the pooler
#     would silently drop them.
#   * Read-only GET requests run in AUTOCOMMIT (see get_db): no BEGIN, no
#     COMMIT — two round trips saved on every read.
engine = create_async_engine(
    settings.DATABASE_URL,
    echo=False,
    pool_pre_ping=False,
    pool_recycle=900,
    # LIFO: reuse the most recently used (already warmed-up) connection instead
    # of cycling through all of them, so requests rarely pay for a cold one.
    pool_use_lifo=True,
    pool_size=8,
    max_overflow=20,
    connect_args=_connect_args,
)

# Same pool, but every statement commits on its own (no BEGIN/COMMIT trips).
read_engine = engine.execution_options(isolation_level="AUTOCOMMIT")

# Session factory
AsyncSessionLocal = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


class Base(DeclarativeBase):
    """Base model — all tables inherit this."""
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


ReadSessionLocal = async_sessionmaker(
    read_engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def fetch_parallel(*stmts, scalars: tuple = ()) -> list:
    """Run independent SELECTs at the same time, each on its own connection.

    One after another, N queries cost N round trips to the (remote) database;
    together they cost about one. `scalars` lists the positions whose result
    should be returned as a list of ORM objects instead of rows."""
    async def one(i, stmt):
        async with ReadSessionLocal() as s:
            res = await s.execute(stmt)
            return list(res.scalars().all()) if i in scalars else res.all()
    return list(await asyncio.gather(*(one(i, st) for i, st in enumerate(stmts))))


async def get_db(request: Request) -> AsyncSession:
    """FastAPI dependency — yields a DB session per request.

    GET/HEAD requests only read, so they get an autocommit session (no
    BEGIN/COMMIT round trips). Everything else keeps a normal transaction."""
    factory = ReadSessionLocal if request.method in ("GET", "HEAD") else AsyncSessionLocal
    async with factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()


async def create_tables():
    """Create all tables on startup (dev only; use Alembic in prod)."""
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


# ── Automatic migration runner ───────────────────────────────────────────────
#
# WHY THIS EXISTS
# There is no Alembic in this project. Base.metadata.create_all() only ever
# CREATEs tables that don't exist yet, and only ran automatically when
# APP_ENV=development — so any environment that wasn't explicitly set to
# "development" (a real deploy, a misconfigured .env, staging, etc.) silently
# never got the tables that backend/migrations/*.sql define. The API routes
# built on top of those tables (proforma invoices, purchases, suppliers,
# expenses, the discount columns) would then 500 on every request, and the
# pages that call them render blank — with nothing in the app's own logs
# pointing at "you forgot to run a migration."
#
# This runs every .sql file in backend/migrations/, in filename order, on
# every startup, in every environment. It is safe to run every time:
# every statement in those files is written with IF NOT EXISTS / duplicate
# guards, so re-running an already-applied file is a no-op. This is what
# makes "everything works automatically after the code lands" actually true,
# instead of depending on someone remembering a manual psql step.
MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"


# Migration files that the database refused on the last run (file name and the reason). One bad file must not stop
# the files after it, and /health shows this list so a problem can be seen without opening the host's logs.
MIGRATION_PROBLEMS: list = []


async def apply_sql_migrations():
    """Run every backend/migrations/*.sql file, in order, against the live DB."""
    if not MIGRATIONS_DIR.exists():
        return

    sql_files = sorted(MIGRATIONS_DIR.glob("*.sql"))
    if not sql_files:
        return
    MIGRATION_PROBLEMS.clear()

    # Each file runs on its own AUTOCOMMIT connection, NOT inside one shared
    # engine.begin() transaction as this used to.
    #
    # Two reasons. First, 003_staff_roles.sql adds values to the `userrole`
    # enum, and Postgres will not let a value be USED in the same transaction
    # that added it — wrapping every file in one transaction meant the repair
    # UPDATE in 003b could never see the labels 003 had just created. Second,
    # one shared transaction makes the whole set all-or-nothing: a single
    # failing statement silently rolled back every migration, including ones
    # that had already applied cleanly on previous boots.
    for path in sql_files:
        sql = path.read_text()
        if not sql.strip():
            continue
        logger.info("Applying migration: %s", path.name)
        async with engine.connect() as conn:
            await conn.execution_options(isolation_level="AUTOCOMMIT")
            # exec_driver_sql() sends the file through asyncpg's prepared-
            # statement path, which refuses any string containing more than
            # one SQL command — and every migration file here has many
            # (CREATE TABLE, CREATE INDEX, ALTER TABLE, ...). Running the
            # whole file via asyncpg's simple-query protocol (through the
            # raw driver connection) allows multi-statement scripts, the
            # same way `psql < file.sql` does.
            raw_connection = await conn.get_raw_connection()
            try:
                await raw_connection.driver_connection.execute(sql)
            except Exception as exc:  # noqa: BLE001
                import asyncpg
                # The database answered and said no to this file: note it and carry on with the next file.
                # Anything else (the database is unreachable) still stops here, so setup is retried later.
                refused = isinstance(exc, asyncpg.PostgresError) and not isinstance(
                    exc, (asyncpg.PostgresConnectionError, asyncpg.CannotConnectNowError))
                if not refused:
                    raise
                MIGRATION_PROBLEMS.append(f"{path.name}: {type(exc).__name__}: {str(exc)[:160]}")
                logger.error("Migration %s was refused by the database: %s", path.name, exc)

    logger.info("✅ %d migration file(s) applied (idempotent — re-run is a no-op)", len(sql_files))


async def warm_pool(n: int = 6) -> None:
    """Open and exercise n connections at once. A fresh connection to a remote
    database costs several round trips to set up, and the driver then spends
    more learning the table/enum column types the first time each is used on
    it. Doing that ahead of time (and again every few minutes, see main.py)
    means users never pay for it."""
    from sqlalchemy import select
    from app.auth.models import User
    from app.products.models import Product, InventoryItem, StockMovement
    from app.proforma.models import ProformaInvoice
    from app.purchases.models import Purchase, Expense

    async def one():
        async with ReadSessionLocal() as s:
            for model in (User, Product, InventoryItem, StockMovement, ProformaInvoice, Purchase, Expense):
                await s.execute(select(model).limit(1))
    await asyncio.gather(*(one() for _ in range(n)), return_exceptions=True)
