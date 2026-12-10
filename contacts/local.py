"""Stages 1-5: harvest, header scan, people, scoring, companies, portfolio. Local only.

Reads headers, counts and dates from index.sqlite, and the header block (never
the body) of raw .eml files. Subjects are read only for the portfolio keyword
match, on this machine. Nothing here talks to the network.
"""
import collections, email.utils, heapq, json, math, re, time, unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path

from store import (FREE_MAIL, is_free, MAIL_DIR, DATA_DIR, clean_name, domain_of, looks_personal, my_addresses,
                   normalize, now, org_domain, reset_derived)

AUTOMATED_LOCAL = re.compile(
    r"(^|[._+-])(no-?reply|do-?not-?reply|donotreply|notifications?|notify|mailer-daemon|postmaster|bounces?|"
    r"alerts?|automated|auto-?confirm|calendar-notification|invitations?|digest|newsletters?|news|"
    r"receipts?|system|daemon|robot|bot)([._+-]|$)", re.I)
ROLE_LOCAL = set("""info team support hello hi contact admin office billing accounts accounting finance
sales marketing press media hr jobs careers recruiting help service events partners invest investors
founders legal ops operations community membership members feedback enquiries inquiries reception
general""".split())
AUTOMATED_DOMAINS = re.compile(
    r"(mailchimp|mcsv\.net|mcdlv\.net|sendgrid|mailgun|amazonses|sparkpost|mandrill|constantcontact|"
    r"hubspot(email)?|marketo|exacttarget|salesforce|intercom|zendesk|freshdesk|helpscout|substack|"
    r"beehiiv|convertkit|facebookmail|linkedin|twitter|x\.com|meetup|eventbrite|github|atlassian|slack|"
    r"calendly|docusign|dropbox|google\.com|googlegroups|youtube|apple\.com|amazon\.|paypal|stripe|"
    r"quickbooks|intuit|squarespace|wix|shopify|zoom\.us|notion|asana|trello|evernote|uber|lyft|airbnb|"
    r"bounce|email\.|e\.|mail\.|news\.|info\.|mkt|bnc\d|rsgsv|ccsend)", re.I)
PLATFORM_DOMAINS = re.compile(
    r"(visible\.vc|carta\.com|docusign|angellist|angel\.co|mailchimp|mcsv|substack|beehiiv|cabal|"
    r"hubspot|sendgrid|mailgun|convertkit|googlegroups|google\.com|intercom|notion|pandadoc|hellosign|"
    r"dropboxmail|box\.com|ltse|pulley|juniper|foundersuite|docsend|sendinblue|brevo|klaviyo|"
    r"constantcontact|campaign-archive)", re.I)

UPDATE_Q = ('"investor update" OR "investors update" OR "investor updates" OR "shareholder update" OR '
            '"stakeholder update" OR "monthly update" OR "quarterly update" OR "investor letter" OR '
            '"board update" OR "monthly investor" OR "quarterly investor"')
DOCS_Q = ('"cap table" OR carta OR "side letter" OR "capital call" OR "pro rata" OR "SAFE agreement" OR '
          '"convertible note" OR "stock certificate" OR "409a" OR "share certificate"')

VEHICLE_BY_ACCOUNT_DOMAIN = {"learnstart.vc": "LearnStart", "humain.vc": "Humain",
                             "mandatory.ventures": "Mandatory Ventures", "gmail.com": "Personal (angel)"}


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


# ---------------------------------------------------------------- stage 1: harvest
def harvest(db):
    me = my_addresses(db)
    reset_derived(db)
    stats = collections.defaultdict(lambda: {
        "sent_direct": 0, "sent_crowd": 0, "received": 0, "first_out": None, "last_out": None,
        "first_in": None, "last_in": None, "years": collections.defaultdict(lambda: [0, 0, 0]),
        "names_mine": collections.Counter(), "names_theirs": collections.Counter(),
        "accounts": collections.Counter(), "last": ("", 0), "incoming": []})
    thread_out = collections.defaultdict(set)
    thread_in = collections.defaultdict(set)
    seen = set()
    n = 0
    for mid, account, thread, date, frm, to, labels, msgid, sha in db.execute(
            "SELECT id, account, thread_id, date, from_addr, to_addr, labels, message_id, sha256 "
            "FROM mail.messages WHERE is_primary=1 ORDER BY date"):
        key = (msgid or "").strip() or sha
        if key in seen:
            continue
        seen.add(key)
        n += 1
        date = date or ""
        year = date[:4]
        senders = [(nm, normalize(a)) for nm, a in email.utils.getaddresses([frm or ""]) if "@" in a]
        sender = senders[0][1] if senders else ""
        outgoing = sender in me or (labels and "\\Sent" in labels)
        tkey = (account, thread)
        if outgoing:
            rcpts = [(nm, normalize(a)) for nm, a in email.utils.getaddresses([to or ""]) if "@" in a]
            rcpts = [(nm, a) for nm, a in rcpts if a and a not in me]
            direct = len({a for _, a in rcpts}) <= 5
            for nm, a in rcpts:
                s = stats[a]
                s["sent_direct" if direct else "sent_crowd"] += 1
                s["first_out"] = s["first_out"] or date
                s["last_out"] = date
                if year:
                    s["years"][year][0] += 1
                if nm:
                    s["names_mine"][nm] += 1
                s["accounts"][account] += 1
                s["last"] = max(s["last"], (date, mid))
                thread_out[tkey].add(a)
        elif sender:
            s = stats[sender]
            s["received"] += 1
            s["first_in"] = s["first_in"] or date
            s["last_in"] = date
            if year:
                s["years"][year][1] += 1
            if senders[0][0]:
                s["names_theirs"][senders[0][0]] += 1
            s["accounts"][account] += 1
            s["last"] = max(s["last"], (date, mid))
            thread_in[tkey].add(sender)
            inc = s["incoming"]  # keep the 40 most recent incoming for the header scan
            item = (date, account, sha)
            if len(inc) < 40:
                heapq.heappush(inc, item)
            else:
                heapq.heappushpop(inc, item)
    two_way = collections.Counter()
    for tkey, outs in thread_out.items():
        for a in outs & thread_in.get(tkey, set()):
            two_way[a] += 1

    # meetings: one per distinct event uid, not cancelled, not declined, at most 25 attendees
    meet = collections.defaultdict(dict)
    for email_, uid, start in db.execute("""
            SELECT a.email, e.uid, min(e.starts_at) FROM mail.calendar_attendees a
            JOIN mail.calendar_events e ON e.id = a.event_id
            WHERE coalesce(e.status,'') != 'cancelled' AND coalesce(a.partstat,'') != 'declined'
              AND (SELECT count(*) FROM mail.calendar_attendees b WHERE b.event_id = e.id) <= 25
            GROUP BY a.email, e.uid"""):
        addr = normalize(email_)
        if addr and addr not in me and start:
            meet[addr][uid] = start

    rows = []
    for a, s in stats.items():
        sent = s["sent_direct"] + s["sent_crowd"]
        if not sent and a not in meet:
            continue  # one-way senders are not people candidates
        dates = sorted(meet.get(a, {}).values())
        for d in dates:
            s["years"][d[:4]][2] += 1
        name_rows = {}
        for nm, c in s["names_mine"].items():
            cn = clean_name(nm)
            if cn:
                name_rows.setdefault(cn, [cn, 0, 0])[1] += c
        for nm, c in s["names_theirs"].items():
            cn = clean_name(nm)
            if cn:
                name_rows.setdefault(cn, [cn, 0, 0])[2] += c
        d = domain_of(a)
        rows.append((a, d, int(is_free(d)), s["sent_direct"], s["sent_crowd"], s["received"],
                     two_way[a], len(dates), s["first_out"], s["last_out"], s["first_in"], s["last_in"],
                     dates[0] if dates else None, dates[-1] if dates else None,
                     json.dumps(dict(s["years"])), json.dumps(sorted(name_rows.values(), key=lambda r: -(r[1] * 3 + r[2]))[:6]),
                     json.dumps(dict(s["accounts"])), s["last"][1] or None,
                     json.dumps(sorted(s["incoming"], reverse=True))))
    db.execute("DROP TABLE IF EXISTS incoming")
    db.execute("CREATE TABLE incoming (address TEXT PRIMARY KEY, items TEXT)")  # read by the header scan
    db.executemany("""INSERT INTO addresses (address, domain, is_free, sent_direct, sent_crowd, received,
        two_way_threads, meetings, first_out, last_out, first_in, last_in, first_meeting, last_meeting,
        years, names, accounts, last_message_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                   [r[:-1] for r in rows])
    db.executemany("INSERT INTO incoming VALUES (?,?)", [(r[0], r[-1]) for r in rows])
    db.commit()
    counts = {"messages_counted": n, "candidate_addresses": len(rows),
              "two_way_addresses": sum(1 for r in rows if r[5] and (r[3] + r[4])),
              "with_meetings": sum(1 for r in rows if r[7])}
    log(f"harvest: {counts}")
    return counts


# ---------------------------------------------------------------- stage 1b: header scan
HDR_LIST = re.compile(rb"^(list-id|list-unsubscribe|list-post)\s*:", re.I | re.M)
HDR_PREC = re.compile(rb"^precedence\s*:\s*(bulk|list|junk)", re.I | re.M)
HDR_AUTO = re.compile(rb"^(auto-submitted\s*:\s*(?!no\b)\S+|x-autoreply\s*:|x-autorespond\s*:|"
                      rb"x-auto-response-suppress\s*:\s*(all|oof))", re.I | re.M)


def header_block(path: Path) -> bytes:
    with open(path, "rb") as f:
        head = f.read(65536)
    end = head.find(b"\r\n\r\n")
    if end < 0:
        end = head.find(b"\n\n")
    return head if end < 0 else head[:end]


def scan_headers(db):
    """List and auto-reply flags from the header block of each address's recent incoming mail."""
    cached = 0
    read = 0
    missing = 0
    rows = db.execute("SELECT address, items FROM incoming").fetchall()
    for i, (addr, items) in enumerate(rows):
        items = json.loads(items)
        flags = []
        for date, account, sha in items:
            hit = db.execute("SELECT list, auto FROM eml_flags WHERE sha256=?", (sha,)).fetchone()
            if hit:
                cached += 1
                flags.append(tuple(hit))
                continue
            path = MAIL_DIR / "raw" / account / sha[:2] / f"{sha}.eml"
            try:
                h = header_block(path)
            except OSError:
                missing += 1
                continue
            read += 1
            f = (int(bool(HDR_LIST.search(h) or HDR_PREC.search(h))), int(bool(HDR_AUTO.search(h))))
            db.execute("INSERT OR REPLACE INTO eml_flags VALUES (?,?,?)", (sha, *f))
            flags.append(f)
        if flags:
            db.execute("UPDATE addresses SET list_frac=?, auto_frac=?, headers_scanned=? WHERE address=?",
                       (sum(f[0] for f in flags) / len(flags), sum(f[1] for f in flags) / len(flags),
                        len(flags), addr))
        if i % 2000 == 0:
            db.commit()
            log(f"headers: {i}/{len(rows)} addresses, {read} files read, {cached} cached")
    db.commit()
    counts = {"addresses": len(rows), "files_read": read, "cached": cached, "missing_files": missing}
    log(f"headers: {counts}")
    return counts


# ---------------------------------------------------------------- decisions
def load_decisions(db):
    """Decision files exported by the page, from decisions/ and ~/Downloads."""
    files = list((DATA_DIR / "decisions").glob("*.json")) + list((Path.home() / "Downloads").glob("kayos-contacts-decisions*.json"))
    added = 0
    for f in sorted(files):
        if db.execute("SELECT 1 FROM imported_decision_files WHERE path=?", (str(f),)).fetchone():
            continue
        try:
            items = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
        for d in items if isinstance(items, list) else []:
            if not isinstance(d, dict) or not {"subject", "kind", "value"} <= d.keys():
                continue
            db.execute("""INSERT INTO decisions VALUES (?,?,?,?,?) ON CONFLICT (subject, kind) DO UPDATE SET
                value=excluded.value, decided_at=excluded.decided_at, source_file=excluded.source_file
                WHERE excluded.decided_at >= decisions.decided_at""",
                       (str(d["subject"]), str(d["kind"]), json.dumps(d["value"]), str(d.get("at") or now()), f.name))
            added += 1
        db.execute("INSERT INTO imported_decision_files VALUES (?,?)", (str(f), now()))
    db.commit()
    return {"decision_files": len(files), "decisions_imported": added}


def decision_map(db, kind):
    return {r[0]: json.loads(r[1]) for r in db.execute("SELECT subject, value FROM decisions WHERE kind=?", (kind,))}


# ---------------------------------------------------------------- stages 2-4: people
def name_key(name: str) -> str:
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    return " ".join(re.findall(r"[a-z]+", s))


NAME_NOISE = set("mr mrs ms miss dr prof sir jr sr ii iii iv v phd md mba esq ltjg cpt capt lt col rev".split())


def first_last(name):
    t = [w for w in name_key(name).split() if w not in NAME_NOISE]
    return f"{t[0]} {t[-1]}" if len(t) >= 2 and len(t[0]) >= 2 and len(t[-1]) >= 2 else ""


def name_from_local(address):
    """first.last@ / first_last@ / first-last@ -> "First Last"; anything else -> ""."""
    parts = re.split(r"[._-]", address.split("@")[0])
    if len(parts) == 2 and all(re.fullmatch(r"[a-z]{2,}", x) for x in parts) and not set(parts) & ROLE_LOCAL:
        return " ".join(x.capitalize() for x in parts)
    return ""


def classify(a, name, class_override):
    if a["address"] in class_override:
        return class_override[a["address"]], "Michael's decision"
    local = a["address"].split("@")[0]
    if AUTOMATED_LOCAL.search(local) or (a["auto_frac"] or 0) > 0.5:
        return "automated", "automated sender (address or auto-reply headers)"
    if AUTOMATED_DOMAINS.search(a["domain"]) and not a["two_way_threads"]:
        return "automated", "mail service domain, no two-way thread"
    if local in ROLE_LOCAL:
        return "role", "role address"
    sent = a["sent_direct"] + a["sent_crowd"]
    if a["sent_direct"] and a["two_way_threads"]:
        return "human_strong", "you wrote to them directly and they replied in the thread"
    if (a["list_frac"] or 0) > 0.6:
        return "role", "most of their mail carries mailing-list headers"
    if sent and a["received"] and looks_personal(name):
        return "human_likely", "two-way, personal name, no list headers"
    if a["meetings"] and looks_personal(name):
        return "human_likely", "met in calendar, personal name"
    if sent and a["received"]:
        return "unsure", "two-way, but no personal name or replies in the same thread"
    return "unsure", "you wrote to them or met them, they never wrote back"


def strength_of(t):
    return (3 * math.log1p(t["sent_direct"]) + 1 * math.log1p(t["sent_crowd"]) + 2 * math.log1p(t["two_way_threads"])
            + 4 * math.log1p(t["meetings"]) + 0.5 * math.log1p(t["received"]) + 1 * math.log1p(t["active_years"]))


def peak_of(years):
    ys = sorted(int(y) for y in years if y.isdigit())
    best, best_span = 0.0, ""
    for y in ys:
        out = sum(years.get(str(y + k), [0, 0, 0])[0] for k in range(3))
        inn = sum(years.get(str(y + k), [0, 0, 0])[1] for k in range(3))
        mt = sum(years.get(str(y + k), [0, 0, 0])[2] for k in range(3))
        sc = 3 * math.log1p(out) + 0.5 * math.log1p(inn) + 4 * math.log1p(mt)
        if sc > best:
            best, best_span = sc, f"{y}-{y + 2}"
    return best, best_span


def own_names(db):
    """First + last of every display name on mail Michael sent from his own accounts."""
    me = my_addresses(db)
    names = collections.Counter()
    for (frm,) in db.execute("SELECT from_addr FROM mail.messages WHERE labels LIKE '%Sent%' AND is_primary=1"):
        for nm, a in email.utils.getaddresses([frm or ""]):
            if normalize(a) in me and looks_personal(clean_name(nm)):
                names[first_last(clean_name(nm))] += 1
    return {n for n, c in names.items() if n and c >= 20}


def build_people(db):
    for t in ("people", "person_addresses", "merge_proposals", "affiliations"):
        db.execute(f"DELETE FROM {t}")
    class_override = decision_map(db, "class")
    mine = own_names(db)
    addrs = [dict(r) for r in db.execute("SELECT * FROM addresses")]
    for a in addrs:
        names = json.loads(a["names"])
        a["name"] = names[0][0] if names else ""
        a["class"], a["reason"] = classify(a, a["name"], class_override)
        if any(first_last(n) in mine for n, *_ in json.loads(a["names"])[:3] if looks_personal(n)):
            a["class"], a["reason"] = "self", "one of Michael's own addresses"

    # One person, many addresses: union every human-looking address that carries the same full name,
    # across work, personal and old-job domains. Michael's "different" (merge=false) keeps an address apart;
    # his "same person" (merge=<address>) joins two that the name rule can't see.
    merges = decision_map(db, "merge")
    keep_apart = {a for a, v in merges.items() if v is False}
    parent = {a["address"]: a["address"] for a in addrs}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x, y):
        rx, ry = find(x), find(y)
        if rx != ry:
            parent[rx] = ry

    by_name = collections.defaultdict(list)
    for a in addrs:
        a["merge_name"] = a["name"] if looks_personal(a["name"]) else name_from_local(a["address"])
        if a["class"] not in ("human_strong", "human_likely", "unsure") or a["address"] in keep_apart:
            continue
        keys = {first_last(n) for n, *_ in json.loads(a["names"])[:4] if looks_personal(n)}
        if a["merge_name"]:
            keys.add(first_last(a["merge_name"]))
        for k in keys - {""}:
            by_name[k].append(a["address"])
    for members in by_name.values():
        for m in members[1:]:
            union(members[0], m)
    for src, dst in merges.items():
        if isinstance(dst, str) and src in parent and dst in parent:
            union(src, dst)
    grouped = collections.defaultdict(list)
    for a in addrs:
        grouped[find(a["address"])].append(a)
    clusters = list(grouped.values())

    # Flag merges that may be two people: two work domains, both busy in the same two or more years.
    proposals = []
    for c in clusters:
        work = collections.defaultdict(set)
        rep = {}
        for a in c:
            if a["is_free"]:
                continue
            od = org_domain(a["domain"])
            rep.setdefault(od, a["address"])
            for y, v in json.loads(a["years"]).items():
                if v[0] + v[1] >= 3:
                    work[od].add(y)
        doms = list(work)
        for i, x in enumerate(doms):
            for y in doms[i + 1:]:
                if len(work[x] & work[y]) >= 2:
                    proposals.append((rep[y], rep[x], "merged by name, but both addresses were busy in the same years: maybe two people"))
    db.executemany("INSERT OR IGNORE INTO merge_proposals VALUES (?,?,?)", proposals)

    rank = {"human_strong": 5, "human_likely": 4, "unsure": 3, "role": 2, "automated": 1, "self": 6}
    people = []
    for c in clusters:
        c.sort(key=lambda a: -(a["sent_direct"] + a["sent_crowd"] + a["received"]))
        primary = c[0]
        years = collections.defaultdict(lambda: [0, 0, 0])
        for a in c:
            for y, v in json.loads(a["years"]).items():
                for k in range(3):
                    years[y][k] += v[k]
        t = {k: sum(a[k] for a in c) for k in ("sent_direct", "sent_crowd", "received", "two_way_threads", "meetings")}
        t["active_years"] = sum(1 for v in years.values() if v[0] and v[1] or v[2])
        best = max(c, key=lambda a: rank[a["class"]])
        cls, reason = best["class"], best["reason"]
        if primary["address"] in class_override:
            cls, reason = class_override[primary["address"]], "Michael's decision"
        name = (next((a["name"] for a in c if looks_personal(a["name"])), "")
                or next((a["merge_name"] for a in c if a["merge_name"]), primary["name"]))
        first, _, last = name.partition(" ") if looks_personal(name) else ("", "", "")
        dates = [d for a in c for d in (a["first_out"], a["first_in"], a["first_meeting"]) if d]
        lasts = [d for a in c for d in (a["last_out"], a["last_in"], a["last_meeting"]) if d]
        peak, span = peak_of(years)
        pid = "p_" + __import__("hashlib").sha1(primary["address"].encode()).hexdigest()[:12]
        people.append({"person_id": pid, "name": name, "first": first, "last": last.strip(),
                       "primary_address": primary["address"], "class": cls, "class_reason": reason,
                       "strength": round(strength_of(t), 3), "peak": round(peak, 3), "peak_years": span,
                       "first_contact": min(dates) if dates else None, "last_contact": max(lasts) if lasts else None,
                       "sent": t["sent_direct"] + t["sent_crowd"], "received": t["received"],
                       "meetings": t["meetings"], "two_way_threads": t["two_way_threads"],
                       "years": json.dumps(dict(sorted(years.items()))),
                       "last_message_id": max(c, key=lambda a: a["last_out"] or a["last_in"] or "")["last_message_id"],
                       "_addrs": [(a["address"], "primary" if a is primary else ("Michael" if merges.get(a["address"]) else "same full name")) for a in c]})

    humans = sorted(p["strength"] for p in people if p["class"].startswith("human"))
    peaks = sorted(p["peak"] for p in people if p["class"].startswith("human"))

    def quantile(xs, q):
        return xs[min(len(xs) - 1, int(q * len(xs)))] if xs else 0

    cut = {"S5": quantile(humans, 0.98), "S4": quantile(humans, 0.90), "S3": quantile(humans, 0.70),
           "S2": quantile(humans, 0.40), "S1": quantile(humans, 0.15)}
    quiet_peak = quantile(peaks, 0.70)
    quiet_before = (datetime.now(timezone.utc) - timedelta(days=548)).strftime("%Y-%m-%d")
    for p in people:
        if p["class"].startswith("human") or p["class"] == "unsure":
            p["suggested_tier"] = next((t for t in ("S5", "S4", "S3", "S2", "S1") if p["strength"] >= cut[t]), "S0")
        else:
            p["suggested_tier"] = None
        p["gone_quiet"] = int(p["class"].startswith("human") and p["peak"] >= quiet_peak
                              and (p["last_contact"] or "") < quiet_before)
    cols = ["person_id", "name", "first", "last", "primary_address", "class", "class_reason", "strength", "peak",
            "peak_years", "first_contact", "last_contact", "sent", "received", "meetings", "two_way_threads",
            "gone_quiet", "suggested_tier", "years", "last_message_id"]
    db.executemany(f"INSERT INTO people ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})",
                   [[p[k] for k in cols] for p in people])
    db.executemany("INSERT INTO person_addresses VALUES (?,?,?)",
                   [(a, p["person_id"], how) for p in people for a, how in p["_addrs"]])

    # affiliations from mail: one per work domain a person wrote from or was written to
    aff = []
    for p in people:
        per = collections.defaultdict(list)
        for a, _ in p["_addrs"]:
            d = domain_of(a)
            if not is_free(d):
                r = db.execute("SELECT first_out, last_out, first_in, last_in FROM addresses WHERE address=?", (a,)).fetchone()
                per[org_domain(d)] += [x for x in r if x]
        for od, ds in per.items():
            if ds:
                aff.append((p["person_id"], od, None, None, min(ds)[:10], max(ds)[:10],
                            int(max(ds) >= (datetime.now(timezone.utc) - timedelta(days=365)).strftime("%Y-%m-%d")),
                            "mail headers"))
    db.executemany("INSERT INTO affiliations VALUES (?,?,?,?,?,?,?,?)", aff)
    db.commit()
    c = collections.Counter(p["class"] for p in people)
    counts = {"people": len(people), **{f"class_{k}": v for k, v in c.items()},
              "merged_addresses": sum(len(p["_addrs"]) - 1 for p in people),
              "merge_proposals": len(proposals), "gone_quiet": sum(p["gone_quiet"] for p in people),
              "affiliations_from_mail": len(aff)}
    log(f"people: {counts}")
    return counts


# ---------------------------------------------------------------- stage 5: companies and portfolio
MONTHS = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*"


def subject_label(subject):
    s = re.sub(r"^\s*((re|fwd?|fw)\s*:\s*)+", "", subject or "", flags=re.I)
    m = re.search(r"(investors?|shareholder|stakeholder|monthly|quarterly|board)\s+(update|letter)", s, re.I)
    s = s[:m.start()] if m else s
    s = re.sub(MONTHS, " ", s, flags=re.I)
    s = re.sub(r"\b(q[1-4]|h[12]|20\d\d|19\d\d|\d+)\b", " ", s, flags=re.I)
    s = re.sub(r"[^\w&.' ]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip(" .-'")
    return s if 2 <= len(s) <= 40 else ""


def build_orgs(db):
    db.execute("DELETE FROM orgs")
    db.execute("DELETE FROM portfolio_subject_candidates")
    db.execute("UPDATE people SET portfolio_founder=0")
    me = my_addresses(db)
    people_at = collections.defaultdict(list)
    for pid, addr, strength, cls in db.execute("""SELECT p.person_id, pa.address, p.strength, p.class FROM people p
            JOIN person_addresses pa ON pa.person_id=p.person_id"""):
        d = domain_of(addr)
        if not is_free(d):
            people_at[org_domain(d)].append((strength, pid, cls))

    ev = collections.defaultdict(lambda: {"updates": 0, "update_months": set(), "docs": 0, "first": None,
                                          "last": None, "accounts": collections.Counter(), "senders": set()})
    sub = collections.defaultdict(lambda: {"updates": 0, "months": set(), "first": None, "last": None,
                                           "accounts": collections.Counter(), "sender_domain": collections.Counter(),
                                           "label": collections.Counter()})
    for kind, q in (("updates", UPDATE_Q), ("docs", DOCS_Q)):
        for frm, date, account, subject in db.execute(f"""SELECT m.from_addr, m.date, m.account, m.subject
                FROM mail.messages_fts JOIN mail.messages m ON m.id = messages_fts.rowid
                WHERE messages_fts MATCH ? AND m.is_primary=1""", (f"subject:({q})",)):
            got = [normalize(a) for _, a in email.utils.getaddresses([frm or ""]) if "@" in a]
            if not got or got[0] in me:
                continue
            sender = got[0]
            if AUTOMATED_LOCAL.search(sender.split("@")[0]):
                continue  # account alerts and product mail, not a company reporting to its investors
            d = domain_of(sender)
            od = org_domain(d)
            date = date or ""
            if is_free(d) or PLATFORM_DOMAINS.search(d):
                if kind != "updates":
                    continue
                label = subject_label(subject)
                if not label:
                    continue
                k = name_key(label)
                s = sub[k]
                s["updates"] += 1
                s["months"].add(date[:7])
                s["first"] = min(filter(None, [s["first"], date])) if s["first"] else date
                s["last"] = max(s["last"] or "", date)
                s["accounts"][domain_of(account)] += 1
                s["sender_domain"][d] += 1
                s["label"][label] += 1
                continue
            e = ev[od]
            if kind == "updates":
                e["updates"] += 1
                e["update_months"].add(date[:7])
                e["senders"].add(sender)
            else:
                e["docs"] += 1
            e["first"] = min(e["first"], date) if e["first"] else date
            e["last"] = max(e["last"] or "", date)
            e["accounts"][domain_of(account)] += 1

    portfolio_dec = decision_map(db, "portfolio")
    vehicle_dec = decision_map(db, "vehicle")
    my_domains = {domain_of(a) for a in me}
    rows = []
    founders = set()
    for od in set(people_at) | set(ev):
        e = ev.get(od)
        ppl = sorted(people_at.get(od, []), reverse=True)
        score, conf = 0, None
        evidence = {}
        if e and od not in my_domains:
            months = len(e["update_months"])
            score = 3 * min(months, 12) + min(e["docs"], 10)
            conf = "strong" if months >= 3 or (months >= 1 and e["docs"]) else ("possible" if months or e["docs"] >= 2 else None)
            evidence = {"update_emails": e["updates"], "update_months": months, "deal_doc_emails": e["docs"],
                        "first": (e["first"] or "")[:10], "last": (e["last"] or "")[:10],
                        "received_at": dict(e["accounts"])}
        dec = portfolio_dec.get(od)
        if dec == "confirm":
            conf = "confirmed"
        elif dec == "reject":
            conf = "rejected"
        vehicle = vehicle_dec.get(od)
        if not vehicle and e:
            acct = e["accounts"].most_common(1)[0][0]
            vehicle = VEHICLE_BY_ACCOUNT_DOMAIN.get(acct, acct)
        if conf in ("strong", "possible", "confirmed"):
            humans = [pid for s, pid, cls in ppl if cls.startswith("human")][:3]
            senders = {r[0] for s in (e["senders"] if e else []) for r in
                       db.execute("SELECT person_id FROM person_addresses WHERE address=?", (s,))}
            founders.update(set(humans) | senders)
        label = od.split(".")[0]
        rows.append((od, label[:1].upper() + label[1:], len(ppl), round(sum(s for s, _, _ in ppl), 2), score, conf,
                     json.dumps(evidence) if evidence else None, vehicle if conf else None))
    db.executemany("INSERT INTO orgs VALUES (?,?,?,?,?,?,?,?)", rows)
    for k, s in sub.items():
        if len(s["months"]) >= 2 or s["updates"] >= 3:
            db.execute("INSERT INTO portfolio_subject_candidates VALUES (?,?,?,?,?,?,?,?)",
                       (k, s["label"].most_common(1)[0][0], s["sender_domain"].most_common(1)[0][0], s["updates"],
                        len(s["months"]), (s["first"] or "")[:10], (s["last"] or "")[:10], json.dumps(dict(s["accounts"]))))
    db.executemany("UPDATE people SET portfolio_founder=1 WHERE person_id=?", [(f,) for f in founders])
    db.commit()
    c = collections.Counter(r[5] for r in rows if r[5])
    counts = {"orgs": len(rows), **{f"portfolio_{k}": v for k, v in c.items()},
              "portfolio_via_platform_subjects": db.execute("SELECT count(*) FROM portfolio_subject_candidates").fetchone()[0],
              "portfolio_founders": len(founders)}
    log(f"orgs: {counts}")
    return counts


def select_sample(db, limit):
    """A spread for review: founders, the strongest, gone quiet, and a slice across the rest."""
    db.execute("UPDATE people SET sample=0")
    q = limit // 4
    picked = []

    def take(sql, n):
        for (pid,) in db.execute(sql).fetchall():
            if n <= 0:
                break
            if pid not in picked:
                picked.append(pid)
                n -= 1

    take("SELECT person_id FROM people WHERE portfolio_founder=1 AND class LIKE 'human%' ORDER BY strength DESC", q)
    take("SELECT person_id FROM people WHERE class LIKE 'human%' ORDER BY strength DESC", q)
    take("SELECT person_id FROM people WHERE gone_quiet=1 ORDER BY peak DESC", q)
    rest = [r[0] for r in db.execute("SELECT person_id FROM people WHERE class IN ('human_strong','human_likely','unsure') ORDER BY strength DESC")]
    rest = [p for p in rest if p not in picked]
    need = limit - len(picked)
    if rest and need > 0:
        step = max(1, len(rest) // need)
        picked += rest[::step][:need]
    db.executemany("UPDATE people SET sample=1 WHERE person_id=?", [(p,) for p in picked])
    db.commit()
    return {"sample": len(picked)}
