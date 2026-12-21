"""Offline FastAPI contract tests. No real API key/network required."""
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main

PNG = b"\x89PNG\r\n\x1a\n" + b"sample-image"

@pytest.fixture(autouse=True)
def fake_key(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "fake-test-key")

@pytest.mark.parametrize("mode", ["security", "architecture", "performance", "wireframe"])
def test_analysis_modes(monkeypatch, mode):
    seen = {}
    async def fake_generate(*, prompt, data, mime_type, key, mode):
        seen.update(prompt=prompt, data=data, mime_type=mime_type, key=key, mode=mode)
        code = "export default function UI(){return <div />;}" if mode == "wireframe" else None
        return json.dumps({"summary": "Finished", "findings": [], "generated_code": code})
    monkeypatch.setattr(main, "call_gemini", fake_generate)
    with TestClient(main.app) as client:
        response = client.post("/analyze", data={"mode": mode}, files={"file": ("screenshot.png", PNG, "image/png")})
    assert response.status_code == 200
    assert response.json()["mode"] == mode
    assert response.json()["summary"] == "Finished"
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
