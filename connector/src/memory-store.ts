// The agent memory database (MEM, kay-os-agent-memory): append an event and update the task it
// changes in one batch, read the current state, and rebuild the derived tables from the log.
// Every decision about what an event means is the reducer's (memory/reducer.ts); this file only
// loads what the reducer needs and writes what it returns. It never touches INDEX, LOG, or R2:
// memory-archive.ts copies events to R2, and this file keeps its mark and restores from its copies.
import type { Db, DbStatement } from "./db.ts";
import {
  type AgentEvent,
  type Decision,
  EMPTY_STATE,
  type Memory,
  type MemoryKind,
  MEMORY_EVENT_TYPES,
  type MemoryState,
  type RejectReason,
  type Source,
  type Task,
  type TaskState,
  TASK_EVENT_TYPES,
  TASK_STATES,
} from "./memory/events.ts";
import { applyEvent, fingerprint, isUntrusted, normalizeText, replay, validate } from "./memory/reducer.ts";

export interface StoredEvent {
  seq: number;
  id: string;
  recorded_at: string;
  untrusted: boolean;
}

export type AppendResult =
  | { ok: true; event: StoredEvent; task: Task | null; memory?: Memory | null; duplicate?: true }
  | { ok: false; reason: RejectReason | "busy"; detail: string; task?: Task };

type Row = Record<string, unknown>;

const isTaskEvent = (type: string) => (TASK_EVENT_TYPES as readonly string[]).includes(type);
const isMemoryEvent = (type: string) => (MEMORY_EVENT_TYPES as readonly string[]).includes(type);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

function rowToTask(r: Row): Task {
  return {
    id: r.id as string,
    state: r.state as TaskState,
    holder: str(r.holder),
    title: r.title as string,
    created_by: r.created_by as string,
    created_at: r.created_at as string,
    updated_at: r.updated_at as string,
    last_event_id: r.last_event_id as string,
    untrusted: Boolean(r.untrusted),
    reopens: str(r.reopens),
    superseded_by: str(r.superseded_by),
    blocked_reason: str(r.blocked_reason),
    waiting_on: str(r.waiting_on),
  };
}

export function rowToMemory(r: Row): Memory {
  return {
    id: r.id as string,
    kind: r.kind as MemoryKind,
    text: r.text as string,
    sources: JSON.parse(r.sources as string) as Memory["sources"],
    agent: r.agent as string,
    created_at: r.created_at as string,
    confirmed_at: r.confirmed_at as string,
    untrusted: Boolean(r.untrusted),
    supersedes: str(r.supersedes),
    superseded_by: str(r.superseded_by),
  };
}

/** An events row as the event the agent sent, with the store's seq and time. */
export function rowToEvent(r: Row): AgentEvent {
  return {
    id: r.id as string,
    at: r.at as string,
    agent: r.agent as string,
    session: r.session as string,
    type: r.type as AgentEvent["type"],
    task_id: str(r.task_id),
    payload: JSON.parse(r.payload as string) as Record<string, unknown>,
    sources: JSON.parse(r.sources as string) as AgentEvent["sources"],
    untrusted: Boolean(r.untrusted),
    seq: r.seq as number,
    recorded_at: r.recorded_at as string,
  };
}

function rowToDecision(r: Row, supersededBy: string | null): Decision {
  const p = JSON.parse(r.payload as string) as Record<string, unknown>;
  return {
    id: r.id as string,
    task_id: str(r.task_id),
    decision: String(p.decision ?? ""),
    why: String(p.why ?? ""),
    agent: r.agent as string,
    at: r.at as string,
    untrusted: Boolean(r.untrusted),
    supersedes: str(p.supersedes),
    superseded_by: supersededBy,
  };
}

const SUPERSEDED_BY = `SELECT id FROM events WHERE type = 'decision_logged'
  AND json_extract(payload, '$.supersedes') = ? ORDER BY seq LIMIT 1`;

/** Just enough of the state for the reducer to judge one event: its id, its task(s), the decision it supersedes. */
async function stateFor(db: Db, e: AgentEvent): Promise<MemoryState> {
  const seen: Record<string, string> = {};
  const prior = await db.prepare("SELECT fingerprint FROM events WHERE id = ?").bind(e.id).first<{ fingerprint: string }>();
  if (prior) seen[e.id] = prior.fingerprint;
  const max = await db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM events").first<{ m: number }>();

  const tasks: Record<string, Task> = {};
  for (const id of [e.task_id, str(e.payload.reopens)]) {
    if (!id || tasks[id]) continue;
    const row = await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<Row>();
    if (row) tasks[id] = rowToTask(row);
  }

  const decisions: Record<string, Decision> = {};
  const supersedes = e.type === "decision_logged" ? str(e.payload.supersedes) : null;
  if (supersedes) {
    const row = await db.prepare("SELECT * FROM events WHERE id = ? AND type = 'decision_logged'").bind(supersedes).first<Row>();
    if (row) {
      const by = await db.prepare(SUPERSEDED_BY).bind(supersedes).first<{ id: string }>();
      decisions[supersedes] = rowToDecision(row, by?.id ?? null);
    }
  }
  const memories: Record<string, Memory> = {};
  if (e.type === "memory_remembered" && typeof e.payload.text === "string") {
    const same = await db.prepare("SELECT * FROM memories WHERE kind = ? AND text = ? AND superseded_by IS NULL LIMIT 1")
      .bind(e.payload.kind, normalizeText(e.payload.text)).first<Row>();
    if (same) memories[same.id as string] = rowToMemory(same);
  }
  const target = isMemoryEvent(e.type) ? str(e.payload.memory_id) : null;
  if (target) {
    const row = await db.prepare("SELECT * FROM memories WHERE id = ?").bind(target).first<Row>();
    if (row) memories[target] = rowToMemory(row);
  }
  return { ...EMPTY_STATE, seen, tasks, decisions, memories, last_seq: max?.m ?? 0 };
}

function insertEvent(db: Db, e: AgentEvent, seq: number, recordedAt: string): DbStatement {
  return db
    .prepare(`INSERT INTO events (seq, id, at, recorded_at, agent, session, type, task_id, payload, sources, untrusted, fingerprint)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(seq, e.id, e.at, recordedAt, e.agent, e.session, e.type, e.task_id, JSON.stringify(e.payload),
      JSON.stringify(e.sources), isUntrusted(e) ? 1 : 0, fingerprint(e));
}

function upsertTask(db: Db, t: Task): DbStatement {
  return db
    .prepare(`INSERT OR REPLACE INTO tasks (id, state, holder, title, created_by, created_at, updated_at, last_event_id,
      untrusted, reopens, superseded_by, blocked_reason, waiting_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(t.id, t.state, t.holder, t.title, t.created_by, t.created_at, t.updated_at, t.last_event_id,
      t.untrusted ? 1 : 0, t.reopens, t.superseded_by, t.blocked_reason, t.waiting_on);
}

function upsertMemory(db: Db, m: Memory): DbStatement {
  return db
    .prepare(`INSERT OR REPLACE INTO memories (id, kind, text, sources, agent, created_at, confirmed_at, untrusted,
      supersedes, superseded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(m.id, m.kind, m.text, JSON.stringify(m.sources), m.agent, m.created_at, m.confirmed_at, m.untrusted ? 1 : 0,
      m.supersedes, m.superseded_by);
}

const indexMemory = (db: Db, m: Memory): DbStatement =>
  db.prepare("INSERT INTO memories_fts (text, memory_id) VALUES (?, ?)").bind(m.text, m.id);

/** The memory rows an event changed (new, confirmed, or superseded), and FTS rows for new ones. */
function memoryWrites(db: Db, before: MemoryState, after: MemoryState): DbStatement[] {
  const out: DbStatement[] = [];
  for (const [id, m] of Object.entries(after.memories)) {
    if (before.memories[id] === m) continue;
    out.push(upsertMemory(db, m));
    if (!before.memories[id]) out.push(indexMemory(db, m));
  }
  return out;
}

/**
 * Append one event. The reducer decides; the event row and its task row are written in one batch,
 * so they can't disagree. The batch claims seq = last + 1, so two appends racing for the same seq
 * can't both land: the loser reloads and tries again.
 */
export async function appendEvent(db: Db, sent: AgentEvent, now: () => string = nowIso): Promise<AppendResult> {
  const { seq: _seq, recorded_at: _recorded, ...event } = sent; // the store sets these, never the agent
  const invalid = validate(event as AgentEvent);
  if (invalid) return invalid;
  const e = event as AgentEvent;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const state = await stateFor(db, e);
    const seq = state.last_seq + 1;
    const r = applyEvent(state, { ...e, seq });
    if (!r.ok) return r;
    if (r.duplicate) {
      const row = await db.prepare("SELECT seq, id, recorded_at, untrusted, task_id FROM events WHERE id = ?").bind(e.id).first<Row>();
      const task = row?.task_id ? await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(row.task_id).first<Row>() : null;
      const memory = isMemoryEvent(e.type) ? await db.prepare("SELECT * FROM memories WHERE id = ?").bind(e.id).first<Row>() : null;
      return {
        ok: true,
        duplicate: true,
        event: { seq: row?.seq as number, id: e.id, recorded_at: row?.recorded_at as string, untrusted: Boolean(row?.untrusted) },
        task: task ? rowToTask(task) : null,
        ...(isMemoryEvent(e.type) ? { memory: memory ? rowToMemory(memory) : null } : {}),
      };
    }
    const recordedAt = now();
    const task = isTaskEvent(e.type) ? r.state.tasks[e.task_id as string] : null;
    const statements = [insertEvent(db, e, seq, recordedAt)];
    if (task) statements.push(upsertTask(db, task));
    if (isMemoryEvent(e.type)) statements.push(...memoryWrites(db, state, r.state));
    try {
      await db.batch(statements);
    } catch (err) {
      if (/UNIQUE|PRIMARY KEY|constraint/i.test(String(err))) continue; // another append took this seq or id
      throw err;
    }
    const event = { seq, id: e.id, recorded_at: recordedAt, untrusted: isUntrusted(e) };
    if (!isMemoryEvent(e.type)) return { ok: true, event, task };
    // The memory this event made or confirmed (a forget makes none current).
    const memory = Object.values(r.state.memories).find((m) => state.memories[m.id] !== m && m.superseded_by === null) ?? null;
    return { ok: true, event, task, memory };
  }
  return { ok: false, reason: "busy", detail: "the log kept changing underneath this append; try again" };
}

export interface StateFilters {
  state?: TaskState | TaskState[];
  holder?: string;
  task_id?: string;
  limit?: number;
}

export interface LoggedItem {
  seq: number;
  id: string;
  at: string;
  agent: string;
  session: string;
  task_id: string | null;
  payload: Record<string, unknown>;
  untrusted: boolean;
}

export interface MemoryView {
  tasks: Task[];
  handoffs: LoggedItem[]; // newest first
  decisions: LoggedItem[]; // in force (not superseded), newest first
  last_seq: number;
}

const toItem = (r: Row): LoggedItem => ({
  seq: r.seq as number,
  id: r.id as string,
  at: r.at as string,
  agent: r.agent as string,
  session: r.session as string,
  task_id: str(r.task_id),
  payload: JSON.parse(r.payload as string) as Record<string, unknown>,
  untrusted: Boolean(r.untrusted),
});

/** The current state: tasks (open and claimed by default), recent handoffs, and decisions in force. */
export async function getState(db: Db, filters: StateFilters = {}): Promise<MemoryView> {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const states = filters.state === undefined ? ["open", "claimed", "blocked"] : [filters.state].flat();
  for (const s of states) if (!(TASK_STATES as readonly string[]).includes(s)) throw new Error(`unknown task state ${s}`);

  const where = [`state IN (${states.map(() => "?").join(", ")})`];
  const params: unknown[] = [...states];
  if (filters.holder) { where.push("holder = ?"); params.push(filters.holder); }
  if (filters.task_id) { where.length = 0; params.length = 0; where.push("id = ?"); params.push(filters.task_id); }
  const tasks = await db.prepare(`SELECT * FROM tasks WHERE ${where.join(" AND ")} ORDER BY updated_at DESC, id LIMIT ?`)
    .bind(...params, limit).all<Row>();

  const taskClause = filters.task_id ? "AND task_id = ?" : "";
  const taskParam = filters.task_id ? [filters.task_id] : [];
  const handoffs = await db.prepare(`SELECT * FROM events WHERE type = 'handoff_logged' ${taskClause} ORDER BY seq DESC LIMIT ?`)
    .bind(...taskParam, Math.min(limit, 20)).all<Row>();
  const decisions = await db.prepare(`SELECT * FROM events d WHERE type = 'decision_logged' ${taskClause}
      AND NOT EXISTS (SELECT 1 FROM events s WHERE s.type = 'decision_logged' AND json_extract(s.payload, '$.supersedes') = d.id)
      ORDER BY seq DESC LIMIT ?`)
    .bind(...taskParam, Math.min(limit, 50)).all<Row>();
  const max = await db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM events").first<{ m: number }>();

  return {
    tasks: tasks.results.map(rowToTask),
    handoffs: handoffs.results.map(toItem),
    decisions: decisions.results.map(toItem),
    last_seq: max?.m ?? 0,
  };
}

/** When an already-recorded event says it happened, so a retry with the same id can match it exactly. */
export async function storedAt(db: Db, id: string): Promise<string | null> {
  return (await db.prepare("SELECT at FROM events WHERE id = ?").bind(id).first<{ at: string }>())?.at ?? null;
}

/** Every event, in seq order. */
export async function allEvents(db: Db): Promise<AgentEvent[]> {
  return (await db.prepare("SELECT * FROM events ORDER BY seq").all<Row>()).results.map(rowToEvent);
}

/**
 * Throw away the tasks table and write it again from the log. The log wins any disagreement; an
 * event the rules reject is reported, never dropped from the log. (Memories join this in the
 * remember/recall step.)
 */
export async function rebuildFromEvents(db: Db): Promise<{ events: number; tasks: number; memories: number; rejected: { id: string; reason: string }[] }> {
  const events = await allEvents(db);
  const { state, rejected } = replay(events);
  await db.batch(derivedWrites(db, state));
  return {
    events: events.length, tasks: Object.keys(state.tasks).length, memories: Object.keys(state.memories).length,
    rejected: rejected.map(({ id, reason }) => ({ id, reason })),
  };
}

/** Empty the derived tables and write them again from a replayed state. */
function derivedWrites(db: Db, state: MemoryState): DbStatement[] {
  return [
    db.prepare("DELETE FROM tasks"),
    ...Object.values(state.tasks).map((t) => upsertTask(db, t)),
    db.prepare("DELETE FROM memories"),
    db.prepare("DELETE FROM memories_fts"),
    ...Object.values(state.memories).flatMap((m) => [upsertMemory(db, m), indexMemory(db, m)]),
  ];
}

// ---- The R2 copy: its mark, and a restore from its objects ----

/** An events row exactly as stored. The R2 copy holds one per object; a restore inserts it back unchanged. */
export interface EventRow {
  seq: number;
  id: string;
  at: string;
  recorded_at: string;
  agent: string;
  session: string;
  type: string;
  task_id: string | null;
  payload: Record<string, unknown>;
  sources: Source[];
  untrusted: boolean;
  fingerprint: string;
}

const toEventRow = (r: Row): EventRow => ({
  seq: r.seq as number,
  id: r.id as string,
  at: r.at as string,
  recorded_at: r.recorded_at as string,
  agent: r.agent as string,
  session: r.session as string,
  type: r.type as string,
  task_id: str(r.task_id),
  payload: JSON.parse(r.payload as string) as Record<string, unknown>,
  sources: JSON.parse(r.sources as string) as Source[],
  untrusted: Boolean(r.untrusted),
  fingerprint: r.fingerprint as string,
});

/** Every event with seq <= this is in R2. */
export async function archiveMark(db: Db): Promise<number> {
  return (await db.prepare("SELECT seq FROM archive_mark WHERE id = 1").first<{ seq: number }>())?.seq ?? 0;
}

/** The events past `seq`, oldest first, as rows to copy. */
export async function eventsAfter(db: Db, seq: number, limit: number): Promise<EventRow[]> {
  return (await db.prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?").bind(seq, limit).all<Row>()).results.map(toEventRow);
}

/** Move the mark to `seq`. It only moves forward, so two connectors copying at once can't move it back. */
export function markArchived(db: Db, seq: number): DbStatement {
  return db
    .prepare("INSERT INTO archive_mark (id, seq) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET seq = excluded.seq WHERE excluded.seq > archive_mark.seq")
    .bind(seq);
}

/**
 * The statements that load an empty memory database from the R2 copy's rows (memory-archive.ts
 * readArchive checks them first): a guard that fails if the log isn't empty, every row as it was,
 * the derived tables by replay, and the mark at the last row, since all of them are in R2 already.
 * Run as one batch, or rendered to SQL for `wrangler d1 execute --file` (scripts/memory-restore.ts).
 */
export function restoreStatements(db: Db, rows: EventRow[]): DbStatement[] {
  const events: AgentEvent[] = rows.map((r) => ({ ...r, type: r.type as AgentEvent["type"] }));
  const { state } = replay(events);
  return [
    // json() of text that isn't JSON raises, which stops the batch before anything is written.
    db.prepare("SELECT CASE WHEN EXISTS (SELECT 1 FROM events) THEN json('restore needs an empty events table') END"),
    ...rows.map((r) =>
      db
        .prepare(`INSERT INTO events (seq, id, at, recorded_at, agent, session, type, task_id, payload, sources, untrusted, fingerprint)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(r.seq, r.id, r.at, r.recorded_at, r.agent, r.session, r.type, r.task_id, JSON.stringify(r.payload),
          JSON.stringify(r.sources), r.untrusted ? 1 : 0, r.fingerprint),
    ),
    ...derivedWrites(db, state),
    markArchived(db, rows.length ? rows[rows.length - 1].seq : 0),
  ];
}

export interface RecallFilters {
  kind?: MemoryKind;
  limit?: number;
}

/**
 * Current memories (not corrected or forgotten), best keyword match first, then most recently
 * confirmed. With no query, the most recently confirmed. Query syntax is FTS5's, as search_mail's.
 */
export async function recallMemories(db: Db, query: string | null, filters: RecallFilters = {}): Promise<Memory[]> {
  const limit = Math.min(Math.max(filters.limit ?? 20, 1), 100);
  const kind = filters.kind ? " AND m.kind = ?" : "";
  const kindParam = filters.kind ? [filters.kind] : [];
  // SEARCH BY MEANING: when embeddings exist, rank candidates here by keyword score and by meaning
  // together (for example, reciprocal rank fusion), keeping the same filters. Keyword search only for now.
  const sql = query
    ? `SELECT m.* FROM memories_fts f JOIN memories m ON m.id = f.memory_id
       WHERE memories_fts MATCH ? AND m.superseded_by IS NULL${kind}
       ORDER BY bm25(memories_fts), m.confirmed_at DESC LIMIT ?`
    : `SELECT m.* FROM memories m WHERE m.superseded_by IS NULL${kind} ORDER BY m.confirmed_at DESC LIMIT ?`;
  const params = query ? [query, ...kindParam, limit] : [...kindParam, limit];
  return (await db.prepare(sql).bind(...params).all<Row>()).results.map(rowToMemory);
}
