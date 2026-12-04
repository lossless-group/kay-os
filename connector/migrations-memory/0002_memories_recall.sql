-- Long-term memories you can search (spec Agent-Workspace-Memory-and-Chat-History, parts 3, 6, 7).
-- Memories are still derived from the event log (memory_remembered, memory_corrected,
-- memory_forgotten) and rebuilt by replay; nothing here is edited by hand.

-- A correction is a new memory that names the one it replaces; the old one keeps its text and points
-- forward through superseded_by.
ALTER TABLE memories ADD COLUMN supersedes TEXT;

-- Keyword search over every memory's text, the way the mail index searches messages (FTS5, bm25).
-- One row per memory ever made, inserted with it and never changed; recall joins memories and keeps
-- only those not superseded, so a corrected or forgotten memory stops matching without any delete.
-- Search by meaning would sit beside this table, not replace it.
CREATE VIRTUAL TABLE memories_fts USING fts5 (
    text,
    memory_id UNINDEXED
);
