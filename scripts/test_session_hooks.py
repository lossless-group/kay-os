"""Tests for the Claude Code session hooks: python3 -m unittest scripts/test_session_hooks.py

The hook scripts run with no network and no secrets, so they are tested by running them in a temp
copy of the folders they read. The mcp_tool hook can only run inside Claude Code; what can be held
here is its config: it names a server .mcp.json defines and a connector tool that only reads.
"""
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent


def run(script: Path, cwd: Path) -> subprocess.CompletedProcess:
    # An empty environment apart from PATH: nothing a hook needs comes from secrets.
    return subprocess.run(["bash", str(script)], cwd=cwd, capture_output=True, text=True, timeout=10,
                          env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")})


class LatestHandoffTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        (self.tmp / "scripts").mkdir()
        self.script = self.tmp / "scripts" / "latest-handoff.sh"
        shutil.copy(REPO / "scripts" / "latest-handoff.sh", self.script)
        self.handoffs = self.tmp / "context-v" / "handoffs"

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_no_folder_is_not_an_error(self):
        r = run(self.script, self.tmp)
        self.assertEqual(r.returncode, 0)
        self.assertIn("No session handoff yet", r.stdout)
        self.assertIn("call its get_state tool first", r.stdout)

    def test_prints_the_newest_handoff_and_skips_index_and_template(self):
        self.handoffs.mkdir(parents=True)
        (self.handoffs / "index.md").write_text("INDEX")
        (self.handoffs / "TEMPLATE.md").write_text("TEMPLATE")
        (self.handoffs / "2026-12-01_01-Older.md").write_text("OLDER BODY")
        (self.handoffs / "2026-12-02_01-First.md").write_text("FIRST BODY")
        (self.handoffs / "2026-12-02_02-Newest.md").write_text("NEWEST BODY")
        r = run(self.script, self.tmp)
        self.assertEqual(r.returncode, 0)
        self.assertIn("context-v/handoffs/2026-12-02_02-Newest.md", r.stdout)
        self.assertIn("NEWEST BODY", r.stdout)
        self.assertIn("call its get_state tool first", r.stdout)
        for other in ("INDEX", "TEMPLATE", "OLDER BODY", "FIRST BODY"):
            self.assertNotIn(other, r.stdout)

    def test_an_unreadable_folder_still_exits_zero(self):
        self.handoffs.parent.mkdir(parents=True)
        self.handoffs.write_text("a file where the folder should be")
        self.assertEqual(run(self.script, self.tmp).returncode, 0)


class PreCompactTest(unittest.TestCase):
    def test_prints_fixed_instructions_and_exits_zero(self):
        r = run(REPO / "scripts" / "precompact-handoff.sh", Path(tempfile.gettempdir()))
        self.assertEqual(r.returncode, 0)
        self.assertIn("/kay-handoff", r.stdout)
        self.assertIn("Never carry email contents", r.stdout)


class HookConfigTest(unittest.TestCase):
    def setUp(self):
        self.settings = json.loads((REPO / ".claude" / "settings.json").read_text())
        self.servers = json.loads((REPO / ".mcp.json").read_text())["mcpServers"]
        source = (REPO / "connector" / "src" / "memory-tools.ts").read_text()
        # Each memory tool's name and whether it is annotated read-only.
        self.tools = {
            m.group(1): m.group(2) is not None
            for m in re.finditer(r'name: "(\w+)",[\s\S]*?annotations: (?:(\{ readOnlyHint: true \})|WRITE)', source)
        }

    def hooks(self):
        for event, groups in self.settings["hooks"].items():
            for group in groups:
                for hook in group["hooks"]:
                    yield event, group.get("matcher"), hook

    def test_the_tool_table_parsed(self):
        self.assertEqual(self.tools.get("get_state"), True)
        self.assertEqual(self.tools.get("log_event"), False)

    def test_mcp_tool_hooks_name_a_configured_server_and_a_read_only_tool(self):
        found = 0
        for event, matcher, hook in self.hooks():
            if hook["type"] != "mcp_tool":
                continue
            found += 1
            self.assertIn(hook["server"], self.servers, "the server must be one .mcp.json defines")
            self.assertEqual(self.servers[hook["server"]]["url"], "https://mcp.kay-os.lol/mcp")
            self.assertIn(hook["tool"], self.tools)
            self.assertTrue(self.tools[hook["tool"]], f"a hook may only call a tool that reads, not {hook['tool']}")
            # mcp_tool hooks are skipped at launch (servers aren't connected yet); they only make sense here.
            self.assertEqual(event, "SessionStart")
            self.assertNotIn("startup", matcher or "")
            self.assertLessEqual(hook.get("timeout", 600), 30, "a slow connector mustn't hold up the session")
            # Claude Code shows an mcp_tool hook's answer to the model only as hookSpecificOutput.additionalContext.
            self.assertEqual(hook.get("input"), {"format": "session_start_hook"})
        self.assertEqual(found, 1)

    def test_command_hooks_point_at_executable_scripts_in_the_repo(self):
        for _event, _matcher, hook in self.hooks():
            if hook["type"] != "command":
                continue
            m = re.fullmatch(r'"\$\{CLAUDE_PROJECT_DIR:-\.\}"/(scripts/[\w.-]+\.sh)', hook["command"])
            self.assertIsNotNone(m, hook["command"])
            path = REPO / m.group(1)
            self.assertTrue(path.is_file() and os.access(path, os.X_OK), path)

    def test_no_hook_writes_to_memory_on_its_own(self):
        # Handoffs are logged by /kay-handoff, deliberately. A Stop or SessionEnd hook that logged
        # last_assistant_message would log every turn, and could carry email text in as trusted.
        for event, _matcher, hook in self.hooks():
            self.assertNotIn(event, ("Stop", "SessionEnd", "SubagentStop"))
            self.assertNotIn("log_event", json.dumps(hook))


if __name__ == "__main__":
    unittest.main()
