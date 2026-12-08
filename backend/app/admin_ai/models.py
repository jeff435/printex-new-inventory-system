import uuid
from sqlalchemy import Column, Text, DateTime, ForeignKey, func
from sqlalchemy.dialects.postgresql import UUID
from app.database import Base


def gen_uuid():
    return str(uuid.uuid4())


class AdminAIMemory(Base):
    """A single fact, preference, or habit the assistant has learned about
    how a specific director/secretary/admin likes to work — e.g. "always
    round prices to the nearest 50", "prefers Excel over PDF", "usually
    orders from Nairobi Hydraulics first". Saved explicitly via the
    save_memory tool, or when the user says something like "remember
    that...".

    This is what makes the assistant improve over time instead of starting
    from zero every session — the Redis chat history in admin_ai.router
    expires after an hour and is wiped on restart; this table doesn't.
    Every memory is scoped to the specific user who created it, not shared
    system-wide — what one secretary teaches it doesn't change what the
    assistant says to a director.
    """
    __tablename__ = "admin_ai_memories"

    # UUID(as_uuid=False), like every other model in this app. These were
    # plain String, but migration 011 creates the columns as uuid — so EVERY
    # assistant request died on "operator does not exist: uuid = character
    # varying" (and, because the error was swallowed, left the transaction
    # aborted for whatever ran next).
    id = Column(UUID(as_uuid=False), primary_key=True, default=gen_uuid)
    user_id = Column(UUID(as_uuid=False), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    content = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
