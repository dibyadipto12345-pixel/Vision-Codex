/* Vision Codex browser-local review storage. No network or cloud syncing. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.VCReviewHistory = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const KEY = "vc_history";
  const MAX_REVIEWS = 50;
  const MODES = ["security", "architecture", "performance", "wireframe"];
  const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "PERF", "SUGGESTION"];

  function asText(value) { return typeof value === "string" ? value : ""; }
  function asNumber(value) { return Number.isSafeInteger(value) && value >= 0 ? value : 0; }
  function validBox(box) {
    return Array.isArray(box) && box.length === 4 && box.every(n =>
      typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1000) &&
      box[2] > box[0] && box[3] > box[1] ? box.slice() : null;
  }
  function normalizeFinding(value) {
    if (!value || typeof value !== "object" || !SEVERITIES.includes(value.severity)) return null;
    return {
      severity: value.severity, title: asText(value.title),
      explanation: asText(value.explanation), recommendation: asText(value.recommendation),
      bbox: validBox(value.bbox)
    };
  }
  function normalizeRecord(value, index = 0) {
    if (!value || typeof value !== "object" || !MODES.includes(value.mode)) return null;
    const findings = Array.isArray(value.findings_data)
      ? value.findings_data.map(normalizeFinding).filter(Boolean) : [];
    const total = Math.max(asNumber(value.findings), findings.length);
    const timestamp = typeof value.timestamp === "string" && Number.isFinite(Date.parse(value.timestamp))
      ? value.timestamp : new Date(0).toISOString();
    const critical = Math.max(asNumber(value.critical),
      findings.filter(f => f.severity === "CRITICAL").length);
    const high = Math.max(asNumber(value.high),
      findings.filter(f => f.severity === "HIGH").length);
    const id = (typeof value.id === "string" && value.id) || (typeof value.id === "number" && Number.isFinite(value.id))
      ? String(value.id) : "legacy-" + index + "-" + timestamp;
    return {
      id, timestamp, filename: asText(value.filename) || "Untitled image",
      mode: value.mode, summary: asText(value.summary),
      findings: total, critical, high, findings_data: findings,
      generated_code: asText(value.generated_code),
      partial: Boolean(value.partial) || findings.length < total
    };
  }
  function load(storage) {
    let parsed;
    try { parsed = JSON.parse(storage.getItem(KEY) || "[]"); }
    catch (_) { return []; }
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_REVIEWS).map(normalizeRecord).filter(Boolean);
  }
  function recordFromAnalysis(data, filename, now = new Date()) {
    if (!data || !MODES.includes(data.mode) || !Array.isArray(data.findings)) {
      throw new Error("Cannot save an incomplete analysis result.");
    }
    const findings = data.findings.map(normalizeFinding);
    if (findings.some(f => !f)) throw new Error("Cannot save invalid findings.");
    const stamp = now.toISOString();
    const unique = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID() : stamp + "-" + Math.random().toString(36).slice(2);
    return normalizeRecord({
      id: unique, timestamp: stamp, filename, mode: data.mode,
      summary: data.summary, findings: findings.length, findings_data: findings,
      critical: findings.filter(f => f.severity === "CRITICAL").length,
      high: findings.filter(f => f.severity === "HIGH").length,
      generated_code: data.mode === "wireframe" ? data.generated_code : ""
    });
  }
  function persist(storage, items) {
    // Write atomically: on quota failure existing data remains intact.
    storage.setItem(KEY, JSON.stringify(items.slice(0, MAX_REVIEWS)));
  }
  // Never overwrite unreadable history with an empty list during a write.
  function readForUpdate(storage) {
    const raw = storage.getItem(KEY);
    const items = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(items) || items.length > MAX_REVIEWS ||
        items.some(item => !normalizeRecord(item))) {
      throw new Error("Cannot update damaged local history.");
    }
    return items.map(normalizeRecord);
  }

  function restore(storage, text) {
    const backup = JSON.parse(text);
    if (backup?.format !== "vision-codex-history" || backup.version !== 2 ||
        !Array.isArray(backup.reviews) || backup.reviews.length > MAX_REVIEWS) {
      throw new Error("Choose a Vision Codex version 2 JSON backup.");
    }
    const existing = readForUpdate(storage);
    const records = new Map(existing.map(item => [item.id, item]));
    if (records.size !== existing.length) throw new Error("Duplicate IDs in local history.");
    for (const raw of backup.reviews) {
      const record = normalizeRecord(raw);
      if (!record || !raw.id || typeof raw.id !== "string" ||
          !Array.isArray(raw.findings_data) || raw.findings_data.length !== record.findings_data.length ||
          raw.timestamp !== record.timestamp || raw.findings !== record.findings ||
          typeof raw.summary !== "string" || typeof raw.filename !== "string" ||
          typeof raw.generated_code !== "string" ||
          raw.findings_data.some(f => typeof f.title !== "string" || typeof f.explanation !== "string")) {
        throw new Error("The backup contains an invalid review.");
      }
      const previous = records.get(record.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(record)) {
        throw new Error("Two different reviews share an ID. Nothing was imported.");
      }
      records.set(record.id, record);
    }
    if (records.size > MAX_REVIEWS) throw new Error("Import would exceed 50 reviews. Free space first.");
    const count = records.size - existing.length;
    if (count) persist(storage, filter([...records.values()]));
    return count;
  }

  function save(storage, data, filename, now) {
    const record = recordFromAnalysis(data, filename, now);
    const items = readForUpdate(storage);
    persist(storage, [record, ...items]);
    return record;
  }
  function remove(storage, id) {
    const items = readForUpdate(storage);
    const remaining = items.filter(x => x.id !== String(id));
    if (remaining.length === items.length) return false;
    persist(storage, remaining);
    return true;
  }
  function clear(storage) { storage.removeItem(KEY); }
  function filter(items, {mode = "all", severity = "all", query = "", order = "newest"} = {}) {
    const needle = asText(query).trim().toLocaleLowerCase();
    return items.filter(item => {
      if (mode !== "all" && item.mode !== mode) return false;
      if (severity !== "all" && !(item.findings_data.some(f => f.severity === severity)
        || (severity === "CRITICAL" && item.critical > 0)
        || (severity === "HIGH" && item.high > 0))) return false;
      return !needle || [item.filename, item.summary, item.mode, ...item.findings_data.flatMap(
        f => [f.title, f.explanation, f.recommendation])].some(s => asText(s).toLocaleLowerCase().includes(needle));
    }).sort((a, b) => {
      const difference = Date.parse(a.timestamp) - Date.parse(b.timestamp);
      return order === "oldest" ? difference : -difference;
    });
  }
  function stats(items) {
    const count = {};
    items.forEach(x => { count[x.mode] = (count[x.mode] || 0) + 1; });
    const mostUsed = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
    return {
      total: items.length,
      critical: items.reduce((sum, x) => sum + x.critical, 0),
      high: items.reduce((sum, x) => sum + x.high, 0),
      mostUsed: mostUsed ? mostUsed[0] : "—"
    };
  }
  function status(record) {
    if (record.mode === "wireframe") return "react";
    if (record.critical > 0) return "critical";
    if (record.high > 0) return "high";
    if (record.findings > 0) return "findings";
    return record.partial ? "partial" : "clean";
  }
  function exportJSON(items) {
    return JSON.stringify({ format: "vision-codex-history", version: 2, exported_at: new Date().toISOString(),
      reviews: items }, null, 2);
  }
  return { KEY, MAX_REVIEWS, load, save, remove, clear, filter, stats, status,
    recordFromAnalysis, normalizeRecord, restore, exportJSON };
});
