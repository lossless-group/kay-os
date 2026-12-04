// Rebuild the agent memory database from its R2 copy. Download the bucket kay-os-memory (its
// events/ folder) to a folder outside any git checkout, then, from connector/:
//   node scripts/memory-restore.ts <folder> --out <file.sql>
// It checks every object (names match contents, no seq missing), replays the log, and writes one SQL
// file that loads an EMPTY kay-os-agent-memory: the events as they were, the tasks and memories
// replay derives, and the copy's mark. It runs no Cloudflare command; it prints the ones to run.
// The SQL holds memory text, some of it maybe copied from email: it is never written inside a git
// checkout, and should be deleted once loaded.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db, DbStatement } from "../src/db.ts";
import { readArchive } from "../src/memory-archive.ts";
import { type EventRow, restoreStatements } from "../src/memory-store.ts";
import { DATABASE } from "./memory-setup.ts";

/** A statement that is only ever rendered, never run. */
class Recorded implements DbStatement {
  readonly sql: string;
  readonly values: unknown[];
  constructor(sql: string, values: unknown[] = []) {
    this.sql = sql;
    this.values = values;
  }
  bind(...values: unknown[]): DbStatement {
    return new Recorded(this.sql, values);
  }
  first(): never {
    throw new Error("rendered only");
  }
  run(): never {
    throw new Error("rendered only");
  }
  all(): never {
    throw new Error("rendered only");
  }
}

const recorder: Db = {
  prepare: (sql) => new Recorded(sql),
  batch: () => Promise.reject(new Error("rendered only")),
};

function literal(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "string") return `'${v.replaceAll("'", "''")}'`;
  throw new Error(`can't write ${typeof v} as SQL`);
}

/** One statement's SQL with its values written in, the way D1 would bind them. */
function render(s: Recorded): string {
  let i = 0;
  const sql = s.sql.replace(/\s+/g, " ").trim().replace(/\?/g, () => literal(s.values[i++]));
  if (i !== s.values.length) throw new Error(`${s.values.length} values for ${i} placeholders`);
  return `${sql};`;
}

/** The SQL file that loads an empty memory database with these rows. */
export function renderRestore(rows: EventRow[]): string {
  const statements = restoreStatements(recorder, rows) as Recorded[];
  return [
    `-- kay-os agent memory restore: ${rows.length} events. Load into an EMPTY ${DATABASE}; the first`,
    "-- statement stops the load if its events table already has rows. Delete this file once loaded.",
    ...statements.map(render),
    "",
  ].join("\n");
}

/** Every file under `folder`, keyed as it is in the bucket (events/...). */
export function readFolder(folder: string): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else {
        const rel = relative(folder, path).split(sep).join("/");
        out.push({ key: rel.startsWith("events/") ? rel : `events/${rel}`, text: readFileSync(path, "utf8") });
      }
    }
  };
  walk(folder);
  return out;
}

/** The git checkout `path` would land in, if any. */
export function checkoutOf(path: string): string | null {
  for (let dir = dirname(resolve(path)); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

export function restore(folder: string, out: string, log: (line: string) => void): number {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`${folder} is not a folder`);
  const checkout = checkoutOf(out);
  if (checkout) throw new Error(`${out} is inside the git checkout ${checkout}; write it outside any checkout`);
  const { rows, problems } = readArchive(readFolder(folder));
  if (problems.length) throw new Error(`the copy can't be restored as it is:\n  ${problems.join("\n  ")}`);
  if (!rows.length) throw new Error(`no event objects in ${folder}`);
  writeFileSync(out, renderRestore(rows), { mode: 0o600 });
  log(`wrote ${out}: ${rows.length} events, seq 1 to ${rows[rows.length - 1].seq}`);
  log("next, from connector/:");
  log(`  node scripts/memory-setup.ts                                   # makes sure ${DATABASE} exists, migrated and bound`);
  log(`  ./cf.sh d1 execute ${DATABASE} --remote --file ${out}   # loads it; refuses if the log isn't empty`);
  log(`  rm ${out}                                                      # it holds memory text`);
  return rows.length;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const out = at >= 0 ? args[at + 1] : undefined;
  const folder = args.find((a, i) => !a.startsWith("--") && i !== at + 1);
  if (!folder || !out) {
    console.error("usage: node scripts/memory-restore.ts <downloaded events folder> --out <file.sql outside the checkout>");
    process.exit(2);
  }
  try {
    restore(folder, out, (line) => console.log(line));
  } catch (err) {
    console.error(`memory-restore: ${(err as Error).message}`);
    process.exit(1);
  }
}
