const SPORT = "basketball_nba";
const MARKETS = [
  "player_points","player_rebounds","player_assists",
  "player_points_assists","player_points_rebounds",
  "player_points_rebounds_assists","player_rebounds_assists"
];
const LABELS = {
  player_points:"Points (PTS)", player_rebounds:"Rebounds (REB)", player_assists:"Assists (AST)",
  player_points_assists:"Points + Assists (PA)",
  player_points_rebounds:"Points + Rebounds (PR)",
  player_points_rebounds_assists:"Points + Rebounds + Assists (PRA)",
  player_rebounds_assists:"Rebounds + Assists (RA)"
};
const implied = (price) => price < 0 ? (-price)/((-price)+100) : 100/(price+100);
const decimal = (price) => price > 0 ? 1 + price/100 : 1 + 100/(-price);
const american = (price) => price > 0 ? "+"+price : String(price);

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=300");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "GET") return res.status(405).json({ error:"Method not allowed" });

  // Accept the new variable names and the old name so the key can be moved
  // in Vercel without breaking deployments during the transition.
  const key = process.env.PROPLINE_API_KEY || process.env.PROP_LINE_API_KEY || process.env.ODDS_API_KEY;
  if (!key) return res.status(503).json({ error:"Missing PropLine API key. Add PROPLINE_API_KEY in Vercel and redeploy." });

  try {
    // PropLine bulk odds returns the full NBA slate and requested player props
    // in one request, which conserves the Free plan's daily request allowance.
    const url = "https://api.prop-line.com/v1/sports/"+SPORT+"/odds?markets="+encodeURIComponent(MARKETS.join(","));
    const oddsRes = await fetch(url, { headers:{ "X-API-Key":key, "Accept":"application/json" } });
    const remaining = oddsRes.headers.get("x-daily-remaining") || oddsRes.headers.get("ratelimit-remaining") || oddsRes.headers.get("x-ratelimit-remaining");
    const used = oddsRes.headers.get("x-daily-used") || null;
    if (!oddsRes.ok) {
      const detail = await oddsRes.text();
      let parsed; try { parsed=JSON.parse(detail); } catch {}
      return res.status(oddsRes.status).json({
        error:"PropLine NBA odds request failed",
        provider:"PropLine",
        providerStatus:oddsRes.status,
        detail:parsed || detail.slice(0,700),
        requestsRemaining:remaining,
        requestsUsed:used
      });
    }

    const payload = await oddsRes.json();
    const events = Array.isArray(payload) ? payload : (Array.isArray(payload.events) ? payload.events : []);
    const now = Date.now();
    const upcoming = events
      .filter(e => e && e.commence_time && new Date(e.commence_time).getTime() > now - 4*60*60*1000)
      .sort((a,b)=>new Date(a.commence_time)-new Date(b.commence_time));

    if (!upcoming.length) return res.status(200).json({
      status:"no_games",
      message:"PropLine returned no upcoming or recently started NBA games.",
      provider:"PropLine", picks:[], eventsChecked:0,
      requestsRemaining:remaining, requestsUsed:used, markets:MARKETS
    });

    const groups = new Map();
    for (const event of upcoming) {
      for (const book of (event.bookmakers||[])) {
        // Prefer 1XBET when available, but allow other real bookmakers as fallback.
        // PrizePicks synthetic prices are excluded from sportsbook comparisons.
        if (book.key === "prizepicks") continue;
        for (const market of (book.markets||[])) {
          if (!MARKETS.includes(market.key)) continue;
          const byPlayerLine = new Map();
          for (const o of (market.outcomes||[])) {
            if (!o.description || !Number.isFinite(Number(o.point)) || !["Over","Under"].includes(o.name) || !Number.isFinite(Number(o.price))) continue;
            const k=[o.description,market.key,o.point].join("|");
            if (!byPlayerLine.has(k)) byPlayerLine.set(k,{player:o.description,market:market.key,line:Number(o.point),over:null,under:null});
            byPlayerLine.get(k)[o.name.toLowerCase()]=Number(o.price);
          }
          for (const p of byPlayerLine.values()) {
            if (!Number.isFinite(p.over)||!Number.isFinite(p.under)) continue;
            const k=[event.id,p.player,p.market,p.line].join("|");
            if (!groups.has(k)) groups.set(k,{
              eventId:event.id,matchup:event.away_team+" @ "+event.home_team,
              commenceTime:event.commence_time,player:p.player,market:p.market,
              marketLabel:LABELS[p.market]||p.market,line:p.line,books:[]
            });
            groups.get(k).books.push({
              book:book.title||book.key,bookKey:book.key,over:p.over,under:p.under,
              overProb:implied(p.over),underProb:implied(p.under),
              updated:market.last_update||book.last_update||null
            });
          }
        }
      }
    }

    const oneXBetBookCount=upcoming.reduce((n,e)=>n+(e.bookmakers||[]).filter(b=>/^(onexbet|1xbet)$/i.test(String(b.key||""))).length,0);
    const oneXBetPlayerPropCount=upcoming.reduce((n,e)=>n+(e.bookmakers||[]).filter(b=>/^(onexbet|1xbet)$/i.test(String(b.key||""))).reduce((m,b)=>m+(b.markets||[]).filter(x=>MARKETS.includes(x.key)).length,0),0);
    // Trap filter: require two DISTINCT books on the same exact line, then
    // compare that line with the most-supported line for this player/market/game.
    // A lone outlier (e.g. 0.5 AST while other books show 2.5 AST) is rejected.
    const byPlayerMarket = new Map();
    for (const g of groups.values()) {
      const key=[g.eventId,g.player.toLowerCase().replace(/\s+/g," ").trim(),g.market].join("|");
      if (!byPlayerMarket.has(key)) byPlayerMarket.set(key,[]);
      byPlayerMarket.get(key).push(g);
    }
    const picks=[];
    let rejectedTrapLines=0, rejectedLowBookLines=0;
    for (const alternatives of byPlayerMarket.values()) {
      const lineBookCounts=alternatives.map(g=>({
        g,
        uniqueBooks:new Set(g.books.map(b=>String(b.book||"").toLowerCase())).size
      }));
      const supported=lineBookCounts.filter(x=>x.uniqueBooks>=2);
      rejectedLowBookLines += lineBookCounts.filter(x=>x.uniqueBooks<2).length;
      if (!supported.length) continue;
      // Most widely supported line is the market's reference line.
      supported.sort((a,b)=>b.uniqueBooks-a.uniqueBooks);
      if (supported.length>1 && supported[0].uniqueBooks===supported[1].uniqueBooks &&
          Math.abs(supported[0].g.line-supported[1].g.line)>0.5) {
        rejectedTrapLines += supported.length;
        continue; // conflicting equally-supported lines: reject rather than guess
      }
      const consensusLine=supported[0].g.line;
      for (const item of supported) {
        const g=item.g;
        if (Math.abs(g.line-consensusLine)>0.5) { rejectedTrapLines++; continue; }
        // Keep only the consensus line; don't allow a minority alternate line
        // to sneak through when the main line is clearly established.
        if (g.line!==consensusLine) { rejectedTrapLines++; continue; }
        const booksByName=new Map();
        for (const b of g.books) booksByName.set(String(b.book||"").toLowerCase(),b);
        const books=[...booksByName.values()];
        if (books.length<2) continue;
        const fairOver=books.reduce((sum,b)=>sum+b.overProb/(b.overProb+b.underProb),0)/books.length;
        const fairUnder=1-fairOver;
        for (const side of ["over","under"]) {
          const best=books.reduce((a,b)=>decimal(b[side])>decimal(a[side])?b:a);
          const fair=side==="over"?fairOver:fairUnder;
          const breakEven=implied(best[side]);
          const edge=(fair-breakEven)*100;
          picks.push({
            eventId:g.eventId,matchup:g.matchup,commenceTime:g.commenceTime,
            player:g.player,market:g.market,marketLabel:g.marketLabel,line:g.line,
            side:side.toUpperCase(),bestOdds:american(best[side]),bestBook:best.book,
            breakEvenPct:+(breakEven*100).toFixed(2),marketFairPct:+(fair*100).toFixed(2),
            marketPriceEdge:+edge.toFixed(2),books:books.length,booksList:books.map(b=>({book:b.book,bookKey:b.bookKey})),
            lineValidation:"CONSENSUS_LINE",
            note:"Line passed cross-book validation: "+books.length+" distinct books agree on "+g.line+". This is still only odds/line validation, NOT a player hit probability. Player logs, minutes, injuries, starters, pace, spread and Defense-vs-Position are not connected."
          });
        }
      }
    }
    // Rank 1XBET-backed picks first; other bookmakers remain eligible as fallback.
    // A 1XBET-backed line is one actually returned by the provider, not inferred availability.
    const has1XBet = (pick) => (pick.booksList||[]).some(b => /1xbet|onexbet/i.test(String(b.bookKey||"")+" "+String(b.book||"")));
    picks.sort((a,b)=>(Number(has1XBet(b))-Number(has1XBet(a))) || (b.marketPriceEdge-a.marketPriceEdge));
    // Balanced shortlist: cap either side at 3 of 5 when enough
    // positive-edge candidates exist on both sides. Never invent a pick:
    // if one side has no positive edge, return fewer candidates instead.
    const positive=picks.filter(p=>p.marketPriceEdge>0);
    const over=positive.filter(p=>p.side==="OVER");
    const under=positive.filter(p=>p.side==="UNDER");
    const shortlist=[];
    const addSide=(arr,limit)=>{ for (const p of arr) { if (shortlist.length>=5 || shortlist.filter(x=>x.side===p.side).length>=limit) continue; if (!shortlist.some(x=>x.eventId===p.eventId&&x.player===p.player&&x.market===p.market&&x.line===p.line&&x.side===p.side)) shortlist.push(p); } };
    // Take the strongest from each side first, then fill remaining slots
    // from the global ranking while retaining the 3-per-side ceiling.
    addSide(over,3);
    addSide(under,3);
    for (const p of positive) {
      if (shortlist.length>=5) break;
      if (shortlist.filter(x=>x.side===p.side).length<3 &&
          !shortlist.some(x=>x.eventId===p.eventId&&x.player===p.player&&x.market===p.market&&x.line===p.line&&x.side===p.side)) shortlist.push(p);
    }
    return res.status(200).json({
      status:shortlist.length?"ok":"no_props",
      message:shortlist.length
        ?"PropLine returned cross-book-validated line candidates only. Trap filter rejected unsupported/outlier lines. No statistically validated recommendations are issued because player game logs, minutes, injuries, starters, pace, spread and opponent Defense-vs-Position feeds are not connected."
        :"PropLine returned NBA games but no supported two-sided player-prop lines across at least two bookmakers for the requested markets.",
      provider:"PropLine",generatedAt:new Date().toISOString(),
      eventsChecked:upcoming.length,marketsRequested:MARKETS,
      topPick:null,
      trapFilter:{enabled:true,rejectedOutlierLines:rejectedTrapLines,rejectedLinesWithFewerThanTwoBooks:rejectedLowBookLines},
      rankingBasis:"market_price_edge",
      statisticalRecommendationReady:false,
      statisticalRecommendationMessage:"Not enough verified player-performance and matchup data to estimate hit probability. Do not treat marketFairPct as a hit probability.",
      oneXBetBookCount,oneXBetPlayerPropCount,
      oneXBetStatus:oneXBetPlayerPropCount>0?"1XBET player-prop markets returned by PropLine.":"PropLine did not return 1XBET NBA player-prop markets; its published coverage currently lists 1XBet NBA game lines only.",
      cacheSeconds:300,bookmakerFilter:"All available bookmakers; 1XBET prioritized when returned",
      gamesWithProps:upcoming.filter(e=>(e.bookmakers||[]).some(b=>(b.markets||[]).length)).length,
      requestsRemaining:remaining,requestsUsed:used,
      missingMarkets:oddsRes.headers.get("x-propline-missing-markets"),
      picks:shortlist
    });
  } catch(e) {
    return res.status(500).json({error:"Unexpected server error while loading PropLine NBA props",detail:String(e.message||e)});
  }
};
