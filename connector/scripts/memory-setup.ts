// Turn on the agent memory in one command: create the D1 database kay-os-agent-memory and the R2
// bucket kay-os-memory (or find them), bind them as MEM and MEM_ARCHIVE in wrangler.jsonc, apply
// migrations-memory/, and deploy.
//   node scripts/memory-setup.ts            # from connector/
//   node scripts/memory-setup.ts --dry-run  # say what would happen; change nothing
// Every Cloudflare call goes through cf.sh, so credentials come from where they always do and are
// never printed. Safe to rerun: an existing database or bucket is reused and an existing MEM entry updated.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DATABASE = "kay-os-agent-memory";
export const BUCKET = "kay-os-memory";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id of `name` in `wrangler d1 list --json` output, or null. */
export function findDatabaseId(listJson: string, name = DATABASE): string | null {
  const start = listJson.indexOf("[");
  if (start < 0) return null;
  let rows: unknown;
  try {
    rows = JSON.parse(listJson.slice(start, listJson.lastIndexOf("]") + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) return null;
  for (const row of rows as Record<string, unknown>[]) {
    const id = row?.uuid ?? row?.database_id ?? row?.id;
    if (row?.name === name && typeof id === "string" && UUID.test(id)) return id;
  }
  return null;
}

const memBlock = (id: string) => `    {
      "binding": "MEM",
      "database_name": "${DATABASE}",
      "database_id": "${id}",
      "migrations_dir": "migrations-memory"
    }`;

/** wrangler.jsonc with MEM bound to `id` (the id replaced if MEM is there, else the entry added after
 * LOG) and MEM_ARCHIVE bound to the bucket (added after MAIL if it isn't there). */
export function patchWrangler(text: string, id: string): string {
  if (!UUID.test(id)) throw new Error(`not a database id: ${id}`);
  const existing = /("binding":\s*"MEM",\s*"database_name":\s*"kay-os-agent-memory",\s*"database_id":\s*")[^"]*(")/;
  let out: string;
  if (existing.test(text)) out = text.replace(existing, `$1${id}$2`);
  else {
    const log = /("binding":\s*"LOG",[\s\S]*?"migrations_dir":\s*"migrations"\s*\n\s*\})/;
    if (!log.test(text)) throw new Error("wrangler.jsonc has no LOG entry to put MEM after");
    out = text.replace(log, `$1,\n${memBlock(id)}`);
  }
  if (/"binding":\s*"MEM_ARCHIVE"/.test(out)) return out;
  const mail = /(\{\s*"binding":\s*"MAIL",\s*"bucket_name":\s*"kay-os-mail"\s*\})/;
  if (!mail.test(out)) throw new Error("wrangler.jsonc has no MAIL bucket to put MEM_ARCHIVE after");
  return out.replace(mail, `$1, { "binding": "MEM_ARCHIVE", "bucket_name": "${BUCKET}" }`);
}

/** Whether `wrangler r2 bucket list` output names the bucket (it prints `name: <bucket>` lines). */
export function hasBucket(listText: string, name = BUCKET): boolean {
  return new RegExp(`(^|[\\s"'])${name.replace(/[-]/g, "\\-")}([\\s"',]|$)`, "m").test(listText);
}

type Run = (args: string[], opts?: { capture?: boolean }) => { status: number; stdout: string };

function cfRunner(cf: string): Run {
  return (args, opts = {}) => {
    const r = spawnSync(cf, args, { encoding: "utf8", stdio: opts.capture ? ["inherit", "pipe", "inherit"] : "inherit" });
    return { status: r.status ?? 1, stdout: r.stdout ?? "" };
  };
}

export function setup(options: { run: Run; wranglerPath: string; dryRun: boolean; log: (line: string) => void }): string {
  const { run, wranglerPath, dryRun, log } = options;
  const list = () => {
    const r = run(["d1", "list", "--json"], { capture: true });
    if (r.status !== 0) throw new Error("couldn't list D1 databases (is cf.sh signed in?)");
    return findDatabaseId(r.stdout);
  };

  let id = list();
  if (id) log(`1/5 ${DATABASE} exists: ${id}`);
  else if (dryRun) {
    log(`1/5 would create ${DATABASE}`);
    id = "00000000-0000-0000-0000-000000000000";
  } else {
    log(`1/5 creating ${DATABASE}`);
    if (run(["d1", "create", DATABASE]).status !== 0) throw new Error(`couldn't create ${DATABASE}`);
    id = list();
    if (!id) throw new Error(`${DATABASE} was created but isn't in the list yet; rerun this script`);
  }

  const buckets = run(["r2", "bucket", "list"], { capture: true });
  if (buckets.status !== 0) throw new Error("couldn't list R2 buckets");
  if (hasBucket(buckets.stdout)) log(`2/5 ${BUCKET} exists`);
  else if (dryRun) log(`2/5 would create the R2 bucket ${BUCKET}`);
  else {
    log(`2/5 creating the R2 bucket ${BUCKET}`);
    if (run(["r2", "bucket", "create", BUCKET]).status !== 0) throw new Error(`couldn't create ${BUCKET}`);
  }

  const before = readFileSync(wranglerPath, "utf8");
  const after = patchWrangler(before, id);
  if (after === before) log("3/5 wrangler.jsonc already binds MEM and MEM_ARCHIVE");
  else if (dryRun) log("3/5 would bind MEM and MEM_ARCHIVE in wrangler.jsonc");
  else {
    writeFileSync(wranglerPath, after);
    log("3/5 bound MEM and MEM_ARCHIVE in wrangler.jsonc (commit this change)");
  }

  if (dryRun) {
    log(`4/5 would apply migrations-memory/ to ${DATABASE} (remote)`);
    log("5/5 would deploy the connector");
    return id;
  }
  log(`4/5 applying migrations-memory/ to ${DATABASE}`);
  if (run(["d1", "migrations", "apply", DATABASE, "--remote"]).status !== 0) throw new Error("migrations failed; fix and rerun");
  log("5/5 deploying the connector");
  if (run(["deploy"]).status !== 0) throw new Error("deploy failed; fix and rerun");
  log("done: the memory tools are listed once Claude reconnects to the connector");
  return id;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const here = new URL("..", import.meta.url);
  try {
    setup({
      run: cfRunner(process.env.KAYOS_CF ?? fileURLToPath(new URL("cf.sh", here))),
      wranglerPath: fileURLToPath(new URL("wrangler.jsonc", here)),
      dryRun: process.argv.includes("--dry-run"),
      log: (line) => console.log(line),
    });
  } catch (err) {
    console.error(`memory-setup: ${(err as Error).message}`);
    process.exit(1);
  }
}
