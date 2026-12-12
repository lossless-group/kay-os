---
title: "Contacts Pipeline: Resume From the Road"
lede: "Where the contacts rebuild stopped on 2026-12-12, where its data lives, and the steps to pick it up on another computer."
date_created: 2026-12-12
date_modified: 2026-12-12
date_authored_initial_draft: 2026-12-12
date_authored_current_draft: 2026-12-12
authors:
  - Michael Staton
augmented_with:
  - Claude Code on Claude Opus 5.5
at_semantic_version: 0.0.1.0
status: Active
publish: false
site_uuid: bb9b0cdb-0c4f-4292-9928-05ac08acf458
hex_code: 14i7cx
tags:
  - Handoff
  - Contacts
  - Twenty
type: Handoffs
---

# Contacts Pipeline: Resume From the Road

Spec of record: [[Email-to-Contacts-Pipeline]] (build order steps 1–4 done,
step 5 half done).

## Where it stopped

- The full local rebuild ran over the whole archive: 9,552 people (7,120 human
  strong, 705 human likely, 1,727 unsure), 89 strong and 155 possible
  portfolio companies.
- Staged against Lossless Twenty, nothing written: 9,249 people to create, 129
  fill-empty, 148 possible duplicates, 26 already there; 4,551 companies and
  9,878 affiliations to create. No Investment rows yet, because almost no
  portfolio candidates are confirmed.
- context.dev: only the 200-person test sample is enriched (273 lookups
  cached). The full spend-down run (about 70,000 credits, a few hours) has not
  run.
- Decisions saved so far: 7 merges, 1 portfolio.
- `contacts/push_twenty.py` is not built yet.

## Where the data is

Not in git, on purpose (`AGENTS.md`: mail-derived data never goes in a
checkout). It lives in `~/.local/share/kay-os/contacts/` and is mirrored to
the private R2 bucket `kay-os-mail` under `contacts/latest/`, with a dated
copy of the database under `contacts/snapshots/`. The mail search index is
under `index/` in the same bucket.

## Resuming on another computer

```bash
git clone <kay-os> && cd kay-os && git checkout development
mail/r2.sh pull            # the mail index (needed for a rebuild, not for review)
mail/r2.sh pull-contacts   # contacts.sqlite, staging/, page/, runs/
cd dashboard && pnpm install && pnpm dev   # http://127.0.0.1:4321
```

Needs: rclone, the 1Password CLI signed in (R2 keys), Doppler for
`rebuild.py` (context.dev key, Twenty key), `uv`, Node + pnpm.

Before switching back to the home machine, run `mail/r2.sh push-contacts` on
the road machine, then `mail/r2.sh pull-contacts --force` at home, so
decisions made on the road aren't lost. Only one machine should hold the
working copy at a time.

## Next, in order

1. Review in the dashboard: confirm or reject portfolio candidates, settle the
   37 "maybe two people" merges, tier in batches.
2. The overnight enrichment run (confirm the spend with Michael first):
   `doppler run --project kay-os --config prd -- uv run contacts/rebuild.py --credits all`
3. Build `contacts/push_twenty.py`; test on a few records Michael picks; then
   push his SQL selection.
4. Open questions in the spec: investment vehicles, Decile completeness, phone
   access, Google Contacts.

## Also open: mailboxes that don't sync

The cloud Worker brings new mail in four times a day for gmail, humain.vc and
mandatory.ventures. learnstart.vc has no mail in the cloud index, and
hypernova.capital, avalanche.vc, lossless.group and edviroenergy.com were
never set up (no app passwords). Fix: [[Plan-C7-OAuth-Sign-In-for-Every-Mailbox]].
Until then, a contacts rebuild misses those mailboxes.
