"""Stage 6: People Enrich through context.dev.

Sends names, work addresses and company domains. Never a subject or a body.
Every response is stored raw in `enrichments` before it is parsed, keyed by the
lookup, so nothing is paid for twice. Stops at the credit cap.
"""
import json, re, threading, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor

from store import FREE_MAIL, is_free, domain_of, now, org_domain

URL = "https://api.context.dev/v1/people/enrich"
ACCEPT_SCORE = 85


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def queue(db, sample_only):
    """People to look up, in priority order: founders, gone quiet, then by strength."""
    where = "class IN ('human_strong','human_likely','unsure')" + (" AND sample=1" if sample_only else "")
    rows = db.execute(f"""SELECT * FROM people WHERE {where}
        ORDER BY portfolio_founder DESC, gone_quiet DESC,
                 CASE WHEN class='unsure' THEN 1 ELSE 0 END, strength DESC""").fetchall()
    out = []
    for p in rows:
        addrs = [r[0] for r in db.execute("SELECT address FROM person_addresses WHERE person_id=?", (p["person_id"],))]
        work = [a for a in addrs if not is_free(domain_of(a))]
        if work:
            body = {"email": work[0]}
            key = f"email:{work[0]}"
            want = org_domain(domain_of(work[0]))
            missed = db.execute("SELECT 1 FROM enrichments WHERE lookup_key=? AND status='not_found'", (key,)).fetchone()
            if missed and p["first"] and p["last"]:
                # second try by name + company; a miss is free
                body = {"name": {"first": p["first"], "last": p["last"]}, "company": {"domain": want}}
                key = f"name:{p['first'].lower()} {p['last'].lower()}|{want}"
        else:
            # free-mail only: name + a company from a proposed work-address twin, else skip
            twin = db.execute("""SELECT b FROM merge_proposals WHERE a IN (%s) LIMIT 1""" % ",".join("?" * len(addrs)),
                              addrs).fetchone()
            if not (p["first"] and p["last"] and twin):
                continue
            want = org_domain(domain_of(twin[0]))
            body = {"name": {"first": p["first"], "last": p["last"]}, "company": {"domain": want}}
            key = f"name:{p['first'].lower()} {p['last'].lower()}|{want}"
        if p["first"] and p["last"] and "name" not in body:
            body["name"] = {"first": p["first"], "last": p["last"]}
        body["tags"] = ["kay-os-contacts"]
        body["timeoutOpts"] = {"milliseconds": 60000, "behavior": "return-partial"}
        out.append((p["person_id"], key, body, want))
    return out


def employer_domains(person):
    roles = [person.get("current_role") or {}] + list(person.get("experience") or [])
    doms, names = set(), set()
    for r in roles:
        org = (r or {}).get("organization") or {}
        if org.get("domain"):
            doms.add(org_domain(org["domain"].lower().removeprefix("www.")))
        if org.get("name"):
            names.add(re.sub(r"[^a-z0-9]", "", org["name"].lower()))
    return doms, names


def accepted(resp, want):
    m = (resp or {}).get("match") or {}
    if m.get("status") != "candidate":
        return "not_found", 0, False
    score = int(m.get("score") or 0)
    doms, names = employer_domains(m.get("person") or {})
    label = re.sub(r"[^a-z0-9]", "", want.split(".")[0])
    ok = score >= ACCEPT_SCORE and (want in doms or (len(label) >= 4 and any(label in n for n in names)))
    return "candidate", score, ok


def run(db, key, credits_cap, sample_only, concurrency=10):
    todo = [q for q in queue(db, sample_only)
            if not db.execute("SELECT 1 FROM enrichments WHERE lookup_key=? AND http=200", (q[1],)).fetchone()]
    lock = threading.Lock()
    state = {"spent": 0, "remaining": None, "calls": 0, "stop": None, "errors": 0}
    results = []

    def call(item):
        pid, lkey, body, want = item
        with lock:
            if state["stop"]:
                return None
        req = urllib.request.Request(URL, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
        for attempt in range(8):
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    http, resp = r.status, json.load(r)
            except urllib.error.HTTPError as e:
                http = e.code
                try:
                    resp = json.loads(e.read().decode() or "{}")
                except ValueError:
                    resp = {}
            except Exception as e:  # network trouble: retry, then record
                http, resp = None, {"error": type(e).__name__}
            if http == 429 or http is None or (http and http >= 500):
                time.sleep(2 + attempt * 2)
                continue
            break
        meta = (resp or {}).get("key_metadata") or (resp or {}).get("error_data") or {}
        spent = int(meta.get("credits_consumed") or 0)
        status, score, ok = accepted(resp, want) if http == 200 else (f"http_{http}", 0, False)
        with lock:
            state["calls"] += 1
            state["spent"] += spent
            if isinstance(meta.get("credits_remaining"), (int, float)):
                state["remaining"] = meta["credits_remaining"]
            if http == 402 or (state["remaining"] is not None and state["remaining"] < 20):
                state["stop"] = "out of credits"
            if credits_cap and state["spent"] >= credits_cap:
                state["stop"] = "credit cap reached"
            if http != 200:
                state["errors"] += 1
            results.append((lkey, pid, json.dumps(body), http, json.dumps(resp), status, score, int(ok), spent))
            if state["calls"] % 50 == 0:
                log(f"enrich: {state['calls']}/{len(todo)} calls, {state['spent']} credits, {state['remaining']} left")
        return True

    log(f"enrich: {len(todo)} lookups queued, cap {credits_cap or 'all'} credits")
    with ThreadPoolExecutor(concurrency) as ex:
        for i in range(0, len(todo), 200):  # write as we go, so a kill loses at most one chunk
            list(ex.map(call, todo[i:i + 200]))
            with lock:
                batch, results[:] = list(results), []
            db.executemany("""INSERT OR REPLACE INTO enrichments (lookup_key, person_id, request, http, response, status,
                score, accepted, credits, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?)""",
                           [(k, pid, req, http, resp, st, sc, ok, cr, now()) for k, pid, req, http, resp, st, sc, ok, cr in batch])
            db.commit()
            if state["stop"]:
                break
    st = db.execute("""SELECT count(*), sum(accepted), sum(status='candidate' AND accepted=0), sum(status='not_found'),
                       sum(http!=200), sum(credits) FROM enrichments""").fetchone()
    counts = {"calls_this_run": state["calls"], "credits_this_run": state["spent"], "credits_left": state["remaining"],
              "stopped": state["stop"], "errors_this_run": state["errors"],
              "all_time": {"lookups": st[0], "accepted": st[1], "needs_review": st[2], "not_found": st[3],
                           "errors": st[4], "credits": st[5]}}
    nf = db.execute("SELECT count(*), sum(credits) FROM enrichments WHERE status='not_found'").fetchone()
    counts["not_found_billed_credits"] = nf[1]
    log(f"enrich: {counts}")
    return counts


def relink(db):
    """Point every cached lookup at the person who now owns its address or name, after merges change ids."""
    moved = 0
    for key, pid in db.execute("SELECT lookup_key, person_id FROM enrichments").fetchall():
        new = None
        if key.startswith("email:"):
            r = db.execute("SELECT person_id FROM person_addresses WHERE address=?", (key[6:],)).fetchone()
            new = r and r[0]
        elif key.startswith("name:"):
            full, _, dom = key[5:].partition("|")
            first, _, last = full.partition(" ")
            r = db.execute("""SELECT p.person_id FROM people p JOIN person_addresses pa ON pa.person_id=p.person_id
                WHERE lower(p.first)=? AND lower(p.last)=? ORDER BY (pa.address LIKE ?) DESC LIMIT 1""",
                           (first, last, f"%@%{dom}")).fetchone()
            new = r and r[0]
        if new and new != pid:
            db.execute("UPDATE enrichments SET person_id=? WHERE lookup_key=?", (new, key))
            moved += 1
    db.commit()
    return {"enrichments_relinked": moved}


def apply(db):
    """Fold accepted enrichments into affiliations (context.dev work history wins for dates and titles)."""
    db.execute("DELETE FROM affiliations WHERE source LIKE 'context.dev%'")
    n = 0
    for pid, resp, fetched in db.execute("SELECT person_id, response, fetched_at FROM enrichments WHERE accepted=1"):
        person = (json.loads(resp).get("match") or {}).get("person") or {}
        roles = ([person["current_role"]] if person.get("current_role") else []) + list(person.get("experience") or [])
        seen = set()
        for r in roles:
            org = r.get("organization") or {}
            d = org_domain((org.get("domain") or "").lower().removeprefix("www.")) if org.get("domain") else None
            k = (d or org.get("name"), r.get("title"))
            if k in seen:
                continue
            seen.add(k)

            def ym(x):
                return f"{x['year']:04d}-{x.get('month') or 1:02d}" if x and x.get("year") else None
            db.execute("INSERT INTO affiliations VALUES (?,?,?,?,?,?,?,?)",
                       (pid, d, org.get("name"), r.get("title"), ym(r.get("start_date")), ym(r.get("end_date")),
                        int(bool(r.get("is_current"))), f"context.dev {fetched[:10]}"))
            n += 1
    db.commit()
    return {"affiliations_from_context_dev": n}
