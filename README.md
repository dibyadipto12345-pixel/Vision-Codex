# Vision Codex

AI-powered visual code review for **Security**, **Architecture**, **Performance**, and **Wireframe → React**. The static frontend is on GitHub Pages; the Python API is hosted separately on Render.

## Reviewing a screenshot

Paste, drop or select a PNG, JPEG or WebP (8 MB and 20 megapixels maximum). Remove private data first. Both analyzers send images through Render to Google Gemini when you click Analyze. Uncheck **Save this review in browser history** to skip local saving for the current page. History stores filenames, review text and generated code without the original image. **Stop waiting** cancels the browser request. The server may still complete it and consume quota.

The API limits concurrent uploads and checks declared request length before parsing multipart data. Configure a request-body limit at the hosting proxy too, especially for chunked uploads.

### First review after inactivity

When you click Analyze, the browser checks `/health` for up to two minutes before uploading. A sleeping Render instance can take time to start. The browser retries startup responses and temporary connection failures with backoff, respecting Retry-After. Stop waiting during startup cancels the check without uploading the image. Once ready, the browser sends one analysis request with its own timeout. It never automatically repeats an upload. No background keep-alive traffic is generated.

## Local setup on Windows

Install Python **3.12** (3.11+ supported). In PowerShell, open the repository folder and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1
```

The script removes/recreates only `.venv`, installs dependencies, and runs offline tests. If you prefer manual setup:

```powershell
py -3.12 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r Backend/requirements-dev.txt
& .\.venv\Scripts\python.exe -m pytest Backend/tests -q
```

## Configure Gemini securely

1. Generate your API key in [Google AI Studio](https://aistudio.google.com/apikey). **Never paste the key into GitHub, frontend files, or public chats.**
2. Copy `.env.example` to `.env` at the **repository root** and set `GEMINI_API_KEY` to your secret. `.env` is gitignored.
3. The backend uses the supported `google-genai` SDK with the default model `gemini-4-hydrogen`. On rate limits (429), temporary unavailability (503) or a timeout, it tries `gemini-3.5-flash-lite`, then `gemini-3.8-flash`. Each model gets one attempt within a shared 90-second budget. An invalid key or malformed request stops immediately. A shared quota limit can affect every model.
4. Start the API:

```powershell
& .\.venv\Scripts\python.exe -m uvicorn main:app --app-dir Backend --reload --port 8080
```

5. Verify the model name is accessible **with your key**, then test all four modes using a screenshot that is safe to send to Google:

```powershell
& .\.venv\Scripts\python.exe Backend/check_gemini.py
& .\.venv\Scripts\python.exe Backend/check_gemini.py --image .\path\to\screenshot.png
```

The checker uses only the primary model by default. Add `--model gemini-3.5-flash-lite` or `--model gemini-3.8-flash` to check a backup in isolation. The image command makes up to **four real Gemini requests**, which may count toward your quota or incur billing. The `/health` endpoint only confirms a key is configured; it does not make a remote Gemini call.

## Deploy to your existing Render backend

GitHub Pages publishes `Frontend/` from the `main` branch but **cannot run Python**. On Render deploy `Backend/` as a Docker service using `Backend/Dockerfile`. In the Render environment variable settings, set:

| Variable | Value |
| --- | --- |
| `GEMINI_API_KEY` | Your private key (secret, backend only) |
| `GEMINI_MODEL` | `gemini-4-hydrogen` |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.5-flash-lite,gemini-3.8-flash` by default. Set to empty to disable fallback. |
| `ALLOWED_ORIGINS` | `https://dibyadipto12345-pixel.github.io` |
| `GEMINI_TIMEOUT_MS` | `90000` |

Redeploy Render **after** the backend updates reach `main`. The current `Frontend/analyze.html` points to `https://vision-codex-uz4v.onrender.com`. If you change the backend address, update `API_BASE` in that frontend file. For local testing on port 5500, set `window.VISION_CODEX_API_BASE = 'http://localhost:8080'` before loading the analyzer scripts on either page. **Never publish the key in GitHub Pages.**

## Phase 2 Part 2: quota and timeout protection

The backend limits **valid** image analysis requests (default **12 per client IP per 10 minutes**) and permits **2 simultaneous requests per backend process**. Images that fail validation do not consume a request allowance. When busy, it immediately returns HTTP `503`; when over quota it returns HTTP `429`. Both responses include a `Retry-After` header, allowing the frontend to show when to retry. Provider limits are separate and can still interrupt all three models.

Optional Render environment settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `RATE_LIMIT_REQUESTS` | `12` | Maximum admitted requests per client within the sliding window |
| `RATE_LIMIT_WINDOW_SECONDS` | `600` | Window duration in seconds |
| `MAX_CONCURRENT_ANALYSES` | `2` | Maximum Gemini requests running concurrently in one process |
| `GEMINI_TIMEOUT_MS` | `90000` | Overall request deadline and per-model timeout budget |

These protections use **in-memory state** and reset on restarts. They assume one backend process; multiple Render instances or workers each have independent limits. For a public multi-instance service, replace with a **shared Redis-backed limiter** and protect the API with authentication and bot defenses.

The rate-limit key is the IP resolved by Uvicorn's trusted proxy handling, not a user-supplied forwarding header. Configure trusted reverse-proxy behavior correctly on your host; if the host supplies only the proxy's shared IP, unrelated visitors may share a limit. A client can also obtain another IP, so IP-based limits are best-effort rather than a security boundary.

## Phase 2 Part 3: browser-local review history

After a successful analysis, the browser saves a review in `localStorage` under `vc_history`. New reviews retain **all findings, their recommendations, and complete wireframe React code** (no ten-finding truncation). The History page offers a filename/findings search, mode and severity filters, newest/oldest ordering, full review details, individual deletion, and JSON backup export. Previous history entries remain readable; if an older review only stored ten of many findings, the details panel explicitly labels it as incomplete.

**Important limitations:** History is stored on this browser/device only, not in a cloud database and not shared with other users. It disappears if browser site data is cleared. Export JSON before clearing history or changing devices. Only the latest 50 entries are retained; storage capacity varies by browser. When saving fails, the analyzer shows a warning rather than falsely claiming the review was saved. Use **Import JSON** to merge a version 2 backup (up to 10 MB). Identical reviews are skipped. Conflicting IDs, invalid records or more than 50 combined reviews stop the import before writing.

History regression tests use Node's built-in runner and **do not call Gemini**:

```bash
node --check Frontend/history-store.js
node --test Frontend/tests/history-store.test.cjs
```

## Phase 3: Visual dashboard, BEE-7, reports and annotations

The dedicated analyzer at `Frontend/analyze.html` now includes a responsive review dashboard, the original **BEE-7 robotic bee** mascot, and count cards for findings, critical/high risks, and approximate image locations. A review can be downloaded as a **self-contained HTML report** or Markdown, or opened in a printable browser tab. Use **Print → Save as PDF** to create a PDF using the browser print dialog. HTML/Markdown generation happens locally—no additional Gemini request.

**Image annotations:** the backend requests an *optional*, image-grounded `bbox` for each finding, described as `[left, top, right, bottom]` in 0–1000 normalized original-image coordinates. The frontend checks coordinates and draws clickable colored boxes directly over the uploaded image. Click a box or finding to focus its counterpart. The interface explicitly identifies boxes as AI-estimated and shows **no box** when the model cannot confidently localize a finding. Boxes are not pixel-perfect detectors and should be verified before acting. Wireframe mode continues to generate React components without location boxes.

The original browser-local review history saves valid coordinates for new entries; old reviews still load without them. Saved reviews can also be exported individually as HTML and Markdown reports from History. The landing page uses the correct Render backend URL and links directly to the visual dashboard.

Frontend tests (offline, no Gemini credits):

```bash
node --check Frontend/report.js
node --check Frontend/visual-review.js
node --test Frontend/tests/history-store.test.cjs
```

Backend tests verify that valid image locations round-trip through the API, out-of-range boxes are omitted rather than breaking a review, and wireframe output is unaffected.

**Note:** All AI analysis remains subject to Gemini availability and your Render deployment. This feature does not add authentication, collaborative cloud storage, or guaranteed localization.

## Tests

`python -m pytest Backend/tests -q` tests all four modes offline using a simulated Gemini response, plus invalid image uploads, CORS and malformed outputs. GitHub Actions runs backend tests and browser-history JavaScript tests automatically on pull requests. These tests do **not** substitute for live Gemini checks with your own private key.

Live website: https://dibyadipto12345-pixel.github.io/Vision-Codex/
