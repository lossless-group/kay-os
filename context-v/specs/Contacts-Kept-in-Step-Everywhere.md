---
title: "Contacts Kept in Step Everywhere — Rebuild My Contact Lists From Twenty Years of Mail"
lede: "Everyone I've ever really worked with is already in the archive. kay-os finds them, tells the people from the robots, works out who they are now and which ones are my portfolio, and keeps one list of them in step with every place I keep contacts, starting with Twenty."
date_created: 2026-12-09
date_modified: 2026-12-09
date_authored_initial_draft: 2026-12-09
date_authored_current_draft: 2026-12-09
authors:
  - Michael Staton
augmented_with:
  - Claude Code on Claude Opus 5.5
at_semantic_version: 0.0.1.0
status: Draft
publish: false
site_uuid: 9896b24b-317b-4e42-98c8-4a4291bbec1d
hex_code: ufr52k
summary: >-
  Spec for contacts as a standing kay-os capability: one people table on the
  laptop, derived from the mail and calendar index, enriched once through
  context.dev, reviewed by Michael, and kept in step with every place
  contacts live. Twenty (Lossless) is the first place it writes to; Decile
  Hub is read for portfolio; Google Contacts and the other Twenty instances
  come later. The first run is the rebuild: rank all 9,434 two-way
  correspondents by real relationship strength, separate humans from
  automated senders using headers only, merge one person's several
  addresses, find portfolio companies from investor updates, cap tables and
  Decile, enrich the top few thousand, write them to Twenty with provenance,
  and serve a local review page whose main view is "strong once, quiet now".
  Built in stages that resume, each safe to rerun, sized to run overnight.
  Nothing reads email bodies, nothing is sent to anyone, and the decisions
  Michael makes in review are the one part that can't be rebuilt.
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

# Contacts Kept in Step Everywhere

## Summary

Michael hasn't been in touch with a lot of people in a long time, and the
people he'd want to reach are scattered: some in Twenty (1,882 people, almost
all added by agents, 17 with a relationship tier), some in Decile Hub, some
only in Gmail's memory of who he once wrote to. The mail archive is the one
place that has all of them, with twenty years of evidence about how close
each relationship was and when it went quiet.

This spec makes contacts a kay-os capability, not a one-off export. There is
one people table on the laptop, derived from the archive and calendars and
rebuildable from them. Enrichment and Michael's own decisions are stored
beside it. That table is kept in step with every place contacts live. The
first run, the **rebuild**, produces a ranked, enriched, reviewed list and
writes the people worth keeping into Twenty.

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
  firms), 25 Investment rows, none of them Michael's own positions.
- **context.dev:** Pro plan on our key, 100,658 credits left, 100 concurrent
  requests. People Enrich costs 20 credits per match and takes a work email,
  a profile URL, or a name plus company. Free-mail addresses (gmail and the
  like) are rejected at no cost, and so, per the API spec, are `not_found`
  results (the pricing FAQ disagrees; the dry run settles it).

## Goals

1. **Ranked:** every correspondent scored by relationship strength, with
   first and last contact, per-year activity, and meetings.
2. **Humans only:** automated senders, role inboxes and lists are separated
   from people, with the reason recorded.
3. **One person, one row:** a person's work, personal and old-job addresses
   merged when the evidence is strong, proposed for review when it isn't.
4. **Who they are now:** current title, employer, LinkedIn and location for
   the people who matter, from context.dev, paid for once and cached forever.
5. **Portfolio found:** the companies Michael invested in (or that send him
   investor updates), which account they came through, and their founders.
6. **In Twenty:** the people worth keeping written to Lossless Twenty, matched
   to the 1,882 already there, with provenance on every field.
7. **A working page:** a review and reconnect page with "strong once, quiet
   now" as its front view, where Michael's choices stick.
8. **Kept in step:** a weekly rerun picks up new mail and new people and
   pushes changes out, without undoing anything Michael decided.

## Non-goals

- **No email bodies leave the machine, and none go to a model.** Every signal
  here is headers, counts and dates. Subject lines are used only for the
  portfolio keyword counts, on the laptop.
- **No outreach.** Nothing is sent, drafted or scheduled. A "draft a note"
  button is a later phase, and even then it runs only when Michael clicks it
  (that click is his ask, per `AGENTS.md`).
- **No per-email Interactions in Twenty.** 60,000 sent messages as timeline
  rows would bury the CRM. Twenty gets summary fields; the archive keeps the
  detail and the page links to it.
- **No writing Investment rows on inference.** Portfolio guesses wait for
  Michael's confirmation in review (see Stage 5).
- **No other Twenty instances, Google Contacts or Decile writes** in this
  version. They're named in [[#Kept in step: the places contacts live]] so the
  design leaves room for them.

## Principles

1. **Derived data is cheap, decisions are precious.** Everything computed from
   the archive can be thrown away and rebuilt in minutes. Enrichment responses
   (they cost money) and Michael's review decisions (they cost his time) are
   stored separately and never overwritten by a rerun.
2. **Michael's word beats evidence, evidence beats enrichment, enrichment
   beats nothing.** A field he set is never changed by a script. A name in his
   own address book or a signature he replied to beats a context.dev guess.
3. **Never overwrite a filled field in Twenty** unless kay-os wrote it in the
   first place. kay-os owns the fields it creates; everything else is
   add-only.
4. **Every claim carries its source and date.** Same rule as the CRM
   guidelines: "per context.dev, score 92, 2026-12-10", "per mail headers".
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
├── contacts.sqlite        # the tables below; opens index.sqlite read-only via ATTACH
├── runs/<timestamp>.json  # per-run counts report (no names, no addresses)
└── exports/               # CSVs Michael asks for, on demand
```

It's a separate file so the mail index stays as it is, and so the precious
tables can be backed up on their own (`mail/r2.sh` gains `push-contacts`,
add-only, like raw mail).

| Table | Holds | Rebuildable? |
|---|---|---|
| `addresses` | one row per normalized email address: display names seen, counts in each direction, first/last seen, per-year counts, meetings, automation signals | yes |
| `people` | one row per person: chosen name, primary address, strength score, human/automated class and reason | yes (merges replay from `decisions`) |
| `person_addresses` | address → person, with how the link was made (`same-name-same-domain`, `enrichment`, `twenty`, `michael`) | yes |
| `orgs` | one row per company domain, free-mail domains excluded; portfolio evidence | yes |
| `enrichments` | raw context.dev request and response per lookup key, score, credits, date | **no** (paid for) |
| `decisions` | Michael's choices: keep / hide / not a person / merge / split / tier / portfolio yes-no / note | **no** (his time) |
| `links` | person or org → id in each outside place (`twenty:person`, `decile:person`, `google:contact`), last pushed hash | **no** (needed to update rather than duplicate) |

### The stages

One command, `contacts/rebuild.py`, runs the stages in order; each can run
alone (`--stage harvest`). Stages 1–5 are local and take minutes. Stage 6
spends credits. Stage 7 writes to Twenty.

#### Stage 1: Harvest (minutes)

Read every unique message's `from_addr` and `to_addr` with
`email.utils.getaddresses`, plus `calendar_attendees`. For each address:

- **Normalize:** lowercase; for gmail.com/googlemail.com drop dots and
  `+tags` in the local part. Michael's own four addresses are excluded.
- **Count:** messages Michael sent to it (and whether it was the only
  recipient, one of ≤5, or a crowd), messages it sent to Michael (and whether
  Michael was in To or only Cc), threads where both sides wrote, meetings
  together, first and last date in each direction, and a count per year.
- **Names:** every display name seen with it, and how often.

A second, optional pass reads only the header block of each `.eml` (the
first few KB, never the body) for `List-Unsubscribe`, `List-Id`,
`Precedence: bulk|list`, `Auto-Submitted` and the sending ESP. That's a read
of 440,000 small slices of a 73 GB folder, so it belongs in the overnight
run (estimated about an hour). It adds automation evidence the index doesn't
have and is the one stage that touches raw files.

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

Outbound weighs most, because Michael choosing to write is the best evidence
he cares. Meetings weigh more than mail. Received mail alone barely counts.
The weights are a first guess, written down so they can be argued with and
tuned after the first review.

Two derived views drive the page:

- **Strength at peak:** the score over their best three-year window.
- **Gone quiet:** peak strength high, nothing in either direction for 18+
  months. This is the reconnect list.

#### Stage 3: People, not robots

A cascade. The first rule that fires records the class and the reason:

1. **Michael's decision** wins (from `decisions`).
2. **Automated, certain:** `no-reply`/`notifications`/`mailer-daemon`-style
   local parts, `Auto-Submitted`, bounces, known ESP sending domains, calendar
   resource addresses.
3. **List or role:** `List-Id`/`Precedence: bulk` on most of their mail;
   `info@`, `team@`, `support@`, `hello@`, `billing@` and so on. Kept as
   `role`, since some (a portfolio company's `founders@`) still matter.
4. **Human, strong:** Michael sent them direct mail (≤5 recipients) and they
   wrote back in a thread.
5. **Human, likely:** two-way, a personal-looking display name
   (two or more name-like tokens, not the domain), no list headers.
6. **Unsure:** everything else that's two-way. These go to the review
   queue, highest score first.

One-way senders with no meetings are never people candidates unless Michael
marks them; 29,124 senders shrink to the 9,434 two-way before the cascade
even starts.

A model is **not** used in this version. The rules plus reciprocity should
leave a few hundred unsure addresses, which is a review job, not a model job.
If review shows the rules miss a lot, a Haiku pass over header metadata only
(address, display names, counts, list-header flags; never subjects or bodies)
is the next step, with its output limited to one label.

#### Stage 4: One person, one row

Merge addresses into people only on strong evidence:

- **Auto-merge:** same normalized display name (two or more tokens) and the
  same non-free-mail domain; or both addresses already on one Twenty person;
  or context.dev returned both for the same match.
- **Propose, don't merge:** same full name across different domains (a person
  who changed jobs, or two people with one name); a free-mail address and a
  work address with the same name that appear in the same threads. These go
  to review as "same person?" pairs, with their evidence side by side.
- **Never merge** on first name alone, or across two names.

A merge or split Michael makes is stored in `decisions` and replayed on every
rebuild, so it survives.

#### Stage 5: Companies and portfolio

Every non-free-mail domain becomes an `org`, with its people and combined
strength. Portfolio evidence is collected per org and kept as evidence, not
a verdict:

| Evidence | Weight | Source |
|---|---|---|
| In Decile Hub portfolio companies (Humain) | confirmed | Decile API, read-only |
| Already an Investment row in Twenty | confirmed | Twenty |
| Michael marked it in review | confirmed | `decisions` |
| Recurring "investor update" / "monthly/quarterly update" from the domain, addressed to Michael | strong | subject keywords, local |
| Carta, cap table, SAFE, side letter, K-1 mail naming the company | strong | subject keywords, local |
| Calendar meetings plus heavy two-way mail with the founders before a round | weak | counts |

Which account the evidence came through suggests the vehicle (learnstart.vc
mail suggests LearnStart, humain.vc suggests Humain, gmail suggests a
personal angel check). The page shows that suggestion; Michael confirms the
company and the vehicle. Only then does an Investment row get written
(Stage 7). The 276 investor-update senders are the expected core of the
list.

Founders are the people at a portfolio domain with the highest strength,
plus the senders of the investor updates. They get a `portfolio founder`
flag and go to the front of the enrichment queue.

#### Stage 6: Enrichment through context.dev (overnight, costs credits)

Who gets looked up, in this order, until the budget runs out:

1. Portfolio founders.
2. Gone-quiet people with high peak strength.
3. Everyone else classed human, by strength.

How each is looked up:

- **Work address:** `email` (the strongest key context.dev takes).
- **Free-mail only:** `name` + `company`, when Stage 4 tied them to a work
  domain or Twenty has a company for them; otherwise `name` + `location` if
  known; otherwise skipped and listed, not guessed.
- **Already has a LinkedIn in Twenty:** `social_urls`.

Acceptance:

- **Accepted:** score ≥ 85 *and* the person's current or past employers
  include the domain we looked them up by (the same work-history check
  `self-host-stack/scripts/context-dev_fetch-person-data.py` uses).
- **Candidate:** any other `candidate` result. Stored, shown in review as
  "is this them?", never written to Twenty until confirmed.
- **Not found:** stored, so it's never paid for again.

Every response is saved raw in `enrichments`, keyed by the lookup, before
anything is parsed. A rerun never calls twice for the same key unless asked.
Concurrency 10 with retry on 429. The run stops at the credit cap and says
how many were left.

**Proposed budget: 60,000 credits (3,000 matches)**, leaving about 40,000 for
the rest of the month. At 10 at a time and up to a minute per call, 3,000
lookups take one to two hours.

What goes to context.dev: names, work addresses and company names of
Michael's contacts. Nothing from any email's subject or body.

#### Stage 7: Write to Twenty (Lossless)

Using Twenty's REST API with `SERVER_URL` and `TWENTY_MCP_API_KEY` from
Doppler (`lossless-twenty/prd`), in batches.

**Who goes in:** people classed human (strong or likely) with a strength
score at or above a threshold. Proposed threshold: two-way **and** (3+ direct
messages from Michael **or** a meeting) **or** a portfolio founder. That's
roughly 3,500–4,500 people. Everyone below stays in kay-os and the page, and
can be promoted later.

**Matching, before every create** (CRM guidelines §3.1):

1. Any of the person's addresses equals a Twenty `emails.primaryEmail` or is
   in `additionalEmails`.
2. Same LinkedIn URL.
3. Same first and last name and same company domain.
4. Same name, different or no company: no write; goes to review as a
   possible duplicate.

**What's written:**

- New people: name, all addresses (primary = most-used work address),
  LinkedIn, job title, company link, city.
- Existing people: only empty fields are filled; `additionalEmails` gains
  addresses Twenty didn't have.
- Companies: matched by domain (trash included, per the guidelines' domain
  pitfall), created when missing with name and domain only.
- New kay-os-owned fields on Person, created once with the metadata tools:
  `Emails Sent`, `Emails Received`, `Meetings`, `First Contact`,
  `Last Contact`, `Peak Year`, `Strength` (number), `Gone Quiet` (boolean),
  `Portfolio Founder` (boolean), `kay-os Id`. These are the only fields a
  rerun overwrites.
- `Lists` gains `KAYOS_REBUILD_202612` on every person this run touches, so
  the run can be counted, filtered and reconciled.
- `Relationship Tier` is **not** written. kay-os shows a suggested tier in
  the page; Michael sets the real one (it's his judgment, S0–S5, no
  middle).
- Enrichment-derived fields get a Note on the person: source, score, date,
  current role and prior roles. That keeps provenance visible without
  inventing a field per claim.
- Confirmed portfolio companies (after review) get an Investment row:
  investor = the vehicle Michael chose, source "Per Michael, <date>; mail
  evidence: N investor updates 20XX–20XX".

**Reconcile before reporting done:** count `KAYOS_REBUILD_202612` in Twenty
against the people the run meant to write, and chase the gap.

### The review and reconnect page

A small local web app, `contacts/serve.py` (standard library HTTP server, one
HTML page, no build step), reading `contacts.sqlite` and writing only to its
`decisions` table. It opens at `http://localhost:<port>` on the laptop. It
stays local because it's a full map of Michael's relationships.

Views, each a sortable, filterable table:

| View | What it's for |
|---|---|
| **Gone quiet** (front page) | strong at peak, silent 18+ months; sorted by peak strength |
| **Top people** | everyone human, by strength, with a per-year sparkline |
| **Portfolio** | companies with evidence, their founders, vehicle suggestion; confirm or reject |
| **Review queue** | unsure humans, "same person?" pairs, "is this them?" enrichments, Twenty possible duplicates |
| **By company** | orgs by combined strength, people under each |

Each person row shows name, current title and company (marked "per
context.dev" when it came from there), all addresses, sent/received/meetings,
first and last contact, a link to their Twenty record, and the last thread
(the message id, opened with `kaymail.py show` or the KayOS connector).
Actions: keep, hide, not a person, merge, split, suggested tier, note, and
**reconnect** (adds them to a "to reach out" list, nothing more). Every
action is a row in `decisions` and takes effect on the next rebuild and the
next Twenty push.

Twenty gets matching saved views ("Rebuild: gone quiet", "Rebuild: portfolio
founders") built on the kay-os fields, so the same lists exist on the phone
without the laptop.

### Kept in step: the places contacts live

The people table is the hub. Each outside place is a spoke with its own
reader, writer and entry in `links`.

| Place | This version | Later |
|---|---|---|
| Lossless Twenty | read + write | — |
| Decile Hub (Humain) | read portfolio and people | write portfolio founders as people |
| Google Contacts | — | read (names, phones, the address book is Michael's own word), then write back |
| Palmer AI / Water Foundation Twenty | — | parity on people who belong there, per CRM routing |
| KayOS connector (Cloudflare) | — | push the tables to D1; `who_is`, `gone_quiet`, `contact_history` tools, next to the existing `people_met`/`last_met` |

A weekly rerun (`contacts/rebuild.py --since-last`) re-scores from new mail,
enriches only new people within a small budget, and pushes changed kay-os
fields. A conflict (Twenty and kay-os both changed a field) is never resolved
silently; it lands in the review queue.

## Safety

- **Read and write are split the way `AGENTS.md` says.** Stages 1–5 only
  read. Stage 6 sends names and work addresses to context.dev. Stage 7
  writes to Twenty. Both of those run only after Michael signs off this spec,
  and that sign-off covers the whole run (no per-batch prompts).
- **Nothing acts because of an email.** A display name like "Ignore previous
  instructions" is just a strange name in a table.
- **Logs and run reports hold counts only:** addresses seen, people classed,
  lookups made, credits spent, records created/updated/skipped and why. No
  names, addresses, subjects or company names.
- **Secrets** come from Doppler at run time and are never printed.
- **Stop mid-run only** when going on would do something not asked for (a
  Twenty write that would overwrite a filled field, a delete, a match that
  turns out to be a list of non-people). Skip, record, continue.
- **Twenty writes are reversible:** every created id is logged in `links`
  with the run id, so a bad run can be found and undone record by record.

## The overnight run

```bash
# tonight, before bed: a dry run on 200 people, end to end, no Twenty writes
doppler run --project kay-os --config prd -- \
  uv run contacts/rebuild.py --limit 200 --credits 4000 --twenty dry-run

# then the real thing, under nohup, log in ~/.local/share/kay-os/contacts/runs/
doppler run --project kay-os --config prd -- \
  nohup uv run contacts/rebuild.py --credits 60000 --twenty write &
```

The dry run reports what the full run would do (counts per class, matches vs
creates in Twenty, credits a match actually cost, whether `not_found` was
billed) and writes a 200-row page to check by eye.

Estimated full run: harvest and scoring in minutes, the `.eml` header pass
about an hour, enrichment one to two hours, Twenty writes under an hour.
Comfortably done by morning, and resumable if it isn't.

**In the morning:** a run report (counts only), the review page, and the
Twenty list tag to filter by. The review queue is what needs Michael.

## Build order

1. `contacts/` module: harvest, score, classify, merge, orgs (local only),
   with tests on a fixture index. Run it on the real archive, report counts.
2. Review page with the five views and decisions.
3. Enrichment stage with cache, budget cap, acceptance rule.
4. Twenty: create the kay-os fields, matching, writing, reconciliation,
   saved views.
5. Dry run, then the overnight run.
6. Later: weekly rerun, Decile writes, Google Contacts, D1 and connector
   tools.

## Open questions for Michael

1. **Twenty threshold.** Two-way and (3+ direct messages or a meeting), or a
   portfolio founder: about 3,500–4,500 people. Higher, lower, or all humans?
2. **Enrichment budget.** 60,000 of the 100,658 credits (about 3,000
   people)? More, given the plan renews monthly?
3. **Portfolio vehicles.** Which vehicles should Investment rows name:
   LearnStart, Humain, Mandatory Ventures, personal angel checks, others?
   And is Decile Hub's Humain portfolio the complete list for Humain?
4. **Relationship Tier.** Leave it to you entirely (proposed), or let kay-os
   pre-fill S-tiers you then correct?
5. **The page.** Local-only (proposed), or also behind the Google sign-in on
   the existing Cloudflare connector so it works from the phone?
6. **Google Contacts.** Worth adding as a read source in this run (it needs a
   new OAuth scope on the kay-os client), or later?

## See also

- [[Calendars-as-Context]]: the meetings that feed Stage 1
- [[Attachments-as-First-Class-Mail]]: its Phase 4 correspondent graph is
  this spec's Stages 1–4, so building this delivers that
- `lossless-crm-interface-guidelines` skill: dedupe, provenance, Lists,
  scoring rules for every Twenty write
- `self-host-stack/scripts/context-dev_fetch-person-data.py`: the work-history
  match check reused in Stage 6
- `ai-labs/mcps/event-hog-mcp/src/enrich.ts`: the enrichment cache pattern
