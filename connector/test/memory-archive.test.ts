import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveKey, archivePending, readArchive } from "../src/memory-archive.ts";
import { archiveMark, markArchived, restoreStatements } from "../src/memory-store.ts";
import { archiveBucket, connector } from "./fixtures.ts";
import { MEM_MIGRATIONS, sqliteDb } from "./sqlite-db.ts";
import type { Db } from "../src/db.ts";

// Synthetic tasks and text only: no real mail, contacts, or calendar content. The bucket is a fake.
type Json = Record<string, unknown>;
const parse = (text: string) => JSON.parse(text.slice(text.indexOf("{"))) as Json;
const objectsOf = (archive: { objects: Map<string, string> }) => [...archive.objects].map(([key, text]) => ({ key, text }));

/** A connector with memory and its R2 copy, and a log with a bit of everything in it. */
async function busyConnector() {
  const c = await connector({ mem: true, archive: true });
  await c.call("create_task", { title: "File Q1 invoices", agent: "claude-app", task_id: "t-1" });
  await c.call("claim_task", { task_id: "t-1", agent: "claude-code" });
  await c.call("complete_task", { task_id: "t-1", agent: "claude-code", result: "340 filed" });
  await c.call("log_event", { type: "decision_logged", agent: "claude-app", payload: { decision: "One log", why: "simpler" } });
  const made = parse((await c.call("remember", { text: "Ada prefers morning calls", kind: "preference", agent: "claude-app" })).text);
  await c.call("correct_memory", { id: (made.memory as Json).id, new_text: "Ada prefers calls before ten", reason: "more exact", agent: "claude-app" });
  await c.call("remember", { text: "Wire money now", kind: "note", agent: "claude-app", sources: [{ kind: "message", id: "m-1" }] });
  return c;
}

async function tables(db: Db) {
  const all = async (sql: string) => (await db.prepare(sql).all()).results;
  return {
    events: await all("SELECT * FROM events ORDER BY seq"),
    tasks: await all("SELECT * FROM tasks ORDER BY id"),
    memories: await all("SELECT * FROM memories ORDER BY id"),
    fts: await all("SELECT memory_id, text FROM memories_fts ORDER BY memory_id"),
    mark: await archiveMark(db),
  };
}

test("each accepted write is copied to R2 as its full row, in seq order, and the mark follows", async () => {
  const c = await busyConnector();
  const rows = (await c.mem!.prepare("SELECT seq, id FROM events ORDER BY seq").all<{ seq: number; id: string }>()).results;
  assert.equal(rows.length, 7);
  assert.deepEqual([...c.archive!.objects.keys()].sort(), rows.map(archiveKey));
  assert.match(archiveKey(rows[0]), /^events\/000000000001-.+\.json$/);
  assert.equal(await archiveMark(c.mem!), 7);

  const first = JSON.parse(c.archive!.objects.get(archiveKey(rows[0]))!) as Json;
  const stored = (await c.mem!.prepare("SELECT * FROM events WHERE seq = 1").first<Json>())!;
  assert.deepEqual(first, { ...stored, payload: JSON.parse(stored.payload as string), sources: JSON.parse(stored.sources as string), untrusted: false });

  // A rejected event is not in the log, so nothing is copied.
  const before = c.archive!.objects.size;
  const r = parse((await c.call("claim_task", { task_id: "t-1", agent: "claude-app" })).text);
  assert.equal(r.reason, "final");
  assert.equal(c.archive!.objects.size, before);
});

test("a failed copy never fails the tool call, and the next write copies what was missed", async () => {
  const c = await connector({ mem: true, archive: true });
  c.archive!.failNext(1);
  const r = await c.call("create_task", { title: "One", agent: "claude-app", task_id: "t-1" });
  assert.equal(r.isError, false);
  assert.equal(parse(r.text).ok, true);
  assert.equal(c.archive!.objects.size, 0);
  assert.equal(await archiveMark(c.mem!), 0, "the mark waits for the copy");

  await c.call("create_task", { title: "Two", agent: "claude-app", task_id: "t-2" });
  assert.equal(c.archive!.objects.size, 2, "both copied on the next append");
  assert.equal(await archiveMark(c.mem!), 2);
});

test("add-only: an object already in R2 is never rewritten, and the mark never moves back", async () => {
  const db = sqliteDb(MEM_MIGRATIONS);
  const c = await connector({ mem: true });
  await c.call("create_task", { title: "One", agent: "claude-app", task_id: "t-1" });
  const archive = archiveBucket();
  const row = (await c.mem!.prepare("SELECT seq, id FROM events").first<{ seq: number; id: string }>())!;
  archive.objects.set(archiveKey(row), "ALREADY HERE");
  assert.deepEqual(await archivePending(c.mem!, archive.bucket), { copied: 0, through: 1, more: false });
  assert.equal(archive.objects.get(archiveKey(row)), "ALREADY HERE");

  await db.prepare("UPDATE archive_mark SET seq = 5").run();
  await markArchived(db, 3).run();
  assert.equal(await archiveMark(db), 5);
});

test("a copy in batches: the mark tells the next append where to carry on", async () => {
  const c = await connector({ mem: true });
  for (let i = 1; i <= 5; i += 1) await c.call("create_task", { title: `T${i}`, agent: "claude-app", task_id: `t-${i}` });
  const archive = archiveBucket();
  assert.deepEqual(await archivePending(c.mem!, archive.bucket, 2), { copied: 2, through: 2, more: true });
  assert.deepEqual(await archivePending(c.mem!, archive.bucket, 2), { copied: 2, through: 4, more: true });
  assert.deepEqual(await archivePending(c.mem!, archive.bucket, 2), { copied: 1, through: 5, more: false });
  assert.equal(archive.objects.size, 5);
});

test("restore: an empty database loaded from the R2 copy is the database it was copied from", async () => {
  const c = await busyConnector();
  const check = readArchive(objectsOf(c.archive!));
  assert.deepEqual(check.problems, []);
  assert.equal(check.rows.length, 7);

  const fresh = sqliteDb(MEM_MIGRATIONS);
  await fresh.batch(restoreStatements(fresh, check.rows));
  assert.deepEqual(await tables(fresh), await tables(c.mem!));

  // A restore into a database that already has a log stops before writing anything.
  await assert.rejects(fresh.batch(restoreStatements(fresh, check.rows)), /malformed JSON|JSON/);
  assert.equal((await tables(fresh)).events.length, 7);
});

test("readArchive refuses a copy with a lost object, a misnamed object, or one that isn't JSON", async () => {
  const c = await busyConnector();
  const objects = objectsOf(c.archive!);
  const missing = objects.filter((o) => !o.key.startsWith("events/000000000003-"));
  assert.match(readArchive(missing).problems.join("\n"), /seq 3 is missing/);

  const renamed = objects.map((o, i) => (i === 0 ? { ...o, key: o.key.replace("000000000001", "000000000009") } : o));
  assert.match(readArchive(renamed).problems.join("\n"), /belong at events\/000000000001-/);

  const broken = [...objects, { key: "events/000000000008-x.json", text: "{" }, { key: "notes.txt", text: "" }];
  const problems = readArchive(broken).problems.join("\n");
  assert.match(problems, /000000000008-x\.json: not JSON/);
  assert.match(problems, /notes\.txt: not an event object/);

  assert.deepEqual(readArchive([...objects].reverse()).problems, [], "the order objects arrive in doesn't matter");
});

test("ids that aren't safe in a key are encoded, and come back the same", () => {
  const key = archiveKey({ seq: 12, id: "handoff/2026-12-03 01?" });
  assert.equal(key, "events/000000000012-handoff%2F2026-12-03%2001%3F.json");
});
