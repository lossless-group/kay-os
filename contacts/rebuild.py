#!/usr/bin/env python3
"""Email to Contacts Pipeline: rebuild the contact list from the mail archive.

Spec: context-v/specs/Email-to-Contacts-Pipeline.md

  python3 contacts/rebuild.py --limit 200 --credits 4000   # test: everything local, 200 lookups
  python3 contacts/rebuild.py --credits all                # the full run
  python3 contacts/rebuild.py --stage page                 # one stage (decisions, harvest, headers,
                                                           # people, orgs, enrich, twenty, page)

Reads the mail index and .eml headers; sends names, work addresses and company
domains to context.dev; reads Lossless Twenty. Writes only under
~/.local/share/kay-os/contacts/. Never writes to Twenty or any mailbox.
Prints and reports counts only.
"""
import argparse, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import enrich, local, page, twenty  # noqa: E402
from store import connect, doppler_env, write_report  # noqa: E402

STAGES = ["decisions", "harvest", "headers", "people", "orgs", "enrich", "twenty", "page"]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--limit", type=int, help="test mode: look up only a sample of this many people")
    ap.add_argument("--credits", default="all", help="context.dev credit cap, or 'all'")
    ap.add_argument("--stage", choices=STAGES, help="run one stage only")
    ap.add_argument("--skip-headers", action="store_true", help="skip the .eml header scan")
    ap.add_argument("--no-enrich", action="store_true", help="skip new lookups (cached results still apply)")
    ap.add_argument("--concurrency", type=int, default=10)
    a = ap.parse_args()
    stages = [a.stage] if a.stage else STAGES
    if a.skip_headers and "headers" in stages:
        stages.remove("headers")
    db = connect()
    report = {"started": time.strftime("%Y-%m-%dT%H:%M:%S"), "args": vars(a)}
    t0 = time.time()
    for s in stages:
        t = time.time()
        if s == "decisions":
            report[s] = local.load_decisions(db)
        elif s == "harvest":
            report[s] = local.harvest(db)
        elif s == "headers":
            report[s] = local.scan_headers(db)
        elif s == "people":
            report[s] = local.build_people(db)
            report["relink"] = enrich.relink(db)
        elif s == "orgs":
            report[s] = local.build_orgs(db)
            report["sample"] = local.select_sample(db, a.limit) if a.limit else {}
        elif s == "enrich":
            key = None if a.no_enrich else doppler_env("kay-os")["CONTEXT_DEV_API_KEY"]
            cap = None if a.credits == "all" else int(a.credits)
            if not a.no_enrich:
                report[s] = enrich.run(db, key, cap, sample_only=bool(a.limit), concurrency=a.concurrency)
            report["enrich_apply"] = enrich.apply(db)
        elif s == "twenty":
            env = doppler_env("lossless-twenty")
            report["twenty_snapshot"] = twenty.snapshot(db, env["SERVER_URL"], env["TWENTY_MCP_API_KEY"])
            report["staged"] = twenty.stage(db)
        elif s == "page":
            report[s] = page.build(db, {k: v for k, v in report.items() if k != "args"})
        report.setdefault("seconds", {})[s] = round(time.time() - t, 1)
    report["total_seconds"] = round(time.time() - t0, 1)
    path = write_report("rebuild", report)
    print(f"report: {path}")


if __name__ == "__main__":
    main()
