import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type AgentEvent,
  type ApplyResult,
  EMPTY_STATE,
  type EventType,
  type MemoryState,
  type RejectReason,
  type TaskEventType,
  type TaskState,
} from "../src/memory/events.ts";
import { applyEvent, currentDecisions, replay } from "../src/memory/reducer.ts";

// Synthetic events only: no real mail, people, or calendar content.
const HOLDER = "claude-code";
const OTHER = "claude-app";
const TASK = "task-1";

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
    handoff_logged: { summary: "spec written" },
    decision_logged: { decision: "plain D1 tables", why: "no new dependency" },
    memory_remembered: { text: "Prefers mornings for calls", kind: "preference" },
    memory_corrected: { memory_id: "m-1", text: "Prefers afternoons for calls", reason: "he said so" },
    memory_forgotten: { memory_id: "m-1", reason: "no longer true" },
  };
  return {
    id: `e${n}`,
    at: `2026-12-02T10:${String(n % 60).padStart(2, "0")}:00Z`,
    agent: HOLDER,
    session: "s1",
    type,
    task_id: type.startsWith("task_") ? TASK : null,
    payload: payloads[type],
    sources: [],
    untrusted: false,
    ...over,
  };
}

function ok(r: ApplyResult): MemoryState {
  assert.ok(r.ok, r.ok ? "" : `expected ok, got ${r.reason}: ${r.detail}`);
  return r.state;
}
function rejected(r: ApplyResult, reason: RejectReason) {
  assert.equal(r.ok, false, `expected ${reason}, got ok`);
  if (!r.ok) assert.equal(r.reason, reason, r.detail);
}
const applyAll = (events: AgentEvent[], from: MemoryState = EMPTY_STATE) =>
  events.reduce((s, e) => ok(applyEvent(s, e)), from);

/** A state where TASK is in `state` (claimed by HOLDER when claimed), or absent for "none". */
function stateWith(state: TaskState | "none"): MemoryState {
  const path: Record<TaskState | "none", EventType[]> = {
    none: [],
    open: ["task_created"],
    claimed: ["task_created", "task_claimed"],
    blocked: ["task_created", "task_blocked"],
    done: ["task_created", "task_completed"],
    cancelled: ["task_created", "task_cancelled"],
  };
  const s = applyAll(path[state].map((t) => ev(t)));
  if (state !== "none") assert.equal(s.tasks[TASK].state, state);
  return s;
}

// The spec's transition table, cell by cell: the resulting state, or the rejection reason.
// Claimed-task cells use the holder; other agents are covered below.
type Cell = TaskState | `!${RejectReason}`;
const TABLE: Record<TaskEventType, Record<TaskState | "none", Cell>> = {
  task_created: { none: "open", open: "!exists", claimed: "!exists", blocked: "!exists", done: "!exists", cancelled: "!exists" },
  task_claimed: { none: "!no_task", open: "claimed", claimed: "!claimed_by", blocked: "!blocked", done: "!final", cancelled: "!final" },
  task_released: { none: "!no_task", open: "!not_claimed", claimed: "open", blocked: "open", done: "!final", cancelled: "!final" },
  task_blocked: { none: "!no_task", open: "blocked", claimed: "blocked", blocked: "!blocked", done: "!final", cancelled: "!final" },
  task_completed: { none: "!no_task", open: "done", claimed: "done", blocked: "!blocked", done: "!final", cancelled: "!final" },
  task_cancelled: { none: "!no_task", open: "cancelled", claimed: "cancelled", blocked: "cancelled", done: "!final", cancelled: "!final" },
};

for (const [type, row] of Object.entries(TABLE) as [TaskEventType, Record<TaskState | "none", Cell>][]) {
  for (const [from, cell] of Object.entries(row) as [TaskState | "none", Cell][]) {
    const allowed = !cell.startsWith("!");
    test(`${type} from ${from}: ${allowed ? `→ ${cell}` : `rejected (${cell.slice(1)})`}`, () => {
      const before = stateWith(from);
      const snapshot = JSON.stringify(before);
      const r = applyEvent(before, ev(type));
      if (allowed) {
        const after = ok(r);
        assert.equal(after.tasks[TASK].state, cell);
        assert.equal(after.tasks[TASK].holder, cell === "claimed" ? HOLDER : null);
      } else {
        rejected(r, cell.slice(1) as RejectReason);
        if (from !== "none" && !r.ok) assert.equal(r.task?.state, from, "a rejection reports the current state");
      }
      assert.equal(JSON.stringify(before), snapshot, "the input state is never mutated");
    });
  }
}

test("one claim at a time: another agent can't claim, release, block, or complete a claimed task", () => {
  const s = stateWith("claimed");
  for (const type of ["task_released", "task_blocked", "task_completed"] as const) {
    rejected(applyEvent(s, ev(type, { agent: OTHER })), "not_holder");
  }
  const r = applyEvent(s, ev("task_claimed", { agent: OTHER }));
  rejected(r, "claimed_by");
  assert.match(r.ok ? "" : r.detail, new RegExp(HOLDER), "the rejection names the holder");
  // Once released, the other agent can claim it.
  const released = ok(applyEvent(s, ev("task_released")));
  assert.equal(ok(applyEvent(released, ev("task_claimed", { agent: OTHER }))).tasks[TASK].holder, OTHER);
});

test("michael can release, block, or complete a task another agent holds; anyone can cancel", () => {
  const s = stateWith("claimed");
  assert.equal(ok(applyEvent(s, ev("task_released", { agent: "michael" }))).tasks[TASK].state, "open");
  assert.equal(ok(applyEvent(s, ev("task_blocked", { agent: "michael" }))).tasks[TASK].state, "blocked");
  assert.equal(ok(applyEvent(s, ev("task_completed", { agent: "michael" }))).tasks[TASK].state, "done");
  assert.equal(ok(applyEvent(s, ev("task_cancelled", { agent: OTHER }))).tasks[TASK].state, "cancelled");
});

test("a blocked task keeps its reason, and release clears it", () => {
  const blocked = stateWith("blocked");
  assert.equal(blocked.tasks[TASK].blocked_reason, "needs a database id");
  assert.equal(blocked.tasks[TASK].waiting_on, "michael");
  const open = ok(applyEvent(blocked, ev("task_released", { agent: OTHER })));
  assert.equal(open.tasks[TASK].blocked_reason, null);
  assert.equal(open.tasks[TASK].waiting_on, null);
});

test("idempotency: a repeated id with the same content is a no-op, with different content a conflict", () => {
  const created = ev("task_created");
  const s1 = ok(applyEvent(EMPTY_STATE, created));
  const again = applyEvent(s1, { ...created, payload: { ...created.payload } });
  assert.ok(again.ok && again.duplicate);
  assert.equal(again.ok && again.state, s1, "the same state object comes back");
  // Server fields don't count: a retry that now carries a seq is still the same event.
  assert.ok(applyEvent(s1, { ...created, seq: 99, recorded_at: "2026-12-02T11:00:00Z" }).ok);
  rejected(applyEvent(s1, { ...created, payload: { title: "Something else" } }), "id_conflict");
  // Key order doesn't matter to the comparison.
  const reordered = { ...created, payload: Object.fromEntries(Object.entries(created.payload).reverse()) };
  assert.ok(applyEvent(s1, reordered).ok);
});

test("a rejected event records nothing, so retrying it is rejected again, not a no-op", () => {
  const s = stateWith("open");
  const bad = ev("task_released");
  rejected(applyEvent(s, bad), "not_claimed");
  rejected(applyEvent(s, bad), "not_claimed");
  assert.equal(s.seen[bad.id], undefined);
});

test("validation: unknown type, bad time, missing task_id, missing payload field, oversize payload, bad source", () => {
  rejected(applyEvent(EMPTY_STATE, { ...ev("task_created"), type: "task_deleted" as EventType }), "invalid_event");
  rejected(applyEvent(EMPTY_STATE, ev("task_created", { at: "yesterday" })), "invalid_event");
  rejected(applyEvent(EMPTY_STATE, ev("task_created", { task_id: null })), "invalid_event");
  rejected(applyEvent(EMPTY_STATE, ev("task_created", { id: "" })), "invalid_event");
  rejected(applyEvent(EMPTY_STATE, ev("task_created", { payload: { title: "  " } })), "missing_field");
  rejected(applyEvent(EMPTY_STATE, ev("decision_logged", { payload: { decision: "x" } })), "missing_field");
  rejected(applyEvent(EMPTY_STATE, ev("task_created", { payload: { title: "x", detail: "y".repeat(33_000) } })), "invalid_event");
  rejected(applyEvent(EMPTY_STATE, ev("task_created", { sources: [{ kind: "rumour" as "file" }] })), "invalid_event");
  rejected(applyEvent(EMPTY_STATE, ev("task_created", { seq: 0 })), "invalid_event");
});

test("untrusted: forced on by an email or attachment source, never lowered, and it sticks to the task", () => {
  const fromMail = ev("task_created", { sources: [{ kind: "message", id: "m-1" }], untrusted: false });
  const s = ok(applyEvent(EMPTY_STATE, fromMail));
  assert.equal(s.tasks[TASK].untrusted, true);
  const s2 = ok(applyEvent(s, ev("task_claimed", { sources: [{ kind: "file", path: "README.md" }] })));
  assert.equal(s2.tasks[TASK].untrusted, true, "a later trusted event doesn't clear it");

  const trusted = ok(applyEvent(EMPTY_STATE, ev("task_created", { sources: [{ kind: "conversation", id: "c-1" }] })));
  assert.equal(trusted.tasks[TASK].untrusted, false);
  const marked = ok(applyEvent(trusted, ev("task_claimed", { sources: [{ kind: "attachment", id: "a-1" }] })));
  assert.equal(marked.tasks[TASK].untrusted, true);
});

test("corrections: a cancelled task points to the task that supersedes it, and reopening is a new task", () => {
  let s = applyAll([ev("task_created"), ev("task_cancelled", { payload: { reason: "wrong title", superseded_by: "task-2" } })]);
  assert.equal(s.tasks[TASK].superseded_by, "task-2");
  s = ok(applyEvent(s, ev("task_created", { task_id: "task-2", payload: { title: "Write plan M2, right title", reopens: TASK } })));
  assert.equal(s.tasks["task-2"].reopens, TASK);
  assert.equal(s.tasks[TASK].state, "cancelled", "the old task stays as it was");

  rejected(applyEvent(s, ev("task_created", { task_id: "task-3", payload: { title: "x", reopens: "nope" } })), "no_task");
  rejected(applyEvent(s, ev("task_created", { task_id: "task-3", payload: { title: "x", reopens: "task-2" } })), "not_final");
});

test("corrections: a decision is superseded by a new one, never edited, and only its newest version can be", () => {
  const first = ev("decision_logged");
  const second = ev("decision_logged", { payload: { decision: "D1 plus R2", why: "rebuildable", supersedes: first.id } });
  const s = applyAll([first, second]);
  assert.equal(s.decisions[first.id].superseded_by, second.id);
  assert.equal(s.decisions[first.id].decision, "plain D1 tables", "the old text stays");
  assert.deepEqual(currentDecisions(s).map((d) => d.id), [second.id]);

  rejected(applyEvent(s, ev("decision_logged", { payload: { decision: "x", why: "y", supersedes: first.id } })), "superseded");
  rejected(applyEvent(s, ev("decision_logged", { payload: { decision: "x", why: "y", supersedes: "e-missing" } })), "no_decision");
});

test("handoffs and decisions don't change a task, and a task_id they name must exist", () => {
  const s = stateWith("claimed");
  const after = applyAll([ev("handoff_logged", { task_id: TASK }), ev("decision_logged", { task_id: TASK })], s);
  assert.deepEqual(after.tasks, s.tasks);
  assert.equal(after.handoffs.length, 1);
  rejected(applyEvent(s, ev("handoff_logged", { task_id: "task-9" })), "no_task");
  rejected(applyEvent(s, ev("decision_logged", { task_id: "task-9" })), "no_task");
  assert.ok(applyEvent(EMPTY_STATE, ev("handoff_logged")).ok, "no task_id is fine");
});

test("seq: events carrying one must arrive in order", () => {
  const s = ok(applyEvent(EMPTY_STATE, ev("task_created", { seq: 5 })));
  assert.equal(s.last_seq, 5);
  rejected(applyEvent(s, ev("task_claimed", { seq: 5 })), "out_of_order");
  assert.equal(ok(applyEvent(s, ev("task_claimed", { seq: 6 }))).last_seq, 6);
});

// A realistic log: two tasks, a contested claim, a block, a correction, a retry, and a handoff.
function sampleLog(): AgentEvent[] {
  const created = ev("task_created");
  const d1 = ev("decision_logged");
  return [
    created,
    ev("task_created", { task_id: "task-2", payload: { title: "Plan M3" }, sources: [{ kind: "message", id: "m-7" }] }),
    ev("task_claimed"),
    ev("task_claimed", { agent: OTHER }), // rejected: claimed_by
    { ...created }, // retry: no-op
    ev("task_blocked"),
    ev("task_released", { agent: OTHER }),
    ev("task_claimed", { agent: OTHER }),
    d1,
    ev("decision_logged", { payload: { decision: "D1 plus R2", why: "rebuildable", supersedes: d1.id } }),
    ev("task_completed", { agent: OTHER }),
    ev("task_cancelled", { task_id: "task-2", agent: "michael" }),
    ev("handoff_logged", { task_id: TASK }),
  ].map((e, i) => ({ ...e, seq: i + 1 }));
}

test("replay(events) equals applying them one by one", () => {
  const log = sampleLog();
  let state = EMPTY_STATE;
  const skipped: string[] = [];
  for (const e of log) {
    const r = applyEvent(state, e);
    if (r.ok) state = r.state;
    else skipped.push(e.id);
  }
  const { state: replayed, rejected: bad } = replay(log);
  assert.deepEqual(replayed, state);
  assert.deepEqual(bad.map((b) => b.id), skipped);
  assert.deepEqual(bad.map((b) => b.reason), ["claimed_by"], "the retry is a no-op, not a rejection");
  assert.equal(replayed.tasks[TASK].state, "done");
  assert.equal(replayed.tasks["task-2"].state, "cancelled");
  assert.equal(replayed.tasks["task-2"].untrusted, true);
});

test("replay is idempotent: replaying the log twice, or from its own result, changes nothing", () => {
  const log = sampleLog();
  const once = replay(log).state;
  assert.deepEqual(replay([...log, ...log].map((e) => ({ ...e, seq: undefined }))).state.tasks, once.tasks);
  assert.deepEqual(replay(log, once).state, once, "every event is already seen");
});

test("replay sorts by seq when every event has one, and keeps the given order otherwise", () => {
  const log = sampleLog();
  assert.deepEqual(replay([...log].reverse()).state, replay(log).state);
  const unsequenced = log.map((e) => ({ ...e, seq: undefined }));
  assert.notDeepEqual(replay([...unsequenced].reverse()).state, replay(log).state, "without seq, the given order is the order");
});
