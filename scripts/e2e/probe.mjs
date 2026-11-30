// Logs the exact HTTP calls supabase-js makes so the mock can mirror them.
import http from "node:http";
import { createClient } from "@supabase/supabase-js";

const log = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    log.push({ method: req.method, url: req.url, accept: req.headers.accept, prefer: req.headers.prefer, body });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(req.url.includes("rpc") ? "true" : "[]");
  });
});
await new Promise((r) => server.listen(4555, r));

const db = createClient("http://127.0.0.1:4555", "k", { auth: { persistSession: false } });
await db.from("api_keys").select("id, name").eq("key_hash", "abc").maybeSingle();
await db.from("profiles").select("id, role").eq("id", "u1").maybeSingle();
await db.from("upstream_keys").select("id, api_key").eq("is_active", true).in("status", ["healthy", "cooldown"]).order("last_used_at", { ascending: true, nullsFirst: true }).limit(3);
await db.from("usage_logs").insert({ user_id: "u1" });
await db.from("upstream_keys").update({ status: "invalid" }).eq("id", "x");
await db.rpc("check_key_rpm", { p_api_key_id: "k", p_rpm_limit: 3 });
await db.rpc("deduct_user_credits", { p_user_id: "u", p_api_key_id: "k", p_amount: 1 });
console.log(JSON.stringify(log, null, 1));
server.close();
