// Minimal PostgREST-compatible mock over in-memory Postgres (PGlite) so the
// gateway routes can be exercised end to end without a Supabase project.
import http from "node:http";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const schema = readFileSync(new URL("../../supabase/schema.sql", import.meta.url), "utf8");
const db = new PGlite();

await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
  end $$;
`);
await db.exec(schema);

const ident = (name) => `"${name.replace(/"/g, '""')}"`;
const value = (raw) => raw.replace(/^eq\./, "");
const json = (res, code, body) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
};

function parseWhere(params, offset = 0) {
  const clauses = [];
  const args = [];
  for (const [key, val] of params) {
    if (["select", "order", "limit", "offset"].includes(key)) continue;
    const col = ident(key);
    if (val.startsWith("in.(")) {
      const items = val.slice(4, -1).split(",").filter(Boolean);
      const placeholders = items.map((item) => {
        args.push(item);
        return `$${offset + args.length}`;
      });
      // Let Postgres infer each parameter type (including UUID) from the column.
      clauses.push(items.length ? `${col} in (${placeholders.join(",")})` : "false");
    } else if (val.startsWith("eq.")) {
      args.push(val.slice(3));
      clauses.push(`${col} = $${offset + args.length}`);
    } else if (val.startsWith("gte.")) {
      args.push(val.slice(4));
      clauses.push(`${col} >= $${offset + args.length}`);
    }
  }
  return { where: clauses.length ? `where ${clauses.join(" and ")}` : "", args };
}

function buildSelect(params, table) {
  // shortcut: only the upstream -> provider embed is supported; expand for new route joins.
  let providerSelect;
  const select = (params.get("select") || "*").replace(
    /provider:providers\s*\(([^)]+)\)/g,
    (_, columns) => {
      if (table !== "upstream_keys") throw new Error("unsupported provider embed");
      const fields = columns.split(",").map((c) => c.trim());
      providerSelect = `(select jsonb_build_object(${fields.map((c) => `'${c.replace(/'/g, "''")}', p.${ident(c)}`).join(", ")}) from providers p where p.id = upstream_keys.provider_id) as provider`;
      return "__provider_embed__";
    },
  );
  const cols = select.split(",").map((c) => {
    const col = c.trim();
    return col === "__provider_embed__" ? providerSelect : col === "*" ? "*" : ident(col);
  }).join(", ");
  const { where, args } = parseWhere([...params].filter(([k]) => k !== "select"));
  let sql = `select ${cols} from ${ident(table)} ${where}`;
  if (params.get("order")) {
    const [col, dir, nulls] = params.get("order").split(".");
    sql += ` order by ${ident(col)} ${dir === "desc" ? "desc" : "asc"}`;
    if (nulls === "nullsfirst") sql += " nulls first";
    if (nulls === "nullslast") sql += " nulls last";
  }
  sql += ` limit ${Math.min(Number(params.get("limit")) || 1000, 1000)}`;
  sql += ` offset ${Number(params.get("offset")) || 0}`;
  return { sql, args };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    try {
      const body = raw ? JSON.parse(raw) : null;
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts[2] === "sql") {
        const { rows } = await db.query(body.sql, body.params ?? []);
        return json(res, 200, rows);
      }
      const table = parts[2];
      const rpc = parts[2] === "rpc" ? parts[3] : null;

      if (rpc) {
        const keys = Object.keys(body ?? {});
        const args = keys.map((key, i) => `${ident(key)} => $${i + 1}`);
        const { rows } = await db.query(
          `select * from public.${ident(rpc)}(${args.join(",")})`,
          keys.map((k) => body[k]),
        );
        // Scalar RPCs return one value; RETURNS TABLE/SETOF stays an array of rows.
        const { rows: functions } = await db.query(
          `select proretset from pg_proc where oid = $1::regproc`,
          [`public.${rpc}`],
        );
        return json(res, 200, functions[0].proretset ? rows : Object.values(rows[0] ?? {})[0] ?? null);
      }

      if (req.method === "GET") {
        const { sql, args } = buildSelect(url.searchParams, table);
        const { rows } = await db.query(sql, args);
        return json(res, 200, rows);
      }

      if (req.method === "POST") {
        const rowsIn = Array.isArray(body) ? body : [body];
        const conflict = url.searchParams.get("on_conflict");
        const inserted = [];
        for (const row of rowsIn) {
          const cols = Object.keys(row);
          let sql = `insert into ${ident(table)} (${cols.map(ident).join(",")})
             values (${cols.map((_, i) => `$${i + 1}`).join(",")})`;
          if (conflict) {
            const targets = conflict.split(",").map((c) => c.trim());
            const updates = cols.filter((c) => !targets.includes(c));
            sql += ` on conflict (${targets.map(ident).join(",")}) `;
            sql += updates.length
              ? `do update set ${updates.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(", ")}`
              : "do nothing";
          }
          const { rows } = await db.query(`${sql} returning *`, cols.map((c) => row[c]));
          inserted.push(...rows);
        }
        return json(res, 201, inserted);
      }

      if (req.method === "PATCH") {
        const cols = Object.keys(body);
        const sets = cols.map((c, i) => `${ident(c)} = $${i + 1}`);
        const { where, args } = parseWhere([...url.searchParams], cols.length);
        const { rows } = await db.query(
          `update ${ident(table)} set ${sets.join(", ")} ${where} returning *`,
          [...cols.map((c) => body[c]), ...args],
        );
        return json(res, 200, rows);
      }

      if (req.method === "DELETE") {
        const { where, args } = parseWhere([...url.searchParams]);
        const { rows } = await db.query(
          `delete from ${ident(table)} ${where} returning *`,
          args,
        );
        const wantsRows = url.searchParams.has("select");
        return wantsRows ? json(res, 200, rows) : json(res, 204);
      }

      return json(res, 404, { message: "unsupported" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = message.includes("duplicate key") ? "23505" : "400";
      return json(res, 400, { message, code });
    }
  });
});

const port = Number(process.argv[2] || 4556);
server.listen(port, () => console.log(`mock supabase on :${port}`));

export { db };
