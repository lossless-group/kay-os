-- The R2 copy of the log (R2 kay-os-memory, bound as MEM_ARCHIVE). After each accepted append the
-- connector copies every event past this mark to events/<seq, 12 digits>-<id>.json, add-only, and
-- moves the mark forward one event at a time. A copy that fails is retried after the next append.
-- One row; the mark only ever moves forward (memory-store.ts markArchived).
CREATE TABLE archive_mark (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    seq INTEGER NOT NULL           -- every event with seq <= this is in R2
);
INSERT INTO archive_mark (id, seq) VALUES (1, 0);
