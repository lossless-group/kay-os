// Event and state types for the agent event log (context-v/specs/Agent-Handoff-Events-and-Task-State.md).
// Pure data: no database, no I/O. The reducer in reducer.ts is the only code that turns events into state.

export const TASK_EVENT_TYPES = [
  "task_created",
  "task_claimed",
  "task_released",
  "task_blocked",
  "task_completed",
  "task_cancelled",
] as const;
export const MEMORY_EVENT_TYPES = ["memory_remembered", "memory_corrected", "memory_forgotten"] as const;
export const EVENT_TYPES = [...TASK_EVENT_TYPES, "handoff_logged", "decision_logged", ...MEMORY_EVENT_TYPES] as const;

export type TaskEventType = (typeof TASK_EVENT_TYPES)[number];
export type MemoryEventType = (typeof MEMORY_EVENT_TYPES)[number];

/** What a long-term memory is about (Agent-Workspace spec, part 3). */
export const MEMORY_KINDS = ["person", "commitment", "preference", "decision_rule", "note"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type EventType = (typeof EVENT_TYPES)[number];

export const TASK_STATES = ["open", "claimed", "blocked", "done", "cancelled"] as const;
export type TaskState = (typeof TASK_STATES)[number];
export const FINAL_STATES: readonly TaskState[] = ["done", "cancelled"];

/** The agent name that may make any transition the table allows, whoever holds the claim. */
export const MICHAEL = "michael";

/** Payload fields each type must carry, as non-empty strings. */
export const REQUIRED_PAYLOAD: Readonly<Record<EventType, readonly string[]>> = {
  task_created: ["title"],
  task_claimed: [],
  task_released: ["reason"],
  task_blocked: ["reason"],
  task_completed: ["result"],
  task_cancelled: ["reason"],
  handoff_logged: ["summary"],
  decision_logged: ["decision", "why"],
  memory_remembered: ["text", "kind"],
  memory_corrected: ["memory_id", "text", "reason"],
  memory_forgotten: ["memory_id", "reason"],
};

export const MAX_PAYLOAD_CHARS = 32 * 1024;

export const SOURCE_KINDS = ["message", "attachment", "conversation", "file"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
/** Sources whose text was written by whoever sent the email: an event citing one is untrusted. */
export const UNTRUSTED_SOURCE_KINDS: readonly SourceKind[] = ["message", "attachment"];

export interface Source {
  kind: SourceKind;
  id?: string;
  path?: string;
}

/** One row of the log. `seq` and `recorded_at` are set by the server; the rest by the agent. */
export interface AgentEvent {
  id: string; // client-chosen idempotency key
  at: string; // ISO 8601
  agent: string;
  session: string;
  type: EventType;
  task_id: string | null;
  payload: Record<string, unknown>;
  sources: Source[];
  untrusted: boolean;
  seq?: number;
  recorded_at?: string;
}

export interface Task {
  id: string;
  state: TaskState;
  holder: string | null; // agent whose claim is in force
  title: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  last_event_id: string;
  untrusted: boolean; // any of its events was untrusted
  reopens: string | null;
  superseded_by: string | null;
  blocked_reason: string | null;
  waiting_on: string | null;
}

export interface Decision {
  id: string; // the decision_logged event id
  task_id: string | null;
  decision: string;
  why: string;
  agent: string;
  at: string;
  untrusted: boolean;
  supersedes: string | null;
  superseded_by: string | null;
}

export interface Handoff {
  id: string; // the handoff_logged event id
  task_id: string | null;
  agent: string;
  session: string;
  at: string;
  untrusted: boolean;
}

/** A long-term memory. Never edited: a correction is a new memory, and the old one points at it. */
export interface Memory {
  id: string; // the id of the event that created it
  kind: MemoryKind;
  text: string; // whitespace-normalized
  sources: Source[];
  agent: string;
  created_at: string;
  confirmed_at: string; // remembering the same text again confirms it
  untrusted: boolean;
  supersedes: string | null; // the memory this one corrects
  superseded_by: string | null; // the event that corrected or forgot it; null while current
}

/** Everything the log means, derived by replay. Treat as immutable: the reducer returns new objects. */
export interface MemoryState {
  seen: Readonly<Record<string, string>>; // accepted event id -> fingerprint of what was sent
  tasks: Readonly<Record<string, Task>>;
  decisions: Readonly<Record<string, Decision>>;
  handoffs: readonly Handoff[];
  memories: Readonly<Record<string, Memory>>;
  last_seq: number; // highest server seq applied, 0 if none carried one
}

export type RejectReason =
  | "invalid_event" // wrong shape, unknown type, bad time, payload too big
  | "missing_field" // a required payload field is absent or empty
  | "id_conflict" // id already used for a different event
  | "out_of_order" // a server seq not after the last one applied
  | "exists" // task_created for a task id already in the log
  | "no_task" // the task (or reopened task) doesn't exist
  | "not_final" // reopens a task that isn't done or cancelled
  | "claimed_by" // already claimed (detail names the holder)
  | "not_claimed" // release of a task nobody holds
  | "not_holder" // another agent holds the claim
  | "blocked" // task is blocked: release it first
  | "final" // task is done or cancelled
  | "no_decision" // supersedes an unknown decision
  | "superseded" // supersedes a decision or memory already superseded
  | "no_memory"; // corrects or forgets an unknown memory

export type ApplyResult =
  | { ok: true; state: MemoryState; duplicate?: true }
  | { ok: false; reason: RejectReason; detail: string; task?: Task };

export const EMPTY_STATE: MemoryState = Object.freeze({
  seen: Object.freeze({}),
  tasks: Object.freeze({}),
  decisions: Object.freeze({}),
  handoffs: Object.freeze([]) as readonly Handoff[],
  memories: Object.freeze({}),
  last_seq: 0,
});
