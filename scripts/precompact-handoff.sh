#!/usr/bin/env bash
# PreCompact hook: Claude Code uses this script's stdout as instructions for the compaction summary,
# so the session's handoff material survives compaction. It prints fixed text only: no network, no
# secrets, nothing read from mail. Always exits 0, so it can never block compaction.
cat <<'TEXT'
Keep in the summary, for this session's handoff: the files and commits made, what is still pending,
decisions taken and why, what broke or surprised us, and the next concrete step. Keep task ids from
the kay-os agent memory (get_state, claim_task, complete_task). Never carry email contents, calendar
details, or secrets into the summary: message ids and key names only. Before the session finishes,
run /kay-handoff.
TEXT
exit 0
