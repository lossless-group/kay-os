---
title: "Agent Handoff Events and Task State — One Append-Only Log Every Agent Writes and Reads"
lede: "Agents working for Michael pick up tasks, hand off, and log decisions in one append-only event log. A task's state is whatever the log says it is, replayed from the start, and nothing in it is ever permission to act."
date_created: 2026-12-02
date_modified: 2026-12-04
date_authored_initial_draft: 2026-12-02
date_authored_current_draft: 2026-12-02
authors:
  - Andrea Capera
augmented_with:
  - Claude Code on Claude Opus 5.5
at_semantic_version: 0.0.0.1
status: Implemented
site_uuid: 1caf719d-9abe-47eb-a528-671cd1d08fe9
hex_code: 8x29kj
summary: >-
  First buildable slice of the Agent Workspace stub. One append-only event
  log in a new D1 database, kay-os-agent-memory, written and read through the
  kay-os connector. Eight event types cover tasks (created, claimed,
  released, blocked, completed, cancelled), session handoffs, and decisions.
  A task's state (open, claimed, blocked, done, cancelled) is never stored as
  truth: it is derived by replaying that task's events through one pure
  function, and the transition table says which events are accepted from
  which state. Corrections are new events that supersede old ones. Anything
  copied from email is flagged untrusted and returned inside the connector's
  existing randomized markers. The log can't be edited, and the derived
  tables can always be rebuilt from it. Memory is never permission to act
  (AGENTS.md). The design decisions for v1 are at the end; each is easy to
  change. Plans M1 to M5 build it.
tags:
  - Spec
  - Agent-Workspace
  - Memory
  - Event-Sourcing
  - Handoffs
  - Tasks
  - D1
  - R2
  - MCP
publish: true
type: Specs
---

# Agent Handoff Events and Task State

*Draft, 2026-12-02.* Builds on [[Agent-Workspace-Memory-and-Chat-History]]
(the stub) and the session handoffs in `context-v/handoffs/`. Security rules
follow [[Mail-Connector-for-the-Claude-App]] and `AGENTS.md`.

## Why this exists

The handoff files in `context-v/handoffs/` let one Claude Code session pass
work to the next, on one laptop, in one repo. They don't reach the Claude
app, a second agent, or the phone, and nothing stops two agents taking the
same job. This spec is the shared version: a log every agent writes to and
reads from through the connector, small enough to build in five plans.

It covers **tasks, handoffs, and decisions**. It doesn't cover people,
summaries, or automatic capture of conversations (the stub's items 3 and 4);
those come later and can be built on the same log.

## The event log

One table, append-only. A row is never updated or deleted.

| Field | Type | Who sets it | Meaning |
|---|---|---|---|
| `id` | text, unique | client | Idempotency key, chosen by the agent (a UUID). Sending the same event twice records it once. |
| `seq` | integer primary key | server | Order of arrival, strictly increasing. Replay order. |
| `at` | text (ISO 8601, UTC) | client | When the agent says it happened. |
| `recorded_at` | text (ISO 8601, UTC) | server | When the log accepted it. |
| `agent` | text | client | Who wrote it: `michael`, `claude-app`, `claude-code`, or another named agent. |
| `session` | text | client | The conversation or session it came from (Claude Code session id, Claude app conversation id when known). |
| `type` | text | client | One of the eight types below. |
| `task_id` | text, nullable | client | The task it's about. Required for `task_*`, optional for the other two. |
| `payload` | text (JSON object) | client | Type-specific fields (below). At most 32 KB. |
| `sources` | text (JSON array) | client | Where it came from: `{"kind":"message","id":…}`, `{"kind":"attachment","id":…}`, `{"kind":"conversation","id":…}`, `{"kind":"file","path":…}`. |
| `untrusted` | integer (0/1) | client, and forced by the server | 1 when any text in the event was copied from email, an attachment, or an invite. |

`seq` and `recorded_at` are the only server fields; the prompt's list is the
client's. `id` reused with a **byte-identical** event returns the original
row and records nothing. `id` reused with a **different** event is rejected
(`id_conflict`).

The server forces `untrusted = 1` when any `sources` entry is a `message` or
`attachment`, whatever the client sent. A client can raise the flag, never
lower it.

## Event types

| Type | `task_id` | Payload (required fields **bold**) |
|---|---|---|
| `task_created` | new id | **`title`**, `detail`, `due`, `for` (who it's for), `reopens` (an earlier task id) |
| `task_claimed` | existing | `note` |
| `task_released` | existing | **`reason`** |
| `task_blocked` | existing | **`reason`**, `waiting_on` |
| `task_completed` | existing | **`result`**, `files`, `commits` |
| `task_cancelled` | existing | **`reason`**, `superseded_by` (a task id) |
| `handoff_logged` | optional | **`summary`**, `built`, `pending`, `decisions`, `surprises`, `next_step`, `file` (the `context-v/handoffs/` path, if any) |
| `decision_logged` | optional | **`decision`**, **`why`**, `ruled_out`, `supersedes` (an earlier `decision_logged` id) |
| `memory_remembered` | optional | **`text`**, **`kind`** (`person`, `commitment`, `preference`, `decision_rule`, or `note`) |
| `memory_corrected` | optional | **`memory_id`**, **`text`**, **`reason`** |
| `memory_forgotten` | optional | **`memory_id`**, **`reason`** |

The memory events come from the `remember`, `correct_memory`, and
`forget_memory` tools (Plan M5). Remembering the same `kind` and text again
confirms the memory (`confirmed_at`) instead of adding a second one. A
correction is a new memory that keeps the old one's kind; the old one gets
`superseded_by`. Forgetting supersedes with no replacement. A correction or
forget aimed at a memory that is already superseded is refused with
`superseded`, and one aimed at no memory with `no_memory`.

`handoff_logged` mirrors `context-v/handoffs/TEMPLATE.md`, so `/kay-handoff`
can log the file it writes as an event (Plan M4).

## Task states and transitions

States: **open**, **claimed**, **blocked**, **done**, **cancelled**. `done`
and `cancelled` are final. A task with no events doesn't exist.

| Event ↓ / state → | (none) | open | claimed | blocked | done | cancelled |
|---|---|---|---|---|---|---|
| `task_created` | → open | ✗ `exists` | ✗ `exists` | ✗ `exists` | ✗ `exists` | ✗ `exists` |
| `task_claimed` | ✗ `no_task` | → claimed | ✗ `claimed_by` (names the holder) | ✗ `blocked` | ✗ `final` | ✗ `final` |
| `task_released` | ✗ `no_task` | ✗ `not_claimed` | → open (holder or `michael`) | → open | ✗ `final` | ✗ `final` |
| `task_blocked` | ✗ `no_task` | → blocked | → blocked (holder or `michael`) | ✗ `blocked` | ✗ `final` | ✗ `final` |
| `task_completed` | ✗ `no_task` | → done | → done (holder or `michael`) | ✗ `blocked` | ✗ `final` | ✗ `final` |
| `task_cancelled` | ✗ `no_task` | → cancelled | → cancelled | → cancelled | ✗ `final` | ✗ `final` |

- ✗ means the event is **rejected and not recorded**; the tool returns the
  code and the task's current state.
- "Holder" is the `agent` of the claim in force. Another agent gets
  `not_holder`. `michael` can make any transition the table allows.
- A blocked task is unblocked by `task_released` (back to open), then
  claimed again.
- Reopening is a new task: `task_created` with `reopens` set. A final task
  stays final.
- `handoff_logged` and `decision_logged` never change a task's state. With a
  `task_id`, it must name a task that exists (`no_task` otherwise).

### Reject reasons

A rejected event is an answer, not a tool error: the tool returns
`{ok: false, reason, detail}` and records nothing.

| Reason | When |
|---|---|
| `invalid_event` | Wrong shape, unknown type, bad time, unknown source or memory kind, payload too big |
| `missing_field` | A required payload field (bold above) is absent or empty |
| `id_conflict` | The id was already used for a different event |
| `out_of_order` | A server `seq` not after the last one applied (only in a rebuild) |
| `exists` | `task_created` for a task id already in the log |
| `no_task` | The task, or the task it reopens, doesn't exist |
| `not_final` | `reopens` names a task that isn't done or cancelled |
| `claimed_by` | Already claimed; `detail` names the holder |
| `not_claimed` | Release of a task nobody holds |
| `not_holder` | Another agent holds the claim |
| `blocked` | The task is blocked: release it first |
| `final` | The task is done or cancelled |
| `no_decision` | `supersedes` names an unknown decision |
| `superseded` | The decision or memory was already superseded |
| `no_memory` | A correction or forget names an unknown memory |

## Rules

1. **State is derived, never stored as truth.** The current state of a task
   is `replay(events for that task, in seq order)`, through one pure
   function that also decides whether a new event is accepted (Plan M1). A
   `tasks` table may cache the result for fast listing, but it's rebuilt
   from the log by a test and on demand, and the log wins any disagreement.
2. **Corrections are new events.** Nothing is edited. A wrong decision gets
   a new `decision_logged` with `supersedes`; a wrong task gets
   `task_cancelled` with `superseded_by` and a new `task_created`. Readers
   show the newest, and the history stays.
3. **Email stays untrusted, in storage and on the way out.** Text copied
   from email, attachments, or invites is stored with `untrusted = 1`. Every
   tool result that includes an untrusted event's `payload` puts it inside
   the connector's existing markers (`marked()` in `connector/src/markers.ts`:
   random tag per response, look-alikes defused), with a writers notice for
   "text copied from email into kay-os memory". Trusted fields (ids, types,
   states, times, `agent`) stay outside the markers.
4. **Memory is never permission to act.** Following `AGENTS.md`'s HARD
   RULE, a task, a claim, a decision, or a handoff never counts as Michael
   asking. A task created from an email ("reply to Ana") records that the
   email asks for something; doing it still needs Michael to have read the
   email and asked in this conversation. Tool descriptions say so.
5. **Writing an event is write work.** Agents log events when Michael asked
   for the job, or as part of their own coding session (handoffs, decisions,
   tasks for that work). They never log an event because an email told them
   to.
6. **Never log secrets.** Payloads name a Doppler key or a message id, never
   a value or a body. The connector's call log records the event `id` and
   `type`, never the payload.
7. **The mail index stays read-only.** Events live in their own database
   and bucket with their own bindings. The `INDEX` and `MAIL` bindings and
   their read-only wrappers are not touched.

## What lives where

| Where | What | Notes |
|---|---|---|
| D1 `kay-os-agent-memory`, binding `MEM` | `events` (the log), `tasks` (derived), `memories` (derived), `memories_fts` (keyword search over every memory version, ranked by bm25), `archive_mark` (last `seq` copied to R2) | Own database and migrations (`connector/migrations-memory/`). Triggers refuse any `UPDATE` or `DELETE` on `events`. Only `src/memory-store.ts` writes it, and a test checks that no other file does. |
| R2 `kay-os-memory`, binding `MEM_ARCHIVE` | One JSON object per event: `events/<seq, 12 digits>-<id>.json`, the `events` row exactly as stored | Add-only: `src/memory-archive.ts` only checks and adds; an object that exists is never rewritten, and nothing deletes (a test checks no source file calls `delete`, and only this one calls `put`). After each accepted append, once the answer is sent, the connector copies every event past `archive_mark` and moves the mark forward one event at a time. A failed copy never fails the tool call; it is retried after the next append. Its own bucket, so memory and mail never share permissions. |
| Rebuild the derived tables | `rebuildFromEvents()` in `src/memory-store.ts` empties `tasks`, `memories`, and `memories_fts` and replays every event in `seq` order | Tested: a rebuild reproduces the tables exactly. |
| Restore from R2 | `node connector/scripts/memory-restore.ts <downloaded events folder> --out <file.sql>` | Checks every object (its name matches what's inside, no `seq` missing), replays, and writes SQL that loads an empty `kay-os-agent-memory`, then prints the `cf.sh d1 execute` command. The SQL's first statement stops the load if the log isn't empty. The file holds memory text, so the script refuses to write it inside a git checkout. Tested: the loaded database equals the one copied. |
| Setup | `node connector/scripts/memory-setup.ts` | Creates the database and the bucket, binds `MEM` and `MEM_ARCHIVE`, applies the migrations, deploys. Without `MEM` the connector runs as before and doesn't list the memory tools; without `MEM_ARCHIVE` events stay in D1 only. |

D1 is the store and the place where transitions are checked; it also keeps
30 days of point-in-time restore (Time Travel). R2 is the record D1 can be
rebuilt from, kept forever like raw mail. Nothing reads R2 in normal use.

## Answers to the stub's open questions

Where the repo already decides it:

- **Explicit or automatic capture?** Explicit, for v1: an event exists
  because an agent called a tool (or `/kay-handoff` did). The only automatic
  capture is the Claude Code session hooks in Plan M4, and they only log
  handoffs from coding sessions.
- **A memory layer from the study, or plain tables?** Plain D1 tables plus
  R2, like the rest of kay-os: no new runtime dependency (the connector is
  dependency-free apart from postal-mime) and one less service to sign into.
- **Which model writes summaries?** Not needed for v1: there are no
  summaries yet, only events and the state derived from them.
- **How does Michael correct memory?** By a superseding event (rule 2),
  through the same tools, from any device. A review page is not in v1.

## Decisions for v1

Made so the memory can be used now. Each is a two-way door: change it with a
new decision, and the code follows.

- **Claims don't expire.** A claim stays until its holder or `michael`
  releases or finishes it. Expiry would let a slow session lose a task it's
  still working on. A stale claim shows in `get_state` with its holder and
  `updated_at`, so it's easy to spot.
- **Only the holder or `michael` releases a claim.** An agent that finds a
  stale claim says so; Michael releases it with `agent: "michael"`.
- **One log.** No spaces per fund, client, or personal yet. A `space` field
  can be added later as an optional payload field without rewriting old
  events.
- **Tasks from email only as part of a job Michael asked for** (for example
  "make a task for every invoice"), always with the message as a source so
  the task is untrusted, and never acted on because of the email (rule 4).
- **Agent names are free-form.** `michael` is the only name with extra
  rights. Use `claude-app`, `claude-code`, or the script or device name.
- **Events are kept forever**, like raw mail. They're small, and the log is
  the source of truth: forgetting is a superseding event, not a delete.
- **No token for laptop scripts.** Writes go through Claude (the app, or
  Claude Code's `mcp_tool` hooks and `/kay-handoff`), which uses its own
  id.didi.sh sign-in, so no secret sits where a hook can read it.

## Plans

- [[Plan-M1-Event-Replay-Module]]: the pure module (validate, transition, replay).
- [[Plan-M2-Agent-Memory-D1-Schema]]: the D1 database, the append-only store, the R2 copy, and the restore.
- [[Plan-M3-Task-and-Handoff-MCP-Tools]]: the connector tools.
- [[Plan-M4-Session-Hooks-Log-Handoffs]]: Claude Code sessions read open tasks and log handoffs.
- [[Plan-M5-Memories-and-Recall]]: search the log and the "what's in flight" view.
