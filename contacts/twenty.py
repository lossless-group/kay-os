"""Stage 7: read Lossless Twenty, match, and stage. Writes files, never to Twenty.

Each staged row carries an action: create, fill_empty, already_there,
possible_duplicate. Pushing is push_twenty.py's job, run with a SQL selection.
"""
import csv, json, re, time, urllib.error, urllib.parse, urllib.request

from store import DATA_DIR, FREE_MAIL, is_free, domain_of, normalize, now, org_domain

STAGED_CLASSES = ("human_strong", "human_likely", "unsure")


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def fetch_all(server, key, obj, extra=""):
    out, cursor = [], None
    while True:
        q = f"limit=200{extra}" + (f"&starting_after={urllib.parse.quote(cursor)}" if cursor else "")
        req = urllib.request.Request(f"{server.rstrip('/')}/rest/{obj}?{q}", headers={"Authorization": f"Bearer {key}"})
        for attempt in range(6):
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    d = json.load(r)
                break
            except urllib.error.HTTPError as e:
                if e.code == 429 or e.code >= 500:
                    time.sleep(2 + attempt * 2)
                    continue
                raise
        out += d["data"][obj]
        if not d["pageInfo"]["hasNextPage"]:
            return out
        cursor = d["pageInfo"]["endCursor"]


def snapshot(db, server, key):
    db.execute("DROP TABLE IF EXISTS twenty_snapshot")
    db.execute("CREATE TABLE twenty_snapshot (object TEXT, id TEXT, deleted INTEGER, json TEXT, PRIMARY KEY (object, id))")
    counts = {}
    for obj in ("people", "companies", "affiliations", "investments"):
        rows = fetch_all(server, key, obj)
        deleted = []
        if obj == "companies":  # a soft-deleted company still holds its domain
            try:
                deleted = fetch_all(server, key, obj, "&filter=" + urllib.parse.quote("deletedAt[is]:NOT_NULL"))
            except Exception:
                deleted = []
        db.executemany("INSERT OR REPLACE INTO twenty_snapshot VALUES (?,?,?,?)",
                       [(obj, r["id"], 0, json.dumps(r)) for r in rows] + [(obj, r["id"], 1, json.dumps(r)) for r in deleted])
        counts[obj] = len(rows)
        if deleted:
            counts[f"{obj}_in_trash"] = len(deleted)
    db.commit()
    log(f"twenty snapshot: {counts}")
    return counts


def host(url):
    url = (url or "").strip().lower()
    if not url:
        return ""
    if "://" not in url:
        url = "https://" + url
    h = urllib.parse.urlparse(url).hostname or ""
    return org_domain(h.removeprefix("www.")) if h else ""


def li_key(url):
    m = re.search(r"linkedin\.com/in/([^/?#]+)", (url or "").lower())
    return m.group(1).strip("/") if m else ""


def best_enrichment(db, pid, verdict=None):
    """verdict: Michael's 'accept' or 'reject' from the page, which beats the score rule."""
    r = db.execute("SELECT response, status, score, accepted, fetched_at FROM enrichments WHERE person_id=? AND http=200 "
                   "ORDER BY accepted DESC, score DESC LIMIT 1", (pid,)).fetchone()
    if not r:
        return None, None
    person = (json.loads(r[0]).get("match") or {}).get("person") or {}
    ok = bool(r[3]) if verdict is None else verdict == "accept" and r[1] == "candidate"
    if verdict == "reject":
        status = "rejected"
    else:
        status = "accepted" if ok else ("needs_review" if r[1] == "candidate" else r[1])
    return person, {"status": status, "score": r[2], "date": r[4][:10]}


def stage(db):
    snap = lambda obj: [(json.loads(j), d) for j, d in db.execute("SELECT json, deleted FROM twenty_snapshot WHERE object=?", (obj,))]
    t_people = [p for p, _ in snap("people")]
    t_companies = snap("companies")
    by_email, by_li, by_name_dom, by_name = {}, {}, {}, {}
    comp_domain = {}
    comp_by_domain = {}
    for c, deleted in t_companies:
        d = host((c.get("domainName") or {}).get("primaryLinkUrl"))
        comp_domain[c["id"]] = d
        if d and (d not in comp_by_domain or not deleted):
            comp_by_domain[d] = (c, deleted)
    for p in t_people:
        em = p.get("emails") or {}
        for e in [em.get("primaryEmail")] + list(em.get("additionalEmails") or []):
            if e:
                by_email[normalize(e)] = p
        k = li_key((p.get("linkedinLink") or {}).get("primaryLinkUrl"))
        if k:
            by_li[k] = p
        nm = " ".join(filter(None, [(p.get("name") or {}).get("firstName"), (p.get("name") or {}).get("lastName")])).lower()
        if nm:
            by_name.setdefault(nm, []).append(p)
            if comp_domain.get(p.get("companyId")):
                by_name_dom[(nm, comp_domain[p["companyId"]])] = p
    t_aff = {(a.get("personId"), a.get("organizationId")) for a, _ in snap("affiliations")}

    # person-level choices are saved against one address; resolve them to whoever owns that address now
    owner = dict(db.execute("SELECT address, person_id FROM person_addresses").fetchall())

    def by_person(kind):
        out = {}
        for subj, val, at in db.execute("SELECT subject, value, decided_at FROM decisions WHERE kind=? ORDER BY decided_at", (kind,)):
            if subj in owner:
                out[owner[subj]] = json.loads(val)
        return out

    tiers, verdicts, hidden = by_person("tier"), by_person("enrichment"), {k for k, v in by_person("hide").items() if v is True}
    for t in ("stage_twenty_people", "stage_twenty_companies", "stage_twenty_affiliations", "stage_twenty_investments"):
        db.execute(f"DROP TABLE IF EXISTS {t}")
    db.executescript("""
    CREATE TABLE stage_twenty_people (person_id TEXT PRIMARY KEY, action TEXT, twenty_id TEXT, match_how TEXT,
      name TEXT, first TEXT, last TEXT, primary_email TEXT, other_emails TEXT, linkedin TEXT, job_title TEXT,
      company_domain TEXT, company_name TEXT, city TEXT, country TEXT, class TEXT, class_reason TEXT,
      strength REAL, peak REAL, peak_years TEXT, first_contact TEXT, last_contact TEXT, sent INTEGER,
      received INTEGER, meetings INTEGER, gone_quiet INTEGER, portfolio_founder INTEGER, suggested_tier TEXT,
      tier TEXT, enrichment_status TEXT, enrichment_score INTEGER, changes TEXT, sources TEXT, sample INTEGER);
    CREATE TABLE stage_twenty_companies (domain TEXT PRIMARY KEY, action TEXT, twenty_id TEXT, in_trash INTEGER,
      name TEXT, twenty_org_type TEXT, fund_like INTEGER, people INTEGER, strength REAL, portfolio_confidence TEXT,
      suggested_vehicle TEXT, evidence TEXT);
    CREATE TABLE stage_twenty_affiliations (person_id TEXT, org_domain TEXT, org_name TEXT, title TEXT, start TEXT,
      end TEXT, is_current INTEGER, source TEXT, action TEXT, twenty_person_id TEXT, twenty_company_id TEXT);
    CREATE TABLE stage_twenty_investments (domain TEXT, company_name TEXT, vehicle TEXT, source TEXT, action TEXT);
    """)

    history = {}
    for pid_, d_ in db.execute("SELECT person_id, org_domain FROM affiliations WHERE org_domain IS NOT NULL"):
        history.setdefault(pid_, set()).add(d_)

    def name_only_ok(t, domains):
        if (t.get("emails") or {}).get("primaryEmail"):
            return False
        cd = comp_domain.get(t.get("companyId"))
        return not t.get("companyId") or (cd and cd in domains)

    people = db.execute(f"SELECT * FROM people WHERE class IN {STAGED_CLASSES}").fetchall()
    staged_domains = {}
    for p in people:
        pid = p["person_id"]
        if pid in hidden:
            continue
        addrs = [r[0] for r in db.execute("SELECT address FROM person_addresses WHERE person_id=?", (pid,))]
        work = [a for a in addrs if not is_free(domain_of(a))]
        enr, meta = best_enrichment(db, pid, verdicts.get(pid))
        ok = meta and meta["status"] == "accepted"
        role = (enr or {}).get("current_role") or {} if ok else {}
        org = role.get("organization") or {}
        linkedin = next((u for u in (enr or {}).get("social_urls", []) if "linkedin.com/in/" in u), "") if ok else ""
        loc = (enr or {}).get("location") or {} if ok else {}
        company_domain = (org_domain(org["domain"].lower().removeprefix("www.")) if org.get("domain") else
                          (org_domain(domain_of(work[0])) if work else ""))
        company_name = org.get("name") or ""
        first, last = p["first"], p["last"]
        if ok and (enr.get("name") or {}).get("first"):
            first, last = enr["name"]["first"], enr["name"].get("last") or last
        name = f"{first} {last}".strip() or p["name"]
        primary = work[0] if work else p["primary_address"]
        sources = {"counts": "mail headers"}
        if ok:
            sources.update({k: f"context.dev, score {meta['score']}, {meta['date']}" for k in ("job_title", "linkedin", "company", "city")})

        match, how = None, None
        for a in addrs:
            if a in by_email:
                match, how = by_email[a], "email"
                break
        if not match and li_key(linkedin) in by_li:
            match, how = by_li[li_key(linkedin)], "linkedin"
        if not match and name and (name.lower(), company_domain) in by_name_dom:
            match, how = by_name_dom[(name.lower(), company_domain)], "name + company"
        if (not match and name and len(by_name.get(name.lower(), [])) == 1
                and name_only_ok(by_name[name.lower()][0], history.get(pid, set()) | {company_domain})):
            match, how = by_name[name.lower()][0], "name (unique in Twenty, record has no email)"
        changes = {}
        if match:
            action = "already_there"
            tem = match.get("emails") or {}
            have = {normalize(e) for e in [tem.get("primaryEmail")] + list(tem.get("additionalEmails") or []) if e}
            if not tem.get("primaryEmail"):
                changes["emails.primaryEmail"] = primary
            missing = [a for a in addrs if a not in have and a != changes.get("emails.primaryEmail")]
            if missing:
                changes["emails.additionalEmails+"] = missing
            if not match.get("jobTitle") and role.get("title"):
                changes["jobTitle"] = role["title"]
            if not (match.get("linkedinLink") or {}).get("primaryLinkUrl") and linkedin:
                changes["linkedinLink"] = linkedin
            if not match.get("companyId") and company_domain:
                changes["company"] = company_domain
            if changes:
                action = "fill_empty"
        elif name.lower() in by_name:
            action, how = "possible_duplicate", "same name, different or no company"
            match = by_name[name.lower()][0]
        else:
            action = "create"
        if company_domain and not is_free(company_domain):
            staged_domains.setdefault(company_domain, company_name)
        db.execute("INSERT INTO stage_twenty_people VALUES (%s)" % ",".join("?" * 34), (
            pid, action, match["id"] if match else None, how, name, first, last, primary,
            json.dumps([a for a in addrs if a != primary]), linkedin, role.get("title"), company_domain, company_name,
            loc.get("city"), loc.get("country"), p["class"], p["class_reason"], p["strength"], p["peak"], p["peak_years"],
            (p["first_contact"] or "")[:10], (p["last_contact"] or "")[:10], p["sent"], p["received"], p["meetings"],
            p["gone_quiet"], p["portfolio_founder"], p["suggested_tier"], tiers.get(pid),
            meta["status"] if meta else None, meta["score"] if meta else None, json.dumps(changes) if changes else None,
            json.dumps(sources), p["sample"]))

    # companies: everyone's employer plus every portfolio candidate
    for o in db.execute("SELECT * FROM orgs WHERE portfolio_confidence IS NOT NULL"):
        staged_domains.setdefault(o["domain"], "")
    for d, enr_name in staged_domains.items():
        o = db.execute("SELECT * FROM orgs WHERE domain=?", (d,)).fetchone()
        tc, deleted = comp_by_domain.get(d, (None, 0))
        types = (tc or {}).get("orgType") or []
        fund_like = int(any(t in types for t in ("VC_FIRM", "MICRO_FUND_SOLO_GP", "CVC", "FUND_OF_FUNDS", "PE_GROWTH",
                                                 "SINGLE_FAMILY_OFFICE", "MULTI_FAMILY_OFFICE", "ANGEL_GROUP_SYNDICATE")))
        action = ("in_trash" if deleted else "already_there") if tc else "create"
        name = (tc or {}).get("name") or enr_name or (o["name"] if o else d.split(".")[0].capitalize())
        db.execute("INSERT INTO stage_twenty_companies VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", (
            d, action, tc["id"] if tc else None, deleted, name, ",".join(types) or None, fund_like,
            o["people"] if o else 0, o["strength"] if o else 0, o["portfolio_confidence"] if o else None,
            o["suggested_vehicle"] if o else None, o["evidence"] if o else None))
        if o and o["portfolio_confidence"] == "confirmed":
            db.execute("INSERT INTO stage_twenty_investments VALUES (?,?,?,?,?)",
                       (d, name, o["suggested_vehicle"], f"Per Michael, {now()[:10]}; mail evidence {o['evidence']}", "create"))

    comp_ids = {r[0]: r[1] for r in db.execute("SELECT domain, twenty_id FROM stage_twenty_companies")}
    pmap = {r[0]: r[1] for r in db.execute("SELECT person_id, twenty_id FROM stage_twenty_people WHERE action IN ('already_there','fill_empty')")}
    for a in db.execute("""SELECT a.* FROM affiliations a JOIN stage_twenty_people s ON s.person_id=a.person_id
                           WHERE a.org_domain IS NOT NULL OR a.org_name IS NOT NULL"""):
        tp, tc = pmap.get(a["person_id"]), comp_ids.get(a["org_domain"])
        action = "already_there" if tp and tc and (tp, tc) in t_aff else "create"
        db.execute("INSERT INTO stage_twenty_affiliations VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                   (*tuple(a), action, tp, tc))
    db.commit()
    return export(db)


def export(db):
    out = DATA_DIR / "staging"
    out.mkdir(exist_ok=True)
    counts = {}
    for t, f in (("stage_twenty_people", "people.csv"), ("stage_twenty_companies", "companies.csv"),
                 ("stage_twenty_affiliations", "affiliations.csv"), ("stage_twenty_investments", "investments.csv")):
        cur = db.execute(f"SELECT * FROM {t}")
        cols = [c[0] for c in cur.description]
        with open(out / f, "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(cols)
            w.writerows(cur)
        counts[t] = {r[0] or "-": r[1] for r in db.execute(f"SELECT action, count(*) FROM {t} GROUP BY action")}
    cls = {r[0]: r[1] for r in db.execute("SELECT class, count(*) FROM stage_twenty_people GROUP BY class")}
    portfolio = {r[0]: r[1] for r in db.execute(
        "SELECT portfolio_confidence, count(*) FROM stage_twenty_companies WHERE portfolio_confidence IS NOT NULL GROUP BY 1")}
    fund_like = db.execute("SELECT count(*) FROM stage_twenty_companies WHERE portfolio_confidence IS NOT NULL AND fund_like=1").fetchone()[0]
    (out / "README.md").write_text(f"""# Staged for Lossless Twenty ({now()})

Nothing here has been written to Twenty. Same rows are in contacts.sqlite as
`stage_twenty_*`, so any selection is SQL, e.g.

    sqlite3 ~/.local/share/kay-os/contacts/contacts.sqlite \\
      "select name, company_name, strength, action from stage_twenty_people
       where class in ('human_strong','human_likely') and strength >= 6 order by strength desc"

## Counts

- People by action: {json.dumps(counts['stage_twenty_people'])}
- People by class: {json.dumps(cls)}
- Companies by action: {json.dumps(counts['stage_twenty_companies'])}
- Portfolio candidates by confidence: {json.dumps(portfolio)} ({fund_like} of them are VC/fund-type in Twenty, so likely LP reports, not portfolio)
- Affiliations by action: {json.dumps(counts['stage_twenty_affiliations'])}
- Investments (confirmed portfolio only): {json.dumps(counts['stage_twenty_investments'])}

## Actions

- `create`: not in Twenty.
- `fill_empty`: in Twenty; `changes` lists only fields that are empty there (and emails it lacks).
- `already_there`: in Twenty, nothing to add.
- `possible_duplicate`: a Twenty person with the same name but a different or no company; check before pushing.
- `in_trash` (companies): a deleted Twenty company holds this domain; restore it rather than create.

## Columns worth knowing

- `class`: human_strong (you wrote directly and they replied in thread), human_likely, unsure.
- `strength`: relationship strength over all time; `peak` and `peak_years`: the best three-year window.
- `gone_quiet`: strong at peak, nothing either way for 18+ months.
- `enrichment_status`: accepted (score >= 85 and employer matches), needs_review, not_found. Only accepted
  enrichment fills job_title, linkedin, company, city.
- `tier`: set by you on the page; `suggested_tier` is kay-os's guess and is never pushed on its own.
- `sources`: where each field came from.
""")
    log(f"staged: {counts}")
    return {**counts, "people_by_class": cls, "portfolio": portfolio, "portfolio_fund_like": fund_like}
