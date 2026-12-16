// ESPN-backed recent NBA player game logs. No API key or fabricated sample data.
const SEARCH = "https://site.api.espn.com/apis/search/v2";
const GAMELOG = "https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/";
const clean = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();

function collectAthletes(node, out=[]) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const x of node) collectAthletes(x,out); return out; }
  const type = String(typeof node.type === "string" ? node.type : (node.type?.name || node.type?.type || "")).toLowerCase();
  const id = node.id || node.athlete?.id;
  const name = node.displayName || node.fullName || node.athlete?.displayName;
  if (id && name && (type.includes("athlete") || node.athlete || node.position || node.sport)) {
    out.push({id:String(id),name:String(name),team:node.team?.abbreviation || node.team?.displayName || ""});
  }
  for (const [k,v] of Object.entries(node)) if (v && typeof v === "object") collectAthletes(v,out);
  return out;
}
function getPath(obj, paths) {
  for (const path of paths) {
    let v=obj;
    for (const k of path.split(".")) v=v?.[k];
    if (v !== undefined && v !== null) return v;
  }
}
function flattenEvents(payload) {
  const found=[];
  const add = (arr) => { if (Array.isArray(arr)) for (const e of arr) if (e && typeof e==="object" && (Array.isArray(e.stats)||e.statistics)) found.push(e); };
  add(payload.events);
  for (const season of payload.seasonTypes || []) {
    const seasonName=String(season.name || season.displayName || "").toLowerCase();
    if (seasonName && !seasonName.includes("regular")) continue;
    for (const category of season.categories || []) add(category.events);
  }
  if (!found.length) {
    const walk=(n)=>{ if(!n||typeof n!=="object")return;if(Array.isArray(n)){for(const x of n)walk(x);return;}
      if(Array.isArray(n.stats) && (n.date || n.event || n.opponent)) found.push(n);
      for(const v of Object.values(n))if(v&&typeof v==="object")walk(v);
    }; walk(payload);
  }
  const seen=new Set();
  return found.filter(e=>{const id=String(e.id||e.eventId||e.date||"");if(!id||seen.has(id))return false;seen.add(id);return true;});
}
function num(v) {
  if (typeof v==="number") return Number.isFinite(v)?v:null;
  if (v===null || v===undefined || v==="" || v==="--" || v==="-") return null;
  const m=String(v).match(/^\s*(-?\d+(?:\.\d+)?)/);
  return m?Number(m[1]):null;
}
function statMap(event,names) {
  const map={};
  if (Array.isArray(event.stats)) names.forEach((n,i)=>{map[String(n).toUpperCase()]=event.stats[i];});
  else if (event.statistics && typeof event.statistics==="object") Object.assign(map,event.statistics);
  return map;
}
function read(map, aliases) {
  for (const a of aliases) if (map[a]!==undefined) return map[a];
  return null;
}
function marketValue(m, market) {
  const pts=num(read(m,["PTS","POINTS"])), reb=num(read(m,["REB","REBOUNDS"])), ast=num(read(m,["AST","ASSISTS"]));
  const stl=num(read(m,["STL","STEALS"])), blk=num(read(m,["BLK","BLOCKS"])), tov=num(read(m,["TO","TOV","TURNOVERS"]));
  const key=String(market||"").toLowerCase();
  if (key.includes("fantasy")) return pts===null||reb===null||ast===null?null:pts+1.2*reb+1.5*ast+3*(stl||0)+3*(blk||0)-(tov||0);
  if (key.includes("pra")) return pts===null||reb===null||ast===null?null:pts+reb+ast;
  if (key.includes("points + rebounds") || key==="pr") return pts===null||reb===null?null:pts+reb;
  if (key.includes("points + assists") || key==="pa") return pts===null||ast===null?null:pts+ast;
  if (key.includes("rebounds + assists") || key==="ra") return reb===null||ast===null?null:reb+ast;
  if (key.includes("3-pointer") || key.includes("3pm")) {
    const raw=read(m,["3PT","3PM","FG3M","THREE POINT FIELD GOALS MADE"]);
    if (typeof raw==="string" && raw.includes("-")) return num(raw.split("-")[0]);
    return num(raw);
  }
  if (key.includes("rebound") || key==="reb") return reb;
  if (key.includes("assist") || key==="ast") return ast;
  if (key.includes("steal") || key==="stl") return stl;
  if (key.includes("block") || key==="blk") return blk;
  if (key.includes("turnover") || key==="to") return tov;
  if (key.includes("point") || key==="pts") return pts;
  return null;
}

module.exports = async function handler(req,res) {
  res.setHeader("Cache-Control","s-maxage=900, stale-while-revalidate=900");
  res.setHeader("Access-Control-Allow-Origin","*");
  if (req.method!=="GET") return res.status(405).json({error:"Method not allowed"});
  const player=String(req.query?.player||"").trim();
  const market=String(req.query?.market||"Points (PTS)");
  if (!player) return res.status(400).json({error:"Enter a player name."});
  try {
    const searchUrl=SEARCH+"?query="+encodeURIComponent(player)+"&limit=15&sport=basketball&league=nba";
    const sr=await fetch(searchUrl,{headers:{"Accept":"application/json"}});
    if(!sr.ok) throw new Error("ESPN player search returned "+sr.status);
    const search=await sr.json();
    const candidates=collectAthletes(search);
    const unique=[...new Map(candidates.map(x=>[x.id,x])).values()];
    const exact=unique.find(x=>clean(x.name)===clean(player));
    const chosen=exact || unique.find(x=>clean(x.name).includes(clean(player)) || clean(player).includes(clean(x.name)));
    if(!chosen) return res.status(404).json({error:"Player not found in ESPN NBA search. Check the spelling and try the full player name."});
    const gr=await fetch(GAMELOG+encodeURIComponent(chosen.id)+"/gamelog",{headers:{"Accept":"application/json"}});
    if(!gr.ok) throw new Error("ESPN game-log request returned "+gr.status);
    const payload=await gr.json();
    const names=payload.names || payload.labels || payload.statistics?.names || [];
    const events=flattenEvents(payload).map(e=>{
      const stats=statMap(e,names), value=marketValue(stats,market);
      const opponent=getPath(e,["opponent.displayName","opponent.name","opponent.team.displayName","opponent.abbreviation"]) || e.opponentName || e.opponent;
      const date=e.date || e.event?.date || "";
      const homeAway=e.homeAway || e.event?.homeAway || "";
      const result=e.gameResult || e.result || "";
      return {date,opponent:typeof opponent==="string"?opponent:(opponent?.displayName||opponent?.name||"Opponent unavailable"),homeAway,value,result,gameId:e.id||e.eventId||null,stats};
    }).filter(x=>x.value!==null && Number.isFinite(x.value) && x.date).sort((a,b)=>new Date(b.date)-new Date(a.date)).slice(0,5);
    if(!events.length) return res.status(502).json({error:"ESPN returned a player record, but no readable completed game-log rows for this market. No sample data was substituted.",player:chosen.name,availableStatLabels:names});
    return res.status(200).json({player:chosen.name,playerId:chosen.id,market,source:"ESPN NBA player game log",games:events,sampleSize:events.length,generatedAt:new Date().toISOString()});
  } catch(e) {
    return res.status(502).json({error:"Could not load verified ESPN player history.",detail:String(e.message||e)});
  }
};
