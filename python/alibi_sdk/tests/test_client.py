import httpx
import pytest
import respx

from alibi_sdk.client import ControlPlaneClient


@pytest.mark.asyncio
@respx.mock
async def test_client_paths():
    client = ControlPlaneClient("http://cp.test")
    respx.post("http://cp.test/api/projects/demo/sessions").mock(
        return_value=httpx.Response(201, json={"id": "sess"})
    )
    respx.post("http://cp.test/api/sessions/sess/steps").mock(
        return_value=httpx.Response(201, json={"id": "st", "order": 1})
    )
    respx.post("http://cp.test/api/projects/demo/runs").mock(
        return_value=httpx.Response(201, json={"id": "run", "status": "running"})
    )
    respx.post("http://cp.test/api/runs/run/steps").mock(
        return_value=httpx.Response(201, json={"id": "run"})
    )
    respx.post("http://cp.test/api/runs/run/finish").mock(
        return_value=httpx.Response(200, json={"id": "run", "status": "passed"})
    )

    session = await client.start_session("demo")
    assert session["id"] == "sess"
    step = await client.upload_step("sess", {"request": {"method": "GET", "path": "/"}})
    assert step["order"] == 1
    run = await client.start_run("demo", case_id="c1")
    assert run["id"] == "run"
    await client.report_step_result("run", {"passed": True, "diffs": []})
    finished = await client.finish_run("run", status="passed")
    assert finished["status"] == "passed"


@pytest.mark.asyncio
@respx.mock
async def test_client_accepts_api_suffix():
    client = ControlPlaneClient("http://cp.test/api")
    respx.get("http://cp.test/api/health").mock(
        return_value=httpx.Response(200, json={"ok": True})
    )
    assert (await client.health())["ok"] is True
