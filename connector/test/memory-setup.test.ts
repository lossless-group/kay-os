import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BUCKET, DATABASE, findDatabaseId, hasBucket, patchWrangler, setup } from "../scripts/memory-setup.ts";

// No Cloudflare: every wrangler call goes to a fake runner, and wrangler.jsonc is a temp copy.
const REAL = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const ID = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
// Every temp folder a test makes is removed when the file's tests finish.
const temps: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
const LIST = (rows: unknown[]) => `some banner text\n${JSON.stringify(rows)}\n`;

/** JSONC → JSON: drop comments outside strings and trailing commas. */
function parseJsonc(text: string): Record<string, unknown> {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === "\\") out += text[++i];
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")) as Record<string, unknown>;
}
const d1 = (text: string) => parseJsonc(text).d1_databases as Record<string, string>[];
const r2 = (text: string) => parseJsonc(text).r2_buckets as Record<string, string>[];

test("the committed wrangler.jsonc has no MEM or MEM_ARCHIVE entry, so the connector deploys as before", () => {
  assert.deepEqual(d1(REAL).map((d) => d.binding), ["INDEX", "LOG"]);
  assert.deepEqual(r2(REAL).map((b) => b.binding), ["MAIL"]);
});

test("patchWrangler adds MEM after LOG with the real id, and only changes the id on a second run", () => {
  const once = patchWrangler(REAL, ID);
  const dbs = d1(once);
  assert.deepEqual(dbs.map((d) => d.binding), ["INDEX", "LOG", "MEM"]);
  assert.deepEqual(dbs[2], { binding: "MEM", database_name: DATABASE, database_id: ID, migrations_dir: "migrations-memory" });
  assert.deepEqual(dbs.slice(0, 2), d1(REAL).slice(0, 2), "INDEX and LOG untouched");
  assert.deepEqual(r2(once), [...r2(REAL), { binding: "MEM_ARCHIVE", bucket_name: BUCKET }], "MAIL untouched, the copy added");
  assert.equal(patchWrangler(once, ID), once);
  const other = "11111111-2222-3333-4444-555555555555";
  assert.equal(d1(patchWrangler(once, other))[2].database_id, other);
  assert.throws(() => patchWrangler(REAL, "REPLACE-ME"), /not a database id/);
});

test("findDatabaseId reads wrangler's list, whatever it prints first", () => {
  assert.equal(findDatabaseId(LIST([{ uuid: "aaaaaaaa-0000-0000-0000-000000000000", name: "other" }, { uuid: ID, name: DATABASE }])), ID);
  assert.equal(findDatabaseId(LIST([{ database_id: ID, name: DATABASE }])), ID);
  assert.equal(findDatabaseId(LIST([{ uuid: ID, name: "other" }])), null);
  assert.equal(findDatabaseId("not json"), null);
});

test("hasBucket reads wrangler's bucket list and isn't fooled by a longer name", () => {
  assert.equal(hasBucket(`name:           kay-os-mail\ncreation_date:  x\nname:           ${BUCKET}\n`), true);
  assert.equal(hasBucket(`name: ${BUCKET}-old\nname: kay-os-mail\n`), false);
  assert.equal(hasBucket(""), false);
});

function fakeRunner(existing: boolean) {
  const calls: string[] = [];
  let created = existing;
  let bucket = existing;
  return {
    calls,
    run: (args: string[]) => {
      calls.push(args.join(" "));
      if (args[0] === "d1" && args[1] === "list") return { status: 0, stdout: LIST(created ? [{ uuid: ID, name: DATABASE }] : []) };
      if (args[0] === "d1" && args[1] === "create") created = true;
      if (args.join(" ") === "r2 bucket list") return { status: 0, stdout: `name: kay-os-mail\n${bucket ? `name: ${BUCKET}\n` : ""}` };
      if (args.join(" ") === `r2 bucket create ${BUCKET}`) bucket = true;
      return { status: 0, stdout: "" };
    },
  };
}

function tempWrangler(): string {
  const path = join(tempDir("memory-setup-"), "wrangler.jsonc");
  writeFileSync(path, REAL);
  return path;
}

test("setup creates the database and the bucket, binds them, applies the migrations, and deploys, in that order", () => {
  const fake = fakeRunner(false);
  const path = tempWrangler();
  const lines: string[] = [];
  assert.equal(setup({ run: fake.run, wranglerPath: path, dryRun: false, log: (l) => lines.push(l) }), ID);
  assert.deepEqual(fake.calls, [
    "d1 list --json", `d1 create ${DATABASE}`, "d1 list --json", "r2 bucket list", `r2 bucket create ${BUCKET}`,
    `d1 migrations apply ${DATABASE} --remote`, "deploy",
  ]);
  assert.equal(d1(readFileSync(path, "utf8"))[2].database_id, ID);
  assert.equal(r2(readFileSync(path, "utf8"))[1].binding, "MEM_ARCHIVE");
  assert.match(lines.join("\n"), /commit this change/);
});

test("setup reuses an existing database and bucket, and a rerun changes nothing in wrangler.jsonc", () => {
  const fake = fakeRunner(true);
  const path = tempWrangler();
  setup({ run: fake.run, wranglerPath: path, dryRun: false, log: () => {} });
  const first = readFileSync(path, "utf8");
  assert.ok(!fake.calls.some((c) => c.startsWith("d1 create") || c.startsWith("r2 bucket create")));
  const lines: string[] = [];
  setup({ run: fakeRunner(true).run, wranglerPath: path, dryRun: false, log: (l) => lines.push(l) });
  assert.equal(readFileSync(path, "utf8"), first);
  assert.match(lines.join("\n"), /already binds MEM and MEM_ARCHIVE/);
});

test("--dry-run only lists: no create, no write, no migrations, no deploy", () => {
  const fake = fakeRunner(false);
  const path = tempWrangler();
  const lines: string[] = [];
  setup({ run: fake.run, wranglerPath: path, dryRun: true, log: (l) => lines.push(l) });
  assert.deepEqual(fake.calls, ["d1 list --json", "r2 bucket list"]);
  assert.equal(readFileSync(path, "utf8"), REAL);
  assert.equal(lines.filter((l) => l.includes("would")).length, 5);
});

test("a failing step stops the run with a clear message", () => {
  const path = tempWrangler();
  const failing = (step: string) => (args: string[]) =>
    args.join(" ").startsWith(step) ? { status: 1, stdout: "" } : fakeRunner(true).run(args);
  assert.throws(() => setup({ run: failing("d1 list"), wranglerPath: path, dryRun: false, log: () => {} }), /couldn't list D1/);
  assert.throws(() => setup({ run: failing("r2 bucket list"), wranglerPath: path, dryRun: false, log: () => {} }), /couldn't list R2/);
  assert.throws(() => setup({ run: failing("d1 migrations"), wranglerPath: path, dryRun: false, log: () => {} }), /migrations failed/);
  assert.throws(() => setup({ run: failing("deploy"), wranglerPath: path, dryRun: false, log: () => {} }), /deploy failed/);
});

test("run as a command with a fake cf.sh, --dry-run leaves the real wrangler.jsonc alone", () => {
  const dir = tempDir("fake-cf-");
  const fakeCf = join(dir, "cf.sh");
  writeFileSync(fakeCf, `#!/bin/sh\necho "$@" >> "${join(dir, "calls")}"\necho '[{"uuid":"${ID}","name":"${DATABASE}"}]'\n`);
  chmodSync(fakeCf, 0o755);
  const script = fileURLToPath(new URL("../scripts/memory-setup.ts", import.meta.url));
  const r = spawnSync(process.execPath, ["--no-warnings", script, "--dry-run"], { encoding: "utf8", env: { ...process.env, KAYOS_CF: fakeCf } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`1/5 ${DATABASE} exists: ${ID}`));
  assert.match(r.stdout, new RegExp(`2/5 would create the R2 bucket ${BUCKET}`));
  assert.match(r.stdout, /3\/5 would bind MEM and MEM_ARCHIVE/);
  assert.equal(readFileSync(join(dir, "calls"), "utf8").trim(), "d1 list --json\nr2 bucket list");
  assert.equal(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), REAL);
});
