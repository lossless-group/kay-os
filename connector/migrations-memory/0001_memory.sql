-- Agent memory (spec Agent-Handoff-Events-and-Task-State), in its own D1 database,
-- kay-os-agent-memory, bound as MEM. Never the mail index (INDEX, read-only by convention) and
-- never the call log (LOG). One append-only log of events; everything else here is derived from it
-- by replay (connector/src/memory/reducer.ts) and can be dropped and rebuilt
-- (memory-store.ts rebuildFromEvents). Payloads name a message id or a Doppler key, never a body
-- or a secret; text copied from email is kept, flagged untrusted, and goes out inside markers.

-- The log. Rows are only ever inserted: the triggers below refuse UPDATE and DELETE, so a
-- correction has to be a new event that supersedes the old one.
CREATE TABLE events (
    seq INTEGER PRIMARY KEY,       -- order of arrival, assigned by the store; replay order
    id TEXT NOT NULL UNIQUE,       -- the agent's idempotency key
    at TEXT NOT NULL,              -- when the agent says it happened, ISO 8601
    recorded_at TEXT NOT NULL,     -- when the store accepted it, UTC ISO 8601
    agent TEXT NOT NULL,           -- 'michael', 'claude-app', 'claude-code', ...
    session TEXT NOT NULL,         -- conversation or session id
    type TEXT NOT NULL,            -- task_created ... decision_logged
    task_id TEXT,                  -- required for task_* events
    payload TEXT NOT NULL,         -- JSON object, at most 32 KB
    sources TEXT NOT NULL,         -- JSON array of {kind, id?, path?}
    untrusted INTEGER NOT NULL,    -- 1 when any text came from email, an attachment, or an invite
    fingerprint TEXT NOT NULL      -- what the agent sent, canonical JSON: a retry must match it
);
CREATE INDEX events_task ON events (task_id, seq);
CREATE INDEX events_type ON events (type, seq);

CREATE TRIGGER events_append_only_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER events_append_only_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

-- Each task's current state: the reducer's answer after its last event, written in the same batch
-- as that event so the two can't disagree. A cache of the log, never the truth.
CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL,           -- open, claimed, blocked, done, cancelled
    holder TEXT,                   -- agent whose claim is in force
    title TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_event_id TEXT NOT NULL,
    untrusted INTEGER NOT NULL,
    reopens TEXT,
    superseded_by TEXT,
    blocked_reason TEXT,
    waiting_on TEXT
);
CREATE INDEX tasks_state ON tasks (state, updated_at);

-- Long-term memories (people, commitments, preferences, decision rules). Empty until the remember
-- tools exist; like tasks, rebuilt from the log. A corrected or forgotten memory stays, pointing
-- at what superseded it.
CREATE TABLE memories (
    id TEXT PRIMARY KEY,           -- the id of the event that created it
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    sources TEXT NOT NULL,         -- JSON array, as in events
    agent TEXT NOT NULL,
    created_at TEXT NOT NULL,
    confirmed_at TEXT NOT NULL,
    untrusted INTEGER NOT NULL,
    superseded_by TEXT             -- the event that corrected or forgot it; NULL while current
);
CREATE INDEX memories_current ON memories (superseded_by, kind);
