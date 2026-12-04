---
description: Write a session handoff to context-v/handoffs/ so the next session starts where this one stopped
argument-hint: "[short title]"
---

Write a handoff for this session, following `context-v/handoffs/TEMPLATE.md`.

1. Read `context-v/handoffs/TEMPLATE.md` and `context-v/handoffs/index.md`.
2. Gather the facts from this session and the repo, not from memory alone:
   `git branch --show-current`, `git status --short`,
   `git log --oneline` for commits made this session, and
   `git config user.name` for the author.
3. Name the file `context-v/handoffs/YYYY-MM-DD_NN-Title-In-Words.md`: today's
   date, `NN` one more than the highest number already used today (`01` if
   none), and the title in Title-Case words joined by hyphens. Use
   "$ARGUMENTS" as the title if given; otherwise choose one.
4. Fill every section of the template. Keep it short and factual: what was
   built (files and commits), what is pending, decisions with their reasons,
   what broke or surprised us, and one concrete first step for the next
   session. Write "Nothing" in a section rather than leaving it out.
5. Follow `AGENTS.md`: no email contents, calendar details, attendee names,
   or secrets. Refer to a message by its id and a secret by its key name.
6. Add a line at the top of the list in `context-v/handoffs/index.md`:
   `* [Title](file.md) - the lede`.
7. Log it to the shared agent memory, if the kay-os connector is connected:
   call its `log_event` tool with `type: "handoff_logged"`, `agent: "claude-code"`,
   `session` set to this session's id if you know it, `id` set to
   `handoff-` plus the file name without `.md` (so a retry records it once),
   and a `payload` of `summary` (the lede), `built`, `pending`, `decisions`,
   `surprises`, `next_step`, and `file` (the path). Set `from_email: true` if
   any of it came from mail or calendar content read in this session. Mark
   any tasks this session finished with `complete_task`. If the connector
   isn't connected or the call fails, say so: the file alone is the handoff.
8. Don't commit. Show the file's path, say whether the event was logged, and
   say it's ready for review.
