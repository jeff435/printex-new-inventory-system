"""
POST /admin-ai/chat        — the "second AI": privileged, tool-using assistant
                              for director / secretary / super_admin only.
GET  /admin-ai/providers    — which model(s) are actually configured
POST /admin-ai/extract-invoice — upload a PDF invoice, get back suggested
                              parts to add (preview by default; pass
                              auto_create=true to create them directly)

This is deliberately a SEPARATE router/module from app.chat — that one
(POST /chat) is the public, unauthenticated, read-only customer assistant.
This one requires login as staff and can both read privileged data
(payments, invoices, stats) and write (add_product). Keeping them as two
separate modules is the actual implementation of "two AIs": one public and
read-only, one internal and privileged — rather than one assistant with a
permission flag that's easy to misconfigure.
"""
import json
import logging
import uuid
import io
import inspect
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.core.deps import require_staff
from app.core.redis import redis_get, redis_set
from app.auth.models import User
from app.admin_ai import attachments
from app.admin_ai.providers import PROVIDERS, create_completion, provider_status, provider_available, describe_model_error
from app.admin_ai.tools import TOOL_SCHEMAS, TOOL_IMPLEMENTATIONS, add_product, get_memories
from app.admin_ai.mock_engine import run_mock, fast_reply

logger = logging.getLogger("printex.admin_ai")

router = APIRouter(prefix="/admin-ai", tags=["admin-ai"])

MAX_TOOL_HOPS = 8
SESSION_TTL = 60 * 60
MAX_HISTORY = 36           # messages kept per conversation (system prompt always kept)
MAX_TOOL_RESULT_CHARS = 9000


def _session_key(session_id: str) -> str:
    return f"admin_ai_session:{session_id}"


SYSTEM_PROMPT_BASE = (
    "You are the Printex assistant for Printex Engineers, a printing-press spare-parts business in Nairobi. "
    "You work for the staff who sign in (super admin, directors, secretaries) and you DO things for them, "
    "not just answer questions. Money is Kenya shillings (KSh); parts are bought in US dollars.\n\n"
    "WHAT YOU CAN DO (always by calling a tool): look up parts, stock, prices and photos; add or remove stock or set an "
    "exact count (adjust_stock); edit a part's name, number, price, category, reorder level or hide it (update_part); add a "
    "part (add_product); list parts exactly by category / status (list_parts); list and add categories; raise a proforma invoice (create_proforma_invoice) and change its status "
    "(set_invoice_status); show a part's stock history; give stock analytics and a re-order list (get_inventory_insights, "
    "list_low_stock); scan for data problems; remember standing preferences (save_memory).\n\n"
    "HOW TO WORK:\n"
    "1. When the user asks you to do something and you have what you need, DO IT NOW with the tool — do not ask permission "
    "for a clear instruction, and never say you 'cannot' do something that a tool above covers.\n"
    "2. If a part is ambiguous (the tool returns several matches), show the short list and ask which one. If the user "
    "says 'the first one' or 'that one', use the SKU from your earlier results. Prefer SKUs when you have them.\n"
    "3. If a needed detail is missing (customer name, quantity, how many), ask for just that one thing. Never invent a "
    "price, SKU, quantity, customer or number.\n"
    "4. Only say an action was done if the tool result has done: true. Then state exactly what changed (part, "
    "before -> after, or the invoice number and total). If the tool returns an error, say plainly what went wrong and "
    "what would fix it.\n"
    "5. Facts about stock, prices, invoices and counts must come from tool results in this conversation, never from "
    "memory. For anything about whether we stock a part, call search_products first. Counting questions ('how many "
    "parts…') must use the totals the tool returns.\n"
    "6. Secretaries never see or set prices; if a tool says prices are restricted, just say that politely.\n"
    "7. For general knowledge (what a part does, alternatives, suppliers) answer from your own expertise; live web "
    "search is not connected, so say 'from general knowledge' when it matters.\n"
    "8. Photos: find_part_images, let the user choose, then set_part_image.\n"
    "9. Payroll: you can produce it. create_payroll makes a month's draft, set_payroll_person fills in a person (days, "
    "Sundays, overtime hours, extra hours, fare days, leave days, advance, loan), get_payroll shows it, finalise_payroll locks it. "
    "After creating or changing one, say it is on the Payroll page under Saved payrolls. After filling a person in, "
    "read back every figure you saved and the take-home pay, so the user can check them.\n\n"
    "STYLE: short and direct, like a capable colleague. Plain text only — no markdown symbols such as ** or #. Use '•' "
    "for lists, and write money as KSh 1,500 and dollars as $13. Put the answer first. After an action, add one short "
    "line on what to do next only if it is genuinely useful."
)


def _build_system_prompt(memories: list[str], user_name: str | None = None, user_role: str | None = None) -> str:
    nairobi = datetime.now(timezone(timedelta(hours=3)))
    who = ""
    if user_name:
        who = (f"\n\nYou are talking to {user_name} ({(user_role or 'staff').replace('_', ' ')}). "
               f"Today is {nairobi.strftime('%A %d %B %Y, %H:%M')} (Nairobi).")
    base = SYSTEM_PROMPT_BASE + who
    if not memories:
        return base
    # Injected fresh into every new conversation (see admin_chat below) —
    # this, not fine-tuning, is the actual mechanism behind "the assistant
    # learns over time": it's reminded of everything this specific user has
    # taught it, every single time, for as long as the memory row exists.
    notes = "\n".join(f"- {m}" for m in memories)
    return base + f"\n\nThings this specific user has told you to remember:\n{notes}"


def _trim_history(history: list[dict]) -> list[dict]:
    """Keep the system prompt and the most recent messages, never starting the
    kept part in the middle of a tool call (a 'tool' reply without the assistant
    message that asked for it is rejected by every provider)."""
    if len(history) <= MAX_HISTORY + 1:
        return history
    head, tail = history[:1], history[1:][-MAX_HISTORY:]
    while tail and tail[0].get("role") != "user":
        tail = tail[1:]
    return head + tail


class AdminChatRequest(BaseModel):
    message: str
    session_id: str | None = None
    provider: str = "groq"  # "groq" or "xai" — see admin_ai.providers.PROVIDERS


class AdminChatResponse(BaseModel):
    reply: str
    session_id: str
    provider: str


@router.get("/providers")
async def get_providers(_: User = Depends(require_staff)):
    return provider_status()


@router.post("", response_model=AdminChatResponse)
async def admin_chat(
    payload: AdminChatRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_staff),
):
    return await _converse(db, current_user, payload.message, payload.session_id, payload.provider,
                           payload.message, payload.message, None)


@router.post("/attach", response_model=AdminChatResponse)
async def admin_chat_attach(
    message: str = Form(""),
    session_id: str | None = Form(None),
    provider: str = Form("gemini"),
    files: list[UploadFile] = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_staff),
):
    """Chat with photos, a voice note or files attached (see admin_ai.attachments)."""
    if len(files) > attachments.MAX_FILES:
        raise HTTPException(status_code=400, detail=f"Attach up to {attachments.MAX_FILES} things at a time.")
    raw = [(f.filename or "file", await f.read(attachments.MAX_FILE_BYTES + 1)) for f in files]
    parsed = await attachments.read(raw)
    content, stored = attachments.build(message, parsed)
    return await _converse(db, current_user, message, session_id, provider, content, stored, parsed)


async def _converse(db, current_user, text, session_id_in, provider_in, content, stored, parsed):
    """One turn of the chat. `content` is what the model gets (text, or text plus photos / audio),
    `stored` is the short text kept in the conversation, `parsed` is None for a plain message."""
    # Read what we need from the signed-in user NOW, as plain values. Any db.rollback()
    # below (a failed action, a failed model call) expires ORM objects, and reading
    # an expired attribute inside async code raises MissingGreenlet.
    uid = current_user.id
    uname = current_user.full_name
    urole = getattr(current_user.role, "value", str(current_user.role))
    provider = provider_in if provider_in in ("groq", "xai", "gemini", "ollama", "mock") else "gemini"
    session_id = session_id_in or str(uuid.uuid4())
    unavailable_note = ""
    if parsed is not None:
        # Photos and voice need a model that can see or hear; documents need any real model.
        senses = attachments.needs_vision_or_hearing(parsed)
        good = ("gemini",) if parsed["audio"] else ("gemini", "xai") if parsed["images"] else ("gemini", "groq", "xai", "ollama")
        if provider not in good or not provider_available(provider):
            fallback = next((p for p in good if provider_available(p)), None)
            if fallback is None:
                raise HTTPException(
                    status_code=400,
                    detail=("Reading photos and voice notes needs Gemini. Add GEMINI_API_KEY on the server first."
                            if senses else "Reading a file needs a real AI model. Set up Gemini, Groq or xAI first."))
            unavailable_note = f"(I used {PROVIDERS[fallback]} for this, because it can read what you sent.)\n\n"
            provider = fallback
    # A provider with no key/endpoint configured would just fail. Fall back to the
    # offline assistant (real data, no key needed) so the chat always answers.
    if provider != "mock" and not provider_available(provider):
        label = {"gemini": "Gemini", "groq": "Groq", "xai": "xAI Grok", "ollama": "The local model"}.get(provider, provider)
        key = {"gemini": "GEMINI_API_KEY", "groq": "GROQ_API_KEY", "xai": "XAI_API_KEY"}.get(provider)
        unavailable_note = (f"({label} isn't set up on this server"
                            + (f" — add {key} in the backend's environment settings (Render → Environment) and redeploy" if key else "")
                            + ", so I answered from your system's data.)\n\n")
        provider = "mock"

    history = await redis_get(_session_key(session_id))
    if not history:
        # New conversation — load what's been learned about this user
        # before their first message even gets a reply, not just for
        # returning sessions. This is what makes memory actually visible
        # from message one, not just something that accumulates silently.
        #
        # Wrapped defensively: if the admin_ai_memories table doesn't
        # exist yet on this database (e.g. migration 011 hasn't been run
        # here — easy to miss on a separate production database from the
        # one you tested locally), this used to crash the ENTIRE request
        # with a bare, unhelpful 500 before the try block below even
        # started — the assistant couldn't even say "hi" back. Now it
        # degrades to "no memories yet" and logs the real problem
        # server-side instead of taking the whole conversation down.
        try:
            memories = await get_memories(db, uid)
        except Exception:
            logger.exception("Couldn't load AI memories for user %s — continuing without them", uid)
            # Without this the failed statement leaves the transaction aborted,
            # and every query the assistant runs next fails with
            # "current transaction is aborted" — taking the whole reply down.
            await db.rollback()
            memories = []
        history = [{"role": "system", "content": _build_system_prompt(memories, uname, urole)}]
    history.append({"role": "user", "content": content})
    turn = history[-1]

    # Clear, unambiguous commands ("add 3 units to PTX-B004", "what's running low")
    # are answered instantly from the database; everything open-ended or
    # conversational goes to the AI model below. Never when something is attached.
    fast_text = None
    if provider != "mock" and parsed is None:
        try:
            fast_text = await fast_reply(text, db, uid)
        except Exception:  # noqa: BLE001 - never let the shortcut break the chat
            logger.exception("fast path failed for user %s", uid)
            await db.rollback()
            fast_text = None

    try:
        if fast_text is not None:
            reply_text = fast_text
            history.append({"role": "assistant", "content": reply_text})
        elif provider == "mock":
            # No LLM call at all — see mock_engine's own docstring for why.
            # History is still recorded so switching providers mid-session
            # doesn't lose context, but the mock engine itself is
            # stateless/rule-based per message, not a conversation.
            reply_text = await run_mock(text, db, uid)
            history.append({"role": "assistant", "content": reply_text})
        else:
            reply_text = await _run_admin_chat_loop(history, db, provider, uid)
    except HTTPException:
        raise
    except Exception as exc:
        if parsed is not None:
            # The offline assistant can't read a photo or a voice note, so say what went wrong.
            logger.exception("Admin AI attachment error for session %s (user %s)", session_id, uid)
            raise HTTPException(status_code=502, detail=f"The AI model couldn't read that — {describe_model_error(exc)}. Please try again.") from exc
        # The chosen model failed (retired model, quota, outage). Answer from live data
        # with the offline assistant instead of showing the user a raw error.
        logger.exception("Admin AI error for session %s (user %s)", session_id, uid)
        try:
            await db.rollback()
            reply_text = (f"(The AI model couldn't answer — {describe_model_error(exc)}. I answered from your system's data instead.)\n\n"
                          + await run_mock(text, db, uid))
            history.append({"role": "assistant", "content": reply_text})
            provider = "mock"
        except Exception:
            raise HTTPException(status_code=502, detail=f"admin_ai_error: {exc}") from exc

    # Keep a short note of what was attached, never the photo or the sound itself.
    turn["content"] = stored
    await redis_set(_session_key(session_id), _trim_history(history), ttl=SESSION_TTL)
    return AdminChatResponse(reply=unavailable_note + reply_text, session_id=session_id, provider=provider)


async def _run_admin_chat_loop(history: list[dict], db: AsyncSession, provider: str, user_id: str) -> str:
    for _ in range(MAX_TOOL_HOPS):
        message = await create_completion(provider, history, tools=TOOL_SCHEMAS)
        tool_calls = message.get("tool_calls")

        if not tool_calls:
            reply = message.get("content") or "I don't have anything to add on that."
            history.append({"role": "assistant", "content": reply})
            return reply

        history.append({
            "role": "assistant", "content": message.get("content"),
            # Keep every field the model sent (Gemini 3 attaches a thought signature in
            # extra_content that it needs back on the next turn).
            "tool_calls": [{**tc, "type": "function"} for tc in tool_calls],
        })

        for tc in tool_calls:
            name = tc["function"]["name"]
            try:
                args = json.loads(tc["function"]["arguments"] or "{}")
            except json.JSONDecodeError:
                args = {}

            impl = TOOL_IMPLEMENTATIONS.get(name)
            if not impl:
                result = {"error": f"Unknown tool '{name}'"}
            else:
                try:
                    # Tools that need a DB session or the current user's id
                    # declare `db`/`user_id` as parameters (see
                    # admin_ai.tools) — the two web-search placeholders
                    # declare neither, so this only passes what each
                    # implementation actually asks for. user_id is NEVER
                    # taken from the model's own arguments — always the
                    # authenticated caller's real id, so the assistant can
                    # never be tricked into saving a memory against, or
                    # reading data scoped to, a different user.
                    sig = inspect.signature(impl)
                    call_kwargs = dict(args)
                    if "db" in sig.parameters:
                        call_kwargs["db"] = db
                    if "user_id" in sig.parameters:
                        call_kwargs["user_id"] = user_id
                    result = await impl(**call_kwargs)
                except Exception as exc:
                    logger.exception("Admin AI tool '%s' failed", name)
                    result = {"error": str(exc)}

            payload_text = json.dumps(result, default=str)
            if len(payload_text) > MAX_TOOL_RESULT_CHARS:
                payload_text = payload_text[:MAX_TOOL_RESULT_CHARS] + ' …(truncated — ask a narrower question for the rest)'
            history.append({"role": "tool", "tool_call_id": tc["id"], "content": payload_text})

    # Ran out of hops — surface whatever the model last said rather than a dead end.
    fallback = "I wasn't able to finish that in the allotted steps — try breaking the request into smaller parts."
    history.append({"role": "assistant", "content": fallback})
    return fallback


@router.post("/extract-invoice")
async def extract_invoice(
    file: UploadFile = File(...),
    provider: str = Form("groq"),
    auto_create: bool = Form(False),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_staff),
):
    """Upload a PDF invoice/quote from a supplier and get back a list of
    parts it mentions, ready to add to the catalogue. Preview-only by
    default (auto_create=False) — set auto_create=true to create every
    extracted line directly as a product, no review step.
    """
    uid = current_user.id
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(
            status_code=400,
            detail="Only PDF invoices are supported right now — image OCR needs a vision-capable model "
                   "and isn't wired up yet. Export or scan the invoice to PDF first.",
        )

    import pdfplumber

    raw = await file.read()
    try:
        with pdfplumber.open(io.BytesIO(raw)) as pdf:
            text = "\n".join(page.extract_text() or "" for page in pdf.pages)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Couldn't read that PDF: {exc}")

    if not text.strip():
        raise HTTPException(status_code=422, detail="No readable text found in that PDF — it may be a scanned image with no text layer.")

    extraction_prompt = (
        "Extract every distinct part/product line from this invoice text. "
        "Respond with ONLY a JSON array, no other text, of objects shaped like: "
        '{"name": str, "part_number": str or null, "sku": str, "price_kes": number, "quantity": number}. '
        "Make up a short SKU from the name if none is given (e.g. 'HYD-VALVE-001'). "
        "If a price genuinely isn't stated for a line, use 0 for price_kes.\n\n"
        f"INVOICE TEXT:\n{text[:6000]}"
    )
    if provider == "mock" or provider not in ("groq", "xai", "gemini", "ollama"):
        raise HTTPException(
            status_code=400,
            detail="Reading an invoice and pulling out part names/prices needs a real AI model — "
                   "offline mode can't do this. Switch to Gemini, Groq, xAI Grok, or a local model in the assistant's model picker first.",
        )
    message = await create_completion(provider, [{"role": "user", "content": extraction_prompt}])
    raw_content = message.get("content") or "[]"

    try:
        start, end = raw_content.index("["), raw_content.rindex("]") + 1
        parts = json.loads(raw_content[start:end])
    except (ValueError, json.JSONDecodeError):
        raise HTTPException(status_code=502, detail="The AI's response couldn't be parsed as a part list — try again.")

    if not auto_create:
        return {"preview": parts, "created": False, "count": len(parts)}

    created, errors = [], []
    for p in parts:
        try:
            result = await add_product(
                db, name=p.get("name", "Unnamed part"), sku=p.get("sku") or f"AI-{uuid.uuid4().hex[:8]}",
                price_kes=p.get("price_kes", 0), part_number=p.get("part_number"), user_id=uid,
            )
            (errors if "error" in result else created).append(result)
        except Exception as exc:
            errors.append({"name": p.get("name"), "error": str(exc)})

    return {"created_products": created, "errors": errors, "created": True, "count": len(created)}
