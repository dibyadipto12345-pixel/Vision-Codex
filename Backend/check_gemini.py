"""Verify model availability and optionally test all four modes with a real screenshot."""
import argparse
import asyncio
import json
import mimetypes
import sys
from pathlib import Path
from google import genai
from main import MODELS, AnalysisResponse, PROMPTS, call_gemini, detect_image_type, get_api_key

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", type=Path, help="Optional screenshot for four live AI calls (may incur charges)")
    parser.add_argument("--model", choices=MODELS, default=MODELS[0], help="Test a single model without fallback")
    args = parser.parse_args()
    key = get_api_key()
    if not key:
        print("Set GEMINI_API_KEY in untracked .env or hosting environment", file=sys.stderr)
        return 2
    try:
        with genai.Client(api_key=key) as client:
            available = [m.name for m in client.models.list()]
    except Exception as exc:
        print(f"Could not list models: {type(exc).__name__}", file=sys.stderr)
        return 1
    if not any(n and n.rsplit("/", 1)[-1] == args.model for n in available):
        print(f"Model {args.model} not in the accessible model catalog. Configured models found:", file=sys.stderr)
        for name in available:
            if name and name.rsplit("/", 1)[-1] in MODELS: print(" -", name)
        return 1
    print("Model available:", args.model)
    if not args.image:
        print("Pass --image path/to/screenshot.png to smoke-test all four modes.")
        return 0
    try:
        image = args.image.read_bytes()
    except OSError:
        print("Cannot read image", file=sys.stderr)
        return 2
    mime = mimetypes.guess_type(args.image.name)[0]
    if not mime or detect_image_type(image) != mime or len(image) > 8 * 1024 * 1024:
        print("Invalid PNG, JPEG or WebP or file exceeds 8 MB", file=sys.stderr)
        return 2
    for mode in ("security", "architecture", "performance", "wireframe"):
        try:
            text = asyncio.run(call_gemini(
                prompt=PROMPTS[mode], data=image, mime_type=mime, key=key,
                mode=mode, models=(args.model,)))
            parsed = AnalysisResponse.model_validate({**json.loads(text), "mode": mode})
            if mode == "wireframe" and not parsed.generated_code:
                raise ValueError("Missing generated code")
        except Exception as exc:
            print(f"FAIL {mode}: {type(exc).__name__}", file=sys.stderr)
            return 1
        print(f"PASS {mode}: {len(parsed.findings)} findings")
    print("All four modes passed their live smoke test")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
