import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { CalendarWriter } from "../src/calendar-write.ts";
import { ReadOnlyIndex, ReadOnlyMail } from "../src/store.ts";
import { memoryBucket } from "./fixtures.ts";
import { sqliteDb } from "./sqlite-db.ts";

test("the index wrapper runs one SELECT and refuses anything else", async () => {
  const index = new ReadOnlyIndex(sqliteDb());
  assert.deepEqual(await index.all("SELECT count(*) AS n FROM messages"), [{ n: 0 }]);
  for (const sql of [
    "INSERT INTO messages (account, sha256, is_primary) VALUES ('a', 'b', 1)",
    "DELETE FROM messages",
    "UPDATE attachments SET is_noise = 1",
    "WITH x AS (SELECT 1) INSERT INTO attachment_scans SELECT 1, 'ok' FROM x",
    "SELECT 1; DELETE FROM messages",
    "DROP TABLE messages",
    "PRAGMA writable_schema = 1",
  ]) {
    await assert.rejects(index.all(sql), /read-only/, sql);
    await assert.rejects(index.first(sql), /read-only/, sql);
  }
  assert.deepEqual(Object.getOwnPropertyNames(ReadOnlyIndex.prototype).sort(), ["all", "constructor", "first"]);
});

test("every statement in the connector's source that touches the index is a SELECT, but create_event's record", () => {
  // The log's one INSERT goes to LOG. calendar-write.ts inserts the event create_event made, its
  // people and its date, into the calendar tables, always as source 'google', and does nothing else.
  const src = new URL("../src/", import.meta.url);
  for (const file of readdirSync(src).filter((f) => f.endsWith(".ts"))) {
    const text = readFileSync(new URL(file, src), "utf8");
    const writes = text.match(/\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE)\s+(INTO|FROM|TABLE|INDEX|\w+\s+SET)\b/g) ?? [];
    if (file === "log.ts") assert.deepEqual(writes, ["INSERT INTO"], file);
    else if (file === "calendar-write.ts") {
      assert.deepEqual(text.match(/INSERT INTO \w+/g), [
        "INSERT INTO calendar_events", "INSERT INTO calendar_attendees", "INSERT INTO calendar_occurrences",
      ]);
      assert.deepEqual(writes, ["INSERT INTO", "INSERT INTO", "INSERT INTO"]);
      assert.doesNotMatch(text, /\bOR\s+REPLACE\b|ON CONFLICT/i);
      assert.match(text, /VALUES \('google', /);
    } else if (file === "memory-store.ts") {
      // Agent memory, its own database (MEM): appends to the event log and rewrites the tasks and
      // memories tables replay derives from it. Never an index table, and never an UPDATE or DELETE of events.
      // The second INSERT INTO events is a restore into an empty log; the UPDATE SET moves the R2 copy's mark forward.
      assert.deepEqual(text.match(/\b(?:INSERT(?: OR REPLACE)? INTO|DELETE FROM|UPDATE) \w+/g), [
        "INSERT INTO events", "INSERT OR REPLACE INTO tasks", "INSERT OR REPLACE INTO memories", "INSERT INTO memories_fts",
        "DELETE FROM tasks", "DELETE FROM memories", "DELETE FROM memories_fts",
        "INSERT INTO archive_mark", "UPDATE SET", "INSERT INTO events",
      ], file);
      assert.match(text, /INSERT INTO archive_mark \(id, seq\) VALUES \(1, \?\) ON CONFLICT \(id\) DO UPDATE SET seq = excluded\.seq WHERE excluded\.seq > archive_mark\.seq/);
    } else assert.deepEqual(writes, [], file);
  }
  assert.deepEqual(Object.getOwnPropertyNames(CalendarWriter.prototype).sort(), ["constructor", "recordGoogleEvent"]);
});

test("only the memory archive writes to R2, it only adds, and the mail bucket's type stays read-only", () => {
  const src = new URL("../src/", import.meta.url);
  for (const file of readdirSync(src).filter((f) => f.endsWith(".ts"))) {
    const text = readFileSync(new URL(file, src), "utf8");
    assert.doesNotMatch(text, /\.delete\(|\.createMultipartUpload\(/, file);
    if (file !== "memory-archive.ts") assert.doesNotMatch(text, /\.put\(/, file);
  }
  const types = readFileSync(new URL("cloudflare-workers.d.ts", src), "utf8");
  const mailType = types.slice(types.indexOf("interface R2Bucket {"), types.indexOf("}", types.indexOf("interface R2Bucket {")));
  assert.doesNotMatch(mailType, /put|delete/);
});

test("the mail wrapper can only get and head, at keys built from a messages row", async () => {
  const { bucket, objects } = memoryBucket();
  const sha = "ab".repeat(32);
  objects.set(`raw/me@example.com/ab/${sha}.eml`, new TextEncoder().encode("hi"));
  const mail = new ReadOnlyMail(bucket);
  assert.equal(await mail.size("me@example.com", sha), 2);
  assert.equal(new TextDecoder().decode(await mail.get("me@example.com", sha) as ArrayBuffer), "hi");
  assert.equal(await mail.get("me@example.com", "cd".repeat(32)), null);
  assert.deepEqual(Object.getOwnPropertyNames(ReadOnlyMail.prototype).sort(), ["constructor", "get", "size"]);
  assert.throws(() => ReadOnlyMail.key("me@example.com", "../../meta"), /not a stored message/);
  assert.throws(() => ReadOnlyMail.key("../x", sha), /not a stored message/);
  assert.throws(() => ReadOnlyMail.key("a/b", sha), /not a stored message/);
});
