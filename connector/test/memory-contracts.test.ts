import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { EVENT_TYPES, MEMORY_KINDS, REQUIRED_PAYLOAD, SOURCE_KINDS, TASK_STATES } from "../src/memory/events.ts";
import { MEMORY_HANDLERS, MEMORY_TOOLS } from "../src/memory-tools.ts";
import { BUCKET, patchWrangler } from "../scripts/memory-setup.ts";

// The memory's data contracts, held in one place. Each side of a contract is a different file: the
// spec people read, the code that enforces it, and the producers that write events (the
// /kay-handoff command and the Claude Code hooks). If one of them changes alone, a test here fails.
const repo = (path: string) => new URL(`../../${path}`, import.meta.url);
const read = (path: string) => readFileSync(repo(path), "utf8");
const SPEC = read("context-v/specs/Agent-Handoff-Events-and-Task-State.md");
const sorted = (xs: Iterable<string>) => [...xs].sort();

type Schema = { type: string; properties: Record<string, { enum?: string[]; type?: string }>; required?: string[] };
const tool = (name: string) => {
  const t = MEMORY_TOOLS.find((x) => x.name === name);
  assert.ok(t, name);
  return t as unknown as { name: string; inputSchema: Schema };
};

test("spec: the event-type table lists every type, with exactly the required fields the code enforces", () => {
  const section = SPEC.slice(SPEC.indexOf("## Event types"), SPEC.indexOf("## Task states"));
  const rows = [...section.matchAll(/^\| `(\w+)` \| [^|]+ \| (.+) \|$/gm)];
  const table = Object.fromEntries(rows.map((m) => [m[1], sorted([...m[2].matchAll(/\*\*`(\w+)`\*\*/g)].map((b) => b[1]))]));
  assert.deepEqual(sorted(Object.keys(table)), sorted(EVENT_TYPES));
  for (const type of EVENT_TYPES) assert.deepEqual(table[type], sorted(REQUIRED_PAYLOAD[type]), type);
  const kinds = section.match(/`memory_remembered`.*\((.+)\)/)?.[1] ?? "";
  assert.deepEqual(sorted([...kinds.matchAll(/`(\w+)`/g)].map((k) => k[1])), sorted(MEMORY_KINDS));
});

test("spec: every reject reason the code can return is documented, and none that it can't", () => {
  const source = readFileSync(new URL("../src/memory/events.ts", import.meta.url), "utf8");
  const union = source.slice(source.indexOf("export type RejectReason"), source.indexOf("export type ApplyResult"));
  const inCode = [...union.matchAll(/"(\w+)"/g)].map((m) => m[1]);
  const section = SPEC.slice(SPEC.indexOf("### Reject reasons"), SPEC.indexOf("## Rules"));
  const inSpec = [...section.matchAll(/^\| `(\w+)` \|/gm)].map((m) => m[1]);
  assert.ok(inCode.length >= 15);
  assert.deepEqual(sorted(inSpec), sorted(inCode));
});

test("spec: the task states and source kinds match the code", () => {
  for (const s of TASK_STATES) assert.match(SPEC, new RegExp(`\\b${s}\\b`), s);
  const row = SPEC.match(/^\| `sources` \|.*$/m)?.[0] ?? "";
  assert.deepEqual(sorted([...row.matchAll(/"kind":"(\w+)"/g)].map((m) => m[1])), sorted(SOURCE_KINDS));
});

test("tools: every schema is well formed, its enums are the code's lists, and each tool has a handler", () => {
  for (const t of MEMORY_TOOLS as unknown as { name: string; inputSchema: Schema }[]) {
    assert.equal(t.inputSchema.type, "object", t.name);
    for (const r of t.inputSchema.required ?? []) assert.ok(r in t.inputSchema.properties, `${t.name}.${r}`);
    assert.equal(typeof MEMORY_HANDLERS[t.name], "function", t.name);
  }
  assert.deepEqual(sorted(Object.keys(MEMORY_HANDLERS)), sorted(MEMORY_TOOLS.map((t) => t.name)));
  assert.deepEqual(tool("log_event").inputSchema.properties.type.enum, [...EVENT_TYPES]);
  assert.deepEqual(tool("get_state").inputSchema.properties.state.enum, [...TASK_STATES]);
  for (const name of ["remember", "recall"]) assert.deepEqual(tool(name).inputSchema.properties.kind.enum, [...MEMORY_KINDS], name);
});

test("producer: /kay-handoff logs a handoff_logged with every field the spec lists for it", () => {
  const command = read(".claude/commands/kay-handoff.md");
  assert.match(command, /`log_event`/);
  assert.match(command, /type: "handoff_logged"/);
  const row = SPEC.match(/^\| `handoff_logged` \| [^|]+ \| (.+) \|$/m)?.[1] ?? "";
  for (const field of [...row.matchAll(/`(\w+)`/g)].map((m) => m[1]).filter((f) => f !== "context")) {
    assert.match(command, new RegExp(`\`${field}\``), `/kay-handoff must send ${field}`);
  }
  // The template it fills has a section for each list field it sends.
  const template = read("context-v/handoffs/TEMPLATE.md");
  for (const heading of ["What was built", "Decisions"]) assert.match(template, new RegExp(`## ${heading}`));
  assert.match(template, /^publish: false$/m, "handoffs are never published by the splash site");
});

test("producer: the Claude Code hook calls get_state with an input its schema accepts", () => {
  const settings = JSON.parse(read(".claude/settings.json")) as { hooks: Record<string, { hooks: Record<string, unknown>[] }[]> };
  const hooks = Object.values(settings.hooks).flat().flatMap((g) => g.hooks).filter((h) => h.type === "mcp_tool");
  assert.equal(hooks.length, 1);
  const { tool: name, input } = hooks[0] as { tool: string; input: Record<string, string> };
  const schema = tool(name).inputSchema;
  for (const [key, value] of Object.entries(input)) {
    assert.ok(key in schema.properties, key);
    const allowed = schema.properties[key].enum;
    if (allowed) assert.ok(allowed.includes(value), `${key}=${value}`);
  }
});

test("wiring: setup binds MEM, the name the Worker reads, to the migrations the tests run", () => {
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /MEM\?: D1Database/);
  assert.match(index, /env\.MEM/);
  const bound = patchWrangler(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), "00000000-0000-0000-0000-000000000001");
  const dir = bound.match(/"binding": "MEM",[\s\S]*?"migrations_dir": "([^"]+)"/)?.[1];
  assert.equal(dir, "migrations-memory");
  const migrations = new URL(`../${dir}/`, import.meta.url);
  assert.ok(existsSync(migrations));
  assert.deepEqual(readdirSync(migrations).sort(), ["0001_memory.sql", "0002_memories_recall.sql", "0003_archive_mark.sql"]);
  const helper = readFileSync(new URL("./sqlite-db.ts", import.meta.url), "utf8");
  assert.match(helper, new RegExp(`\\.\\./${dir}/`), "the tests run the same migrations the deploy applies");
});

test("wiring: setup binds MEM_ARCHIVE to the bucket, the Worker passes it on, and the restore names the setup's database", () => {
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /MEM_ARCHIVE\?: R2AddOnlyBucket/);
  assert.match(index, /memArchive: env\.MEM_ARCHIVE && fromR2\(env\.MEM_ARCHIVE\)/);
  const bound = patchWrangler(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), "00000000-0000-0000-0000-000000000001");
  assert.match(bound, new RegExp(`"binding": "MEM_ARCHIVE", "bucket_name": "${BUCKET}"`));
  const restore = readFileSync(new URL("../scripts/memory-restore.ts", import.meta.url), "utf8");
  assert.match(restore, /import \{ DATABASE \} from "\.\/memory-setup\.ts"/);
  // The archive module's key format is the one the restore reads back.
  assert.match(SPEC, /events\/<seq, 12 digits>-<id>\.json/);
});
