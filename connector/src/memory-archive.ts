// The R2 copy of the agent memory log (R2 kay-os-memory, bound as MEM_ARCHIVE): one JSON object per
// event, events/<seq, 12 digits>-<id>.json, holding the events row exactly as stored. Add-only: an
// object that exists is never written again, and nothing here deletes. D1 stays the store where
// every transition is checked; this copy is the record D1 can be rebuilt from
// (scripts/memory-restore.ts). Nothing reads it in normal use.
import type { Db } from "./db.ts";
import { type EventRow, archiveMark, eventsAfter, markArchived } from "./memory-store.ts";

/** The slice of an R2 bucket the copy uses: look, then add. No delete, no list. */
export interface ArchiveBucket {
  head(key: string): Promise<unknown>;
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
}

const KEY = /^events\/(\d{12})-(.+)\.json$/;

/** Where an event lives in the bucket. The 12-digit seq makes key order the log's order. */
export const archiveKey = (row: Pick<EventRow, "seq" | "id">) =>
  `events/${String(row.seq).padStart(12, "0")}-${encodeURIComponent(row.id)}.json`;

export interface ArchiveResult {
  copied: number;
  /** Every event with seq <= this is in R2. */
  through: number;
  /** More events wait past this batch; the next append carries on. */
  more: boolean;
}

/**
 * Copy every event past the mark to R2, oldest first, moving the mark after each one so a failure
 * part way keeps what was copied. An object already there is left as it is (add-only), and the mark
 * moves past it. Throws on the first failure; the caller retries at the next append.
 */
export async function archivePending(db: Db, bucket: ArchiveBucket, limit = 50): Promise<ArchiveResult> {
  let through = await archiveMark(db);
  const rows = await eventsAfter(db, through, limit);
  let copied = 0;
  for (const row of rows) {
    const key = archiveKey(row);
    if ((await bucket.head(key)) === null) {
      await bucket.put(key, `${JSON.stringify(row, null, 2)}\n`, { httpMetadata: { contentType: "application/json" } });
      copied += 1;
    }
    await markArchived(db, row.seq).run();
    through = row.seq;
  }
  return { copied, through, more: rows.length === limit };
}

/**
 * Run after an accepted append, once the answer is on its way: a failed copy never fails the tool
 * call. Only the error's name is logged, never a message that could quote an event.
 */
export async function archiveQuietly(db: Db, bucket: ArchiveBucket): Promise<void> {
  try {
    await archivePending(db, bucket);
  } catch (err) {
    console.error(`memory archive: copy to R2 failed (${(err as Error)?.name ?? "error"}); retried after the next append`);
  }
}

export interface ArchiveCheck {
  rows: EventRow[];
  /** Why these objects can't be restored as they are. Empty when they can. */
  problems: string[];
}

/**
 * Check downloaded objects before a restore: each key matches the row inside it, and the seqs run
 * 1, 2, 3, ... with none missing or repeated (the store never skips one, so a gap is a lost object).
 */
export function readArchive(objects: { key: string; text: string }[]): ArchiveCheck {
  const problems: string[] = [];
  const rows: EventRow[] = [];
  for (const { key, text } of [...objects].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    const m = KEY.exec(key);
    if (!m) {
      problems.push(`${key}: not an event object (events/<12-digit seq>-<id>.json)`);
      continue;
    }
    let row: EventRow;
    try {
      row = JSON.parse(text) as EventRow;
    } catch {
      problems.push(`${key}: not JSON`);
      continue;
    }
    const fields = ["seq", "id", "at", "recorded_at", "agent", "session", "type", "payload", "sources", "untrusted", "fingerprint"];
    const missing = fields.filter((f) => (row as unknown as Record<string, unknown>)[f] === undefined);
    if (missing.length) {
      problems.push(`${key}: missing ${missing.join(", ")}`);
      continue;
    }
    if (row.seq !== Number(m[1]) || archiveKey(row) !== key) {
      problems.push(`${key}: holds seq ${row.seq}, id ${row.id}, which belong at ${archiveKey(row)}`);
      continue;
    }
    rows.push({ ...row, task_id: row.task_id ?? null });
  }
  const gap = rows.findIndex((row, i) => row.seq !== i + 1);
  if (gap >= 0) problems.push(`seq ${gap + 1} is missing (found ${rows[gap].seq} next): an object was lost`);
  return { rows, problems: problems.slice(0, 20) };
}
