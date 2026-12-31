from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, UTCDateTime, utcnow


class AnalystSetup(Base):
    """What a person tells the analyst once and then chooses for an analysis: wording, tools and limits."""

    __tablename__ = "analyst_setups"
    __table_args__ = (Index("ix_analyst_setups_user_name", "user_id", "name"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(80))
    instructions: Mapped[str] = mapped_column(Text, default="")
    # The tools the analyst may use. None: all of them.
    tools: Mapped[list[Any] | None] = mapped_column(default=None)
    # Limits below those of the server. None: the server's.
    max_rounds: Mapped[int | None] = mapped_column(Integer, default=None)
    max_tool_calls: Mapped[int | None] = mapped_column(Integer, default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
