"""What the API takes and gives for the set-ups of the analyst."""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Annotated, Self

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, field_validator, model_validator

from app.agents import toolkit
from app.utils.plain_text import without_control_characters

# The instructions go into three requests to the model, and the report's request has little room
# beside the computed results. This length costs it about 300 tokens of them.
INSTRUCTIONS_MAX = 1200
NAME_MAX = 80


def _name(value: object) -> object:
    """A name on one line. Its length is checked here, so that the refusal is a sentence for a person."""
    if not isinstance(value, str):
        return value
    name = " ".join(without_control_characters(value).split())
    if not name:
        raise ValueError("Give the set-up a name.")
    if len(name) > NAME_MAX:
        raise ValueError(f"The name of a set-up has at most {NAME_MAX} characters.")
    return name


def _lines(value: object) -> object:
    """A text with its lines kept, and without control characters, trailing blanks or runs of empty lines."""
    if not isinstance(value, str):
        return value
    text = without_control_characters(value.replace("\r\n", "\n").replace("\r", "\n"), keep="\n")
    text = "\n".join(line.rstrip() for line in text.split("\n"))
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if len(text) > INSTRUCTIONS_MAX:
        raise ValueError(f"Instructions have at most {INSTRUCTIONS_MAX} characters. These have {len(text)}.")
    return text


SetupName = Annotated[str, BeforeValidator(_name), StringConstraints(min_length=1, max_length=NAME_MAX)]
Instructions = Annotated[str, BeforeValidator(_lines), StringConstraints(max_length=INSTRUCTIONS_MAX)]


class SetupRequest(BaseModel):
    """A set-up as a whole: creating one and changing one send the same fields."""

    model_config = ConfigDict(extra="forbid")

    name: SetupName
    instructions: Instructions = ""
    tools: list[str] | None = Field(default=None, max_length=64, description="None allows every tool.")
    max_rounds: int | None = Field(default=None, ge=1, description="None means the limit of the server.")
    max_tool_calls: int | None = Field(default=None, ge=1, description="None means the limit of the server.")

    @field_validator("tools")
    @classmethod
    def _known_tools(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        unknown = sorted({name for name in value if name not in toolkit.TOOLS})
        if unknown:
            raise ValueError(f"Unknown tool: {', '.join(unknown)}.")
        chosen = [name for name in toolkit.TOOLS if name in value]
        if not chosen:
            raise ValueError("Choose at least one tool, or allow all of them.")
        return None if len(chosen) == len(toolkit.TOOLS) else chosen

    @model_validator(mode="after")
    def _says_something(self) -> Self:
        if not (self.instructions or self.tools or self.max_rounds or self.max_tool_calls):
            raise ValueError("A set-up needs instructions, a choice of tools or a limit.")
        return self


class SetupOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    instructions: str
    tools: list[str] | None
    max_rounds: int | None
    max_tool_calls: int | None
    created_at: datetime
    updated_at: datetime


class SetupList(BaseModel):
    items: list[SetupOut]
    total: int


class SetupUse(BaseModel):
    workflow_id: uuid.UUID
    name: str
    in_draft: bool
    in_published: bool = Field(description="Whether the published version, which runs use, has a step with it.")


class SetupUses(BaseModel):
    workflows: list[SetupUse] = Field(description="The owner's workflows that have a step with this set-up.")


class ToolChoice(BaseModel):
    name: str
    title: str
    description: str


class SetupOptions(BaseModel):
    """What a form for a set-up may offer on this server."""

    tools: list[ToolChoice]
    max_rounds: int
    max_tool_calls: int
    instructions_max: int
    max_setups: int
