// Contacts dashboard. Data: /api/data.json. Choices: POST /api/decisions, saved to contacts.sqlite.
// Text from mail is inserted with textContent, never as HTML.
const D = await fetch("/api/data.json").then(r => r.json());
const dec = {};
for (const d of await fetch("/api/decisions").then(r => r.json())) dec[d.subject + "|" + d.kind] = d;
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === "class") e.className = v; else if (k.startsWith("on")) e[k] = v; else if (v != null) e.setAttribute(k, v); }
  for (const k of kids.flat()) if (k != null) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e; };
const toast = m => { const t = document.getElementById("toast"); t.textContent = m; t.style.display = "block"; clearTimeout(toast.t); toast.t = setTimeout(() => t.style.display = "none", 1800); };
async function decide(subject, kind, value) {
  dec[subject + "|" + kind] = { subject, kind, value, at: new Date().toISOString() };
  const saved = document.getElementById("saved");
  try {
    const r = await fetch("/api/decisions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subject, kind, value }) });
    if (!r.ok) throw new Error((await r.json()).error || r.status);
    saved.textContent = "saved " + new Date().toLocaleTimeString();
  } catch (e) { saved.textContent = "not saved: " + e.message; toast("Couldn't save that choice: " + e.message); } }
const got = (s, k) => (dec[s + "|" + k] || {}).value;
function pending() {}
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
  tier: { label: "Tiering", help: "25 at a time, strongest untiered first. Keys: 0–5 set the tier, Enter accepts the suggestion, j/k move. Every choice is saved as you make it.", batch: true,
    rows: () => D.people.filter(p => p.cls !== "unsure" && !got(p.key, "tier") && !got(p.key, "hide")).slice(0, 25),
    cols: [["Person", null], ["Last contact", null], ["History", null], ["Mail", null], ["Tier", null]],
    row: (p, i) => el("tr", { "data-i": i }, personCell(p), contactCell(p), history(p), counts(p),
      el("td", {}, ...["S0", "S1", "S2", "S3", "S4", "S5"].map(t => el("button", { class: "btn sm" + (t === p.suggested ? " on" : ""), onclick: () => { decide(p.key, "tier", t); render(); } }, t.slice(1))),
        el("div", { class: "mut" }, "suggested " + (p.suggested || "?").slice(1)))) },
  top: { label: "Everyone", help: "Every genuine or possible contact, strongest first. 'sample' marks the people looked up in the test run.",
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
      V.batch && !r.length ? el("p", {}, "Nothing left to tier.") : null);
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
