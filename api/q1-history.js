// Verified first-quarter player history from BALLDONTLIE NBA player stats.
// period=1 is the first quarter; never substitute full-game totals.
const BASE = "https://api.balldontlie.io/nba/v1";
const clean = s => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

async function getJson(url, key) {
  const r = await fetch(url, { headers: { Authorization: key, Accept: "application/json" } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(body.message || body.error || ("BALLDONTLIE request failed: " + r.status));
    e.status = r.status;
    throw e;
  }
  return body;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=1800, stale-while-revalidate=1800");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const key = process.env.BALLDONTLIE_API_KEY;
  if (!key) return res.status(503).json({ error: "Missing BALLDONTLIE_API_KEY in Vercel Production." });

  const playerName = String(req.query?.player || "").trim();
  const market = String(req.query?.market || "").toLowerCase();
  if (!playerName) return res.status(400).json({ error: "Player name is required." });

  const statKey = market.includes("point") || market === "pts" ? "pts"
    : market.includes("rebound") || market === "reb" ? "reb"
    : market.includes("assist") || market === "ast" ? "ast" : null;
  if (!statKey) return res.status(400).json({ error: "Supported Q1 markets are points, rebounds, and assists." });

  const threshold = statKey === "pts" ? 3 : 1;
  try {
    const searchUrl = BASE + "/players?search=" + encodeURIComponent(playerName) + "&per_page=100";
    const search = await getJson(searchUrl, key);
    const players = Array.isArray(search.data) ? search.data : [];
    const exact = players.find(p => clean(p.first_name + " " + p.last_name) === clean(playerName));
    const selected = exact || players.find(p => clean(p.first_name + " " + p.last_name).includes(clean(playerName)));
    if (!selected) return res.status(404).json({ error: "Player not found in BALLDONTLIE NBA player database.", player: playerName });

    // Query one season at a time: a single NBA season fits within the 100-row page
    // for an individual player, and this avoids relying on undocumented sort order.
    const currentSeason = new Date().getUTCFullYear();
    const loadSeason = async season => {
      const url = BASE + "/stats?player_ids[]=" + selected.id +
        "&period=1&seasons[]=" + season + "&per_page=100";
      const response = await getJson(url, key);
      return (Array.isArray(response.data) ? response.data : []).filter(x =>
        x && x.period === 1 && x.game && x.game.status_state === "final" &&
        x.min !== null && x.min !== undefined && String(x.min).trim() !== "" &&
        Number(x.min) > 0 && Number.isFinite(Number(x[statKey])));
    };
    let allRows = await loadSeason(currentSeason);
    if (allRows.length < 10) allRows = allRows.concat(await loadSeason(currentSeason - 1));
    const rows = [...new Map(allRows.map(x => [x.game?.id, x])).values()]
      .sort((a, b) => new Date(b.game.date) - new Date(a.game.date))
      .slice(0, 10);

    if (!rows.length) return res.status(200).json({
      player: selected.first_name + " " + selected.last_name, playerId: selected.id,
      market: statKey, period: 1, source: "BALLDONTLIE NBA player stats",
      sampleSize: 0, hits: 0, hitRate: null, qualifies: false, threshold,
      games: [], message: "No verified first-quarter appearances with recorded minutes were returned."
    });

    const hits = rows.filter(x => Number(x[statKey]) >= threshold).length;
    const hitRate = hits / rows.length * 100;
    return res.status(200).json({
      player: selected.first_name + " " + selected.last_name, playerId: selected.id,
      market: statKey, period: 1, source: "BALLDONTLIE NBA player stats",
      sampleSize: rows.length, hits, hitRate: Number(hitRate.toFixed(1)),
      threshold, qualifies: rows.length === 10 && hitRate >= 90,
      games: rows.map(x => ({
        date: x.game.date, opponent: x.team?.id === x.game.home_team_id
          ? (x.game.visitor_team?.abbreviation || "") : (x.game.home_team?.abbreviation || ""),
        value: Number(x[statKey]), minutes: x.min, gameId: x.game.id
      })),
      message: rows.length < 10
        ? "Fewer than 10 verified Q1 appearances; not eligible for the 90-100% parlay filter."
        : "Hit rate calculated only from period=1 stats in the 10 most recent completed appearances."
    });
  } catch (e) {
    return res.status(e.status || 502).json({
      error: "Could not load verified first-quarter player history from BALLDONTLIE.",
      detail: String(e.message || e)
    });
  }
};
