// Reads the contacts pipeline's output and writes Michael's decisions.
// Spec: context-v/specs/Email-to-Contacts-Pipeline.md
//
// data.json is written by `contacts/rebuild.py --stage page`. Decisions go
// straight into contacts.sqlite's `decisions` table, which the next rebuild
// reads; nothing here touches mail, Twenty, or the network.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = process.env.KAYOS_CONTACTS_DIR ?? join(homedir(), ".local/share/kay-os/contacts");
const DB_PATH = join(DIR, "contacts.sqlite");
const DATA_PATH = join(DIR, "page", "data.json");

const KINDS = new Set(["class", "hide", "reconnect", "tier", "portfolio", "vehicle", "merge", "enrichment"]);

let db: DatabaseSync | null = null;
function open() {
  if (!db) {
    db = new DatabaseSync(DB_PATH);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  }
  return db;
}

let cache: { mtime: number; body: string } | null = null;
export function dataJson(): string {
  const mtime = statSync(DATA_PATH).mtimeMs;
  if (!cache || cache.mtime !== mtime) cache = { mtime, body: readFileSync(DATA_PATH, "utf8") };
  return cache.body;
}

export type Decision = { subject: string; kind: string; value: unknown; at: string };

export function listDecisions(): Decision[] {
  const rows = open().prepare("SELECT subject, kind, value, decided_at FROM decisions").all() as any[];
  return rows.map((r) => ({ subject: r.subject, kind: r.kind, value: JSON.parse(r.value), at: r.decided_at }));
}

export function saveDecision(d: { subject: unknown; kind: unknown; value: unknown }): Decision {
  if (typeof d.subject !== "string" || !d.subject || d.subject.length > 320) throw new Error("bad subject");
  if (typeof d.kind !== "string" || !KINDS.has(d.kind)) throw new Error("bad kind");
  const value = JSON.stringify(d.value ?? null);
  if (value.length > 400) throw new Error("value too long");
  const at = new Date().toISOString();
  open()
    .prepare(`INSERT INTO decisions (subject, kind, value, decided_at, source_file) VALUES (?, ?, ?, ?, 'dashboard')
              ON CONFLICT (subject, kind) DO UPDATE SET value = excluded.value, decided_at = excluded.decided_at,
              source_file = excluded.source_file`)
    .run(d.subject, d.kind, value, at);
  return { subject: d.subject, kind: d.kind, value: d.value, at };
}
