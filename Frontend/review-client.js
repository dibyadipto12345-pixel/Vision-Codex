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

  async function analyze(base, file, mode) {
    const controller = new AbortController();
    const cancel = document.getElementById("cancelReview");
    const save = document.getElementById("saveReview");
    const timeout = setTimeout(() => controller.abort(), 155000);
    let cancelled = false;
    cancel.hidden = false;
    save.disabled = true;
    cancel.onclick = () => { cancelled = true; controller.abort(); };
    try {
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
      if (cancelled) throw new Error("Stopped waiting. The server may still finish this request.");
      if (controller.signal.aborted) throw new Error("Review timed out. Please retry.");
      if (error instanceof TypeError) throw new Error("Cannot reach the review server. Check your connection and retry.");
      throw error;
    } finally {
      clearTimeout(timeout);
      cancel.hidden = true;
      cancel.onclick = null;
      save.disabled = false;
    }
  }
  root.VCClient = { analyze, checkFile, validate, attachPaste };
})(globalThis);
