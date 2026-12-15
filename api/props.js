const SPORT = "basketball_nba";
const MARKETS = [
  "player_points","player_rebounds","player_assists",
  "player_points_assists","player_points_rebounds",
  "player_points_rebounds_assists","player_rebounds_assists"
];
const LABELS = {
  player_points:"Points", player_rebounds:"Rebounds", player_assists:"Assists",
  player_points_assists:"Points + Assists (PA)",
  player_points_rebounds:"Points + Rebounds (PR)",
  player_points_rebounds_assists:"Points + Rebounds + Assists (PRA)",
  player_rebounds_assists:"Rebounds + Assists (RA)",
  player_threes:"3-Pointers Made", player_points_rebounds_assists:"PRA",
  player_points_rebounds:"Points + Rebounds", player_points_assists:"Points + Assists",
  player_rebounds_assists:"Rebounds + Assists", player_blocks:"Blocks",
  player_steals:"Steals", player_turnovers:"Turnovers"
};
const implied = (price) => price < 0 ? (-price)/((-price)+100) : 100/(price+100);
const decimal = (price) => price > 0 ? 1 + price/100 : 1 + 100/(-price);
const american = (price) => price > 0 ? "+"+price : String(price);

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=21600, stale-while-revalidate=21600");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "GET") return res.status(405).json({ error:"Method not allowed" });
  const key = process.env.ODDS_API_KEY;
  if (!key) return res.status(503).json({ error:"Missing ODDS_API_KEY environment variable. Add it in Vercel and redeploy." });
  try {
    const base = "https://api.the-odds-api.com/v4/sports/"+SPORT;
    const eventsUrl = base+"/events?apiKey="+encodeURIComponent(key)+"&dateFormat=iso";
    const eventsRes = await fetch(eventsUrl);
    const remaining = eventsRes.headers.get("x-requests-remaining");
    if (!eventsRes.ok) {
      const detail = await eventsRes.text();
      return res.status(eventsRes.status).json({ error:"The Odds API events request failed", providerStatus:eventsRes.status, detail:detail.slice(0,500), requestsRemaining:remaining });
    }
    const events = await eventsRes.json();
    const now = Date.now();
    const upcoming = (Array.isArray(events)?events:[])
      .filter(e => e.commence_time && new Date(e.commence_time).getTime() > now - 4*60*60*1000)
      .sort((a,b)=>new Date(a.commence_time)-new Date(b.commence_time))
      .slice(0,2);
    if (!upcoming.length) return res.status(200).json({ status:"no_games", message:"No upcoming or recently started NBA games were returned by the provider.", picks:[], eventsChecked:0, requestsRemaining:remaining, markets:MARKETS });
    const chunks = [];
    for (let i=0;i<upcoming.length;i+=2) chunks.push(upcoming.slice(i,i+2));
    const responses = [];
    for (const chunk of chunks) {
      const batch = await Promise.all(chunk.map(async event => {
        const url = base+"/events/"+encodeURIComponent(event.id)+"/odds?apiKey="+encodeURIComponent(key)+"&regions=us&markets="+encodeURIComponent(MARKETS.join(","))+"&oddsFormat=american&dateFormat=iso";
        const r = await fetch(url);
        const text = await r.text();
        if (!r.ok) return { event, error:{status:r.status, detail:text.slice(0,450)} };
        let data; try { data=JSON.parse(text); } catch { return {event,error:{status:502,detail:"Provider returned invalid JSON"}}; }
        return { event, data, creditsUsed:Number(r.headers.get("x-requests-used")||0), creditsRemaining:r.headers.get("x-requests-remaining") };
      }));
      responses.push(...batch);
    }
    const errors = responses.filter(x=>x.error);    const creditsUsed = responses.reduce((sum,x)=>sum+(x.creditsUsed||0),0);    const remainingValues = responses.map(x=>x.creditsRemaining).filter(x=>x!==null&&x!==undefined).map(Number);    const creditsRemaining = remainingValues.length ? Math.min(...remainingValues) : null;
    const groups = new Map();
    for (const item of responses) {
      if (!item.data) continue;
      const event = item.data;
      for (const book of (event.bookmakers||[])) {
        for (const market of (book.markets||[])) {
          const outcomes = market.outcomes||[];
          const byPlayerLine = new Map();
          for (const o of outcomes) {
            if (!o.description || !Number.isFinite(Number(o.point)) || !["Over","Under"].includes(o.name)) continue;
            const k = [o.description,market.key,o.point].join("|");
            if (!byPlayerLine.has(k)) byPlayerLine.set(k,{player:o.description,market:market.key,line:Number(o.point),over:null,under:null});
            byPlayerLine.get(k)[o.name.toLowerCase()] = Number(o.price);
          }
          for (const p of byPlayerLine.values()) {
            if (!Number.isFinite(p.over)||!Number.isFinite(p.under)) continue;
            const k = [item.event.id,p.player,p.market,p.line].join("|");
            if (!groups.has(k)) groups.set(k,{eventId:item.event.id,matchup:item.event.away_team+" @ "+item.event.home_team,commenceTime:item.event.commence_time,player:p.player,market:p.market,marketLabel:LABELS[p.market]||p.market,line:p.line,books:[]});
            groups.get(k).books.push({book:book.title||book.key,over:p.over,under:p.under,overProb:implied(p.over),underProb:implied(p.under),updated:market.last_update||book.last_update||null});
          }
        }
      }
    }
    const picks=[];
    for (const g of groups.values()) {
      if (g.books.length<2) continue;
      const fairOver = g.books.reduce((s,b)=>s+b.overProb/(b.overProb+b.underProb),0)/g.books.length;
      const fairUnder = 1-fairOver;
      for (const side of ["over","under"]) {
        const best = g.books.reduce((a,b)=>decimal(b[side])>decimal(a[side])?b:a);
        const fair = side==="over"?fairOver:fairUnder;
        const breakEven = implied(best[side]);
        const edge = (fair-breakEven)*100;
        picks.push({
          eventId:g.eventId,matchup:g.matchup,commenceTime:g.commenceTime,
          player:g.player,market:g.market,marketLabel:g.marketLabel,line:g.line,
          side:side.toUpperCase(),bestOdds:american(best[side]),bestBook:best.book,
          breakEvenPct:+(breakEven*100).toFixed(2),marketFairPct:+(fair*100).toFixed(2),
          marketPriceEdge:+edge.toFixed(2),books:g.books.length,
          note:side.toUpperCase()+" was ranked because the best available "+side.toUpperCase()+" price has a lower break-even probability than the average no-vig market consensus by "+edge.toFixed(2)+" percentage points. This is price-shopping value only; no player-stat projection, recent-form trend, injury adjustment or matchup analysis is included."
        });
      }
    }
    picks.sort((a,b)=>b.marketPriceEdge-a.marketPriceEdge);
    const positive = picks.filter(p=>p.marketPriceEdge>0).slice(0,5);
    const shortlist = positive.length?positive:picks.slice(0,5);
    return res.status(200).json({
      status:shortlist.length?"ok":"no_props",
      message:shortlist.length?"Player prop lines from available US-region bookmakers returned for Points, Rebounds, Assists, PA, PR, PRA and RA where supported. These are verified line candidates, not final statistical recommendations: player-form, lineup, injury, pace, spread and defense-vs-position analysis is not yet connected.":"No supported player prop markets were returned by the available US-region bookmakers for the requested games. No odds have been invented.",
      generatedAt:new Date().toISOString(),eventsChecked:upcoming.length,marketsRequested:MARKETS,cacheHours:6,bookmakerRegion:"US",bookmakerFilter:"All available bookmakers in the US region",
      gamesWithProps:responses.filter(x=>x.data && (x.data.bookmakers||[]).length).length,
      requestsRemaining:creditsRemaining,creditsUsed,
      providerErrors:errors.slice(0,3),markets:MARKETS,picks:shortlist
    });
  } catch (e) {
    return res.status(500).json({error:"Unexpected server error while loading NBA props",detail:String(e.message||e)});
  }
};
