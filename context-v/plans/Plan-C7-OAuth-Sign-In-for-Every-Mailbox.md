---
title: "Plan C7 — OAuth Sign-In for Every Mailbox"
lede: "Four of Michael's eight addresses never synced, because Google wouldn't issue them app passwords. Let the sync Worker sign in with an OAuth token instead, so every mailbox can be archived."
date_created: 2026-12-12
date_modified: 2026-12-12
authors:
  - Michael Staton
augmented_with:
  - Claude Code on Claude Opus 5.5
at_semantic_version: 0.0.0.1
status: Ready
site_uuid: df124883-c0e4-4959-953b-788047e7ece1
hex_code: 42283f
summary: >-
  The sync Worker logs in to IMAP with Google app passwords, which some
  Workspace accounts can't issue. Add the Gmail IMAP scope (https://mail.google.com/) to the
  existing kay-os Google OAuth client, extend calendar/gcal_grant.py to grant
  it per account, store each refresh token in Doppler, and have the Worker
  log in with IMAP AUTHENTICATE XOAUTH2 when an account has a token instead
  of a password. Sync stays read-only (EXAMINE, BODY.PEEK).
publish: false
type: Plans
---

# Plan C7 — OAuth Sign-In for Every Mailbox

## Where things stand (checked 2026-12-12)

All eight addresses are on Google (every domain's MX is Google's),
so one sign-in method covers them all.

| Address | Laptop archive | Cloud Worker |
|---|---|---|
| mpstaton@gmail.com | 228k messages | syncing (mail from today) |
| michael@humain.vc | 713 | syncing |
| michael@mandatory.ventures | 714 | syncing (Dec 11) |
| michael@learnstart.vc | 210k, to 2026-11-22 | **fixed 2026-12-12**: its app password worked but had never been put in Doppler or `ACCOUNTS`. Added both, pushed with `cf.sh accounts`, seed uploaded first, missing raw mail pushed to R2 |
| michael@hypernova.capital | — | not set up: no app password |
| michael@avalanche.vc | — | not set up: no app password |
| michael@lossless.group | — | not set up: no app password |
| michael@edviroenergy.com | — | not set up |

## Why OAuth

Google won't give a Workspace account an app password when 2-Step
Verification is off or the admin has disabled them. An OAuth refresh token
needs neither. kay-os already has a Google OAuth client
(`~/.config/kay-os/google/kay-os-desktop-client.json`) and a grant script,
`calendar/gcal_grant.py`, that puts per-account refresh tokens in Doppler for
calendar access. This plan reuses both.

The Superhuman MCP is not an option for the Worker: it only works inside a
signed-in Claude session and has no key a scheduled job can use.

## Steps

1. ~~**learnstart first.**~~ Done 2026-12-12: not an auth problem. The
   laptop's app password was never copied to Doppler. Now
   `KAYOS_MAIL_LEARNSTART_APP_PASSWORD` + an `ACCOUNTS` entry; names declared
   in `secretspec.toml`.
2. **Google Cloud console** (Michael): on the kay-os project, add the
   `https://mail.google.com/` scope (Gmail's IMAP needs this one; `gmail.readonly` only works for the Gmail API) to the consent
   screen, and set publishing status to **In production**. In Testing,
   refresh tokens for this scope expire after 7 days and sync would stop
   silently. As the only user, expect a one-time "unverified app" warning;
   no Google review is needed for personal use.
3. **Workspace admin** (Michael, for each domain he administers): Admin
   console → Security → API controls → App access control → allow the kay-os
   client ID. For a domain someone else runs, ask them to do the same.
4. **Grant script:** add a `--mail` option to `calendar/gcal_grant.py` (or a
   sibling `mail/gmail_grant.py` sharing its code) that requests
   `https://mail.google.com/` for one address, opens the browser to sign in,
   and stores the refresh token in Doppler as
   `KAYOS_MAIL_<LABEL>_REFRESH_TOKEN`. This scope could change mail, so the
   Worker's allow-list (step 5) is what keeps sync read-only.
5. **Worker:** `Account` gains `refreshToken?` beside `password`. When set,
   exchange it for an access token (`connector/src/google.ts` has the code)
   and log in with `AUTHENTICATE XOAUTH2`. Add `AUTHENTICATE ` to the
   allowed-command list in `imap.ts`; `EXAMINE` and `BODY.PEEK` stay the only
   way mail is read. Never log tokens.
6. **Account list:** `cf.sh` builds `ACCOUNTS` from Doppler: password
   accounts as now, OAuth accounts with their refresh token.
7. **Backfill** the three new mailboxes with the existing backfill loop; the
   cron picks up new mail from then on.
8. **Done when** a `search_mail` with `account` set returns this week's mail
   for all eight addresses, and a test covers the XOAUTH2 login and the
   read-only guard.

## Rules

- No secrets printed or committed. Tokens move Doppler → `cf.sh` → Worker
  secret.
- The full-mail scope can change mail; the Worker's command allow-list is
  what keeps sync read-only, so the test for it is required.
