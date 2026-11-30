// Isolated route tests; no environment credentials, network, or e2e harness.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

let user = { id: '00000000-0000-0000-0000-000000000002' };
const id = '00000000-0000-0000-0000-000000000010';
let writes = [];
let filters = [];
let payload;
let match = true;
const service = {
  from(table) {
    assert.equal(table, 'api_keys');
    const chain = {
      insert(value) { writes.push('insert'); payload = value; return chain; },
      update(value) { writes.push('update'); payload = value; return chain; },
      delete() { writes.push('delete'); return chain; },
      eq(column, value) { filters.push([column, value]); return chain; },
      select() { return chain; },
      async maybeSingle() { return { data: match ? { id } : null, error: null }; },
    };
    return chain;
  },
};
const mocks = {
  'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
  '@/lib/supabase/ssr': {
    createSupabaseServer: async () => ({
      auth: { getUser: async () => ({ data: { user } }) },
      from() { throw new Error('Key writes must not use the user session'); },
    }),
  },
  '@/lib/supabase/server': { createServiceClient: () => service },
  '@/lib/crypto': { generateApiKey: async () => ({ hash: 'server-hash', display: 'masked', key: 'test-key' }) },
  '@/lib/http': { cors: () => ({}) },
  '@/lib/types': { PAGE_SIZE: 20 },
};
function load(path) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(name => {
    assert.ok(name in mocks, `Unexpected import ${name}`);
    return mocks[name];
  }, module, module.exports);
  return module.exports;
}
const collection = load('src/app/api/user/keys/route.ts');
const item = load('src/app/api/user/keys/[id]/route.ts');
const req = body => new Request('http://localhost/api/user/keys', { method: 'POST', body: JSON.stringify(body) });
const ctx = { params: Promise.resolve({ id }) };

assert.equal((await collection.POST(req({ name: 'new', rpm_limit: 60, credits_used: -10, key_hash: 'forged', user_id: id }))).status, 201);
assert.deepEqual(payload, { user_id: user.id, name: 'new', key_hash: 'server-hash', key_display: 'masked', quota_limit: null, rpm_limit: 60 });
assert.equal((await item.PATCH(req({ name: 'renamed', rpm_limit: 20, quota_limit: 100, is_active: false, credits_used: 0, key_hash: 'forged' }), ctx)).status, 200);
assert.deepEqual(payload, { name: 'renamed', rpm_limit: 20, quota_limit: 100, is_active: false });
assert.deepEqual(filters, [['id', id], ['user_id', user.id]]);
filters = [];
assert.equal((await item.DELETE(req({}), ctx)).status, 200);
assert.deepEqual(filters, [['id', id], ['user_id', user.id]]);
match = false;
assert.equal((await item.PATCH(req({ name: 'no access' }), ctx)).status, 404);
assert.equal((await item.DELETE(req({}), ctx)).status, 404);
const before = writes.length;
assert.equal((await collection.POST(req({ name: 'new', rpm_limit: 601 }))).status, 400);
assert.equal((await item.PATCH(req({ rpm_limit: 601 }), ctx)).status, 400);
assert.equal((await item.PATCH(req({ credits_used: 0 }), ctx)).status, 400);
user = null;
assert.equal((await collection.POST(req({ name: 'new' }))).status, 401);
assert.equal((await item.PATCH(req({ name: 'new' }), ctx)).status, 401);
assert.equal((await item.DELETE(req({}), ctx)).status, 401);
assert.equal(writes.length, before, 'invalid/unauthenticated requests never write');
console.log('PASS routes: authenticated service CRUD, owner scoping, validation, forged fields ignored');
