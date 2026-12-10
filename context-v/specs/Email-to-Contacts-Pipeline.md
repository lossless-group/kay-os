---
title: "Email to Contacts Pipeline — Rebuild My Contact Lists From Twenty Years of Mail"
lede: "Everyone I've ever really worked with is already in the archive. kay-os finds them, tells the people from the robots, works out who they are now and which companies are my portfolio, and stages one clean list I can analyze and push to Twenty, or anywhere else I keep contacts."
date_created: 2026-12-09
date_modified: 2026-12-09
date_authored_initial_draft: 2026-12-09
date_authored_current_draft: 2026-12-09
authors:
  - Michael Staton
augmented_with:
  - Claude Code on Claude Opus 5.5
at_semantic_version: 0.0.3.0
status: Implementing
publish: false
site_uuid: 9896b24b-317b-4e42-98c8-4a4291bbec1d
hex_code: ufr52k
summary: >-
  Spec for contacts as a standing kay-os capability: one people table on the
  laptop, derived from the mail and calendar index, enriched once through
  context.dev, and kept in step with every place contacts live. The first
  run is the rebuild: rank all 9,434 two-way correspondents by relationship
  strength from headers alone, separate humans from automated senders, merge
  one person's several addresses, build each person's history across
  companies, find portfolio companies first, and enrich every genuine
  contact with the whole context.dev credit balance. Nothing is written to
  Twenty by the run: it stages people, companies, affiliations and
  investments as files and SQL tables, matched against what Twenty already
  holds, to be analyzed and pushed by a separate step Michael starts with a
  SQL selection. A static review page in a local folder shows the portfolio,
  the people who've gone quiet, and batches for relationship tiering.
  Decisions agreed 2026-12-09 are recorded in the spec.
tags:
  - Spec
  - Contacts
  - CRM
  - Twenty
  - Enrichment
  - Context-Dev
  - Portfolio
type: Specs
---

# Email to Contacts Pipeline

## Summary

Michael hasn't been in touch with a lot of people in a long time, and the
people he'd want to reach are scattered: some in Twenty (1,882 people, almost
all added by agents, 17 with a relationship tier), some in Decile Hub, some
only in Gmail's memory of who he once wrote to. The mail archive is the one
place that has all of them, with twenty years of evidence about how close
each relationship was, which companies each person was at, and when it went
quiet.

This spec makes contacts a kay-os capability, not a one-off export. One
people table on the laptop is the hub, derived from the archive and calendars
and rebuildable from them. Enrichment and Michael's own decisions are stored
beside it, and every outside place (Twenty first) is a spoke.

The first run, the **rebuild**, produces a ranked, enriched list with
portfolio companies found first. It does **not** write to Twenty. It stages
everything as files and SQL tables, already matched against Twenty, so the
list can be analyzed, filtered and pushed in a separate step.

## Decided (2026-12-09)

| Question | Decision |
|---|---|
| What goes into Twenty | **Nothing directly.** The run stages data files and SQL tables, matched against Twenty. Pushing is a separate step started with a SQL selection. Expect to keep 70%+ of genuine contacts and portfolio companies, so the stage is broad and the filtering happens later. |
| A 20-year relationship across 5 companies | Modelled as one Person plus one **Affiliation** per role. Lossless Twenty already has the Affiliation object (person, organization, title, start, end, is current, type), so Twenty can hold it. |
| Enrichment budget | **Spend all the credits.** About 100,000 credits, so roughly 5,000 lookups. |
| Where to start | **Portfolio companies first.** The run produces a portfolio list with evidence; Michael reviews it when he has time. |
| Relationship Tier | Michael sets it **in batches**, later. The page serves batches with a suggested tier he accepts or changes with one key. |
| The page | A **local folder** for now: static HTML that opens in a browser, regenerated each run. |
| Still open | Which vehicles the Investment rows should name, phone access, Google Contacts. None of these block the run. |

## What the archive holds (measured 2026-12-09)

All from headers in `index.sqlite` (`from_addr`, and `to_addr`, which
already holds To and Cc together), counted once per unique message. The whole
pass takes six seconds.

| Measure | Count |
|---|---|
| Messages (4 accounts, 2004–2026) | 440,565 |
| Messages Michael sent | 60,699 |
| Distinct addresses that wrote to Michael | 29,124 |
| Distinct addresses Michael wrote to | 12,375 |
| **Two-way** (both directions) | **9,434** |
| Two-way, Michael sent them 3+ messages | 4,868 |
| Two-way, Michael sent them 10+ messages | 1,626 |
| Distinct domains among two-way addresses | 4,595 |
| Calendar events / distinct attendees (learnstart Takeout) | 9,242 / 6,798 |
| Subjects containing "investor update" (276 distinct senders) | 1,160 |
| "monthly update" or "quarterly update" | 355 |
| "cap table" / "carta" / "capital call" | 198 / 133 / 129 |

Two-way is the backbone of this spec. A newsletter never gets a reply, and a
person Michael wrote to ten times is almost never a robot.

Elsewhere:

- **Twenty (Lossless):** 1,882 people, ~1,800 companies (637 startups, 626 VC
  firms), 25 Investment rows (none of them Michael's own positions), and the
  Affiliation object, unused by kay-os so far.
- **context.dev:** Pro plan on our key, 100,658 credits left, 100 concurrent
  requests. People Enrich costs 20 credits per match, one person per
  request, and takes a work email, a profile URL, or a name plus company.
  Free-mail addresses (gmail and the like) are rejected at no cost, and so,
  per the API spec, are `not_found` results (the pricing FAQ disagrees; the
  dry run settles it).

## Goals

1. **Portfolio found first:** the companies Michael invested in or that send
   him investor updates, which account they came through, their founders,
   and the evidence for each.
2. **Ranked:** every correspondent scored by relationship strength, with
   first and last contact, per-year activity, and meetings.
3. **Humans only:** automated senders, role inboxes and lists separated from
   people, with the reason recorded.
4. **One person, one row, many companies:** a person's addresses merged when
   the evidence is strong, and their history across employers kept as
   affiliations with dates.
5. **Who they are now:** current title, employer, LinkedIn and location for
   every genuine contact the credits reach, paid for once and cached forever.
6. **Staged for Twenty:** people, companies, affiliations and confirmed
   investments as files and SQL tables, each row already marked create,
   update-empty-fields, or already-there, ready to push by selection.
7. **A page in a folder:** portfolio, "strong once, quiet now", and tiering
   batches, all opened from a local folder.
8. **Kept in step:** a weekly rerun picks up new mail and new people without
   undoing anything Michael decided.

## Non-goals

- **No email bodies leave the machine, and none go to a model.** Every signal
  is headers, counts and dates. Subject lines are used only for the portfolio
  keyword counts, on the laptop.
- **No writes to Twenty from the run.** Pushing is its own command, run when
  Michael picks what to push.
- **No direct SQL into Twenty's Postgres.** Its workspace tables carry search
  vectors, timeline rows and permissions that only its API maintains. "SQL"
  in this spec means selecting from the staging tables in `contacts.sqlite`.
- **No outreach.** Nothing is sent, drafted or scheduled.
- **No per-email Interactions.** 60,000 sent messages as timeline rows would
  bury the CRM. The staged data carries summary counts; the archive keeps the
  detail.
- **No Investment rows on inference.** Portfolio guesses are staged as
  candidates; only companies Michael confirms become Investment rows.

## Principles

1. **Derived data is cheap, decisions are precious.** Everything computed from
   the archive can be thrown away and rebuilt in minutes. Enrichment responses
   (they cost money) and Michael's decisions (they cost his time) are stored
   separately and never overwritten by a rerun.
2. **Michael's word beats evidence, evidence beats enrichment, enrichment
   beats nothing.**
3. **Never overwrite a filled field in Twenty** unless kay-os wrote it in the
   first place. The staged rows say which fields would change, so this is
   checked before anything is pushed.
4. **Every claim carries its source and date:** "per context.dev, score 92,
   2026-12-10", "per mail headers, 2011–2019".
5. **Untrusted in, untrusted out.** Display names are written by senders. They
   are stored as data, shown escaped, and never used as instructions.
6. **Resume, don't restart.** Each stage records what it finished. Killing the
   run at 3 a.m. and starting it again loses nothing and pays for nothing
   twice.

## Design

### Storage

A new SQLite file beside the mail index, owner-only and outside any checkout:

```
~/.local/share/kay-os/contacts/
├── contacts.sqlite        # all tables below; opens index.sqlite read-only via ATTACH
├── staging/               # files for Twenty, regenerated each run (see Stage 7)
├── page/                  # the review page: index.html + data.js, open in a browser
├── decisions/             # decisions exported from the page, read by the next run
└── runs/<timestamp>.json  # per-run counts report (no names, no addresses)
```

It's a separate file so the mail index stays as it is, and so the precious
tables can be backed up on their own (`mail/r2.sh` gains `push-contacts`,
add-only, like raw mail).

| Table | Holds | Rebuildable? |
|---|---|---|
| `addresses` | one row per normalized address: display names seen, counts in each direction, first/last seen, per-year counts, meetings, automation signals | yes |
| `people` | one row per person: chosen name, primary address, strength, human/automated class and reason, suggested tier | yes (merges replay from `decisions`) |
| `person_addresses` | address → person, with how the link was made | yes |
| `orgs` | one row per company domain, free-mail domains excluded; portfolio evidence | yes |
| `affiliations` | person → org with title, start, end, is current, and source (mail domain by year, or context.dev experience) | yes |
| `enrichments` | raw context.dev request and response per lookup key, score, credits, date | **no** (paid for) |
| `decisions` | Michael's choices: keep, hide, not a person, merge, split, tier, portfolio yes/no and vehicle, note | **no** (his time) |
| `twenty_snapshot` | the Twenty people, companies, affiliations and investments read at run time, for matching | yes |
| `stage_twenty_*` | the staged rows (Stage 7) | yes |
| `links` | person or org → id in each outside place, last pushed hash | **no** (prevents duplicates on later pushes) |

### The stages

One command, `contacts/rebuild.py`, runs the stages in order; each can run
alone (`--stage harvest`). Stages 1–5 are local and take minutes. Stage 6
spends credits. Stage 7 reads Twenty and writes files only.

#### Stage 1: Harvest

Read every unique message's `from_addr` and `to_addr` with
`email.utils.getaddresses`, plus `calendar_attendees`. For each address:

- **Normalize:** lowercase; for gmail.com/googlemail.com drop dots and
  `+tags` in the local part. Michael's four addresses are excluded.
- **Count:** messages Michael sent to it (alone, among ≤5 recipients, or in
  a crowd), messages it sent to Michael (Michael in To, or only Cc), threads
  where both sides wrote, meetings together, first and last date each way,
  and a count per year.
- **Names:** every display name seen with it, and how often.

A second pass reads only the header block of each `.eml` (the first few KB,
never the body) for `List-Unsubscribe`, `List-Id`, `Precedence: bulk|list`,
`Auto-Submitted` and the sending service. That's 440,000 small reads from a
73 GB folder, estimated at about an hour, so it runs overnight. It's the one
stage that touches raw files.

#### Stage 2: Score

A relationship-strength score per address, then per person:

```
strength = 3·log1p(sent_direct)          # Michael wrote to them, few recipients
         + 1·log1p(sent_crowd)           # Michael wrote to them in a group
         + 2·log1p(two_way_threads)
         + 4·log1p(meetings)
         + 0.5·log1p(received_direct)
         + 1·log1p(active_years)         # years with any two-way traffic
```

Mail Michael sent weighs most, because choosing to write is the best evidence
he cares. Meetings weigh more than mail. Mail only received barely counts.
The weights are a first guess, written down so they can be tuned after the
first review.

Derived from it:

- **Strength at peak:** the score over their best three-year window.
- **Gone quiet:** high peak strength and nothing either way for 18+ months.
  This is the reconnect list.
- **Suggested tier:** S0–S5 from strength-at-peak quantiles among humans,
  shown in the tiering batches for Michael to accept or change. It's never
  staged for Twenty until he has accepted it.

#### Stage 3: People, not robots

A cascade. The first rule that fires records the class and the reason:

1. **Michael's decision** wins.
2. **Automated, certain:** `no-reply`/`notifications`/`mailer-daemon`-style
   local parts, `Auto-Submitted`, bounces, known sending-service domains,
   calendar resource addresses.
3. **List or role:** `List-Id`/`Precedence: bulk` on most of their mail;
   `info@`, `team@`, `support@`, `hello@`, `billing@` and so on. Kept as
   `role`, since some (a portfolio company's `founders@`) still matter.
4. **Human, strong:** Michael sent them direct mail (≤5 recipients) and they
   wrote back in a thread.
5. **Human, likely:** two-way, a personal-looking display name (two or more
   name-like tokens, not the domain), no list headers.
6. **Unsure:** everything else that's two-way. Staged with the class
   `unsure`, so a SQL filter can include or drop them.

One-way senders with no meetings are never people candidates unless Michael
marks them.

No model is used in this version. If review shows the rules miss a lot, a
Haiku pass over header metadata only (address, display names, counts,
list-header flags; never subjects or bodies) is the next step, its output
limited to one label.

#### Stage 4: One person, one row, many companies

Merging addresses into people. *Revised 2026-12-09 after review: the
first rule (same name and same domain only) left most people on two or more
rows.*

- **Merge on first and last name** across every address that looks like a
  person (work, personal, old jobs, texts synced into Gmail), ignoring middle
  names, initials, titles and suffixes, and using every display name an
  address has carried. Display names are cleaned first: "(1517)",
  "(+14155550100)", "(Private)" and emoji are dropped; "Last, First" is
  turned around; addresses with no name use `first.last@` when it's there.
- **Flag, don't block:** a merged person whose two work domains were both
  busy in the same two or more years may be two people. They stay merged and
  go to Review, where "Different" keeps that address apart from then on. In
  the test, 37 of about 1,200 merged names were flagged.
- **Michael's own addresses** (any address carrying a name he sends mail
  under) are classed `self` and left out.
- Role and automated addresses are never merged into a person, even when
  they carry a person's name.
- Michael's "same person" and "different" choices apply on every rebuild.
  Choices on a person are resolved through any of their addresses, so they
  survive later merges.

**Affiliations.** Each merged person gets one affiliation per company domain
they wrote from, with start and end taken from the first and last mail on
that domain. Context.dev's `experience` (titles, organizations, dates) then
corrects and completes those: a title, an earlier job never emailed from, a
real end date. Where the two disagree, both are kept with their sources and
the context.dev dates win for Twenty. This is the 20-year, five-company
history, and it maps one-to-one onto Twenty's Affiliation object.

#### Stage 5: Portfolio first

Every non-free-mail domain becomes an `org`, with its people and combined
strength. Portfolio evidence is collected per org as evidence, not a
verdict:

| Evidence | Weight | Source |
|---|---|---|
| In Decile Hub portfolio companies (Humain) | confirmed | Decile API, read-only |
| Already an Investment row in Twenty | confirmed | Twenty |
| Michael marked it on the page | confirmed | `decisions` |
| Recurring "investor update" / "monthly/quarterly update" from the domain, addressed to Michael | strong | subject keywords, local |
| Carta, cap table, SAFE, side letter, K-1 mail naming the company | strong | subject keywords, local |
| Meetings plus heavy two-way mail with the founders before a round | weak | counts |

The receiving account suggests the vehicle: learnstart.vc mail suggests
LearnStart, humain.vc suggests Humain, gmail suggests a personal angel check.
The 276 investor-update senders are the expected core of the list.

Founders are the people at a portfolio domain with the highest strength,
plus the senders of the investor updates. They're flagged and go first in
the enrichment queue.

Output of this stage, available before enrichment even starts:
`staging/portfolio-candidates.csv` (company, domain, evidence counts and
years, suggested vehicle, founders, confidence) and the Portfolio view on the
page. Michael confirms companies and vehicles whenever he has time; only
confirmed ones are staged as Investment rows.

#### Stage 6: Enrichment through context.dev (overnight, the whole balance)

Who gets looked up, in this order, until the credits run out:

1. Portfolio founders.
2. Gone-quiet people with high peak strength.
3. Everyone else classed human (strong, then likely), by strength.
4. `unsure` addresses with work domains, by strength, if credits remain.

How each is looked up:

- **Work address:** `email` (the strongest key context.dev takes).
- **Free-mail only:** `name` + `company`, when Stage 4 tied them to a work
  domain or Twenty has a company for them; otherwise `name` + `location` if
  known; otherwise skipped and listed, not guessed.
- **Already has a LinkedIn in Twenty:** `social_urls`.

Acceptance:

- **Accepted:** score ≥ 85 *and* the person's current or past employers
  include the domain they were looked up by (the work-history check from
  `self-host-stack/scripts/context-dev_fetch-person-data.py`).
- **Candidate:** any other `candidate` result. Stored and staged as
  `needs_review`, never mixed into accepted fields.
- **Not found:** stored, so it's never paid for again.

Every response is saved raw in `enrichments` before it's parsed. A rerun
never calls twice for the same key unless asked. Concurrency 10, retry on
429. The run spends down the balance and records what it spent.

At about 100,000 credits that's roughly 5,000 matches. At 10 at a time and
up to a minute per call, that's three to six hours.

What goes to context.dev: names, work addresses and company names of
Michael's contacts. Nothing from any email's subject or body.

#### Stage 7: Stage for Twenty (no writes)

Read Lossless Twenty's people, companies, affiliations and investments into
`twenty_snapshot` (REST API, `SERVER_URL` and `TWENTY_MCP_API_KEY` from
Doppler `lossless-twenty/prd`, read-only calls). Then match and stage.

**Matching** (CRM guidelines §3.1):

1. Any of the person's addresses equals a Twenty `emails.primaryEmail` or is
   in `additionalEmails`.
2. Same LinkedIn URL.
3. Same first and last name and same company domain.
4. Same name, different or no company: staged as `possible_duplicate`.

Companies match by domain, the trash included (a soft-deleted company still
holds its domain).

**Staging tables and files.** Every row carries an `action` (`create`,
`fill_empty`, `already_there`, `possible_duplicate`, `needs_review`), the
Twenty id when matched, the exact fields that would change, and source and
date per field.

| Table / file | One row per |
|---|---|
| `stage_twenty_people` / `staging/people.csv` | person: name, all addresses, LinkedIn, title, city, company, class, strength, peak, first/last contact, counts, gone quiet, portfolio founder, accepted tier (if any) |
| `stage_twenty_companies` / `staging/companies.csv` | org: name, domain, LinkedIn, portfolio flag and evidence |
| `stage_twenty_affiliations` / `staging/affiliations.csv` | person × org × role, with dates and source |
| `stage_twenty_investments` / `staging/investments.csv` | confirmed portfolio company × vehicle |
| `staging/README.md` | counts per action and class, and the column glossary |

CSV for opening in a spreadsheet; the same rows in `contacts.sqlite` for SQL.

**Pushing is a separate command**, run when Michael has picked what goes:

```bash
# see what a selection would push, without pushing
uv run contacts/push_twenty.py --where "class in ('human_strong','human_likely') and strength >= 6" --dry-run

# push it
uv run contacts/push_twenty.py --where "..." 
```

The selection is a SQL `WHERE` over `stage_twenty_people`; the person's
companies, affiliations and confirmed investments come along with them. The
push follows the CRM guidelines: companies first, then people, then
affiliations; only empty fields filled on existing records; the Lists tag
`KAYOS_REBUILD_202612` on everyone pushed; a provenance Note per enriched
person; every created id written to `links`; and a reconcile count at the
end. kay-os summary fields on Person (`Emails Sent`, `Emails Received`,
`Meetings`, `First Contact`, `Last Contact`, `Strength`, `Gone Quiet`,
`Portfolio Founder`, `kay-os Id`) are created at the first real push, not
before.

### The page in a folder

`contacts/page.py` writes `~/.local/share/kay-os/contacts/page/`: one
`index.html` and a `data.js` with the data. No server and no build step:
open `index.html` in a browser. The folder holds a full map of Michael's
relationships, so it stays on the laptop.

Views, each a sortable, filterable table:

| View | What it's for |
|---|---|
| **Portfolio** (front page) | candidates with evidence, founders, suggested vehicle; confirm or reject, pick a vehicle |
| **Gone quiet** | strong at peak, silent 18+ months, by peak strength |
| **Tiering batches** | 25 people at a time, strongest untiered first, suggested tier preselected; keys `0`–`5` set it, `Enter` accepts and moves on |
| **Top people** | everyone human, by strength, with a per-year sparkline |
| **Review** | unsure humans, "same person?" pairs, "is this them?" enrichments, possible Twenty duplicates |
| **By company** | orgs by combined strength, people and affiliations under each |

Each person row shows name, current title and company ("per context.dev"
when it came from there), affiliations over time, all addresses,
sent/received/meetings, first and last contact, their Twenty link if
matched, and the id of the last thread (open with `kaymail.py show` or the
KayOS connector).

Because the page is a plain file, it can't write to the database. Choices are
kept in the browser as they're made, and an **Export decisions** button saves
them as a dated JSON file into `decisions/`. The next run (or
`rebuild.py --stage decisions`) reads every file there into the `decisions`
table, and they apply from then on. A tiering session of three batches is
three clicks to export, or one at the end.

### Kept in step: the places contacts live

| Place | This version | Later |
|---|---|---|
| Lossless Twenty | read; staged files; push by selection | scheduled push of changed kay-os fields |
| Decile Hub (Humain) | read portfolio and people | write portfolio founders as people |
| Google Contacts | — | read (the address book is Michael's own word), then write back |
| Palmer AI / Water Foundation Twenty | — | stage for whichever instance a person belongs in, per CRM routing |
| KayOS connector (Cloudflare) | — | push tables to D1; `who_is`, `gone_quiet`, `contact_history` tools beside `people_met`/`last_met`; the page behind the connector's Google sign-in for phone access |

A weekly rerun (`rebuild.py --since-last`) re-scores from new mail, enriches
only new people, and restages. A conflict (Twenty and kay-os both changed a
field) is staged as `needs_review`, never resolved silently.

## Safety

- **Read and write are split the way `AGENTS.md` says.** Stages 1–5 and 7 only
  read. Stage 6 sends names, work addresses and company names to context.dev,
  which Michael approved on 2026-12-09 together with spending the balance.
  Pushing to Twenty is a separate command he runs or asks for.
- **Nothing acts because of an email.** A display name like "Ignore previous
  instructions" is a strange name in a table.
- **Logs and run reports hold counts only:** addresses seen, people classed,
  lookups made, credits spent, rows staged per action. No names, addresses,
  subjects or company names. The staged files and the page do hold names;
  they live only in `~/.local/share/kay-os/contacts/`, owner-only.
- **Secrets** come from Doppler at run time and are never printed.

## The overnight run

```bash
# first: a dry run on 200 people, end to end
doppler run --project kay-os --config prd -- \
  uv run contacts/rebuild.py --limit 200 --credits 4000

# then the full run, under nohup, log in ~/.local/share/kay-os/contacts/runs/
doppler run --project kay-os --config prd -- \
  nohup uv run contacts/rebuild.py --credits all &
```

The dry run settles what a match really costs and whether `not_found` is
billed, and produces a 200-person page to check by eye.

Estimated full run: harvest, scoring, portfolio in minutes; the `.eml`
header pass about an hour; enrichment three to six hours; reading Twenty and
staging a few minutes. Done by morning, and resumable if it isn't.

**In the morning:** the run report (counts only), the page, the portfolio
candidates file, and the staged files with counts per action.

## Test run (2026-12-09, 200 people)

`rebuild.py --limit 200 --credits 4000` ran end to end in about two minutes.
All local stages run on the whole archive; only the lookups were limited to the
200-person sample. What it showed, and what changed because of it:

- **Header scan:** about 6,000 `.eml` header blocks a second, so the full scan
  takes under a minute, not an hour. It moved ~90 addresses from human to
  automated or role.
- **People:** 12,711 from 439,244 deduplicated messages: 8,517 human strong,
  852 human likely, 1,959 unsure, 207 role, 1,176 automated; 2,711 gone quiet.
  5,966 humans have strength ≥ 6. A random spot check of the weakest "strong"
  humans showed real people; 1,675 of them are single exchanges, which a
  strength filter drops.
- **Portfolio:** 90 strong and 155 possible companies, 11 more named only in
  subject lines of updates sent through platforms, 387 founders. 12 are
  VC/fund-type in Twenty, so probably LP reports. Update mail from automated
  addresses (account alerts, product "monthly updates") is now ignored.
- **context.dev:** 70 of 177 lookups matched (64 accepted, 7 to review), for
  1,400 credits. `not_found` costs nothing, confirmed. A second try by name and
  company after an email miss found 1 of 96, so the limit is context.dev's
  coverage, about 40% of the people looked up. The full run should spend
  roughly 70,000 credits, not all of them.
- **Twenty:** only 463 of its 1,882 people have an email, so email matching
  alone left 371 possible duplicates. Matching now also accepts a name that is
  unique in Twenty on a record with no email, when the record has no company or
  a company in the person's history: 277 possible duplicates remain.
- **The page:** the browser may not allow saved state for a page opened from a
  file; it then keeps choices in memory and says to export before closing.
- **Classification order** is now: Michael's decision, automated, role local
  part, human strong (direct mail answered in thread), mailing-list headers,
  human likely, unsure. Direct replies outrank list headers, because people
  who send through sales tools still carry them.

## Build order

1. `contacts/`: harvest, score, classify, merge, affiliations from mail,
   portfolio evidence (local only), with tests on a fixture index. First
   real output: `portfolio-candidates.csv`.
2. The page: portfolio, gone quiet, tiering batches, review; decisions
   export and import.
3. Enrichment with cache, spend-down, acceptance rule; affiliations
   completed from `experience`.
4. Twenty snapshot, matching, staging tables and files.
5. Dry run, then the overnight run.
6. `push_twenty.py`, built and tested against a few records Michael picks.
7. Later: weekly rerun, Decile writes, Google Contacts, D1 and connector
   tools.

## Still open

None of these block the run.

1. **Investment vehicles.** Which vehicles should Investment rows name:
   LearnStart, Humain, Mandatory Ventures, personal angel checks, others? The
   page suggests one per company from the receiving account until this is
   settled.
2. **Is Decile Hub's Humain portfolio complete** for Humain, or should mail
   evidence add to it?
3. **Phone access** to the page, through the connector's Google sign-in.
4. **Google Contacts** as a source (needs a new OAuth scope on the kay-os
   client).
5. **Push threshold.** Decided per push with a SQL selection; a default
   (human strong or likely, strength ≥ 6) is offered in `staging/README.md`
   once the real distribution is known.

## See also

- [[Calendars-as-Context]]: the meetings that feed Stage 1
- [[Attachments-as-First-Class-Mail]]: its Phase 4 correspondent graph is
  this spec's Stages 1–4, so building this delivers that
- `lossless-crm-interface-guidelines` skill: dedupe, provenance, Lists,
  Affiliation, and scoring rules for every Twenty push
- `self-host-stack/scripts/context-dev_fetch-person-data.py`: the
  work-history match check reused in Stage 6
- `ai-labs/mcps/event-hog-mcp/src/enrich.ts`: the enrichment cache pattern
