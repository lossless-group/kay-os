"""Paths, schema and helpers shared by the contacts pipeline.

Spec: context-v/specs/Email-to-Contacts-Pipeline.md

Everything lives in ~/.local/share/kay-os/contacts/, owner-only, outside any
git checkout. contacts.sqlite opens the mail index read-only as `mail`.
Tables marked PRECIOUS are never dropped by a rebuild: enrichments (paid for),
decisions (Michael's time), links (ids in outside places).
"""
import json, os, re, sqlite3, subprocess, time, unicodedata
from pathlib import Path

MAIL_DIR = Path(os.environ.get("KAYOS_MAIL_DIR", Path.home() / ".local/share/kay-os/mail"))
DATA_DIR = Path(os.environ.get("KAYOS_CONTACTS_DIR", Path.home() / ".local/share/kay-os/contacts"))
INDEX = MAIL_DIR / "index.sqlite"
DB = DATA_DIR / "contacts.sqlite"

FREE_MAIL = set("""gmail.com googlemail.com yahoo.com yahoo.co.uk ymail.com rocketmail.com hotmail.com
hotmail.co.uk outlook.com live.com msn.com aol.com icloud.com me.com mac.com comcast.net sbcglobal.net
verizon.net att.net earthlink.net protonmail.com proton.me pm.me gmx.com gmx.net gmx.de mail.com
fastmail.com fastmail.fm hey.com yandex.com yandex.ru qq.com 163.com 126.com web.de free.fr orange.fr
sina.com sina.cn sohu.com 139.com foxmail.com naver.com hanmail.net daum.net libero.it seznam.cz mail.ru bk.ru
list.ru inbox.ru rambler.ru t-online.de laposte.net wanadoo.fr sky.com virginmedia.com ntlworld.com talktalk.net
blueyonder.co.uk bigpond.com optusnet.com.au telus.net videotron.ca uol.com.br bol.com.br terra.com.br aim.com
frontier.com windstream.net roadrunner.com rr.com centurylink.net q.com email.com usa.com post.com
bellsouth.net cox.net charter.net optonline.net rogers.com shaw.ca sympatico.ca btinternet.com
mindspring.com juno.com netzero.net zoho.com tutanota.com hushmail.com inbox.com rediffmail.com
""".split())

DERIVED_SCHEMA = """
CREATE TABLE addresses (
    address TEXT PRIMARY KEY,         -- normalized
    domain TEXT, is_free INTEGER,
    sent_direct INTEGER DEFAULT 0,    -- Michael -> them, <=5 other recipients
    sent_crowd INTEGER DEFAULT 0,     -- Michael -> them, more recipients
    received INTEGER DEFAULT 0,       -- them -> Michael
    two_way_threads INTEGER DEFAULT 0,
    meetings INTEGER DEFAULT 0,
    first_out TEXT, last_out TEXT, first_in TEXT, last_in TEXT,
    first_meeting TEXT, last_meeting TEXT,
    years TEXT,                       -- JSON {year: [out, in]}
    names TEXT,                       -- JSON [[name, n_from_michael_side, n_from_their_side], ...]
    accounts TEXT,                    -- JSON {account: messages}
    last_message_id INTEGER,          -- index.sqlite messages.id of the latest message either way
    list_frac REAL, auto_frac REAL, headers_scanned INTEGER DEFAULT 0
);
CREATE TABLE people (
    person_id TEXT PRIMARY KEY,
    name TEXT, first TEXT, last TEXT,
    primary_address TEXT,
    class TEXT, class_reason TEXT,    -- human_strong | human_likely | role | unsure | automated
    strength REAL, peak REAL, peak_years TEXT,
    first_contact TEXT, last_contact TEXT,
    sent INTEGER, received INTEGER, meetings INTEGER, two_way_threads INTEGER,
    gone_quiet INTEGER, suggested_tier TEXT,
    portfolio_founder INTEGER DEFAULT 0, sample INTEGER DEFAULT 0, years TEXT,
    last_message_id INTEGER
);
CREATE TABLE person_addresses (address TEXT PRIMARY KEY, person_id TEXT, how TEXT);
CREATE INDEX person_addresses_person ON person_addresses (person_id);
CREATE TABLE merge_proposals (a TEXT, b TEXT, reason TEXT, PRIMARY KEY (a, b));
CREATE TABLE orgs (
    domain TEXT PRIMARY KEY, name TEXT, people INTEGER, strength REAL,
    portfolio_score INTEGER DEFAULT 0, portfolio_confidence TEXT,
    evidence TEXT,                    -- JSON
    suggested_vehicle TEXT
);
CREATE TABLE portfolio_subject_candidates (  -- updates sent through a platform, no company domain
    key TEXT PRIMARY KEY, label TEXT, sender_domain TEXT, updates INTEGER, months INTEGER,
    first TEXT, last TEXT, accounts TEXT
);
CREATE TABLE affiliations (
    person_id TEXT, org_domain TEXT, org_name TEXT, title TEXT,
    start TEXT, end TEXT, is_current INTEGER, source TEXT
);
"""

PRECIOUS_SCHEMA = """
CREATE TABLE IF NOT EXISTS eml_flags (sha256 TEXT PRIMARY KEY, list INTEGER, auto INTEGER);
CREATE TABLE IF NOT EXISTS enrichments (
    lookup_key TEXT PRIMARY KEY, person_id TEXT, request TEXT, http INTEGER, response TEXT,
    status TEXT, score INTEGER, accepted INTEGER, credits INTEGER, fetched_at TEXT
);
CREATE TABLE IF NOT EXISTS decisions (
    subject TEXT, kind TEXT, value TEXT, decided_at TEXT, source_file TEXT,
    PRIMARY KEY (subject, kind)
);
CREATE TABLE IF NOT EXISTS links (
    subject TEXT, place TEXT, outside_id TEXT, pushed_hash TEXT, run_id TEXT, pushed_at TEXT,
    PRIMARY KEY (subject, place)
);
CREATE TABLE IF NOT EXISTS imported_decision_files (path TEXT PRIMARY KEY, imported_at TEXT);
"""

DERIVED_TABLES = ["addresses", "people", "person_addresses", "merge_proposals", "orgs",
                  "portfolio_subject_candidates", "affiliations"]


def refuse_checkout(path: Path):
    p = path.resolve()
    for parent in [p, *p.parents]:
        if (parent / ".git").exists():
            raise SystemExit(f"refusing to keep contact data inside a git checkout: {parent}")


def connect():
    refuse_checkout(DATA_DIR)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(DATA_DIR, 0o700)
    os.umask(0o077)
    db = sqlite3.connect(f"file:{DB}", uri=True)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.execute(f"ATTACH DATABASE 'file:{INDEX}?mode=ro' AS mail")
    db.executescript(PRECIOUS_SCHEMA)
    return db


def reset_derived(db):
    for t in DERIVED_TABLES:
        db.execute(f"DROP TABLE IF EXISTS {t}")
    db.executescript(DERIVED_SCHEMA)


def my_addresses(db):
    return {r[0].lower() for r in db.execute("SELECT DISTINCT account FROM mail.messages")}


def normalize(addr: str) -> str:
    addr = (addr or "").strip().strip("<>").lower()
    if "@" not in addr:
        return ""
    local, _, domain = addr.rpartition("@")
    if domain == "googlemail.com":
        domain = "gmail.com"
    if domain == "gmail.com":
        local = local.split("+", 1)[0].replace(".", "")
    return f"{local}@{domain}"


def domain_of(addr: str) -> str:
    return addr.rpartition("@")[2]


_FREE_PREFIX = re.compile(r"^(yahoo|hotmail|live|outlook|msn|aol|gmx|ymail)\.[a-z.]+$")


def is_free(domain: str) -> bool:
    return domain in FREE_MAIL or bool(_FREE_PREFIX.match(domain))


def org_domain(domain: str) -> str:
    """mail.acme.com -> acme.com; keeps two-part public suffixes like acme.co.uk."""
    parts = domain.split(".")
    if len(parts) > 2 and (parts[-2] in {"co", "com", "ac", "org", "net", "gov", "edu"} and len(parts[-1]) == 2):
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def write_report(name: str, counts: dict):
    runs = DATA_DIR / "runs"
    runs.mkdir(exist_ok=True)
    path = runs / f"{time.strftime('%Y%m%d-%H%M%S')}_{name}.json"
    path.write_text(json.dumps(counts, indent=2, default=str))
    return path


def doppler_env(project: str, config: str = "prd") -> dict:
    """Secrets from Doppler as a dict, never printed."""
    out = subprocess.run(["doppler", "secrets", "download", "--project", project, "--config", config,
                          "--no-file", "--format", "json"], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


TITLE_CASE_SMALL = {"de", "van", "von", "der", "da", "di", "la", "le", "del"}


def clean_name(raw: str, address: str = "") -> str:
    s = re.sub(r"\s+", " ", (raw or "").replace('"', "").replace("'", "'")).strip()
    s = re.sub(r"\s*\((via|from)[^)]*\)\s*$", "", s, flags=re.I)
    s = re.sub(r"\s*\(\s*\+?[\d\s().-]{7,}\)\s*$", "", s)  # "Name (+14155550100)" from synced texts
    s = re.sub(r"\s*[\(\[][^)\]]*[\)\]]", " ", s)              # "Name (1517)", "Julia (Private) Gillard"
    s = "".join(ch for ch in s if not unicodedata.category(ch).startswith(("S", "C")))  # emoji, symbols
    s = re.sub(r"\s+", " ", s).strip(" -|·•")
    s = re.sub(r"\s+via\s+.*$", "", s, flags=re.I)
    if "@" in s:
        return ""
    if "," in s:
        a, _, b = s.partition(",")
        if a.strip() and b.strip() and len(b.split()) <= 2:
            s = f"{b.strip()} {a.strip()}"
    if s.isupper() or s.islower():
        s = " ".join(w if w in TITLE_CASE_SMALL else w.capitalize() for w in s.lower().split())
    return s


NON_PERSON_WORDS = set("""team support info help notifications notification noreply no-reply admin billing
sales marketing news newsletter updates update service services customer care hello contact office
group the inc llc ltd corp company calendar reminder alerts alert digest bot system mailer daemon
accounts account payments invoices hr recruiting jobs careers community events foundation fund capital
partners ventures labs""".split())


def looks_personal(name: str) -> bool:
    tokens = [t for t in re.split(r"[\s\-]+", name) if t]
    if len(tokens) < 2 or len(tokens) > 5:
        return False
    if any(t.lower().strip(".") in NON_PERSON_WORDS for t in tokens):
        return False
    return all(re.fullmatch(r"[^\W\d_][^\W\d_'’]*(?:['’][^\W\d_]+)*\.?", t) for t in tokens)
