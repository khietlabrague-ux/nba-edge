// PropLine-backed first-quarter player history.
// The provider documents period-specific stat keys (for example period_q1:points).
// If Q1 fields are absent, fail closed: never substitute full-game totals.
const BASE = "https://api.prop-line.com/v1/sports/basketball_nba";
const clean = s => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

async function getJson(url, key) {
  const r = await fetch(url, { headers: { "X-API-Key": key, Accept: "application/json" } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(body.detail || body.message || body.error || ("PropLine request failed: " + r.status));
    e.status = r.status;
    throw e;
  }
  return body;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=1800, stale-while-revalidate=1800");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const key = process.env.PROPLINE_API_KEY || process.env.PROP_LINE_API_KEY;
  if (!key) return res.status(503).json({ error: "Missing PROPLINE_API_KEY in Vercel Production." });

  const playerName = String(req.query?.player || "").trim();
  const market = String(req.query?.market || "").toLowerCase();
  const statKey = market.includes("point") || market === "pts" ? "points"
    : market.includes("rebound") || market === "reb" ? "rebounds"
    : market.includes("assist") || market === "ast" ? "assists" : null;
  if (!playerName) return res.status(400).json({ error: "Player name is required." });
  if (!statKey) return res.status(400).json({ error: "Supported Q1 markets are points, rebounds, and assists." });

  const threshold = statKey === "points" ? 3 : 1;
  try {
    const search = await getJson(BASE + "/players?search=" + encodeURIComponent(playerName) + "&limit=100", key);
    const players = Array.isArray(search.players) ? search.players : [];
    const exact = players.find(p => clean(p.name) === clean(playerName));
    const chosen = exact || players.find(p => (p.known_names || []).some(n => clean(n) === clean(playerName)))
      || players.find(p => clean(p.name).includes(clean(playerName)));
    if (!chosen?.player_id) return res.status(404).json({
      error: "Player not found in PropLine's verified NBA player index.",
      player: playerName, searchResultCount: players.length
    });

    const log = await getJson(BASE + "/players/" + encodeURIComponent(chosen.player_id) +
      "/games?limit=20&season_type=regular", key);
    const games = Array.isArray(log.games) ? log.games : [];
    const rows = games
      .filter(g => g && g.status === "final" && g.stats && typeof g.stats === "object")
      .sort((a, b) => new Date(b.commence_time) - new Date(a.commence_time))
      .map(g => {
        const stats = g.stats;
        const q1 = Number(stats["period_q1:" + statKey]);
        const minutes = Number(stats.minutes);
        return { game: g, q1, minutes };
      })
      .filter(x => Number.isFinite(x.q1) && Number.isFinite(x.minutes) && x.minutes > 0)
      .slice(0, 10);

    if (!rows.length) return res.status(502).json({
      player: chosen.name, playerId: chosen.player_id, market: statKey, period: "q1",
      source: "PropLine official-box-score stats",
      error: "PropLine did not return readable period_q1 stats for this player. No full-game data was substituted.",
      qualifies: false, sampleSize: 0, games: []
    });

    const hits = rows.filter(x => x.q1 >= threshold).length;
    const hitRate = hits / rows.length * 100;
    return res.status(200).json({
      player: chosen.name, playerId: chosen.player_id, market: statKey, period: "q1",
      source: "PropLine official-box-score stats",
      sampleSize: rows.length, hits, hitRate: Number(hitRate.toFixed(1)),
      threshold, qualifies: rows.length === 10 && hitRate >= 90 && hitRate <= 100,
      games: rows.map(x => ({
        date: x.game.commence_time, opponent: x.game.opponent || "",
        value: x.q1, minutes: x.minutes, eventId: x.game.event_id
      })),
      message: rows.length < 10
        ? "Fewer than 10 verified Q1 appearances; not eligible for the 90-100% parlay filter."
        : "Hit rate uses only period_q1 values from the 10 most recent completed regular-season appearances."
    });
  } catch (e) {
    return res.status(e.status || 502).json({
      error: "Could not load verified first-quarter player history from PropLine.",
      detail: String(e.message || e)
    });
  }
};
