const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const History = require("../history-store.js");

function storage() {
  const records = new Map();
  return {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key)
  };
}
function finding(severity, index) {
  return {
    severity, title: "Issue " + index, explanation: "Evidence " + index,
    recommendation: "Fix " + index
  };
}
function data(mode = "security", findings = []) {
  return {mode, summary: "Review complete", findings,
    generated_code: mode === "wireframe" ? "export default function UI(){return <main />}" : null};
}

test("full findings and recommendations survive save + reload", () => {
  const db = storage();
  const findings = Array.from({length: 16}, (_, i) => finding(i % 2 ? "MEDIUM" : "HIGH", i));
  History.save(db, data("architecture", findings), "system.png", new Date("2026-12-24T10:00:00Z"));
  const result = History.load(db)[0];
  assert.equal(result.findings, 16);
  assert.equal(result.findings_data.length, 16);
  assert.equal(result.findings_data[15].recommendation, "Fix 15");
  assert.equal(result.high, 8);
  assert.equal(result.partial, false);
});

test("wireframe generated source preserved, never copied into unrelated review", () => {
  const db = storage();
  const generated = data("wireframe");
  History.save(db, generated, "wireframe.png");
  const saved = History.load(db)[0];
  assert.equal(saved.generated_code, generated.generated_code);
  History.save(db, data("security"), "screen.png");
  assert.equal(History.load(db)[0].generated_code, "");
});

test("legacy records with truncated findings remain searchable and show partial status", () => {
  const db = storage();
  db.setItem(History.KEY, JSON.stringify([{
    id: 123, filename: "old.png", mode: "security", summary: "Old review",
    findings: 15, critical: 2, high: 1, timestamp: "2026-01-01T00:00:00Z",
    findings_data: [finding("LOW", 0)]
  }]));
  const records = History.load(db);
  assert.equal(records.length, 1);
  assert.equal(records[0].partial, true);
  assert.equal(records[0].findings, 15);
  assert.equal(History.status(records[0]), "critical");
  assert.equal(History.filter(records, {severity: "CRITICAL"}).length, 1);
  assert.equal(History.filter(records, {query: "Fix 0"}).length, 1);
});

test("medium-only findings cannot be mislabeled clean", () => {
  const db = storage();
  History.save(db, data("performance", [finding("MEDIUM", 1)]), "perf.png");
  assert.equal(History.status(History.load(db)[0]), "findings");
  History.save(db, data("architecture"), "clean.png");
  assert.equal(History.status(History.load(db)[0]), "clean");
});

test("search, mode and severity filters compose with chronological sorting", () => {
  const db = storage();
  History.save(db, data("security", [finding("HIGH", 2)]), "alpha.png", new Date("2026-10-01"));
  History.save(db, data("performance", [finding("PERF", 4)]), "beta.png", new Date("2026-10-02"));
  History.save(db, data("security", [finding("HIGH", 3)]), "gamma.png", new Date("2026-10-03"));
  const items = History.load(db);
  assert.deepEqual(History.filter(items, {mode:"security", severity:"HIGH",order:"oldest"})
    .map(x => x.filename), ["alpha.png", "gamma.png"]);
  assert.deepEqual(History.filter(items, {query:"beta"}).map(x => x.filename), ["beta.png"]);
  assert.deepEqual(History.filter(items, {query:"Fix 3"}).map(x => x.filename), ["gamma.png"]);
  assert.equal(History.stats(items).high, 2);
});

test("deleting one review preserves the rest and clearing is explicit", () => {
  const db = storage();
  History.save(db, data(), "one.png");
  History.save(db, data(), "two.png");
  const items = History.load(db);
  assert.equal(History.remove(db, items[0].id), true);
  assert.equal(History.remove(db, "unknown"), false);
  assert.deepEqual(History.load(db).map(x => x.filename), ["one.png"]);
  History.clear(db);
  assert.deepEqual(History.load(db), []);
});

test("malformed JSON and unexpected storage payloads do not crash history", () => {
  const db = storage();
  db.setItem(History.KEY, "{broken");
  assert.deepEqual(History.load(db), []);
  db.setItem(History.KEY, '{"not":"an array"}');
  assert.deepEqual(History.load(db), []);
  db.setItem(History.KEY, '[null,{"mode":"unknown"},{"mode":"security","filename":"ok"}]');
  assert.deepEqual(History.load(db).map(x => x.filename), ["ok"]);
});

test("quota failure never destroys previous history", () => {
  const db = storage();
  History.save(db, data(), "previous.png");
  const before = db.getItem(History.KEY);
  db.setItem = () => { throw new Error("QuotaExceededError"); };
  assert.throws(() => History.save(db, data(), "new.png"), /QuotaExceededError/);
  assert.equal(db.getItem(History.KEY), before);
});

test("50 most recent reviews retained with full details", () => {
  const db = storage();
  for (let n = 0; n < 54; n++) History.save(db, data(), "file" + n + ".png");
  const items = History.load(db);
  assert.equal(items.length, 50);
  assert.equal(items[0].filename, "file53.png");
  assert.equal(items.at(-1).filename, "file4.png");
});

test("export produces complete, versioned JSON archive", () => {
  const db = storage();
  History.save(db, data("wireframe"), "component.png");
  const backup = JSON.parse(History.exportJSON(History.load(db)));
  assert.equal(backup.version, 2);
  assert.equal(backup.format, "vision-codex-history");
  assert.equal(backup.reviews[0].generated_code, data("wireframe").generated_code);
});

test("invalid response modes and findings are not saved", () => {
  const db = storage();
  assert.throws(() => History.save(db, {mode:"bogus", findings:[]}, "x"), /incomplete/);
  assert.throws(() => History.save(db, data("security", [{severity:"INVALID"}]), "x"), /invalid/);
  assert.deepEqual(History.load(db), []);
});

test("browser inline scripts parse and shared history module is included", () => {
  for (const name of ["analyze.html", "history.html"]) {
    const html = fs.readFileSync(path.join(__dirname, "..", name), "utf8");
    assert.match(html, /<script src="\.\/history-store\.js"><\/script>/);
    const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length > 0);
    scripts.forEach((match, index) => {
      assert.doesNotThrow(() => new vm.Script(match[1], {filename:name + ":" + index}));
    });
  }
  const historyPage = fs.readFileSync(path.join(__dirname, "..", "history.html"), "utf8");
  for (const id of ["historySearch", "severityFilter", "sortOrder", "exportBtn", "clearBtn", "modalBody"]) {
    assert.ok(historyPage.includes('id="' + id + '"'));
  }
});
