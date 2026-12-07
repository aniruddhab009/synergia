"""Python checks bytes the browser sends (plan §9.3, the tamper demonstration): a run's verification files, as
stored or edited in the browser's in-memory copy. Nothing is written; the run on disk is never touched."""
from __future__ import annotations

import base64
import binascii

from fastapi import APIRouter
from starlette.exceptions import HTTPException

from synergia.runs import check_bundle

from .. import views
from ..schemas import ApiError, Verification, VerifyBundle

router = APIRouter(prefix="/api", tags=["runs"], responses={422: {"model": ApiError}})


@router.post("/verify", response_model=Verification)
def verify_bundle(bundle: VerifyBundle) -> dict:
    """`synergia verify` over exactly the bytes sent: the same checks, the same lines, plus the signed-records and
    award verdicts. A file left out is checked as missing."""
    files: dict[str, bytes] = {}
    for name, text in bundle.files.items():
        try:
            files[name] = base64.b64decode(text, validate=True)
        except (binascii.Error, ValueError):
            raise HTTPException(422, {"code": "invalid_request", "field": f"files.{name}",
                                      "message": f"{name} is not base64."}) from None
    return views.verification(check_bundle(files, where="the sent copy"))
