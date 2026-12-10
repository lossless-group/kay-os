"""The review page: a folder with index.html and data.js. Open index.html in a browser.

Choices made on the page stay in the browser until "Export decisions" saves them
as kayos-contacts-decisions-<time>.json (to Downloads); the next run reads them.
All text from mail (names, display names) is inserted with textContent, never as HTML.
"""
import json

from store import DATA_DIR, now


def build(db, run_counts):
    pdir = DATA_DIR / "page"
    pdir.mkdir(exist_ok=True)
    decided_tiers = {r[0] for r in db.execute("SELECT subject FROM decisions WHERE kind='tier'")}
    addrs = {}
    for a, pid in db.execute("SELECT address, person_id FROM person_addresses"):
        addrs.setdefault(pid, []).append(a)
    affs = {}
    for r in db.execute("""SELECT person_id, coalesce(org_name, org_domain), title, start, end, is_current, source
                           FROM affiliations ORDER BY coalesce(start,'')"""):
        affs.setdefault(r[0], []).append(list(r[1:]))
    years = {r[0]: json.loads(r[1]) for r in db.execute("SELECT person_id, years FROM people")}
    meta = {r[0]: (r[1], r[2]) for r in db.execute("SELECT person_id, primary_address, last_message_id FROM people")}
    # the page keys each person by the address their saved choices are on, so choices survive merges
    decided = {}
    for subj, pid in db.execute("""SELECT d.subject, pa.person_id FROM decisions d JOIN person_addresses pa ON pa.address=d.subject
                                   WHERE d.kind IN ('class','hide','reconnect','tier','enrichment') ORDER BY d.decided_at"""):
        decided[pid] = subj
    meta = {pid: (decided.get(pid, pa), lm) for pid, (pa, lm) in meta.items()}
    people = []
    for r in db.execute("SELECT * FROM stage_twenty_people ORDER BY strength DESC"):
        d = dict(r)
        pa, lm = meta[d["person_id"]]
        people.append({
            "id": d["person_id"], "key": pa, "name": d["name"], "emails": addrs.get(d["person_id"], []),
            "title": d["job_title"], "company": d["company_name"] or d["company_domain"], "domain": d["company_domain"],
            "linkedin": d["linkedin"], "city": d["city"], "cls": d["class"], "why": d["class_reason"],
            "strength": d["strength"], "peak": d["peak"], "peakYears": d["peak_years"], "first": d["first_contact"],
            "last": d["last_contact"], "sent": d["sent"], "recv": d["received"], "meet": d["meetings"],
            "quiet": d["gone_quiet"], "founder": d["portfolio_founder"], "tier": d["tier"],
            "suggested": d["suggested_tier"], "enr": d["enrichment_status"], "enrScore": d["enrichment_score"],
            "action": d["action"], "twentyId": d["twenty_id"], "sample": d["sample"], "lastMsg": lm,
            "affs": affs.get(d["person_id"], [])[-8:],
            "years": {y: v[0] + v[1] for y, v in years.get(d["person_id"], {}).items()},
            "tiered": pa in decided_tiers})
    founders_by_domain = {}
    for p in people:
        if p["founder"] and p["domain"]:
            founders_by_domain.setdefault(p["domain"], []).append(p["name"])
    portfolio = []
    for r in db.execute("""SELECT c.*, o.portfolio_score FROM stage_twenty_companies c LEFT JOIN orgs o ON o.domain=c.domain
                           WHERE c.portfolio_confidence IS NOT NULL ORDER BY o.portfolio_score DESC"""):
        d = dict(r)
        portfolio.append({"key": d["domain"], "name": d["name"], "domain": d["domain"], "conf": d["portfolio_confidence"],
                          "score": d["portfolio_score"], "vehicle": d["suggested_vehicle"], "fundLike": d["fund_like"],
                          "twentyType": d["twenty_org_type"], "ev": json.loads(d["evidence"] or "{}"),
                          "founders": founders_by_domain.get(d["domain"], [])[:4], "people": d["people"], "via": None})
    for r in db.execute("SELECT * FROM portfolio_subject_candidates ORDER BY months DESC, updates DESC"):
        d = dict(r)
        acc = json.loads(d["accounts"])
        portfolio.append({"key": "subj:" + d["key"], "name": d["label"], "domain": None, "conf": "possible",
                          "score": d["months"] * 3, "vehicle": None, "fundLike": 0, "twentyType": None,
                          "ev": {"update_emails": d["updates"], "update_months": d["months"], "first": d["first"],
                                 "last": d["last"], "received_at": acc},
                          "founders": [], "people": 0, "via": d["sender_domain"]})
    names = {r[0]: r[1] for r in db.execute("SELECT pa.address, p.name FROM person_addresses pa JOIN people p ON p.person_id=pa.person_id")}
    pairs = [{"a": a, "b": b, "nameA": names.get(a), "nameB": names.get(b), "why": why}
             for a, b, why in db.execute("SELECT * FROM merge_proposals")]
    enr_review = []
    for pid, resp, score in db.execute("""SELECT person_id, response, score FROM enrichments
                                          WHERE status='candidate' AND accepted=0 ORDER BY score DESC"""):
        m = (json.loads(resp).get("match") or {}).get("person") or {}
        role = m.get("current_role") or {}
        enr_review.append({"id": pid, "key": meta.get(pid, ("",))[0], "score": score,
                           "candidate": (m.get("name") or {}).get("full"), "title": role.get("title"),
                           "org": (role.get("organization") or {}).get("name"),
                           "linkedin": next((u for u in m.get("social_urls", []) if "linkedin.com/in/" in u), None)})
    data = {"generated": now(), "counts": run_counts, "people": people, "portfolio": portfolio,
            "pairs": pairs, "enrReview": enr_review}
    blob = json.dumps(data, separators=(",", ":"))
    (pdir / "data.js").write_text("window.KAYOS = " + blob + ";\n")
    (pdir / "data.json").write_text(blob)  # read by the dashboard (kay-os/dashboard)
    (pdir / "index.html").write_text(HTML)
    return {"page": str(pdir / "index.html"), "people_on_page": len(people), "portfolio_on_page": len(portfolio)}


HTML = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>kay-os · contacts</title>
<style>
:root{--bg:#fbfaf7;--fg:#1d1c1a;--mute:#6b6862;--line:#e6e2da;--card:#fff;--acc:#2f6f5e;--warn:#a3541c;--chip:#f1eee7}
@media (prefers-color-scheme:dark){:root{--bg:#161514;--fg:#ecebe8;--mute:#9a968e;--line:#2c2a27;--card:#1e1d1b;--acc:#6fc0a6;--warn:#e09a62;--chip:#2a2825}}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg)}
header{padding:18px 24px 0;display:flex;gap:16px;align-items:baseline;flex-wrap:wrap}
h1{font-size:18px;margin:0;font-weight:650}.sub{color:var(--mute);font-size:13px}
nav{display:flex;gap:4px;padding:12px 24px;border-bottom:1px solid var(--line);flex-wrap:wrap;position:sticky;top:0;background:var(--bg);z-index:2}
nav button{border:0;background:none;color:var(--mute);padding:6px 10px;border-radius:6px;font:inherit;cursor:pointer}
nav button.on{background:var(--chip);color:var(--fg);font-weight:600}
.bar{display:flex;gap:8px;align-items:center;padding:12px 24px;flex-wrap:wrap}
input[type=search]{font:inherit;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);min-width:260px}
select,.btn{font:inherit;padding:5px 9px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);cursor:pointer}
.btn.pri{background:var(--acc);color:#fff;border-color:var(--acc)}.btn.sm{padding:2px 7px;font-size:12px}
.btn.on{outline:2px solid var(--acc)}
main{padding:0 24px 60px}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:8px;overflow:hidden}
th,td{text-align:left;padding:7px 9px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;color:var(--mute);font-weight:600;cursor:pointer;user-select:none;white-space:nowrap;position:sticky;top:46px;background:var(--card)}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
tr.focus td{background:color-mix(in srgb,var(--acc) 10%,transparent)}
.name{font-weight:600}.mut{color:var(--mute);font-size:12px}.em{color:var(--mute);font-size:12px;word-break:break-all}
.chip{display:inline-block;padding:1px 7px;border-radius:10px;background:var(--chip);font-size:11px;margin:1px 3px 1px 0;white-space:nowrap}
.chip.warn{color:var(--warn)}.chip.ok{color:var(--acc)}
svg.spark{display:block}
.more{margin:12px 0}
.toast{position:fixed;right:20px;bottom:20px;background:var(--fg);color:var(--bg);padding:10px 14px;border-radius:8px;font-size:13px;display:none}
.help{color:var(--mute);font-size:12px;padding:0 24px}
a{color:var(--acc)}
</style></head><body>
<header><h1>Contacts rebuild</h1><span class="sub" id="gen"></span><span style="flex:1"></span>
<span class="sub" id="pending"></span><button class="btn pri" id="export">Export decisions</button></header>
<nav id="nav"></nav>
<div class="help" id="help"></div>
<div class="bar" id="bar"></div>
<main id="main"></main>
<div class="toast" id="toast"></div>
<script src="data.js"></script>
<script>
const D = window.KAYOS, KEY = "kayos-contacts-decisions";
const store = (() => { try { const s = window.localStorage; s.setItem("_t", "1"); s.removeItem("_t"); return s; }
  catch (e) { const m = {}; return { getItem: k => m[k] ?? null, setItem: (k, v) => { m[k] = v; }, memory: true }; } })();
const dec = JSON.parse(store.getItem(KEY) || "{}");
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === "class") e.className = v; else if (k.startsWith("on")) e[k] = v; else if (v != null) e.setAttribute(k, v); }
  for (const k of kids.flat()) if (k != null) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e; };
const toast = m => { const t = document.getElementById("toast"); t.textContent = m; t.style.display = "block"; clearTimeout(toast.t); toast.t = setTimeout(() => t.style.display = "none", 1800); };
function decide(subject, kind, value) {
  dec[subject + "|" + kind] = { subject, kind, value, at: new Date().toISOString() };
  store.setItem(KEY, JSON.stringify(dec)); pending(); }
const got = (s, k) => (dec[s + "|" + k] || {}).value;
function pending() { const n = Object.keys(dec).length; document.getElementById("pending").textContent = (n ? n + " decisions in this browser" : "") + (store.memory ? " (not kept if you close this tab: export before leaving)" : ""); }
document.getElementById("export").onclick = () => {
  const blob = new Blob([JSON.stringify(Object.values(dec), null, 1)], { type: "application/json" });
  const a = el("a", { href: URL.createObjectURL(blob), download: "kayos-contacts-decisions-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json" });
  document.body.append(a); a.click(); a.remove(); toast("Saved to Downloads. The next run reads it."); };
document.getElementById("gen").textContent = "generated " + D.generated.replace("T", " ").slice(0, 16) + " UTC · " + D.people.length.toLocaleString() + " people · " + D.portfolio.length + " portfolio candidates";

function spark(years) {
  const ys = Object.keys(years).map(Number).filter(y => y > 1990); if (!ys.length) return "";
  const lo = Math.min(2004, ...ys), hi = new Date().getFullYear(), max = Math.max(...Object.values(years), 1);
  const w = 3, h = 18, ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg");
  s.setAttribute("width", (hi - lo + 1) * w); s.setAttribute("height", h); s.setAttribute("class", "spark");
  for (let y = lo; y <= hi; y++) { const v = years[y] || 0; if (!v) continue;
    const r = document.createElementNS(ns, "rect"), bh = Math.max(2, Math.round(Math.sqrt(v / max) * h));
    r.setAttribute("x", (y - lo) * w); r.setAttribute("y", h - bh); r.setAttribute("width", w - 1); r.setAttribute("height", bh);
    r.setAttribute("fill", "currentColor"); r.setAttribute("opacity", ".55"); r.append(Object.assign(document.createElementNS(ns, "title"), { textContent: y + ": " + v }));
    s.append(r); }
  return s; }
const personCell = p => el("td", {}, el("div", { class: "name" }, p.name || p.key),
  el("div", { class: "mut" }, [p.title, p.company].filter(Boolean).join(" · ") || (p.domain || "")),
  el("div", { class: "em" }, p.emails.slice(0, 3).join(", ") + (p.emails.length > 3 ? " +" + (p.emails.length - 3) : "")),
  p.linkedin ? el("a", { href: p.linkedin, target: "_blank", rel: "noopener" }, "LinkedIn") : null,
  p.enr && p.enr !== "accepted" ? el("span", { class: "chip warn" }, "enrichment: " + p.enr) : null,
  p.enr === "accepted" ? el("span", { class: "chip ok" }, "per context.dev " + p.enrScore) : null);
const history = p => el("td", {}, ...p.affs.map(a => el("div", { class: "mut" }, (a[0] || "?") + (a[1] ? " · " + a[1] : "") + " " + [a[2], a[4] ? "now" : a[3]].filter(Boolean).join("–"))));
const contactCell = p => el("td", {}, el("div", {}, (p.last || "") ), el("div", { class: "mut" }, "since " + (p.first || "?") + (p.peakYears ? " · peak " + p.peakYears : "")), spark(p.years));
const counts = p => el("td", { class: "num" }, el("div", {}, p.sent + " sent"), el("div", { class: "mut" }, p.recv + " recv · " + p.meet + " met"));
function classActions(p) {
  const cur = got(p.key, "class"), hide = got(p.key, "hide");
  const b = (label, kind, val, on) => el("button", { class: "btn sm" + (on ? " on" : ""), onclick: e => { decide(p.key, kind, val); render(); } }, label);
  return el("td", {}, b("Keep", "class", "human_likely", cur === "human_likely"), " ", b("Not a person", "class", "automated", cur === "automated"), " ",
    b("Hide", "hide", true, hide), " ", b("Reconnect", "reconnect", true, got(p.key, "reconnect")),
    el("div", { class: "mut" }, "last thread: kaymail.py show " + (p.lastMsg || "?")),
    el("div", { class: "mut" }, p.cls.replace("_", " ") + (p.action ? " · Twenty: " + p.action.replace("_", " ") : "")));
}

const VIEWS = {
  portfolio: { label: "Portfolio", help: "Companies with investor updates or deal documents in your mail. Confirm the real ones and pick the vehicle; only confirmed ones become Investment rows. 'fund?' means Twenty has it as a VC or fund, so the updates are probably LP reports.",
    rows: () => D.portfolio, search: r => [r.name, r.domain, r.via, ...r.founders].join(" "),
    cols: [["Company", r => r.name], ["Evidence", r => r.ev.update_months || 0, true], ["Founders", null], ["Vehicle", null], ["", null]],
    row: r => { const dv = got(r.key, "portfolio"), veh = got(r.key, "vehicle") || r.vehicle || "";
      const sel = el("select", { onchange: e => decide(r.key, "vehicle", e.target.value) },
        ["", "LearnStart", "Humain", "Mandatory Ventures", "Personal (angel)", "Other"].map(v => el("option", v === veh ? { value: v, selected: "" } : { value: v }, v || "vehicle…")));
      return el("tr", {}, el("td", {}, el("div", { class: "name" }, r.name), el("div", { class: "mut" }, r.domain || ("via " + r.via + " (name from subject line)")),
          el("span", { class: "chip" + (r.conf === "strong" ? " ok" : "") }, r.conf), r.fundLike ? el("span", { class: "chip warn" }, "fund? " + (r.twentyType || "")) : null),
        el("td", { class: "num" }, el("div", {}, (r.ev.update_months || 0) + " months of updates"), el("div", { class: "mut" }, (r.ev.update_emails || 0) + " updates · " + (r.ev.deal_doc_emails || 0) + " deal docs"),
          el("div", { class: "mut" }, (r.ev.first || "") + " → " + (r.ev.last || "")), el("div", { class: "mut" }, Object.keys(r.ev.received_at || {}).join(", "))),
        el("td", {}, r.founders.join(", ") || el("span", { class: "mut" }, "—")),
        el("td", {}, sel),
        el("td", {}, el("button", { class: "btn sm" + (dv === "confirm" ? " on" : ""), onclick: () => { decide(r.key, "portfolio", "confirm"); render(); } }, "Portfolio"), " ",
          el("button", { class: "btn sm" + (dv === "reject" ? " on" : ""), onclick: () => { decide(r.key, "portfolio", "reject"); render(); } }, "Not portfolio"))); } },
  quiet: { label: "Gone quiet", help: "People you were close to at some point who have been silent in both directions for 18+ months, strongest peak first.",
    rows: () => D.people.filter(p => p.quiet).sort((a, b) => b.peak - a.peak), search: p => [p.name, p.company, ...p.emails].join(" "),
    cols: [["Person", p => p.name], ["Last contact", p => p.last], ["History", null], ["Mail", p => p.sent, true], ["", null]],
    row: p => el("tr", {}, personCell(p), contactCell(p), history(p), counts(p), classActions(p)) },
  tier: { label: "Tiering", help: "25 at a time, strongest untiered first. Keys: 0–5 set the tier, Enter accepts the suggestion, j/k move. Export when you stop.", batch: true,
    rows: () => D.people.filter(p => p.cls !== "unsure" && !p.tiered && !got(p.key, "tier") && !got(p.key, "hide")).slice(0, 25),
    cols: [["Person", null], ["Last contact", null], ["History", null], ["Mail", null], ["Tier", null]],
    row: (p, i) => el("tr", { "data-i": i }, personCell(p), contactCell(p), history(p), counts(p),
      el("td", {}, ...["S0", "S1", "S2", "S3", "S4", "S5"].map(t => el("button", { class: "btn sm" + (t === p.suggested ? " on" : ""), onclick: () => { decide(p.key, "tier", t); render(); } }, t.slice(1))),
        el("div", { class: "mut" }, "suggested " + (p.suggested || "?").slice(1)))) },
  top: { label: "Everyone", help: "Every genuine or possible contact, strongest first. 'sample' marks the 200 looked up in this test run.",
    rows: () => D.people.filter(p => !got(p.key, "hide")), search: p => [p.name, p.company, p.title, p.cls, ...p.emails].join(" "),
    cols: [["Person", p => p.name], ["Strength", p => p.strength, true], ["Last contact", p => p.last], ["History", null], ["Mail", p => p.sent, true], ["", null]],
    row: p => el("tr", {}, personCell(p), el("td", { class: "num" }, p.strength.toFixed(1), p.sample ? el("div", {}, el("span", { class: "chip" }, "sample")) : null), contactCell(p), history(p), counts(p), classActions(p)) },
  review: { label: "Review", help: "Unsure contacts, possible same-person pairs, enrichment matches below the bar, and possible duplicates in Twenty.",
    rows: () => [...D.pairs.map(x => ({ t: "pair", ...x })), ...D.enrReview.map(x => ({ t: "enr", ...x })),
      ...D.people.filter(p => p.action === "possible_duplicate").map(p => ({ t: "dup", p })),
      ...D.people.filter(p => p.cls === "unsure").slice(0, 400).map(p => ({ t: "unsure", p }))],
    search: r => JSON.stringify(r), cols: [["What", null], ["Detail", null], ["", null]],
    row: r => {
      if (r.t === "pair") return el("tr", {}, el("td", {}, el("span", { class: "chip" }, "same person?")), el("td", {}, el("div", {}, (r.nameA || "") + " · " + r.a), el("div", {}, (r.nameB || "") + " · " + r.b), el("div", { class: "mut" }, r.why)),
        el("td", {}, el("button", { class: "btn sm" + (got(r.a, "merge") === r.b ? " on" : ""), onclick: () => { decide(r.a, "merge", r.b); render(); } }, "Same person"), " ", el("button", { class: "btn sm" + (got(r.a, "merge") === false ? " on" : ""), onclick: () => { decide(r.a, "merge", false); render(); } }, "Different")));
      if (r.t === "enr") return el("tr", {}, el("td", {}, el("span", { class: "chip warn" }, "is this them? " + r.score)), el("td", {}, el("div", {}, r.key), el("div", { class: "name" }, r.candidate || "?"), el("div", { class: "mut" }, [r.title, r.org].filter(Boolean).join(" · ")), r.linkedin ? el("a", { href: r.linkedin, target: "_blank", rel: "noopener" }, "LinkedIn") : null),
        el("td", {}, el("button", { class: "btn sm" + (got(r.key, "enrichment") === "accept" ? " on" : ""), onclick: () => { decide(r.key, "enrichment", "accept"); render(); } }, "Yes"), " ", el("button", { class: "btn sm" + (got(r.key, "enrichment") === "reject" ? " on" : ""), onclick: () => { decide(r.key, "enrichment", "reject"); render(); } }, "No")));
      const p = r.p; return el("tr", {}, el("td", {}, el("span", { class: "chip" + (r.t === "dup" ? " warn" : "") }, r.t === "dup" ? "possible Twenty duplicate" : "unsure"), el("div", { class: "mut" }, p.why)), personCell(p), classActions(p)); } },
  companies: { label: "By company", help: "Companies by the combined strength of the people you know there.",
    rows: () => { const m = {}; for (const p of D.people) if (p.domain) (m[p.domain] = m[p.domain] || { domain: p.domain, name: p.company || p.domain, s: 0, ppl: [] }), m[p.domain].s += p.strength, m[p.domain].ppl.push(p);
      return Object.values(m).sort((a, b) => b.s - a.s); }, search: c => [c.name, c.domain, ...c.ppl.map(p => p.name)].join(" "),
    cols: [["Company", c => c.name], ["Strength", c => c.s, true], ["People", null]],
    row: c => el("tr", {}, el("td", {}, el("div", { class: "name" }, c.name), el("div", { class: "mut" }, c.domain)), el("td", { class: "num" }, c.s.toFixed(1)),
      el("td", {}, ...c.ppl.slice(0, 12).map(p => el("span", { class: "chip" }, p.name + (p.last ? " · " + p.last.slice(0, 4) : ""))))) },
};
let view = "portfolio", q = "", sortI = null, sortDir = -1, shown = 300, focus = 0;
const nav = document.getElementById("nav");
for (const [k, v] of Object.entries(VIEWS)) nav.append(el("button", { "data-v": k, onclick: () => { view = k; q = ""; sortI = null; shown = 300; focus = 0; render(); } }, v.label));
function render() {
  const V = VIEWS[view]; [...nav.children].forEach(b => b.classList.toggle("on", b.dataset.v === view));
  document.getElementById("help").textContent = V.help;
  const bar = document.getElementById("bar"); bar.replaceChildren();
  let rows = V.rows();
  if (V.search) { const s = el("input", { type: "search", placeholder: "Search…", value: q }); s.oninput = e => { q = e.target.value; shown = 300; draw(); }; bar.append(s); }
  const info = el("span", { class: "sub" }); bar.append(info);
  const main = document.getElementById("main");
  function draw() {
    let r = rows; if (q && V.search) { const t = q.toLowerCase(); r = r.filter(x => V.search(x).toLowerCase().includes(t)); }
    if (sortI != null) { const f = V.cols[sortI][1]; r = [...r].sort((a, b) => { const x = f(a), y = f(b); return (x > y ? 1 : x < y ? -1 : 0) * sortDir; }); }
    info.textContent = r.length.toLocaleString() + " rows";
    const thead = el("tr", {}, ...V.cols.map(([h, f, num], i) => el("th", { class: num ? "num" : "", onclick: f ? () => { sortDir = sortI === i ? -sortDir : -1; sortI = i; draw(); } : null }, h + (sortI === i ? (sortDir < 0 ? " ↓" : " ↑") : ""))));
    const tb = el("tbody", {}, ...r.slice(0, shown).map((x, i) => V.row(x, i)));
    if (V.batch) [...tb.children].forEach((tr, i) => tr.classList.toggle("focus", i === focus));
    main.replaceChildren(el("table", {}, el("thead", {}, thead), tb),
      r.length > shown ? el("button", { class: "btn more", onclick: () => { shown += 300; draw(); } }, "Show more") : null,
      V.batch && !r.length ? el("p", {}, "Nothing left to tier. Export your decisions.") : null);
    main._rows = r; }
  draw(); }
document.addEventListener("keydown", e => {
  if (view !== "tier" || e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  const r = document.getElementById("main")._rows || []; const p = r[focus]; if (!p) return;
  if (/^[0-5]$/.test(e.key)) { decide(p.key, "tier", "S" + e.key); toast(p.name + " → " + e.key); render(); }
  else if (e.key === "Enter" && p.suggested) { decide(p.key, "tier", p.suggested); toast(p.name + " → " + p.suggested.slice(1)); render(); }
  else if (e.key === "j") { focus = Math.min(r.length - 1, focus + 1); render(); }
  else if (e.key === "k") { focus = Math.max(0, focus - 1); render(); } });
pending(); render();
</script></body></html>
"""
