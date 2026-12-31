from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query, Request, Response, status

from app.api.deps import CurrentUser, DbSession, clear_session_cookies
from app.core.config import get_settings
from app.schemas.auth import (
    ChangePasswordRequest,
    DeleteAccountRequest,
    UpdateProfileRequest,
    UsageOut,
    UserOut,
)
from app.schemas.usage import UsageHistoryOut
from app.services import auth_service, usage_history, usage_service

Days = Annotated[int, Query(ge=1, le=usage_history.MAX_DAYS, description="How many days back, today included.")]

router = APIRouter(prefix="/users/me", tags=["users"])


@router.patch("", response_model=UserOut)
def update_profile(payload: UpdateProfileRequest, user: CurrentUser, db: DbSession) -> UserOut:
    user.name = payload.name
    db.commit()
    return UserOut.model_validate(user)


@router.post("/password", status_code=status.HTTP_204_NO_CONTENT)
def change_password(payload: ChangePasswordRequest, request: Request, user: CurrentUser, db: DbSession) -> None:
    """Change the password and sign out every other session."""
    auth_service.change_password(
        db,
        user,
        current_password=payload.current_password,
        new_password=payload.new_password,
        keep_token=request.cookies.get(get_settings().session_cookie_name),
    )


@router.get("/usage", response_model=UsageOut)
def usage(user: CurrentUser, db: DbSession) -> UsageOut:
    """Current usage against the account's limits."""
    return usage_service.account_usage(db, user.id)


@router.get("/usage/history", response_model=UsageHistoryOut)
def usage_history_of_account(
    user: CurrentUser, db: DbSession, days: Days = usage_history.DEFAULT_DAYS
) -> UsageHistoryOut:
    """What the account did in the last days, counted from stored rows. Days are days in UTC."""
    return usage_history.history(db, user.id, days)


@router.get(
    "/usage/history/export",
    responses={200: {"content": {"text/csv": {}}, "description": "One line for each day."}},
)
def export_usage_history(user: CurrentUser, db: DbSession, days: Days = usage_history.DEFAULT_DAYS) -> Response:
    """The days of the usage history as a CSV file."""
    used = usage_history.history(db, user.id, days)
    return Response(
        content=usage_history.as_csv(used),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="usage-{used.first_day}-to-{used.last_day}.csv"'},
    )


@router.post("/delete", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(payload: DeleteAccountRequest, response: Response, user: CurrentUser, db: DbSession) -> None:
    """Permanently delete the account with all datasets, analyses and reports."""
    auth_service.delete_account(db, user, password=payload.password)
    clear_session_cookies(response)
