"""Two recorded runs side by side (plan §10): the admission check, then the table."""
from __future__ import annotations

from fastapi import APIRouter, Query, Request
from starlette.exceptions import HTTPException

from ..compare import ADMISSION, FIELDS, compare
from ..schemas import ApiError, Comparison
from .runs import run_dir

router = APIRouter(prefix="/api", tags=["runs"], responses={404: {"model": ApiError}, 422: {"model": ApiError}})


@router.get("/compare", response_model=Comparison)
def compare_runs(request: Request, a: str = Query(description="Run A's ID."), b: str = Query(description="Run B's ID."),
                 intervention: str | None = Query(None, description="The one field declared to differ: one of "
                                                  + ", ".join(FIELDS) + ".")) -> dict:
    """Controlled when only the declared intervention differs; a repeat when nothing does; otherwise
    exploratory, with the fields that stop it from being controlled. Two runs illustrate, they are not evidence."""
    if intervention is not None and intervention not in FIELDS:
        raise HTTPException(422, {"code": "invalid_request", "field": "intervention",
                                  "message": f"{intervention!r} is not a field the admission check reads: "
                                             + ", ".join(label.lower() for _, label in ADMISSION) + "."})
    if a == b:
        raise HTTPException(422, {"code": "invalid_request", "field": "b",
                                  "message": "Choose two different runs to compare."})
    return compare(run_dir(request, a), run_dir(request, b), intervention)
