/* Shared by the quick review and the full dashboard. */
(function (root) {
  "use strict";
  const severities = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "PERF", "SUGGESTION"];
  const present = value => typeof value === "string" && !!value.trim();

  function validate(data, mode) {
    if (!data || data.mode !== mode || !present(data.summary) ||
        !Array.isArray(data.findings) || data.findings.some(f =>
          !f || !severities.includes(f.severity) || !present(f.title) || !present(f.explanation)) ||
        (mode === "wireframe" && !present(data.generated_code))) {
      throw new Error("The server sent an incomplete review. Please try again.");
    }
    return data;
  }

  function checkFile(file) {
    if (!file.size) return "This file is empty. Choose another image.";
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type))
      return "Choose a PNG, JPEG or WebP image.";
    if (file.size > 8 * 1024 * 1024) return "Choose an image up to 8 MB.";
    return "";
  }

  function attachPaste(select) {
    document.addEventListener("paste", event => {
      if (event.target.closest?.("textarea, [contenteditable], input:not([type=file])")) return;
      const image = Array.from(event.clipboardData?.files || []).find(f => f.type.startsWith("image/"));
      if (image) { event.preventDefault(); select(image); }
    });
  }

  // Only retry the inexpensive health check. A lost POST response does not
  // tell us whether Gemini already performed the review.
  function pause(ms, signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, ms);
      function stop() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
  }

  async function waitForServer(base, signal, status) {
    const deadline = Date.now() + 120000;
    let delay = 2000;
    status("Connecting to the review server…");
    const notice = setTimeout(() => status("Waking up the server… Your image is still on this device."), 2500);
    try {
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        const probe = new AbortController();
        const stop = () => probe.abort();
        signal.addEventListener("abort", stop, { once: true });
        const timer = setTimeout(stop, Math.min(15000, deadline - Date.now()));
        let response, health;
        try {
          response = await fetch(base + "/health", { cache: "no-store", signal: probe.signal });
          if (response.ok) health = await response.json();
        } catch (error) {
          // During startup Render may return HTML or a network/CORS error.
          if (!probe.signal.aborted && !(error instanceof TypeError || error instanceof SyntaxError)) throw error;
        } finally {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
        }
        signal.throwIfAborted();
        if (health?.status === "ok") {
          if (health.gemini_ready === false) throw new Error("Gemini is not configured on the server. No image was sent.");
          if (health.gemini_ready === true) return;
        }
        if ([400, 401, 404, 405].includes(response?.status))
          throw new Error("Health check failed (HTTP " + response.status + "). No image was sent.");
        const retry = response?.headers.get("Retry-After");
        const requested = retry && !Number.isFinite(Number(retry))
          ? Date.parse(retry) - Date.now() : Number(retry) * 1000;
        const remaining = deadline - Date.now();
        if (requested > remaining)
          throw new Error("Server busy. Retry in " + Math.ceil(requested / 1000) + " seconds. No image was sent.");
        if (remaining <= 0) break;
        await pause(Math.min(remaining, Math.max(delay, requested || 0)), signal);
        delay = Math.min(delay * 2, 8000);
      }
      throw new Error("Server did not wake up within two minutes. No image was sent. Please retry.");
    } finally {
      clearTimeout(notice);
    }
  }

  async function analyze(base, file, mode, status = () => {}) {
    const controller = new AbortController();
    const cancel = document.getElementById("cancelReview");
    const save = document.getElementById("saveReview");
    let timeout;
    let cancelled = false;
    cancel.hidden = false;
    if (save) save.disabled = true;
    cancel.onclick = () => { cancelled = true; controller.abort(); };
    try {
      await waitForServer(base, controller.signal, status);
      controller.signal.throwIfAborted();
      status("Server ready. Sending your image for review…");
      timeout = setTimeout(() => controller.abort(), 155000);
      const body = new FormData();
      body.append("file", file);
      body.append("mode", mode);
      const response = await fetch(base + "/analyze", { method: "POST", body, signal: controller.signal });
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted) throw new Error();
      if (!response.ok) {
        const retry = Number(response.headers.get("Retry-After"));
        const message = present(data?.detail) ? data.detail : "Review failed (HTTP " + response.status + ").";
        throw new Error(message + (retry > 0 ? " Retry in about " + retry + " seconds." : ""));
      }
      return validate(data, mode);
    } catch (error) {
      if (cancelled) throw new Error(timeout === undefined
        ? "Stopped waiting. No image was sent."
        : "Stopped waiting. The server may still finish this request.");
      if (controller.signal.aborted) throw new Error("Review timed out. Please retry.");
      if (error instanceof TypeError) throw new Error("Cannot reach the review server. Check your connection and retry.");
      throw error;
    } finally {
      clearTimeout(timeout);
      cancel.hidden = true;
      cancel.onclick = null;
      if (save) save.disabled = false;
    }
  }
  root.VCClient = { analyze, checkFile, validate, attachPaste };
})(globalThis);
