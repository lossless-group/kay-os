#!/usr/bin/env bash
# Print the newest session handoff, for Claude Code's SessionStart hook.
#
# Claude Code adds a SessionStart hook's stdout to the new session's context,
# so whatever this prints is the first thing the session knows. Handoffs live
# in context-v/handoffs/, named YYYY-MM-DD_NN-Title.md, so the newest sorts
# last. Read-only: it never writes, and it always exits 0 so a missing or odd
# folder can't block a session from starting.
set -uo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dir="$repo/context-v/handoffs"
latest="$(find "$dir" -maxdepth 1 -type f -name '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]_*.md' 2>/dev/null | LC_ALL=C sort | tail -n 1)"
# The shared agent memory is behind the kay-os connector, and MCP servers aren't connected yet when
# this runs, so the session is asked to read it itself. (After /clear and compaction, the mcp_tool
# hook in .claude/settings.json calls get_state directly, with format session_start_hook.)
memory_line="If the kay-os connector is connected, call its get_state tool first: open tasks, recent handoffs, and decisions in force from every agent."
if [ -z "$latest" ]; then
  echo "No session handoff yet in context-v/handoffs/. Run /kay-handoff before finishing this session."
  echo "$memory_line"
  exit 0
fi
echo "Newest session handoff: context-v/handoffs/$(basename "$latest")"
echo "Read it before starting; run /kay-handoff before finishing."
echo "$memory_line"
echo
cat "$latest"
exit 0
