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


const Report = require("../report.js");
const Visual = require("../visual-review.js");

test("phase 3 report HTML escapes uploaded filenames and AI content", () => {
  const review = {filename:'<img src=x onerror=alert(1)>.png',mode:"security",
    summary:'<script>alert("x")</script>',findings:[
      {severity:"HIGH",title:"<b>Unsafe</b>",explanation:"<img src=x>",recommendation:"Use & checks",
        bbox:[100,200,550,700]}]};
  const html=Report.buildHTML(review);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/&lt;img src=x&gt;/);
  assert.doesNotMatch(html,/<script>alert/);
  assert.doesNotMatch(html,/<img src=x/);
  assert.match(html,/Approximate image region/);
  assert.match(html,/Use &amp; checks/);
});

test("phase 3 reports include complete history and wireframe source", () => {
  const db=storage();
  History.save(db,{...data("wireframe"),findings:[finding("LOW",1)]},"draft.png");
  const review=History.load(db)[0];
  assert.match(Report.buildMarkdown(review),/Generated React code/);
  assert.match(Report.buildHTML(review),/export default function UI/);
  assert.match(Report.buildMarkdown(review),/Issue 1/);
  assert.equal(Report.safeName("../the weird<img>.png"),"the-weird-img");
});

test("phase 3 coordinate transforms account for image letterboxing", () => {
  assert.deepEqual(Visual.placement([0,0,1000,1000],400,400,800,400),
    {left:0,top:100,width:400,height:200});
  assert.deepEqual(Visual.placement([250,250,750,750],400,200,800,400),
    {left:100,top:50,width:200,height:100});
  assert.equal(Visual.placement([500,100,400,200],400,200,800,400),null);
  assert.equal(Visual.placement([0,0,1000,1000],0,200,800,400),null);
});

test("phase 3 summary counts only grounded valid annotations", () => {
  const found=[{severity:"CRITICAL",bbox:[100,150,200,250]},
    {severity:"HIGH",bbox:[20,20,20,100]}, {severity:"MEDIUM",bbox:null}];
  assert.deepEqual(Visual.summary(found),{total:3,critical:1,high:1,annotated:1});
  assert.equal(Report.bbox([-1,0,500,600]),null);
  assert.equal(Report.bbox([1,1,1,2]),null);
});

test("phase 3 local history persists valid image locations for reports", () => {
  const db=storage();
  History.save(db,data("security",[
    {severity:"MEDIUM",title:"X",explanation:"Y",recommendation:"Z",bbox:[1,2,400,500]},
    {severity:"LOW",title:"A",explanation:"B",bbox:[0,0,1500,500]}
  ]),"chart.png");
  const record=History.load(db)[0];
  assert.deepEqual(record.findings_data[0].bbox,[1,2,400,500]);
  assert.equal(record.findings_data[1].bbox,null);
  assert.match(Report.buildMarkdown(record),/Approximate image region/);
});

test("phase 3 dashboard contains required controls and scripts", () => {
  const html=fs.readFileSync(path.join(__dirname,"..","analyze.html"),"utf8");
  for(const id of ["metricTotal","metricCritical","metricHigh","metricAnnotated",
    "annotationLayer","downloadHTML","downloadMarkdown","printReport"]) {
    assert.ok(html.includes('id="'+id+'"'),id);
  }
  for(const file of ["report.js","visual-review.js"]) {
    assert.ok(html.includes('src="./'+file+'"'),file);
  }
});


test("Phase 3 landing page has working production API URL, mascot and report actions", () => {
  const html=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
  assert.match(html,/vision-codex-uz4v\.onrender\.com/);
  assert.match(html,/assets\/bee-7\.svg/);
  assert.match(html,/href="\.\/analyze\.html"/);
  assert.match(html,/id="quickDownloadReport"/);
  const scripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length);
  scripts.forEach((m,i) => assert.doesNotThrow(
    () => new vm.Script(m[1],{filename:"index.html:"+i})));
});


require("../review-client.js");

test("restore merges without replacing reviews and skips duplicates", () => {
  const db = storage(), source = storage();
  History.save(db, data(), "local.png");
  History.save(source, data("wireframe"), "design.png");
  const backup = History.exportJSON(History.load(source));
  assert.equal(History.restore(db, backup), 1);
  assert.equal(History.restore(db, backup), 0);
  assert.equal(History.load(db).length, 2);
  assert.match(History.load(db).find(r => r.mode === "wireframe").generated_code, /function UI/);
  const conflict = JSON.parse(backup);
  conflict.reviews[0].summary = "changed";
  const before = db.getItem(History.KEY);
  assert.throws(() => History.restore(db, JSON.stringify(conflict)));
  assert.throws(() => History.restore(db, History.exportJSON([{}])));
  assert.equal(db.getItem(History.KEY), before);
});

test("recovery never silently evicts reviews or overwrites damaged storage", () => {
  const db = storage();
  for (let n = 0; n < 50; n++) History.save(db, data(), n + ".png");
  const before = db.getItem(History.KEY);
  assert.throws(() => History.restore(db, History.exportJSON([History.recordFromAnalysis(data(), "new")])));
  assert.equal(db.getItem(History.KEY), before);
  db.setItem(History.KEY, "broken");
  assert.throws(() => History.save(db, data(), "new"));
  assert.equal(db.getItem(History.KEY), "broken");
});

test("shared client checks images and rejects inconsistent results", () => {
  assert.equal(VCClient.checkFile({type:"image/png",size:42}), "");
  assert.ok(VCClient.checkFile({type:"image/png",size:0}));
  assert.ok(VCClient.checkFile({type:"image/png",size:8388609}));
  assert.throws(() => VCClient.validate(data(), "architecture"));
  assert.throws(() => VCClient.validate(data("security", [finding("OTHER", 1)]), "security"));
  assert.throws(() => VCClient.validate({...data("wireframe"),generated_code:" "}, "wireframe"));
  assert.equal(VCClient.validate(data(), "security").mode, "security");
});

test("both review forms release controls on throttling and cancellation", async t => {
  const cancel = {}, save = {};
  const previous = global.document;
  global.document = {getElementById: id => id === "cancelReview" ? cancel : save};
  t.after(() => { if (previous) global.document = previous; else delete global.document; });
  const fetch = t.mock.method(global, "fetch", async url => url === "/health" ? Response.json({status:"ok",gemini_ready:true}) :
    new Response("{}", {status:429, headers:{"Retry-After":"12"}}));
  await assert.rejects(VCClient.analyze("", "file", "security"), /12 seconds/);
  assert.equal(save.disabled, false);
  fetch.mock.mockImplementation((_, {signal}) => new Promise((resolve, reject) =>
    signal.addEventListener("abort", () => reject(new Error()))));
  const pending = VCClient.analyze("", "file", "security");
  assert.equal(save.disabled, true);
  cancel.onclick();
  await assert.rejects(pending, /Stopped waiting/);
  assert.equal(cancel.hidden, true);
  assert.equal(save.disabled, false);
});


function mockReview(t, handler) {
  const previous = global.document;
  const cancel = {}, save = {};
  global.document = {getElementById: id => id === "cancelReview" ? cancel : save};
  t.after(() => { if (previous) global.document = previous; else delete global.document; });
  t.mock.method(global, "fetch", handler);
  return cancel;
}

const healthy = () => Response.json({status:"ok", gemini_ready:true});
const flush = () => new Promise(resolve => setImmediate(resolve));

test("cold start retries only health, respects Retry-After and uploads once", async t => {
  t.mock.timers.enable({apis:["setTimeout", "Date"], now:1000});
  const calls = [], messages = [];
  mockReview(t, async (url, options) => {
    calls.push(url);
    if (url === "/analyze") {
      assert.equal(options.method, "POST");
      return Response.json(data());
    }
    assert.equal(options.body, undefined);
    if (calls.length === 1) throw new TypeError("offline");
    if (calls.length === 2) return new Response("<html>starting</html>");
    if (calls.length === 3) return new Response("", {status:503, headers:{"Retry-After":"10"}});
    return healthy();
  });
  const review = VCClient.analyze("", "file", "security", message => messages.push(message));
  for (const ms of [2000, 4000, 9999]) {
    await flush();
    t.mock.timers.tick(ms);
  }
  await flush();
  assert.deepEqual(calls, ["/health", "/health", "/health"]);
  assert.ok(messages.some(m => m.includes("Waking")));
  t.mock.timers.tick(1);
  assert.equal((await review).mode, "security");
  assert.deepEqual(calls.slice(3), ["/health", "/analyze"]);
});

test("cancel during backoff never sends an image", async t => {
  let calls = 0;
  const cancel = mockReview(t, async () => { calls++; return new Response("", {status:502}); });
  const review = VCClient.analyze("", "file", "security");
  await flush();
  cancel.onclick();
  await assert.rejects(review, /No image was sent/);
  assert.equal(calls, 1);
});

test("startup deadline stops a stalled health check", async t => {
  t.mock.timers.enable({apis:["setTimeout","Date"], now:1000});
  mockReview(t, (url, {signal}) => {
    assert.equal(url, "/health");
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const result = assert.rejects(VCClient.analyze("", "file", "security"), /two minutes/);
  t.mock.timers.tick(120000);
  await result;
});

test("missing configuration prevents uploads", async t => {
  mockReview(t, async url => {
    assert.equal(url, "/health");
    return Response.json({status:"ok", gemini_ready:false});
  });
  await assert.rejects(VCClient.analyze("", "file", "security"), /not configured/);
});

test("a lost analysis response is never retried", async t => {
  let uploads = 0;
  mockReview(t, async url => {
    if (url === "/health") return healthy();
    uploads++;
    throw new TypeError("connection lost");
  });
  await assert.rejects(VCClient.analyze("", "file", "security"), /Cannot reach/);
  assert.equal(uploads, 1);
});
