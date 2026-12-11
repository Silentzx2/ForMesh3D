import asyncio

import pytest
from fastapi import HTTPException

from backend.api.routers import system


class _Scheduler:
    async def get_job_status(self, job_id):
        return None


@pytest.mark.parametrize(
    "handler,args",
    [
        (system.get_job_result_info, ("job_missing",)),
        (system.download_candidate_mesh, ("job_missing", 0)),
        (system.download_candidate_thumbnail, ("job_missing", 0)),
    ],
)
def test_job_routes_accept_request_param(monkeypatch, handler, args):
    """Routes calling get_scheduler(request) must declare request, else NameError -> 500."""
    async def fake_scheduler(request):
        return _Scheduler()

    monkeypatch.setattr(system, "get_scheduler", fake_scheduler)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(handler(*args, request=None, _=True))
    assert exc.value.status_code == 404
    assert "Job not found" in str(exc.value.detail)
