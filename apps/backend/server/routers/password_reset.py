"""Forgotten password: ask for a link, read it, set a new password.

Mounted under ``/auth/password-reset``; the three routes are public (listed
in ``PUBLIC_PATHS``) and rate-limited, as sign-in is. ``request`` always
answers 202 with the same body, whether or not the address has an account,
and the account is looked up and the email sent after the answer: neither
the answer nor its timing tells which addresses exist. A platform admin issues a link for an account
with ``POST /admin/users/{id}/password-reset`` (``routers/admin/users.py``).
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from server.auth.local import LocalAuthError
from server.auth.password_reset import (
    PasswordResetError,
    build_reset_link,
    confirm_reset,
    lookup_reset,
    request_reset,
    ttl,
)
from server.config import get_settings
from server.db.engine import get_db, get_session_factory
from server.ratelimit import limiter
from server.schemas import (
    PasswordResetConfirm,
    PasswordResetLookup,
    PasswordResetRequest,
)
from server.services.email import EmailError, send_password_reset_email
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth/password-reset", tags=["auth"])

#: The one answer of ``request``, whatever happened.
REQUESTED = {"requested": True}


def _ip(request: Request) -> str | None:
    return request.client.host if request.client else None


async def _send(to_email: str, link: str, minutes: int) -> None:
    try:
        await send_password_reset_email(to_email, link, minutes)
    except EmailError:
        # Logged by the sender, without the link; the answer was already given.
        pass


async def _issue_and_send(email: str, ip: str | None) -> None:
    """After the answer: the link for ``email``'s account, if it has one."""
    async with get_session_factory()() as db:
        issued = await request_reset(db, email, ip=ip)
    if issued is not None:
        minutes = int(ttl().total_seconds() // 60)
        await _send(issued.user.email, build_reset_link(issued.token), minutes)


@router.post("/request", status_code=202)
@limiter.limit("5/minute")
async def request_password_reset(
    request: Request,
    body: PasswordResetRequest,
    background: BackgroundTasks,
) -> dict:
    if get_settings().email_enabled:
        background.add_task(_issue_and_send, str(body.email), _ip(request))
    # Without email nothing could reach the person: an administrator issues
    # the link.
    return REQUESTED


@router.post("/lookup")
@limiter.limit("10/minute")
async def lookup_password_reset(
    request: Request,
    body: PasswordResetLookup,
    db: AsyncSession = Depends(get_db),
) -> dict:
    try:
        email = await lookup_reset(db, body.token)
    except PasswordResetError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return {"email": email}


@router.post("/confirm")
@limiter.limit("5/minute")
async def confirm_password_reset(
    request: Request,
    body: PasswordResetConfirm,
    db: AsyncSession = Depends(get_db),
) -> dict:
    try:
        await confirm_reset(db, body.token, body.new_password, ip=_ip(request))
    except PasswordResetError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except LocalAuthError as e:
        # The password policy: the link stays usable for another try.
        raise HTTPException(status_code=400, detail=str(e))
    return {"reset": True}
