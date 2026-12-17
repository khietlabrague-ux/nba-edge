const crypto = require("crypto");

const TABLE = "shurzy_pick_history";
const allowed = new Set(["pending", "win", "loss", "push"]);
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function rowToPick(r) {
  return {
    id: r.id, date: r.created_at, player: r.player, market: r.market,
    line: r.line, side: r.side, odds: r.odds, book: r.bookmaker,
    matchup: r.matchup, rank: r.rank, isTop1: r.rank === 1,
    status: r.status, settledAt: r.settled_at || null
  };
}
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin");
  const origin = req.headers.origin || "";
  const site = process.env.SITE_ORIGIN || "https://nba-edge-eta.vercel.app";
  if (origin && origin !== site) return res.status(403).json({ error: "Origin not allowed" });
  res.setHeader("Access-Control-Allow-Origin", site);
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!["GET", "POST", "PATCH", "DELETE"].includes(req.method)) return res.status(405).json({ error: "Method not allowed" });

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const password = process.env.SHURZY_HISTORY_PASSWORD;
  if (!url || !key || !password) return res.status(503).json({ error: "History database is not fully configured." });
  const auth = String(req.headers.authorization || "").replace(/^Bearer\\s+/i, "");
  if (!safeEqual(auth, password)) return res.status(401).json({ error: "Unlock history with your private history password." });

  const endpoint = url.replace(/\\/$/, "") + "/rest/v1/" + TABLE;
  const headers = { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
  try {
    if (req.method === "GET") {
      const r = await fetch(endpoint + "?select=*&order=created_at.desc&limit=1000", { headers });
      const data = await r.json();
      if (!r.ok) return res.status(502).json({ error: "Could not read history database.", detail: data.message || data });
      return res.status(200).json({ picks: data.map(rowToPick) });
    }
    if (req.method === "POST") {
      const p = req.body || {};
      if (!p.id || !p.player || !p.market || !["OVER", "UNDER"].includes(p.side) || !Number.isFinite(Number(p.line)) || !Number.isInteger(Number(p.rank)) || Number(p.rank) < 1 || Number(p.rank) > 5) {
        return res.status(400).json({ error: "Invalid pick record." });
      }
      const row = {
        id: String(p.id), created_at: p.date || new Date().toISOString(),
        player: String(p.player).slice(0,120), market: String(p.market).slice(0,80),
        line: Number(p.line), side: p.side, odds: String(p.odds || "").slice(0,30),
        bookmaker: String(p.book || "").slice(0,80), matchup: String(p.matchup || "").slice(0,120),
        rank: Number(p.rank), status: "pending", source: "SHURZY"
      };
      const r = await fetch(endpoint, { method: "POST", headers: { ...headers, Prefer: "return=representation" }, body: JSON.stringify(row) });
      const data = await r.json();
      if (!r.ok) return res.status(r.status === 409 ? 409 : 502).json({ error: "Could not save pick.", detail: data.message || data });
      return res.status(201).json({ pick: rowToPick(data[0]) });
    }
    const id = String((req.body || {}).id || req.query?.id || "");
    if (req.method === "PATCH") {
      const status = String((req.body || {}).status || "");
      if (!id || !allowed.has(status)) return res.status(400).json({ error: "Valid pick id and result are required." });
      const r = await fetch(endpoint + "?id=eq." + encodeURIComponent(id), { method: "PATCH", headers: { ...headers, Prefer: "return=representation" }, body: JSON.stringify({ status, settled_at: status === "pending" ? null : new Date().toISOString() }) });
      const data = await r.json();
      if (!r.ok) return res.status(502).json({ error: "Could not update pick.", detail: data.message || data });
      if (!data.length) return res.status(404).json({ error: "Pick not found." });
      return res.status(200).json({ pick: rowToPick(data[0]) });
    }
    if (req.method === "DELETE") {
      const r = await fetch(endpoint + "?id=not.is.null", { method: "DELETE", headers });
      if (!r.ok) { const data = await r.json(); return res.status(502).json({ error: "Could not clear history.", detail: data.message || data }); }
      return res.status(200).json({ ok: true });
    }
  } catch (e) {
    return res.status(502).json({ error: "History database request failed.", detail: String(e.message || e) });
  }
};
