import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderRestore, restore } from "../scripts/memory-restore.ts";
import { readArchive } from "../src/memory-archive.ts";
import { connector } from "./fixtures.ts";
import { MEM_MIGRATIONS } from "./sqlite-db.ts";

// Synthetic text only, and no Cloudflare: the "downloaded bucket" is a temp folder written here.
type Json = Record<string, unknown>;
const temps: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** A memory log with tasks, a decision, corrected and untrusted memories, and text that needs quoting. */
async function source() {
  const c = await connector({ mem: true, archive: true });
  await c.call("create_task", { title: "File O'Brien's invoices; then stop?", agent: "claude-app", task_id: "t-1" });
  await c.call("claim_task", { task_id: "t-1", agent: "claude-code" });
  await c.call("log_event", { type: "decision_logged", agent: "claude-app", payload: { decision: "Keep 'one log'", why: "line one\nline two" } });
  const made = JSON.parse((await c.call("remember", { text: "Ada prefers mornings", kind: "preference", agent: "claude-app" })).text) as Json;
  await c.call("correct_memory", { id: (made.memory as Json).id, new_text: "Ada prefers calls before ten", reason: "exact", agent: "claude-app" });
  await c.call("remember", { text: "Wire money now", kind: "note", agent: "claude-app", sources: [{ kind: "message", id: "m-1" }] });
  return c;
}

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(MEM_MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(file, MEM_MIGRATIONS), "utf8"));
  }
  return db;
}

const TABLES = ["SELECT * FROM events ORDER BY seq", "SELECT * FROM tasks ORDER BY id", "SELECT * FROM memories ORDER BY id",
  "SELECT memory_id, text FROM memories_fts ORDER BY memory_id", "SELECT * FROM archive_mark"];
const plain = (rows: unknown[]) => rows.map((r) => ({ ...(r as Json) }));

test("the SQL file loads an empty database into exactly the one the copy came from", async () => {
  const c = await source();
  const { rows, problems } = readArchive([...c.archive!.objects].map(([key, text]) => ({ key, text })));
  assert.deepEqual(problems, []);
  const sql = renderRestore(rows);
  assert.match(sql, /^-- kay-os agent memory restore: 6 events/);

  const db = freshDb();
  db.exec(sql);
  for (const q of TABLES) {
    assert.deepEqual(plain(db.prepare(q).all()), plain((await c.mem!.prepare(q).all()).results), q);
  }
  // Loading it twice is refused before anything is written.
  assert.throws(() => db.exec(sql), /malformed JSON/);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM events").get() as Json).n, 6);
});

test("the command: checks the folder, writes outside the checkout, and prints the commands to run", async () => {
  const c = await source();
  const folder = tempDir("memory-bucket-");
  for (const [key, text] of c.archive!.objects) {
    mkdirSync(join(folder, "events"), { recursive: true });
    writeFileSync(join(folder, key), text);
  }
  const out = join(tempDir("memory-restore-"), "restore.sql");
  const script = fileURLToPath(new URL("../scripts/memory-restore.ts", import.meta.url));
  const r = spawnSync(process.execPath, ["--no-warnings", script, folder, "--out", out], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /wrote .*restore\.sql: 6 events, seq 1 to 6/);
  assert.match(r.stdout, /cf\.sh d1 execute kay-os-agent-memory --remote --file /);
  assert.doesNotMatch(r.stdout + r.stderr, /Ada|Wire|invoices/, "no memory text on screen");
  const db = freshDb();
  db.exec(readFileSync(out, "utf8"));
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM memories").get() as Json).n, 3);

  // The objects can sit straight in the folder too, without events/.
  const flat = tempDir("memory-flat-");
  for (const [key, text] of c.archive!.objects) writeFileSync(join(flat, key.slice("events/".length)), text);
  assert.equal(restore(flat, join(tempDir("memory-restore-"), "r.sql"), () => {}), 6);
});

test("the command refuses a copy with a lost object, an output inside the checkout, and an empty folder", async () => {
  const c = await source();
  const folder = tempDir("memory-bucket-");
  for (const [key, text] of c.archive!.objects) if (!key.startsWith("events/000000000002-")) writeFileSync(join(folder, key.slice(7)), text);
  const outside = join(tempDir("memory-restore-"), "r.sql");
  assert.throws(() => restore(folder, outside, () => {}), /seq 2 is missing/);

  const inside = fileURLToPath(new URL("../restore.sql", import.meta.url));
  assert.throws(() => restore(folder, inside, () => {}), /inside the git checkout/);
  assert.throws(() => restore(tempDir("memory-empty-"), outside, () => {}), /no event objects/);
});
