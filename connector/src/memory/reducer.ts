// The event reducer and task state machine (context-v/specs/Agent-Handoff-Events-and-Task-State.md).
// Pure: no database, no I/O, no clock. applyEvent never mutates its input state; it returns a new one,
// or a rejection that records nothing. replay(events) is applyEvent folded over the log.

import {
  type AgentEvent,
  type ApplyResult,
  type Decision,
  EMPTY_STATE,
  type Memory,
  MEMORY_KINDS,
  type MemoryKind,
  EVENT_TYPES,
  FINAL_STATES,
  MAX_PAYLOAD_CHARS,
  MICHAEL,
  type MemoryState,
  REQUIRED_PAYLOAD,
  type RejectReason,
  SOURCE_KINDS,
  type Task,
  TASK_EVENT_TYPES,
  UNTRUSTED_SOURCE_KINDS,
} from "./events.ts";

type Rejection = Extract<ApplyResult, { ok: false }>;

const reject = (reason: RejectReason, detail: string, task?: Task): Rejection =>
  task ? { ok: false, reason, detail, task } : { ok: false, reason, detail };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const optString = (v: unknown): string | null => (nonEmpty(v) ? v : null);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** JSON with object keys sorted at every level, so equal events give equal strings. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObject(v)) {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** What the agent sent, without the server's fields: a retry with the same id must match it exactly. */
export function fingerprint(e: AgentEvent): string {
  const { id, at, agent, session, type, task_id, payload, sources, untrusted } = e;
  return canonical({ id, at, agent, session, type, task_id, payload, sources, untrusted });
}

/** Untrusted if the agent said so or any source is an email or attachment. The flag can be raised, never lowered. */
export function isUntrusted(e: AgentEvent): boolean {
  return e.untrusted === true || e.sources.some((s) => UNTRUSTED_SOURCE_KINDS.includes(s.kind));
}

/** Shape checks that don't depend on state. */
export function validate(e: AgentEvent): Rejection | null {
  if (!isObject(e)) return reject("invalid_event", "event must be an object");
  if (!nonEmpty(e.id)) return reject("invalid_event", "id is required");
  if (!(EVENT_TYPES as readonly string[]).includes(e.type)) return reject("invalid_event", `unknown type ${JSON.stringify(e.type)}`);
  if (!nonEmpty(e.at) || !ISO.test(e.at) || Number.isNaN(Date.parse(e.at))) return reject("invalid_event", "at must be an ISO 8601 time with a zone");
  if (!nonEmpty(e.agent)) return reject("invalid_event", "agent is required");
  if (typeof e.session !== "string") return reject("invalid_event", "session must be a string");
  if (typeof e.untrusted !== "boolean") return reject("invalid_event", "untrusted must be true or false");
  if (e.seq !== undefined && !(Number.isInteger(e.seq) && e.seq > 0)) return reject("invalid_event", "seq must be a positive integer");
  const isTaskEvent = (TASK_EVENT_TYPES as readonly string[]).includes(e.type);
  if (isTaskEvent && !nonEmpty(e.task_id)) return reject("invalid_event", `${e.type} needs a task_id`);
  if (!isTaskEvent && e.task_id !== null && !nonEmpty(e.task_id)) return reject("invalid_event", "task_id must be a non-empty string or null");
  if (!isObject(e.payload)) return reject("invalid_event", "payload must be a JSON object");
  if (JSON.stringify(e.payload).length > MAX_PAYLOAD_CHARS) return reject("invalid_event", `payload is over ${MAX_PAYLOAD_CHARS} characters`);
  if (!Array.isArray(e.sources)) return reject("invalid_event", "sources must be an array");
  for (const s of e.sources) {
    if (!isObject(s) || !(SOURCE_KINDS as readonly string[]).includes(s.kind as string)) {
      return reject("invalid_event", `each source needs a kind: ${SOURCE_KINDS.join(", ")}`);
    }
  }
  for (const field of REQUIRED_PAYLOAD[e.type]) {
    if (!nonEmpty(e.payload[field])) return reject("missing_field", `${e.type} needs payload.${field}`);
  }
  if (e.type === "memory_remembered" && !(MEMORY_KINDS as readonly string[]).includes(e.payload.kind as string)) {
    return reject("invalid_event", `kind must be one of ${MEMORY_KINDS.join(", ")}`);
  }
  return null;
}

/** May `agent` act on a claimed task? The holder can, and so can Michael. */
const canActOnClaim = (task: Task, agent: string) => task.holder === agent || agent === MICHAEL;

function nextTask(task: Task | undefined, e: AgentEvent, untrusted: boolean): Task | Rejection {
  const id = e.task_id as string;
  if (e.type === "task_created") {
    if (task) return reject("exists", `task ${id} already exists (${task.state})`, task);
    return {
      id,
      state: "open",
      holder: null,
      title: e.payload.title as string,
      created_by: e.agent,
      created_at: e.at,
      updated_at: e.at,
      last_event_id: e.id,
      untrusted,
      reopens: optString(e.payload.reopens),
      superseded_by: null,
      blocked_reason: null,
      waiting_on: null,
    };
  }
  if (!task) return reject("no_task", `no task ${id}`);
  if (FINAL_STATES.includes(task.state)) return reject("final", `task ${id} is ${task.state}; create a new task that reopens it`, task);

  const touched = { ...task, updated_at: e.at, last_event_id: e.id, untrusted: task.untrusted || untrusted };
  const notHolder = () => reject("not_holder", `task ${id} is claimed by ${task.holder}, not ${e.agent}`, task);

  switch (e.type) {
    case "task_claimed":
      if (task.state === "claimed") return reject("claimed_by", `task ${id} is already claimed by ${task.holder}`, task);
      if (task.state === "blocked") return reject("blocked", `task ${id} is blocked; release it before claiming`, task);
      return { ...touched, state: "claimed", holder: e.agent };
    case "task_released":
      if (task.state === "open") return reject("not_claimed", `task ${id} is not claimed`, task);
      if (task.state === "claimed" && !canActOnClaim(task, e.agent)) return notHolder();
      return { ...touched, state: "open", holder: null, blocked_reason: null, waiting_on: null };
    case "task_blocked":
      if (task.state === "blocked") return reject("blocked", `task ${id} is already blocked`, task);
      if (task.state === "claimed" && !canActOnClaim(task, e.agent)) return notHolder();
      return {
        ...touched,
        state: "blocked",
        holder: null,
        blocked_reason: e.payload.reason as string,
        waiting_on: optString(e.payload.waiting_on),
      };
    case "task_completed":
      if (task.state === "blocked") return reject("blocked", `task ${id} is blocked; release it before completing`, task);
      if (task.state === "claimed" && !canActOnClaim(task, e.agent)) return notHolder();
      return { ...touched, state: "done", holder: null };
    case "task_cancelled":
      return { ...touched, state: "cancelled", holder: null, superseded_by: optString(e.payload.superseded_by) };
  }
  return reject("invalid_event", `${e.type} is not a task event`);
}

/**
 * Apply one event. A repeated id with the same content is a no-op ({ ok: true, duplicate: true });
 * the same id with different content is rejected. A rejected event changes nothing.
 */
export function applyEvent(state: MemoryState, e: AgentEvent): ApplyResult {
  const invalid = validate(e);
  if (invalid) return invalid;

  const print = fingerprint(e);
  const earlier = state.seen[e.id];
  if (earlier !== undefined) {
    if (earlier === print) return { ok: true, state, duplicate: true };
    return reject("id_conflict", `event id ${e.id} was already used for a different event`);
  }
  if (e.seq !== undefined && e.seq <= state.last_seq) {
    return reject("out_of_order", `seq ${e.seq} is not after ${state.last_seq}`);
  }

  const untrusted = isUntrusted(e);
  const base: MemoryState = {
    ...state,
    seen: { ...state.seen, [e.id]: print },
    last_seq: e.seq ?? state.last_seq,
  };

  if ((TASK_EVENT_TYPES as readonly string[]).includes(e.type)) {
    const next = nextTask(state.tasks[e.task_id as string], e, untrusted);
    if ("ok" in next) return next;
    if (e.type === "task_created" && next.reopens !== null) {
      const old = state.tasks[next.reopens];
      if (!old) return reject("no_task", `task ${next.id} reopens ${next.reopens}, which doesn't exist`);
      if (!FINAL_STATES.includes(old.state)) return reject("not_final", `task ${next.reopens} is ${old.state}, not done or cancelled`, old);
    }
    return { ok: true, state: { ...base, tasks: { ...state.tasks, [next.id]: next } } };
  }

  // handoff_logged and decision_logged never change a task, but a task_id must name one.
  if (e.task_id !== null && !state.tasks[e.task_id]) return reject("no_task", `no task ${e.task_id}`);

  if (e.type === "memory_remembered" || e.type === "memory_corrected" || e.type === "memory_forgotten") {
    const r = applyMemory(state, e, untrusted);
    if ("reason" in r) return r;
    return { ok: true, state: { ...base, memories: r.memories } };
  }

  if (e.type === "handoff_logged") {
    const handoff = { id: e.id, task_id: e.task_id, agent: e.agent, session: e.session, at: e.at, untrusted };
    return { ok: true, state: { ...base, handoffs: [...state.handoffs, handoff] } };
  }

  // decision_logged: a correction supersedes the newest version of a decision, never edits it.
  const supersedes = optString(e.payload.supersedes);
  const decisions: Record<string, Decision> = { ...state.decisions };
  if (supersedes !== null) {
    const old = state.decisions[supersedes];
    if (!old) return reject("no_decision", `no decision ${supersedes} to supersede`);
    if (old.superseded_by !== null) {
      return reject("superseded", `decision ${supersedes} was already superseded by ${old.superseded_by}; supersede that one`);
    }
    decisions[supersedes] = { ...old, superseded_by: e.id };
  }
  decisions[e.id] = {
    id: e.id,
    task_id: e.task_id,
    decision: e.payload.decision as string,
    why: e.payload.why as string,
    agent: e.agent,
    at: e.at,
    untrusted,
    supersedes,
    superseded_by: null,
  };
  return { ok: true, state: { ...base, decisions } };
}

/** Memory text compared and stored with whitespace collapsed, so "a  b" and "a b" are one memory. */
export const normalizeText = (text: string) => text.replace(/\s+/g, " ").trim();

/** The current memory with this kind and text, if any: remembering it again confirms it. */
export const findCurrent = (memories: Readonly<Record<string, Memory>>, kind: string, text: string) =>
  Object.values(memories).find((m) => m.superseded_by === null && m.kind === kind && m.text === text);

function applyMemory(state: MemoryState, e: AgentEvent, untrusted: boolean): { memories: Record<string, Memory> } | Rejection {
  const memories: Record<string, Memory> = { ...state.memories };
  const fresh = (kind: MemoryKind, supersedes: string | null): Memory => ({
    id: e.id,
    kind,
    text: normalizeText(e.payload.text as string),
    sources: e.sources,
    agent: e.agent,
    created_at: e.at,
    confirmed_at: e.at,
    untrusted,
    supersedes,
    superseded_by: null,
  });

  if (e.type === "memory_remembered") {
    const same = findCurrent(state.memories, e.payload.kind as string, normalizeText(e.payload.text as string));
    if (same) {
      // Said again: confirmed, not duplicated. An untrusted repeat can't make a trusted memory untrusted, or the reverse.
      memories[same.id] = { ...same, confirmed_at: e.at > same.confirmed_at ? e.at : same.confirmed_at };
      return { memories };
    }
    memories[e.id] = fresh(e.payload.kind as MemoryKind, null);
    return { memories };
  }

  const targetId = e.payload.memory_id as string;
  const target = state.memories[targetId];
  if (!target) return reject("no_memory", `no memory ${targetId}`);
  if (target.superseded_by !== null) {
    return reject("superseded", `memory ${targetId} was already superseded by ${target.superseded_by}`);
  }
  memories[targetId] = { ...target, superseded_by: e.id };
  if (e.type === "memory_corrected") memories[e.id] = fresh(target.kind, targetId);
  return { memories };
}

export interface ReplayResult {
  state: MemoryState;
  /** Events the log holds but the rules reject. In a stored log this is a bug, so it is reported, never hidden. */
  rejected: { id: string; reason: RejectReason; detail: string }[];
}

/** Fold applyEvent over the log, in seq order when every event carries one, otherwise in the order given. */
export function replay(events: readonly AgentEvent[], from: MemoryState = EMPTY_STATE): ReplayResult {
  const ordered = events.every((e) => e.seq !== undefined)
    ? [...events].sort((a, b) => (a.seq as number) - (b.seq as number))
    : events;
  let state = from;
  const rejected: ReplayResult["rejected"] = [];
  for (const e of ordered) {
    const r = applyEvent(state, e);
    if (r.ok) state = r.state;
    else rejected.push({ id: typeof e?.id === "string" ? e.id : "", reason: r.reason, detail: r.detail });
  }
  return { state, rejected };
}

/** Decisions still in force: those no later decision supersedes. */
export const currentDecisions = (state: MemoryState): Decision[] =>
  Object.values(state.decisions).filter((d) => d.superseded_by === null);
