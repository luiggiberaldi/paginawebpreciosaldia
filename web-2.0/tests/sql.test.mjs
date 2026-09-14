import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const moduleDirectory = process.env.WEB2_QA_MODULES;
if (moduleDirectory && !isAbsolute(moduleDirectory)) {
  throw new Error('WEB2_QA_MODULES must be an absolute node_modules directory.');
}
const pgliteEntry = moduleDirectory
  ? require.resolve(join(moduleDirectory, '@electric-sql/pglite'))
  : require.resolve('@electric-sql/pglite');
const { PGlite } = require(pgliteEntry);
const migration = await readFile(
  new URL('../supabase/migrations/001_web2_price_store.sql', import.meta.url), 'utf8',
);

// In-memory PGlite validates sequential SQL behavior, not real PostgreSQL
// concurrency, hosted Supabase routing, or production-role configuration.
const capability = `synthetic-web2-${'A'.repeat(50)}`;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const tables = ['price_config', 'credentials', 'price_operations', 'rate_buckets'];

test('price-store migration and sequential SQL contract (disposable PGlite)', async (t) => {
  const db = new PGlite();
  t.after(async () => db.close());
  await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE web2_public_probe NOLOGIN;');
  await db.exec(migration);

  async function asRole(role, action) {
    assert.ok(['anon', 'authenticated', 'web2_public_probe'].includes(role));
    await db.exec(`SET ROLE ${role}`);
    try {
      return await action();
    } finally {
      await db.exec('RESET ROLE');
    }
  }

  async function getPrice(role = 'anon') {
    return asRole(role, async () => {
      const result = await db.query('SELECT public.web2_get_price() AS value');
      return result.rows[0].value;
    });
  }

  async function update({ cap = capability, price = 60, compare = 99, revision = 1, operation = randomUUID() } = {}) {
    return asRole('anon', async () => {
      const result = await db.query(
        'SELECT public.web2_update_price($1::text, $2::integer, $3::integer, $4::integer, $5::uuid) AS value',
        [cap, price, compare, revision, operation],
      );
      return result.rows[0].value;
    });
  }

  async function rate(scope = 'api', subject = sha256('synthetic-subject'), cap = capability) {
    return asRole('anon', async () => {
      const result = await db.query(
        'SELECT public.web2_consume_rate($1::text, $2::text, $3::text) AS value',
        [cap, scope, subject],
      );
      return result.rows[0].value;
    });
  }

  async function snapshot() {
    return (await db.query(`SELECT
      (SELECT pg_catalog.jsonb_agg(p) FROM pda_web2_private.price_config p) AS price,
      (SELECT pg_catalog.jsonb_agg(o ORDER BY operation_id) FROM pda_web2_private.price_operations o) AS operations
    `)).rows[0];
  }

  async function failsWithoutChanges(action, code, message) {
    const before = await snapshot();
    await assert.rejects(action, (error) => {
      assert.equal(error.code, code);
      if (message) assert.equal(error.message, message);
      return true;
    });
    assert.deepEqual(await snapshot(), before);
  }

  await t.test('migration creates no price, credential, operation, or rate seeds', async () => {
    for (const table of tables) {
      const result = await db.query(`SELECT count(*)::integer AS count FROM pda_web2_private.${table}`);
      assert.equal(result.rows[0].count, 0);
    }
    assert.match(migration.trim(), /^BEGIN;/);
    assert.match(migration.trim(), /COMMIT;$/);
    assert.doesNotMatch(migration, /device_pairings|GLOBAL|pgcrypto|DROP\s+.*CASCADE/i);
  });

  await t.test('all private tables have enabled and forced RLS', async () => {
    const result = await db.query(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'pda_web2_private' AND c.relkind = 'r' ORDER BY c.relname`);
    assert.equal(result.rows.length, 4);
    for (const row of result.rows) {
      assert.equal(row.relrowsecurity, true, row.relname);
      assert.equal(row.relforcerowsecurity, true, row.relname);
    }
  });

  await t.test('three narrow definer functions use the fixed search path and trusted owner', async () => {
    const result = await db.query(`SELECT p.proname, p.prosecdef, p.proconfig, r.rolname
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN ('web2_get_price', 'web2_update_price', 'web2_consume_rate')`);
    assert.equal(result.rows.length, 3);
    for (const row of result.rows) {
      assert.equal(row.prosecdef, true);
      assert.deepEqual(row.proconfig, ['search_path=pg_catalog']);
      assert.equal(row.rolname, 'postgres');
    }
  });

  await t.test('anon and authenticated have no private schema, table, or credential access', async () => {
    for (const role of ['anon', 'authenticated']) {
      const schema = await db.query("SELECT has_schema_privilege($1, 'pda_web2_private', 'USAGE') AS allowed", [role]);
      assert.equal(schema.rows[0].allowed, false);
      for (const table of tables) {
        for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
          const acl = await db.query('SELECT has_table_privilege($1, $2, $3) AS allowed', [role, `pda_web2_private.${table}`, privilege]);
          assert.equal(acl.rows[0].allowed, false, `${role}/${table}/${privilege}`);
        }
        await assert.rejects(
          () => asRole(role, () => db.query(`SELECT * FROM pda_web2_private.${table}`)),
          { code: '42501' },
        );
        await assert.rejects(
          () => asRole(role, () => db.query(`INSERT INTO pda_web2_private.${table} DEFAULT VALUES`)),
          { code: '42501' },
        );
      }
    }
  });

  await t.test('PUBLIC cannot execute functions; only intended API roles receive execution', async () => {
    const signatures = [
      'public.web2_get_price()',
      'public.web2_update_price(text,integer,integer,integer,uuid)',
      'public.web2_consume_rate(text,text,text)',
    ];
    for (const signature of signatures) {
      for (const role of ['anon', 'authenticated', 'web2_public_probe']) {
        const acl = await db.query('SELECT has_function_privilege($1, $2, $3) AS allowed', [role, signature, 'EXECUTE']);
        assert.equal(acl.rows[0].allowed, role !== 'web2_public_probe');
      }
    }
    await assert.rejects(() => getPrice('web2_public_probe'), { code: '42501' });
  });

  await t.test('unseeded price reads fail without a silent default', async () => {
    await assert.rejects(() => getPrice(), { code: 'P0002', message: 'price_not_initialized' });
    await failsWithoutChanges(() => update(), '42501', 'unauthorized');
    await assert.rejects(() => rate(), { code: '42501', message: 'unauthorized' });
  });

  await t.test('a valid capability with no price row still fails P0002', async () => {
    await db.query('INSERT INTO pda_web2_private.credentials(singleton_key, capability_sha256) VALUES ($1, $2)', ['main', sha256(capability)]);
    await failsWithoutChanges(() => update(), 'P0002', 'price_not_initialized');
  });

  await t.test('owner-provisioned synthetic price is readable by both API roles', async () => {
    await db.exec("INSERT INTO pda_web2_private.price_config(singleton_key, price, compare_price, revision) VALUES ('main', 50, 99, 1)");
    for (const role of ['anon', 'authenticated']) {
      const value = await getPrice(role);
      assert.deepEqual(Object.keys(value).sort(), ['comparePrice', 'persisted', 'price', 'revision', 'source', 'updatedAt'].sort());
      assert.equal(value.price, 50);
      assert.equal(value.comparePrice, 99);
      assert.equal(value.revision, 1);
      assert.equal(value.source, 'repository');
      assert.equal(value.persisted, true);
      assert.ok(Number.isFinite(Date.parse(value.updatedAt)));
    }
  });

  await t.test('missing, wrong, too-short, and too-long capabilities fail before payload validation', async () => {
    for (const cap of [null, '', 'wrong', 'B'.repeat(42), 'B'.repeat(43), 'B'.repeat(128), 'B'.repeat(129)]) {
      await failsWithoutChanges(() => update({ cap, price: null, compare: null, revision: null, operation: null }), '42501', 'unauthorized');
      await assert.rejects(() => rate(null, null, cap), { code: '42501', message: 'unauthorized' });
    }
  });

  await t.test('invalid prices, comparisons, expected revisions, and operation IDs fail 22023', async () => {
    const invalid = [
      { price: null }, { price: 0 }, { price: -1 }, { price: 100001 },
      { compare: null }, { compare: 59 }, { compare: 100001 },
      { revision: null }, { revision: 0 }, { revision: -1 }, { operation: null },
    ];
    for (const payload of invalid) {
      await failsWithoutChanges(() => update(payload), '22023', 'invalid_price_request');
    }
  });

  const firstOperation = randomUUID();
  let firstReceipt;
  await t.test('one authorized update persists revision 2 and the identical journal receipt', async () => {
    firstReceipt = await update({ operation: firstOperation });
    assert.equal(firstReceipt.success, true);
    assert.equal(firstReceipt.persisted, true);
    assert.equal(firstReceipt.source, 'repository');
    assert.equal(firstReceipt.price, 60);
    assert.equal(firstReceipt.comparePrice, 99);
    assert.equal(firstReceipt.revision, 2);
    assert.equal(firstReceipt.operationId, firstOperation);
    assert.equal(firstReceipt.replayed, false);
    assert.ok(Number.isFinite(Date.parse(firstReceipt.updatedAt)));
    const journal = await db.query('SELECT receipt, request_price, request_compare_price, expected_revision FROM pda_web2_private.price_operations WHERE operation_id = $1', [firstOperation]);
    assert.deepEqual(journal.rows[0], { receipt: firstReceipt, request_price: 60, request_compare_price: 99, expected_revision: 1 });
    const current = await getPrice();
    assert.equal(current.revision, 2);
    assert.equal(current.price, 60);
    assert.equal(current.updatedAt, firstReceipt.updatedAt);
  });

  await t.test('same operation and payload replay the receipt without another write', async () => {
    const before = await snapshot();
    const replay = await update({ operation: firstOperation });
    assert.deepEqual(replay, { ...firstReceipt, replayed: true });
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('operation ID reuse with changed payload fails operation_mismatch', async () => {
    for (const difference of [{ price: 61 }, { compare: 100 }, { revision: 2 }]) {
      await failsWithoutChanges(() => update({ operation: firstOperation, ...difference }), 'P0001', 'operation_mismatch');
    }
  });

  await t.test('stale and future expected revisions fail 40001 without new receipts', async () => {
    for (const revision of [1, 3]) {
      await failsWithoutChanges(() => update({ revision }), '40001', 'revision_conflict');
    }
  });

  await t.test('sequential updates consistently increment revisions and retain original receipts', async () => {
    for (let revision = 2; revision < 12; revision += 1) {
      const receipt = await update({ price: 60 + revision, compare: 100, revision });
      assert.equal(receipt.revision, revision + 1);
      assert.equal(receipt.replayed, false);
      const current = await getPrice();
      assert.equal(current.revision, revision + 1);
      assert.equal(current.price, 60 + revision);
    }
    const before = await snapshot();
    assert.deepEqual(await update({ operation: firstOperation }), { ...firstReceipt, replayed: true });
    assert.deepEqual(await snapshot(), before);
    assert.equal((await getPrice()).revision, 12);
    const count = await db.query('SELECT count(*)::integer AS count FROM pda_web2_private.price_operations');
    assert.equal(count.rows[0].count, 11);
  });

  await t.test('caller rollback removes both a successful price change and its journal entry', async () => {
    const before = await snapshot();
    await db.exec('BEGIN');
    try {
      const result = await db.query('SELECT public.web2_update_price($1, 77, 100, 12, $2) AS value', [capability, randomUUID()]);
      assert.equal(result.rows[0].value.revision, 13);
    } finally {
      await db.exec('ROLLBACK');
    }
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('price bounds accept 1 and 100000 including equal compare prices', async () => {
    const before = await snapshot();
    await db.exec('BEGIN');
    try {
      const low = await db.query('SELECT public.web2_update_price($1, 1, 1, 12, $2) AS value', [capability, randomUUID()]);
      const high = await db.query('SELECT public.web2_update_price($1, 100000, 100000, 13, $2) AS value', [capability, randomUUID()]);
      assert.equal(low.rows[0].value.price, 1);
      assert.equal(high.rows[0].value.price, 100000);
      assert.equal(high.rows[0].value.revision, 14);
    } finally {
      await db.exec('ROLLBACK');
    }
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('maximum integer revision refuses overflow and preserves persisted data', async () => {
    const before = await snapshot();
    await db.exec('BEGIN');
    try {
      await db.exec("UPDATE pda_web2_private.price_config SET revision = 2147483647 WHERE singleton_key = 'main'");
      await assert.rejects(
        () => db.query('SELECT public.web2_update_price($1, 77, 100, 2147483647, $2)', [capability, randomUUID()]),
        { code: '22023', message: 'revision_exhausted' },
      );
    } finally {
      await db.exec('ROLLBACK');
    }
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('rate validation rejects arbitrary scopes and malformed subject hashes', async () => {
    const before = await db.query('SELECT * FROM pda_web2_private.rate_buckets');
    for (const scope of [null, '', 'API', 'arbitrary-key']) {
      await failsWithoutChanges(() => rate(scope), '22023', 'invalid_rate_request');
    }
    for (const subject of [null, '', 'a'.repeat(63), 'a'.repeat(65), 'G'.repeat(64), 'A'.repeat(64), '../private']) {
      await failsWithoutChanges(() => rate('api', subject), '22023', 'invalid_rate_request');
    }
    assert.deepEqual((await db.query('SELECT * FROM pda_web2_private.rate_buckets')).rows, before.rows);
  });

  for (const [scope, limit] of [['api', 100], ['chat', 20], ['admin', 12]]) {
    await t.test(`${scope} fixed five-minute rate boundary allows ${limit} and denies subsequent hits`, async () => {
      const subject = sha256(`boundary-${scope}`);
      // A single server statement exercises all calls sequentially; no claim
      // of simultaneous PostgreSQL sessions is made by this WASM test.
      const results = await asRole('anon', () => db.query(`
        SELECT n, public.web2_consume_rate($1, $2, $3) AS value
        FROM pg_catalog.generate_series(1, $4::integer) AS n ORDER BY n
      `, [capability, scope, subject, limit + 2]));
      for (const { n, value } of results.rows) {
        assert.equal(value.allowed, n <= limit, `${scope} hit ${n}`);
        assert.equal(value.remaining, Math.max(0, limit - n));
        assert.ok(Number.isInteger(value.retryAfter));
        assert.ok(value.retryAfter >= 1 && value.retryAfter <= 300);
      }
      const buckets = await db.query(`SELECT hits,
        EXTRACT(EPOCH FROM window_start)::bigint % 300 AS alignment
        FROM pda_web2_private.rate_buckets WHERE scope = $1 AND subject_hash = $2`, [scope, subject]);
      assert.equal(buckets.rows.length, 1);
      assert.equal(buckets.rows[0].hits, limit + 2);
      assert.equal(Number(buckets.rows[0].alignment), 0);
    });
  }

  await t.test('distinct subjects and scopes have independent rate buckets', async () => {
    const shared = sha256('shared-subject');
    assert.equal((await rate('api', shared)).remaining, 99);
    assert.equal((await rate('chat', shared)).remaining, 19);
    assert.equal((await rate('admin', shared)).remaining, 11);
    assert.equal((await rate('api', sha256('other-subject'))).remaining, 99);
  });

  await t.test('cleanup deletes at most 100 expired rate rows per call and never expires journal evidence', async () => {
    await db.exec("UPDATE pda_web2_private.price_operations SET created_at = clock_timestamp() - INTERVAL '30 days'");
    const businessBefore = await snapshot();
    await db.exec(`INSERT INTO pda_web2_private.rate_buckets(scope, subject_hash, window_start, hits)
      SELECT 'api', encode(sha256(convert_to('expired-' || n::text, 'UTF8')), 'hex'),
        date_bin(INTERVAL '5 minutes', clock_timestamp(), TIMESTAMPTZ '1970-01-01 00:00:00+00') - INTERVAL '1 day', 1
      FROM generate_series(1, 250) AS n`);
    for (const remaining of [150, 50, 0]) {
      await rate('api', sha256('cleanup-probe'));
      const expired = await db.query("SELECT count(*)::integer AS count FROM pda_web2_private.rate_buckets WHERE window_start < clock_timestamp() - INTERVAL '1 hour'");
      assert.equal(expired.rows[0].count, remaining);
      assert.deepEqual(await snapshot(), businessBefore);
    }
    const resetSubject = sha256('expired-1');
    const fresh = await rate('api', resetSubject);
    assert.equal(fresh.allowed, true);
    assert.equal(fresh.remaining, 99);
  });

  await t.test('final persisted price remains unchanged by all rejected writes and rate operations', async () => {
    const value = await getPrice();
    assert.equal(value.price, 71);
    assert.equal(value.comparePrice, 100);
    assert.equal(value.revision, 12);
    assert.equal(value.persisted, true);
    assert.equal(value.source, 'repository');
    const operations = await db.query('SELECT count(*)::integer AS count FROM pda_web2_private.price_operations');
    assert.equal(operations.rows[0].count, 11);
    assert.deepEqual(await update({ operation: firstOperation }), { ...firstReceipt, replayed: true });
  });
});
