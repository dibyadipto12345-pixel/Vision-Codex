"""Offline FastAPI contract tests. No real API key/network required."""
import json
from io import BytesIO
from PIL import Image
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main
import check_gemini

def make_png(width=8, height=8):
    output = BytesIO()
    Image.new("RGB", (width, height), "white").save(output, format="PNG")
    return output.getvalue()

PNG = make_png()

@pytest.fixture(autouse=True)
def fake_key(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "fake-test-key")
    # Do not let independent cases share request budgets or in-flight counts.
    monkeypatch.setattr(main, "analysis_gate", main.AnalysisGate(
        limit=main.RATE_LIMIT_REQUESTS,
        window_seconds=main.RATE_LIMIT_WINDOW_SECONDS,
        max_concurrent=main.MAX_CONCURRENT_ANALYSES,
    ))

@pytest.mark.parametrize("mode", ["security", "architecture", "performance", "wireframe"])
def test_analysis_modes(monkeypatch, mode):
    seen = {}
    async def fake_generate(*, prompt, data, mime_type, key, mode):
        seen.update(prompt=prompt, data=data, mime_type=mime_type, key=key, mode=mode)
        code = "export default function UI(){return <div />;}" if mode == "wireframe" else "print(123)"
        return json.dumps({"summary": "Finished", "findings": [], "generated_code": code})
    monkeypatch.setattr(main, "call_gemini", fake_generate)
    with TestClient(main.app) as client:
        response = client.post("/analyze", data={"mode": mode}, files={"file": ("screenshot.png", PNG, "image/png")})
    assert response.status_code == 200
    assert response.json()["mode"] == mode
    assert response.json()["summary"] == "Finished"
    if mode == "wireframe":
        assert response.json()["generated_code"].startswith("export default")
    else:
        assert response.json()["generated_code"] is None
    assert seen["mime_type"] == "image/png"
    assert seen["data"] == PNG
    assert seen["key"] == "fake-test-key"
    assert seen["mode"] == mode
    assert main.PROMPTS[mode] in seen["prompt"]

@pytest.mark.parametrize("content,mime,status", [
    (b"", "image/png", 400),
    (b"not-an-image", "image/png", 400),
    (PNG, "text/plain", 400),
    (PNG, "image/jpeg", 400),
    (PNG + b"x" * (8 * 1024 * 1024 + 1), "image/png", 413),
])
def test_bad_upload(content, mime, status):
    with TestClient(main.app) as client:
        response = client.post("/analyze", data={"mode":"security"}, files={"file":("x.png",content,mime)})
    assert response.status_code == status

@pytest.mark.parametrize("content,mime", [
    (b"\x89PNG\r\n\x1a\n" + b"truncated", "image/png"),
    (b"\xff\xd8\xff" + b"truncated", "image/jpeg"),
])
def test_corrupt_image_with_valid_magic_is_rejected(monkeypatch, content, mime):
    generate = AsyncMock()
    monkeypatch.setattr(main, "call_gemini", generate)
    with TestClient(main.app) as client:
        response = client.post("/analyze", data={"mode": "security"},
                               files={"file": ("broken.png", content, mime)})
    assert response.status_code == 400
    assert "corrupt" in response.json()["detail"].lower()
    generate.assert_not_awaited()


def test_image_exceeds_pixel_limit_without_gemini(monkeypatch):
    # A small, highly compressed PNG can still expand beyond safe decode limits.
    monkeypatch.setattr(main, "MAX_IMAGE_PIXELS", 32)
    generate = AsyncMock()
    monkeypatch.setattr(main, "call_gemini", generate)
    with TestClient(main.app) as client:
        response = client.post("/analyze", data={"mode": "security"},
                               files={"file": ("large.png", make_png(8, 8), "image/png")})
    assert response.status_code == 400
    generate.assert_not_awaited()


def test_unconfigured_key(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY")
    with TestClient(main.app) as client:
        assert client.get("/health").json()["gemini_ready"] is False
        assert client.post("/analyze", data={"mode":"security"},files={"file":("x.png",PNG,"image/png")}).status_code == 503

@pytest.mark.parametrize("invalid", [
    "not-json",
    '{"summary":"OK","findings":null}',
    '{"summary":"OK","findings":[{"severity":"NOT_REAL","title":"X","explanation":"X"}]}',
])
def test_invalid_model_response_not_success(monkeypatch, invalid):
    async def fake(**kwargs): return invalid
    monkeypatch.setattr(main, "call_gemini", fake)
    with TestClient(main.app) as client:
        assert client.post("/analyze",data={"mode":"security"},files={"file":("x.png",PNG,"image/png")}).status_code == 502

def test_cors():
    with TestClient(main.app) as client:
        result = client.options("/analyze", headers={
            "Origin":"https://dibyadipto12345-pixel.github.io", "Access-Control-Request-Method":"POST"
        })
    assert result.headers.get("access-control-allow-origin") == "https://dibyadipto12345-pixel.github.io"
    assert result.headers.get("access-control-allow-credentials") != "true"


@pytest.mark.parametrize("codes, expected_status, attempts", [
    ([], 200, 1),
    ([429], 200, 2),
    ([503, 429], 200, 3),
    ([504, 503], 200, 3),
    ([429, 429, 429], 429, 3),
    ([503, 503, 503], 503, 3),
    ([403], 502, 1),
    ([400], 502, 1),
])
def test_model_routing(monkeypatch, caplog, codes, expected_status, attempts):
    from google.genai import errors, types
    models = ["gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-3.8-flash"]
    failures = [errors.APIError(code, {"error": {"message": "private-details"}}) for code in codes]
    result = SimpleNamespace(text=json.dumps({
        "summary": "Dashboard", "findings": [], "generated_code": "export default () => <main />"
    }))
    generate = AsyncMock(side_effect=[*failures, result])
    factory = MagicMock()
    factory.return_value.aio.__aenter__.return_value.models.generate_content = generate
    monkeypatch.setattr(main.genai, "Client", factory)
    with TestClient(main.app) as client:
        response = client.post("/analyze", data={"mode": "wireframe"},
                               files={"file": ("ui.png", PNG, "image/png")})
    assert response.status_code == expected_status
    assert "private-details" not in caplog.text + response.text
    assert "fake-test-key" not in caplog.text + response.text
    assert factory.call_args.kwargs["http_options"].retry_options.attempts == 1
    calls = [call.kwargs for call in generate.await_args_list]
    assert [call["model"] for call in calls] == models[:attempts]
    for call in calls:
        assert call["contents"][1].inline_data.data == PNG
        assert call["config"].response_schema is main.WireframePayload
    assert calls[0]["config"].temperature is None
    assert calls[0]["config"].thinking_config.thinking_level == types.ThinkingLevel.MEDIUM
    if expected_status == 200:
        assert response.json()["generated_code"].startswith("export default")


def test_model_checker_does_not_hide_failure_with_backup(monkeypatch, tmp_path):
    image = tmp_path / "test.png"
    image.write_bytes(PNG)
    model = "gemini-3.5-flash-lite"
    monkeypatch.setattr(sys, "argv", ["check_gemini.py", "--model", model, "--image", str(image)])
    factory = MagicMock()
    factory.return_value.__enter__.return_value.models.list.return_value = [
        SimpleNamespace(name="models/" + model)
    ]
    monkeypatch.setattr(check_gemini.genai, "Client", factory)
    call = AsyncMock(side_effect=TimeoutError())
    monkeypatch.setattr(check_gemini, "call_gemini", call)
    assert check_gemini.main() == 1
    assert call.await_args.kwargs["models"] == (model,)


def test_sliding_window_gate_and_concurrency():
    gate = main.AnalysisGate(limit=2, window_seconds=60, max_concurrent=1)
    assert gate.reserve("client-a", now=100) == (None, 0)
    assert gate.reserve("client-b", now=101) == (503, 2)
    gate.release()
    assert gate.reserve("client-a", now=102) == (None, 0)
    gate.release()
    assert gate.reserve("client-a", now=103) == (429, 57)
    assert gate.reserve("client-b", now=103) == (None, 0)
    gate.release()
    assert gate.reserve("client-a", now=161) == (None, 0)
    gate.release()


def test_rate_limited_request_rejected_before_model_and_ignores_forged_ip(monkeypatch):
    monkeypatch.setattr(main, "analysis_gate", main.AnalysisGate(
        limit=2, window_seconds=600, max_concurrent=2
    ))
    model = AsyncMock(return_value=json.dumps({"summary": "Done", "findings": []}))
    monkeypatch.setattr(main, "call_gemini", model)
    with TestClient(main.app) as client:
        for index in range(2):
            response = client.post("/analyze", data={"mode": "security"},
                                   files={"file": ("valid.png", PNG, "image/png")},
                                   headers={"X-Forwarded-For": f"10.0.0.{index}"})
            assert response.status_code == 200
        response = client.post("/analyze", data={"mode": "security"},
                               files={"file": ("valid.png", PNG, "image/png")},
                               headers={"X-Forwarded-For": "10.0.0.200"})
        assert response.status_code == 429
        assert int(response.headers["Retry-After"]) > 0
    assert model.await_count == 2


def test_invalid_upload_does_not_spend_client_quota(monkeypatch):
    monkeypatch.setattr(main, "analysis_gate", main.AnalysisGate(
        limit=1, window_seconds=600, max_concurrent=1
    ))
    model = AsyncMock(return_value=json.dumps({"summary": "Done", "findings": []}))
    monkeypatch.setattr(main, "call_gemini", model)
    with TestClient(main.app) as client:
        invalid = client.post("/analyze", data={"mode": "security"},
                              files={"file": ("invalid.png", b"invalid", "image/png")})
        assert invalid.status_code == 400
        valid = client.post("/analyze", data={"mode": "security"},
                            files={"file": ("valid.png", PNG, "image/png")})
        assert valid.status_code == 200
    model.assert_awaited_once()


def test_request_timeout_frees_slot_and_sets_retry_after(monkeypatch):
    import asyncio

    monkeypatch.setattr(main, "analysis_gate", main.AnalysisGate(
        limit=3, window_seconds=600, max_concurrent=1
    ))
    monkeypatch.setattr(main, "TIMEOUT_MS", 10)

    async def too_slow(**kwargs):
        await asyncio.sleep(0.1)

    monkeypatch.setattr(main, "call_gemini", too_slow)
    with TestClient(main.app) as client:
        timed_out = client.post("/analyze", data={"mode": "security"},
                                files={"file": ("valid.png", PNG, "image/png")})
        assert timed_out.status_code == 503
        assert timed_out.headers["Retry-After"] == "10"

        async def succeeds(**kwargs):
            return json.dumps({"summary": "Done", "findings": []})

        monkeypatch.setattr(main, "call_gemini", succeeds)
        retry = client.post("/analyze", data={"mode": "security"},
                             files={"file": ("valid.png", PNG, "image/png")})
        assert retry.status_code == 200



@pytest.mark.parametrize("coordinates,expected", [
    ([100, 200, 700, 900], [100, 200, 700, 900]),
    ([0, 0, 1000, 1000], [0, 0, 1000, 1000]),
    ([200, 200, 100, 900], None),
    ([-5, 200, 200, 900], None),
    ([0, 0, 1001, 1000], None),
    ([20, 30, 40], None),
])
def test_optional_annotation_boxes_do_not_break_review(monkeypatch, coordinates, expected):
    payload = {
        "summary": "Issue found",
        "findings": [{"severity": "MEDIUM", "title": "Visible flaw",
                      "explanation": "Shown in image", "bbox": coordinates}]
    }
    async def mocked_model(**kwargs):
        assert "ORIGINAL IMAGE" in kwargs["prompt"]
        return json.dumps(payload)
    monkeypatch.setattr(main, "call_gemini", mocked_model)
    with TestClient(main.app) as client:
        response = client.post("/analyze", data={"mode": "security"},
                               files={"file": ("code.png", PNG, "image/png")})
    assert response.status_code == 200
    assert response.json()["findings"][0]["bbox"] == expected


def test_wireframe_does_not_request_annotation_boxes(monkeypatch):
    async def mocked_model(**kwargs):
        assert "ORIGINAL IMAGE" not in kwargs["prompt"]
        return json.dumps({"summary": "UI generated", "findings": [],
                           "generated_code": "export default function UI(){return <main />}"})
    monkeypatch.setattr(main, "call_gemini", mocked_model)
    with TestClient(main.app) as client:
        response = client.post("/analyze", data={"mode": "wireframe"},
                               files={"file": ("layout.png", PNG, "image/png")})
    assert response.status_code == 200
    assert "export default" in response.json()["generated_code"]



@pytest.mark.parametrize("box", ["unknown", [True, 0, 10, 10], [0, 0, None, 40]])
def test_invalid_optional_location_preserves_finding(monkeypatch, box):
    payload = {"summary": "Review", "findings": [
        {"severity": "HIGH", "title": "Risk", "explanation": "Evidence", "bbox": box}
    ]}
    monkeypatch.setattr(main, "call_gemini", AsyncMock(return_value=json.dumps(payload)))
    with TestClient(main.app) as client:
        result = client.post("/analyze", data={"mode": "security"},
                             files={"file": ("image.png", PNG, "image/png")})
    assert result.status_code == 200
    assert result.json()["findings"][0]["bbox"] is None
    assert result.headers["cache-control"] == "no-store"


def test_admission_before_multipart_parsing(monkeypatch):
    import threading
    monkeypatch.setattr(main, "upload_slots", threading.BoundedSemaphore(0))
    with TestClient(main.app) as client:
        busy = client.post("/analyze")
        assert busy.status_code == 503
        assert busy.headers["retry-after"] == "2"
        assert client.get("/health").status_code == 200
        assert client.post("/analyze", headers={"content-length": "9000000"}).status_code == 413


def test_blank_summary_is_not_a_clean_review(monkeypatch):
    monkeypatch.setattr(main, "call_gemini", AsyncMock(return_value='{"summary":" ","findings":[]}'))
    with TestClient(main.app) as client:
        result = client.post("/analyze", data={"mode": "security"},
                             files={"file": ("image.png", PNG, "image/png")})
    assert result.status_code == 502
