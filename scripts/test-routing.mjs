// Isolated regression tests: run the real TypeScript helpers without env or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function load(relative, imports) {
  const filename = new URL(relative, import.meta.url);
  const source = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const context = {
    exports: {},
    require(id) {
      assert.ok(Object.hasOwn(imports, id), `Unexpected import: ${id}`);
      return imports[id];
    },
  };
  vm.runInNewContext(source, context, { filename: filename.pathname });
  return context.exports;
}

let candidates = [];
let poolError = null;
const ranges = [];
const filters = [];
const db = {
  from(table) {
    assert.equal(table, "upstream_keys");
    const equals = [];
    return {
      select() { return this; },
      eq(field, value) { equals.push([field, value]); return this; },
      in() { return this; },
      order() { return this; },
      range(from, to) {
        ranges.push([from, to]);
        filters.push(equals);
        return Promise.resolve({ data: candidates.slice(from, to + 1), error: poolError });
      },
      maybeSingle() {
        return Promise.resolve({
          data: candidates.find((row) => equals.every(([field, value]) => row[field] === value)) ?? null,
          error: poolError,
        });
      },
    };
  },
};
const gateway = load("../src/lib/gateway.ts", {
  "@/lib/supabase/server": { createServiceClient: () => db },
  "@/lib/crypto": {},
  "@/lib/http": {},
});
const row = (id, extra = {}) => ({
  id, is_active: true, provider_id: "provider", provider: { is_active: true },
  cooldown_until: null, ...extra,
});
function resetPool(rows) {
  candidates = rows;
  ranges.length = 0;
  filters.length = 0;
  poolError = null;
}

resetPool([
  ...Array.from({ length: 12 }, (_, i) => row(`disabled-${i}`, { provider: { is_active: false } })),
  row("available"),
]);
assert.equal((await gateway.pickUpstream(new Set())).id, "available");

resetPool([
  ...Array.from({ length: 100 }, (_, i) => row(`cooling-${i}`, {
    cooldown_until: new Date(Date.now() + 60_000).toISOString(),
  })),
  row("excluded"), row("available", { provider: [{ is_active: true }] }),
]);
assert.equal((await gateway.pickUpstream(new Set(["excluded"]), { providerId: "provider", keyId: null })).id, "available");
assert.deepEqual(ranges, [[0, 99], [100, 199]]);
assert.ok(filters.every((page) => page.some(([field, value]) => field === "provider_id" && value === "provider")));

resetPool(Array.from({ length: 100 }, (_, i) => row(String(i), { provider: { is_active: false } })));
assert.equal(await gateway.pickUpstream(new Set()), null);
assert.equal(ranges.length, 2);
resetPool([row("orphan", { provider: null })]);
assert.equal((await gateway.pickUpstream(new Set())).id, "orphan");
resetPool([row("pin", { provider: { is_active: false } }), row("other")]);
assert.equal(await gateway.pickUpstream(new Set(), { providerId: "provider", keyId: "pin" }), null);
assert.equal(ranges.length, 0);
resetPool([]);
poolError = { message: "read failed" };
assert.equal(await gateway.pickUpstream(new Set()), null);
console.log("PASS upstream eligibility paging, exhaustion, provider scope, orphan keys, and pin isolation");

let modelRows = [];
let modelError = null;
let legacyReads = 0;
const legacy = { id: "legacy", alias: "legacy", upstream_model: "legacy-upstream", active: true };
const models = load("../src/lib/models.ts", {
  react: { cache: (fn) => fn },
  "@/lib/supabase/server": {
    createServiceClient: () => ({
      from: () => ({
        select() { return this; },
        order() { return this; },
        returns: async () => ({ data: modelRows, error: modelError }),
      }),
    }),
  },
  "@/lib/settings": { getSettings: async () => { legacyReads++; return { models: [legacy] }; } },
});
const model = (id, alias, upstream, active = true) => ({
  id, alias, upstream_model: upstream, is_active: active, name: alias,
  context_window: 8192, price_in_per_mtok: 100, price_out_per_mtok: 300,
  provider_id: "provider", upstream_key_id: "pin",
});
modelRows = [
  model("first", "cheap", "premium"),
  model("second", "premium", "actual-premium"),
];
assert.equal((await models.resolveModel("PREMIUM")).id, "second");
assert.equal((await models.resolveModel("first")).alias, "cheap");
assert.equal((await models.resolveModel("actual-premium")).alias, "premium");
assert.equal(await models.resolveModel("unknown"), null);
modelRows = [model("first", "cheap", "second"), model("second", "premium", "actual-premium")];
assert.equal((await models.resolveModel("second")).alias, "premium");
modelRows = [model("disabled", "hidden", "hidden-upstream", false)];
assert.equal(await models.resolveModel("hidden"), null);
assert.equal((await models.publicModels()).length, 0);
modelRows = [];
assert.equal((await models.publicModels()).length, 0);
assert.equal(await models.resolveModel("legacy"), null);
assert.equal(legacyReads, 0);
for (const code of ["42P01", "PGRST205"]) {
  modelError = { code, message: "models table missing" };
  assert.equal((await models.publicModels())[0].id, "legacy");
  const resolved = await models.resolveModel("legacy");
  assert.equal(resolved.provider_id, null);
  assert.equal(resolved.upstream_key_id, null);
}
for (const code of ["42501", "PGRST000", "57014"]) {
  modelError = { code, message: "catalogue unavailable" };
  const before = legacyReads;
  await assert.rejects(models.publicModels(), /Could not load models/);
  assert.equal(legacyReads, before);
}
modelError = null;
modelRows = null;
await assert.rejects(models.publicModels(), /missing query result/);
console.log("PASS alias/ID/upstream precedence, inactive and empty catalogues, missing-table compatibility, and fail-closed errors");
