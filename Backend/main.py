"""Vision Codex image analysis API. Keep Gemini credentials server-side."""
import json
import logging
import os
from pathlib import Path
from typing import Literal, Optional

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from google import genai
from google.genai import types
from pydantic import BaseModel, ValidationError

load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)
logger = logging.getLogger("vision-codex")

MODEL_NAME = os.getenv("GEMINI_MODEL", "gemini-3.8-flash")
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
ALLOWED_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in os.getenv(
        "ALLOWED_ORIGINS",
        "https://dibyadipto12345-pixel.github.io,http://localhost:5500,http://127.0.0.1:5500",
    ).split(",")
    if origin.strip()
]
AnalysisMode = Literal["security", "architecture", "performance", "wireframe"]

app = FastAPI(title="Vision Codex API", version="1.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


class Finding(BaseModel):
    severity: Literal["CRITICAL", "HIGH", "MEDIUM", "LOW", "PERF", "SUGGESTION"]
    title: str
    explanation: str
    recommendation: Optional[str] = None


class AnalysisResponse(BaseModel):
    mode: AnalysisMode
    summary: str
    findings: list[Finding]
    generated_code: Optional[str] = None


PROMPTS = {
    "security": "You are a senior application security engineer. Examine the image, which may show code, architecture, or a flowchart. Report evidence-based security risks and practical mitigations. Do not invent vulnerabilities that are not visible.",
    "architecture": "You are a principal software architect. Examine the image and identify visible architectural flaws, single points of failure, missing redundancy, and design tradeoffs. Avoid unsupported assumptions.",
    "performance": "You are a performance engineer. Examine the image and identify visible performance risks, including excessive queries, cache problems, blocking calls, and inefficient algorithms. Avoid guessing about invisible implementation details.",
    "wireframe": "You are a frontend engineer. Examine the UI sketch and generate a complete React functional component with Tailwind CSS implementing the layout. Put the component source in generated_code.",
}
FORMAT = """Respond ONLY with JSON matching this shape:
{
  "summary": "A concise assessment",
  "findings": [{"severity": "HIGH", "title": "Issue title", "explanation": "Evidence", "recommendation": "Action"}],
  "generated_code": null
}
Valid severity: CRITICAL, HIGH, MEDIUM, LOW, PERF, SUGGESTION.
Return empty findings if no issues. For wireframe mode, generated_code must contain React/Tailwind source; for all other modes set it to null.
Do not claim an image is secure merely because no issues were detected.
"""


def get_api_key() -> str:
    key = os.getenv("GEMINI_API_KEY", "").strip()
    return "" if not key or key.startswith("replace-with") else key


def detect_image_type(raw: bytes) -> Optional[str]:
    """Check actual bytes instead of trusting uploaded Content-Type."""
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    return None


async def call_gemini(*, prompt: str, data: bytes, mime_type: str, key: str) -> str:
    """Nonblocking Gemini call. Replaceable by a mock in offline tests."""
    client = genai.Client(
        api_key=key,
        http_options=types.HttpOptions(timeout=int(os.getenv("GEMINI_TIMEOUT_MS", "90000"))),
    )
    try:
        result = await client.aio.models.generate_content(
            model=MODEL_NAME,
            contents=[prompt, types.Part.from_bytes(data=data, mime_type=mime_type)],
            config=types.GenerateContentConfig(
                temperature=0.1,
                response_mime_type="application/json",
            ),
        )
        if not result.text:
            raise ValueError("Gemini returned no text")
        return result.text
    finally:
        await client.aio.aclose()


@app.get("/")
def root():
    return {"service": "Vision Codex API", "status": "running", "docs": "/docs", "health": "/health"}


@app.get("/health")
def health():
    # Reports configuration only, not live access to the model.
    return {"status": "ok", "model": MODEL_NAME, "gemini_ready": bool(get_api_key())}


@app.post("/analyze", response_model=AnalysisResponse)
async def analyze(file: UploadFile = File(...), mode: AnalysisMode = Form(...)):
    key = get_api_key()
    if not key:
        raise HTTPException(503, "Gemini is not configured on the server")

    declared_type = (file.content_type or "").lower()
    if declared_type not in {"image/png", "image/jpeg", "image/jpg", "image/webp"}:
        raise HTTPException(400, "Supported formats: PNG, JPEG, WebP")

    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if not raw:
        raise HTTPException(400, "Image is empty")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Image exceeds the 8 MB limit")
    actual_type = detect_image_type(raw)
    if actual_type is None or (
        declared_type != actual_type
        and not (declared_type == "image/jpg" and actual_type == "image/jpeg")
    ):
        raise HTTPException(400, "Image data does not match the uploaded file type")

    try:
        raw_text = await call_gemini(
            prompt=PROMPTS[mode] + "\n\n" + FORMAT,
            data=raw,
            mime_type=actual_type,
            key=key,
        )
    except Exception as exc:
        # Log only the exception class and numeric HTTP code. Provider messages may
        # include credentials or uploaded content and must not enter application logs.
        code = getattr(exc, "code", None)
        logger.error("Gemini request failed (mode=%s, error=%s, code=%s)",
                     mode, type(exc).__name__, code if isinstance(code, int) else "n/a")
        raise HTTPException(502, "Gemini request failed; check backend model and API key") from None

    try:
        parsed = json.loads(raw_text.strip())
        response = AnalysisResponse.model_validate({**parsed, "mode": mode})
        if mode == "wireframe" and not response.generated_code:
            raise ValueError("Wireframe mode requires generated code")
        return response
    except (ValueError, ValidationError, TypeError):
        # Bad AI output is an error, never a fake successful/clean analysis.
        logger.warning("Gemini returned invalid JSON or schema (mode=%s)", mode)
        raise HTTPException(502, "Gemini returned an invalid analysis. Please retry") from None


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8080")))
