from __future__ import annotations

import uuid

from fastapi import APIRouter, status

from app.api.deps import CurrentUser, DbSession
from app.schemas.setup import SetupList, SetupOptions, SetupOut, SetupRequest
from app.services import setup_service

router = APIRouter(prefix="/setups", tags=["setups"])


@router.get("", response_model=SetupList)
def list_setups(user: CurrentUser, db: DbSession) -> SetupList:
    rows = setup_service.list_setups(db, user.id)
    return SetupList(items=[SetupOut.model_validate(row) for row in rows], total=len(rows))


@router.post("", response_model=SetupOut, status_code=status.HTTP_201_CREATED)
def create_setup(payload: SetupRequest, user: CurrentUser, db: DbSession) -> SetupOut:
    """Save what the analyst should keep to: instructions, the tools it may use, and limits below the server's."""
    return SetupOut.model_validate(setup_service.create_setup(db, user.id, payload))


@router.get("/options", response_model=SetupOptions)
def setup_options(_user: CurrentUser) -> SetupOptions:
    """The tools and the limits of this server, for a form."""
    return setup_service.options()


@router.get("/{setup_id}", response_model=SetupOut)
def get_setup(setup_id: uuid.UUID, user: CurrentUser, db: DbSession) -> SetupOut:
    return SetupOut.model_validate(setup_service.get_setup(db, user.id, setup_id))


@router.put("/{setup_id}", response_model=SetupOut)
def change_setup(setup_id: uuid.UUID, payload: SetupRequest, user: CurrentUser, db: DbSession) -> SetupOut:
    """Replace a set-up as a whole. Analyses that were started with it keep the copy they took."""
    setup = setup_service.get_setup(db, user.id, setup_id)
    return SetupOut.model_validate(setup_service.change_setup(db, setup, payload))


@router.delete("/{setup_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_setup(setup_id: uuid.UUID, user: CurrentUser, db: DbSession) -> None:
    setup_service.delete_setup(db, setup_service.get_setup(db, user.id, setup_id))
