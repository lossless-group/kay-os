import assert from "node:assert/strict";
import { test } from "node:test";
import type { Db } from "../src/db.ts";
import type { AgentEvent, EventType } from "../src/memory/events.ts";
import { replay } from "../src/memory/reducer.ts";
import { allEvents, appendEvent, getState, rebuildFromEvents } from "../src/memory-store.ts";
import { MEM_MIGRATIONS, sqliteDb } from "./sqlite-db.ts";

// Synthetic events only: no real mail, people, or calendar content.
let n = 0;
function ev(type: EventType, over: Partial<AgentEvent> = {}): AgentEvent {
  n += 1;
  const payloads: Record<EventType, Record<string, unknown>> = {
    task_created: { title: "Write plan M2" },
    task_claimed: {},
    task_released: { reason: "out of time" },
    task_blocked: { reason: "needs a database id", waiting_on: "michael" },
    task_completed: { result: "merged" },
    task_cancelled: { reason: "not needed" },
    handoff_logged: { summary: "store written" },
    decision_logged: { decision: "plain D1 tables", why: "no new dependency" },
    memory_remembered: { text: "Prefers mornings for calls", kind: "preference" },
    memory_corrected: { memory_id: "m-1", text: "Prefers afternoons for calls", reason: "he said so" },
    memory_forgotten: { memory_id: "m-1", reason: "no longer true" },
  };
  return {
    id: `ev-${n}`,
    at: "2026-12-02T10:00:00Z",
    agent: "claude-code",
    session: "s1",
    type,
    task_id: type.startsWith("task_") ? "task-1" : null,
    payload: payloads[type],
    sources: [],
    untrusted: false,
    ...over,
  };
}

const NOW = () => "2026-12-02T12:00:00Z";
const mem = (): Db => sqliteDb(MEM_MIGRATIONS);
const count = async (db: Db, table: string) =>
  (await db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).first<{ c: number }>())?.c;
async function must(db: Db, e: AgentEvent) {
  const r = await appendEvent(db, e, NOW);
  assert.ok(r.ok, r.ok ? "" : `${r.reason}: ${r.detail}`);
  return r;
}

test("append writes the event and its task together, with the store's seq and time", async () => {
  const db = mem();
  const r = await must(db, ev("task_created", { seq: 999, recorded_at: "1999-01-01T00:00:00Z" }));
  assert.deepEqual(r.event, { seq: 1, id: r.event.id, recorded_at: NOW(), untrusted: false }, "seq and recorded_at are the store's");
  assert.equal(r.task?.state, "open");
  const claimed = await must(db, ev("task_claimed"));
  assert.equal(claimed.event.seq, 2);
  const row = await db.prepare("SELECT state, holder, last_event_id FROM tasks WHERE id = 'task-1'").first();
  assert.deepEqual(row, { state: "claimed", holder: "claude-code", last_event_id: claimed.event.id });
  assert.equal(await count(db, "events"), 2);
});

test("a rejected event writes nothing: bad shape, invalid transition, second claimant", async () => {
  const db = mem();
  await must(db, ev("task_created"));
  await must(db, ev("task_claimed"));
  const before = await db.prepare("SELECT * FROM tasks").all();

  const shape = await appendEvent(db, ev("task_created", { at: "soon" }), NOW);
  assert.equal(shape.ok, false);
  assert.equal(!shape.ok && shape.reason, "invalid_event");
  const missing = await appendEvent(db, ev("decision_logged", { payload: { decision: "x" } }), NOW);
  assert.equal(!missing.ok && missing.reason, "missing_field");
  const other = await appendEvent(db, ev("task_claimed", { agent: "claude-app" }), NOW);
  assert.equal(!other.ok && other.reason, "claimed_by");
  assert.equal(!other.ok && other.task?.holder, "claude-code", "the rejection carries the current task");
  const noTask = await appendEvent(db, ev("task_completed", { task_id: "task-9" }), NOW);
  assert.equal(!noTask.ok && noTask.reason, "no_task");

  assert.equal(await count(db, "events"), 2);
  assert.deepEqual(await db.prepare("SELECT * FROM tasks").all(), before);
});

test("idempotent repeat: same id and content is a no-op returning the stored event; changed content is a conflict", async () => {
  const db = mem();
  const created = ev("task_created");
  const first = await must(db, created);
  const again = await appendEvent(db, { ...created }, () => "2026-12-03T00:00:00Z");
  assert.ok(again.ok && again.duplicate);
  assert.deepEqual(again.ok && again.event, first.event, "the original seq and time come back");
  assert.equal(again.ok && again.task?.state, "open");
  const changed = await appendEvent(db, { ...created, payload: { title: "Different" } }, NOW);
  assert.equal(!changed.ok && changed.reason, "id_conflict");
  assert.equal(await count(db, "events"), 1);
});

test("the log is append-only in the database itself", async () => {
  const db = mem();
  await must(db, ev("task_created"));
  await assert.rejects(db.prepare("UPDATE events SET agent = 'someone'").run(), /append-only/);
  await assert.rejects(db.prepare("DELETE FROM events").run(), /append-only/);
});

test("untrusted is stored forced on for email sources, and kept on the task", async () => {
  const db = mem();
  const r = await must(db, ev("task_created", { sources: [{ kind: "message", id: "m-1" }], untrusted: false }));
  assert.equal(r.event.untrusted, true);
  assert.equal((await db.prepare("SELECT untrusted FROM events").first<{ untrusted: number }>())?.untrusted, 1);
  assert.equal((await getState(db)).tasks[0].untrusted, true);
});

test("decisions: a correction supersedes, getState shows only the one in force, and only the newest can be superseded", async () => {
  const db = mem();
  const d1 = ev("decision_logged");
  await must(db, d1);
  const d2 = ev("decision_logged", { payload: { decision: "D1 plus R2", why: "rebuildable", supersedes: d1.id } });
  await must(db, d2);
  assert.deepEqual((await getState(db)).decisions.map((d) => d.id), [d2.id]);
  const again = await appendEvent(db, ev("decision_logged", { payload: { decision: "x", why: "y", supersedes: d1.id } }), NOW);
  assert.equal(!again.ok && again.reason, "superseded");
  const unknown = await appendEvent(db, ev("decision_logged", { payload: { decision: "x", why: "y", supersedes: "nope" } }), NOW);
  assert.equal(!unknown.ok && unknown.reason, "no_decision");
});

test("getState filters tasks by state, holder, and id, and lists handoffs newest first", async () => {
  const db = mem();
  await must(db, ev("task_created"));
  await must(db, ev("task_claimed"));
  await must(db, ev("task_created", { task_id: "task-2", payload: { title: "Plan M3" } }));
  await must(db, ev("task_created", { task_id: "task-3", payload: { title: "Old" } }));
  await must(db, ev("task_completed", { task_id: "task-3", agent: "michael" }));
  const h1 = ev("handoff_logged");
  const h2 = ev("handoff_logged", { task_id: "task-1", payload: { summary: "second" } });
  await must(db, h1);
  await must(db, h2);

  assert.deepEqual((await getState(db)).tasks.map((t) => t.id).sort(), ["task-1", "task-2"], "default: not done or cancelled");
  assert.deepEqual((await getState(db, { state: "done" })).tasks.map((t) => t.id), ["task-3"]);
  assert.deepEqual((await getState(db, { holder: "claude-code" })).tasks.map((t) => t.id), ["task-1"]);
  const one = await getState(db, { task_id: "task-3" });
  assert.deepEqual(one.tasks.map((t) => t.id), ["task-3"], "an id finds the task in any state");
  assert.deepEqual((await getState(db)).handoffs.map((h) => h.id), [h2.id, h1.id]);
  assert.deepEqual((await getState(db, { task_id: "task-1" })).handoffs.map((h) => h.id), [h2.id]);
  assert.equal((await getState(db)).last_seq, 7);
  await assert.rejects(getState(db, { state: "archived" as "done" }), /unknown task state/);
});

test("two agents racing to claim: exactly one wins, the other is told who holds it", async () => {
  const db = mem();
  await must(db, ev("task_created"));
  const [a, b] = await Promise.all([
    appendEvent(db, ev("task_claimed", { agent: "claude-code" }), NOW),
    appendEvent(db, ev("task_claimed", { agent: "claude-app" }), NOW),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  const loser = [a, b].find((r) => !r.ok);
  assert.equal(loser && !loser.ok && loser.reason, "claimed_by");
  assert.equal(await count(db, "events"), 2);
});

test("rebuildFromEvents reproduces the tasks table exactly, and agrees with replay of the log", async () => {
  const db = mem();
  for (const e of [
    ev("task_created"),
    ev("task_created", { task_id: "task-2", payload: { title: "Plan M3" }, sources: [{ kind: "attachment", id: "a-1" }] }),
    ev("task_claimed"),
    ev("task_blocked"),
    ev("task_released", { agent: "claude-app" }),
    ev("task_claimed", { agent: "claude-app" }),
    ev("task_completed", { agent: "claude-app" }),
    ev("task_cancelled", { task_id: "task-2", agent: "michael", payload: { reason: "dup", superseded_by: "task-3" } }),
    ev("task_created", { task_id: "task-3", payload: { title: "Plan M3 again", reopens: "task-2" } }),
  ]) await must(db, e);
  const current = (await db.prepare("SELECT * FROM tasks ORDER BY id").all()).results;

  await db.prepare("UPDATE tasks SET state = 'open', holder = NULL").run(); // a damaged cache
  await db.prepare("DELETE FROM tasks WHERE id = 'task-3'").run();
  const r = await rebuildFromEvents(db);
  assert.deepEqual(r, { events: 9, tasks: 3, memories: 0, rejected: [] });
  assert.deepEqual((await db.prepare("SELECT * FROM tasks ORDER BY id").all()).results, current);

  const replayed = replay(await allEvents(db)).state.tasks;
  assert.deepEqual(Object.keys(replayed).sort(), ["task-1", "task-2", "task-3"]);
  assert.equal(replayed["task-1"].state, "done");
  assert.equal(replayed["task-2"].untrusted, true);
});
