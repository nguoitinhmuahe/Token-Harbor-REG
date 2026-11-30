// node scripts/test-key-guards-rpm.mjs [--baseline]
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migration = '20261130050000_key_guards_rpm.sql';
const rpmBaseline = process.argv.includes('--baseline-rpm');
const baseline = process.argv.includes('--baseline') || rpmBaseline;
for (const source of baseline ? ['migrations'] : ['migrations', 'schema']) {
  const db = new PGlite();
  try {
    // Match Supabase's broad pre-existing grants, including explicit column grants.
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create table auth.users (id uuid primary key default gen_random_uuid(), email text);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema public, auth to anon, authenticated, service_role;
      grant execute on function auth.uid() to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    `);
    if (source === 'migrations') {
      for (const file of readdirSync('supabase/migrations').filter(f => f.endsWith('.sql')).sort()) {
        if (file >= migration) continue;
        await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'));
      }
      await db.exec('grant insert (key_hash), update (credits_used, key_hash, rpm_limit) on public.api_keys to authenticated');
      if (!baseline) await db.exec(readFileSync(`supabase/migrations/${migration}`, 'utf8'));
    } else {
      await db.exec(readFileSync('supabase/schema.sql', 'utf8'));
      await db.exec(readFileSync('supabase/schema.sql', 'utf8'));
    }
    const admin = '00000000-0000-0000-0000-000000000001';
    const owner = '00000000-0000-0000-0000-000000000002';
    const other = '00000000-0000-0000-0000-000000000003';
    const key = '00000000-0000-0000-0000-000000000010';
    const secondKey = '00000000-0000-0000-0000-000000000011';
    await db.query(`insert into auth.users (id, email) values ($1, 'admin@test.invalid'), ($2, 'owner@test.invalid'), ($3, 'other@test.invalid')`, [admin, owner, other]);
    const asRole = async (role, uid, fn) => {
      await db.exec(`set role ${role}`);
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid ?? '']);
      try { return await fn(); }
      finally {
        await db.exec('reset role');
        await db.query("select set_config('request.jwt.claim.sub', '', false)");
      }
    };
    const denied = async (sql, params = []) => assert.rejects(db.query(sql, params), e => e.code === '42501');
    await asRole('service_role', null, async () => {
      await db.query(`insert into public.api_keys (id, user_id, name, key_hash, key_display, rpm_limit)
        values ($1, $2, 'key', 'test-hash', 'masked', 3), ($3, $4, 'other key', 'other-hash', 'masked', 2)`, [key, owner, secondKey, other]);
      await db.query('update public.api_keys set name = $1, quota_limit = 100, rpm_limit = 3, is_active = true where id = $2 and user_id = $3', ['renamed', key, owner]);
      assert.equal((await db.query('update public.api_keys set name = $1 where id = $2 and user_id = $3 returning id', ['no', secondKey, owner])).rows.length, 0);
      await db.query('select public.deduct_user_credits($1, $2, 10)', [owner, key]);
      assert.equal(Number((await db.query('select credits_used from public.api_keys where id = $1', [key])).rows[0].credits_used), 10);
    });
    if (rpmBaseline) {
      await asRole('service_role', null, async () => {
        const results = await Promise.all(Array.from({ length: 12 }, () => db.query(
          'select public.check_key_rpm($1, 3) as ok', [key],
        )));
        assert.equal(results.filter(result => result.rows[0].ok).length, 3, 'only three requests admitted before completion');
      });
      continue;
    }
    await asRole('authenticated', owner, async () => {
      assert.equal((await db.query('select id from public.api_keys')).rows.length, 1);
      for (const [column, value] of Object.entries({
        credits_used: '0', key_hash: "'forged'", rpm_limit: '999999',
        user_id: `'${other}'`, id: `'${secondKey}'`, key_prefix: "'forged'",
        key_display: "'forged'", last_used_at: 'now()', created_at: 'now()',
        name: "'direct'", quota_limit: 'null', is_active: 'false',
      })) await denied(`update public.api_keys set ${column} = ${value} where id = $1`, [key]);
      await denied(`insert into public.api_keys (user_id, name, key_hash, key_display, credits_used, rpm_limit)
        values ($1, 'forged', 'forged', 'forged', -100, 999999)`, [owner]);
      await denied('delete from public.api_keys where id = $1', [key]);
      await denied('select public.check_key_rpm($1, 3)', [key]);
      await denied('select public.deduct_user_credits($1, $2, -100)', [owner, key]);
      await denied('select * from public.api_key_rpm_admissions');
    });
    await asRole('authenticated', admin, async () => {
      assert.equal((await db.query('select id from public.api_keys')).rows.length, 2);
      await denied('update public.api_keys set credits_used = 0');
    });
    await asRole('anon', null, async () => {
      assert.equal((await db.query('select id from public.api_keys')).rows.length, 0);
      await denied('select public.check_key_rpm($1, 3)', [key]);
      await denied('insert into public.api_keys (user_id, name, key_hash, key_display) values ($1, \'x\', \'x\', \'x\')', [owner]);
    });
    const rpm = async (id = key, limit = 3) => (await db.query('select public.check_key_rpm($1, $2) as ok', [id, limit])).rows[0].ok;
    await asRole('service_role', null, async () => {
      // PGlite serializes its one connection; all calls arrive before any completion log.
      const results = await Promise.all(Array.from({ length: 12 }, () => rpm()));
      assert.equal(results.filter(Boolean).length, 3);
      assert.equal((await db.query('select count(*)::int as n from public.usage_logs')).rows[0].n, 0);
      assert.equal(await rpm(key, 999999), false, 'caller cannot inflate stored RPM');
      assert.equal(await rpm(secondKey, 1), true, 'windows are per-key');
      assert.equal(await rpm(secondKey, 1), false, 'lower caller limit is honored');
      assert.equal(await rpm(null), false);
      assert.equal(await rpm(other), false, 'missing key is denied');
      assert.equal(await rpm(key, null), false);
      assert.equal(await rpm(key, 0), false);
      assert.equal(await rpm(key, -1), false);
      await denied('delete from public.api_key_rpm_admissions');
    });
    const count = async () => Number((await db.query('select cardinality(admitted_at) as n from public.api_key_rpm_admissions where api_key_id = $1', [key])).rows[0].n);
    assert.equal(await count(), 3, 'denials do not add reservations');
    await db.query(`update public.api_key_rpm_admissions set admitted_at = array[
      clock_timestamp() - interval '61 seconds', clock_timestamp(), clock_timestamp()] where api_key_id = $1`, [key]);
    await asRole('service_role', null, async () => {
      assert.equal(await rpm(), true, 'only expired admissions are removed');
      assert.equal(await rpm(), false);
      await db.query('update public.api_keys set is_active = false where id = $1', [key]);
      assert.equal(await rpm(), false, 'inactive key denied');
      await db.query('update public.api_keys set is_active = true where id = $1', [key]);
    });
    assert.equal(await count(), 3);
    await db.query("update public.api_key_rpm_admissions set admitted_at = array[clock_timestamp() - interval '61 seconds'] where api_key_id = $1", [key]);
    await asRole('service_role', null, async () => {
      await db.exec('begin');
      assert.equal(await rpm(), true);
      await db.exec('rollback');
    });
    assert.equal(await count(), 1, 'admissions roll back with the request transaction');
    await asRole('service_role', null, async () => {
      assert.equal(await rpm(), true, 'expired window opens');
      await db.query('delete from public.api_keys where id = $1 and user_id = $2', [key, owner]);
    });
    assert.equal((await db.query('select * from public.api_key_rpm_admissions where api_key_id = $1', [key])).rows.length, 0, 'key deletion cascades');
    console.log(`PASS ${source}: key permissions, service billing/CRUD, atomic rolling admissions`);
  } finally { await db.close(); }
}
