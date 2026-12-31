"""Services Printex offers (installation, repairs, servicing), managed here and shown on the Sales website.

  GET    /public/services          - anyone; active services
  GET    /public/services/{slug}   - anyone; one active service with its full description
  GET    /services                 - staff; every service
  POST   /services                 - staff
  PATCH  /services/{id}            - staff
  DELETE /services/{id}            - staff
  POST   /services/draft           - staff; an AI-written summary and description to edit (or a plain template if no AI is set up)

A promotion (see promos.py) can feature services as well as parts.
"""
import asyncio
import json
import re
import unicodedata
from typing import List, Optional

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import require_staff
from app.core.exceptions import AppException, NotFoundError, ValidationError
from app.database import get_db

public_router = APIRouter(prefix="/public/services", tags=["Public services"])
staff_router = APIRouter(prefix="/services", tags=["Services"])


class ServiceIn(BaseModel):
    title: str = Field(..., min_length=3, max_length=140)
    machine: Optional[str] = Field(None, max_length=100)
    summary: Optional[str] = Field(None, max_length=300)
    description: Optional[str] = Field(None, max_length=4000)
    image_url: Optional[str] = Field(None, max_length=500)
    is_active: bool = True
    sort_order: int = Field(0, ge=-1000, le=1000)


class ServicePatch(BaseModel):
    title: Optional[str] = Field(None, min_length=3, max_length=140)
    machine: Optional[str] = Field(None, max_length=100)
    summary: Optional[str] = Field(None, max_length=300)
    description: Optional[str] = Field(None, max_length=4000)
    image_url: Optional[str] = Field(None, max_length=500)
    is_active: Optional[bool] = None
    sort_order: Optional[int] = Field(None, ge=-1000, le=1000)


class DraftIn(BaseModel):
    title: str = Field(..., min_length=3, max_length=140)
    machine: Optional[str] = Field(None, max_length=100)
    notes: Optional[str] = Field(None, max_length=500)


class ServiceOut(BaseModel):
    id: str
    slug: str
    title: str
    machine: Optional[str] = None
    summary: Optional[str] = None
    description: Optional[str] = None
    image_url: Optional[str] = None
    is_active: bool = True
    sort_order: int = 0
    updated_at: Optional[str] = None


def _clean(value: Optional[str]) -> Optional[str]:
    value = (value or "").strip()
    return value or None


def _clean_url(value: Optional[str]) -> Optional[str]:
    """Only our own uploads (/media/...) or an https picture address are kept."""
    value = _clean(value)
    if value is None:
        return None
    if value.startswith("/media/") or re.match(r"^https://[^\s]+$", value):
        return value
    raise ValidationError("The picture address is not valid. Upload the picture again.")


def _slugify(title: str) -> str:
    base = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode().lower()
    base = re.sub(r"[^a-z0-9]+", "-", base).strip("-")[:100]
    return base or "service"


async def _unique_slug(db: AsyncSession, title: str, ignore_id: Optional[str] = None) -> str:
    base = _slugify(title)
    slug, n = base, 1
    while True:
        row = (await db.execute(text("SELECT id FROM services WHERE slug = :s"), {"s": slug})).first()
        if row is None or (ignore_id and str(row._mapping["id"]) == ignore_id):
            return slug
        n += 1
        slug = f"{base}-{n}"


def _out(row) -> ServiceOut:
    m = row._mapping
    return ServiceOut(
        id=str(m["id"]), slug=m["slug"], title=m["title"], machine=m["machine"], summary=m["summary"],
        description=m["description"], image_url=m["image_url"], is_active=bool(m["is_active"]),
        sort_order=int(m["sort_order"]), updated_at=m["updated_at"].isoformat() if m["updated_at"] else None,
    )


# ── Public ───────────────────────────────────────────────────────────────────────────────────────

@public_router.get("", response_model=List[ServiceOut])
async def public_services(response: Response, db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(text(
        "SELECT * FROM services WHERE is_active = true ORDER BY sort_order, created_at DESC LIMIT 60"))).all()
    response.headers["Cache-Control"] = "public, max-age=30, s-maxage=60, stale-while-revalidate=300"
    return [_out(r) for r in rows]


@public_router.get("/{slug}", response_model=ServiceOut)
async def public_service(slug: str, response: Response, db: AsyncSession = Depends(get_db)):
    row = (await db.execute(text("SELECT * FROM services WHERE slug = :s AND is_active = true"), {"s": slug[:140]})).first()
    if row is None:
        raise NotFoundError("Service")
    response.headers["Cache-Control"] = "public, max-age=30, s-maxage=60, stale-while-revalidate=300"
    return _out(row)


# ── Staff ────────────────────────────────────────────────────────────────────────────────────────

@staff_router.get("", response_model=List[ServiceOut])
async def list_services(db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    rows = (await db.execute(text("SELECT * FROM services ORDER BY sort_order, created_at DESC LIMIT 200"))).all()
    return [_out(r) for r in rows]


@staff_router.post("", response_model=ServiceOut, status_code=201)
async def create_service(body: ServiceIn, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    title = re.sub(r"\s+", " ", body.title).strip()
    image = _clean_url(body.image_url)
    for _ in range(3):
        slug = await _unique_slug(db, title)
        try:
            row = (await db.execute(
                text("INSERT INTO services (slug, title, machine, summary, description, image_url, is_active, sort_order) "
                     "VALUES (:slug, :title, :machine, :summary, :description, :image, :active, :sort) RETURNING *"),
                {"slug": slug, "title": title, "machine": _clean(body.machine), "summary": _clean(body.summary),
                 "description": _clean(body.description), "image": image, "active": body.is_active, "sort": body.sort_order},
            )).first()
            await db.commit()
            return _out(row)
        except IntegrityError:           # someone took the same slug a moment ago: pick the next one
            await db.rollback()
    raise AppException(409, "Another service has almost the same title. Change the title a little.", "SLUG_TAKEN")


@staff_router.patch("/{service_id}", response_model=ServiceOut)
async def update_service(service_id: str, body: ServicePatch, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    sets: List[str] = ["updated_at = now()"]
    params: dict = {"id": service_id}
    try:
        current = (await db.execute(text("SELECT id FROM services WHERE id = CAST(:id AS uuid)"), params)).first()
    except Exception:
        await db.rollback()
        raise NotFoundError("Service")
    if current is None:
        raise NotFoundError("Service")
    if body.title is not None:
        title = re.sub(r"\s+", " ", body.title).strip()
        sets.append("title = :title"); params["title"] = title
        sets.append("slug = :slug"); params["slug"] = await _unique_slug(db, title, service_id)
    for column in ("machine", "summary", "description"):
        value = getattr(body, column)
        if value is not None:
            sets.append(f"{column} = :{column}"); params[column] = _clean(value)
    if body.image_url is not None:
        sets.append("image_url = :image"); params["image"] = _clean_url(body.image_url)
    if body.is_active is not None:
        sets.append("is_active = :active"); params["active"] = body.is_active
    if body.sort_order is not None:
        sets.append("sort_order = :sort"); params["sort"] = body.sort_order
    try:
        row = (await db.execute(text(f"UPDATE services SET {', '.join(sets)} WHERE id = CAST(:id AS uuid) RETURNING *"), params)).first()
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise AppException(409, "Another service has almost the same title. Change the title a little.", "SLUG_TAKEN")
    return _out(row)


@staff_router.delete("/{service_id}", status_code=204)
async def delete_service(service_id: str, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    try:
        done = (await db.execute(text("DELETE FROM services WHERE id = CAST(:id AS uuid) RETURNING id"), {"id": service_id})).first()
        if done is not None:    # take it out of any promotion that features it
            await db.execute(
                text("UPDATE promos SET service_ids = COALESCE((SELECT jsonb_agg(v) FROM jsonb_array_elements(service_ids) v "
                     "WHERE v <> to_jsonb(CAST(:id AS text))), '[]'::jsonb) WHERE service_ids @> to_jsonb(ARRAY[CAST(:id AS text)])"),
                {"id": service_id})
    except Exception:
        await db.rollback()
        raise NotFoundError("Service")
    if done is None:
        raise NotFoundError("Service")
    await db.commit()
    return Response(status_code=204)


# ── The AI-written description ───────────────────────────────────────────────────────────────────

_SYSTEM = (
    "You write short website copy for Printex Engineers, a company in Nairobi, Kenya that supplies spare parts and "
    "engineering services for commercial offset printing presses (Heidelberg and similar). The readers are print shop "
    "owners, managers and press operators. Be specific to the machine and the service, concrete, confident and in plain "
    "English. Never invent prices, guarantees, warranties, years of experience, certifications, customer names or "
    "statistics. Reply with ONLY a JSON object with two text fields: \"summary\" (one sentence hook, at most 200 "
    "characters) and \"description\" (90 to 140 words: two short paragraphs about the work and the benefit to the "
    "customer, then a line \"What is included:\" followed by 4 short lines that each start with \"- \")."
)


def _template(title: str, machine: Optional[str]) -> dict:
    on = f" on your {machine}" if machine else ""
    return {
        "summary": f"{title}{on}: done properly by the Printex Engineers team, so your press is back to work sooner."[:300],
        "description": (
            f"{title}{on} needs care and the right know-how. The Printex Engineers team plans the job with you, brings "
            "the tools and parts it needs, and works to keep your downtime short.\n\n"
            "Talk to us about your press, what is happening with it and when you need it running, and we will advise "
            "on the best way to go ahead.\n\n"
            "What is included:\n- A visit or call to understand the job\n- The work done by trained engineers\n"
            "- Testing the press after the work\n- Advice on keeping it running well"
        ),
    }


def _parse(raw: str, title: str, machine: Optional[str]) -> dict:
    s = (raw or "").strip()
    s = re.sub(r"^```(?:json)?|```$", "", s, flags=re.M).strip()
    a, b = s.find("{"), s.rfind("}")
    if a != -1 and b > a:
        try:
            data = json.loads(s[a:b + 1])
            summary, description = str(data.get("summary") or "").strip(), str(data.get("description") or "").strip()
            if isinstance(data.get("description"), list):
                description = "\n".join(str(x) for x in data["description"])
            if summary and description:
                return {"summary": summary[:300], "description": description[:4000]}
        except (ValueError, AttributeError):
            pass
    if len(s) > 60:                      # the model answered in plain text: use it as the description
        first = re.split(r"(?<=[.!?])\s", s, maxsplit=1)[0]
        return {"summary": first[:200], "description": s[:4000]}
    return _template(title, machine)


@staff_router.post("/draft")
async def draft_service(body: DraftIn, _user=Depends(require_staff)):
    """Suggest a summary and description. Staff read and edit it before saving; nothing is saved here."""
    title, machine = re.sub(r"\s+", " ", body.title).strip(), _clean(body.machine)
    prompt = f"Service: {title}\nMachine: {machine or 'not specified'}\nExtra notes: {_clean(body.notes) or 'none'}"
    messages = [{"role": "system", "content": _SYSTEM}, {"role": "user", "content": prompt}]
    try:
        from app.admin_ai import providers
    except Exception:  # noqa: BLE001
        return {**_template(title, machine), "source": "template"}
    for name in ("gemini", "groq", "xai", "ollama"):
        try:
            if not providers.provider_available(name):
                continue
            reply = await asyncio.wait_for(providers.create_completion(name, messages), timeout=40)
            content = reply.get("content") if isinstance(reply, dict) else None
            if content:
                parsed = _parse(content, title, machine)
                return {**parsed, "source": "template" if parsed == _template(title, machine) else "ai"}
        except Exception as exc:  # noqa: BLE001 - try the next provider; the staff member can still write it by hand
            print(f"[services] AI draft via {name} failed: {type(exc).__name__}")
    return {**_template(title, machine), "source": "template"}
