// ESPN-backed recent NBA player game logs. Real game-by-game rows only.
const SEARCH = "https://site.api.espn.com/apis/search/v2";
const GAMELOG = "https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/";
const clean = s => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();

function collectAthletes(node, out=[]) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const x of node) collectAthletes(x,out); return out; }
  const uid = String(node.uid || node.athlete?.uid || "");
  const uidId = (uid.match(/(?:^|~)a:(\d+)/) || [])[1];
  const id = node.id || node.athlete?.id || uidId;
  const name = node.displayName || node.fullName || node.athlete?.displayName || node.name;
  const type = String(typeof node.type === "string" ? node.type : (node.type?.name || node.type?.type || "")).toLowerCase();
  if (id && name && (type.includes("player") || type.includes("athlete") || uidId || node.athlete || node.position)) {
    out.push({id:String(id),name:String(name)});
  }
  for (const v of Object.values(node)) if (v && typeof v === "object") collectAthletes(v,out);
  return out;
}
function norm(s){return String(s||"").replace(/[^a-z0-9]/gi,"").toUpperCase();}
function asNum(v){
  if(typeof v==="number")return Number.isFinite(v)?v:null;
  if(v===null||v===undefined||v===""||v==="--"||v==="-")return null;
  const m=String(v).match(/^\s*(-?\d+(?:\.\d+)?)/);return m?Number(m[1]):null;
}
function statObject(labels,values){
  const o={};
  (labels||[]).forEach((label,i)=>{o[norm(label)]=values?.[i]??null;});
  return o;
}
function pickStat(o,keys){
  for(const k of keys){const key=norm(k);if(o[key]!==undefined)return o[key];}
  return null;
}
function made(v){
  if(typeof v==="string"&&v.includes("-"))return asNum(v.split("-")[0]);
  return asNum(v);
}
function marketValue(s,market){
  const pts=asNum(pickStat(s,["PTS","POINTS"]));
  const reb=asNum(pickStat(s,["REB","REBOUNDS","TOTALREBOUNDS"]));
  const ast=asNum(pickStat(s,["AST","ASSISTS"]));
  const stl=asNum(pickStat(s,["STL","STEALS"]));
  const blk=asNum(pickStat(s,["BLK","BLOCKS"]));
  const tov=asNum(pickStat(s,["TO","TOV","TURNOVERS"]));
  const threes=made(pickStat(s,["3PT","3PM","FG3M","THREEPOINTFIELDGOALSMADETHREEPOINTFIELDGOALSATTEMPTED"]));
  const k=String(market||"").toLowerCase();
  if(k.includes("fantasy"))return [pts,reb,ast].some(x=>x===null)?null:pts+1.2*reb+1.5*ast+3*(stl||0)+3*(blk||0)-(tov||0);
  if(k.includes("pra"))return [pts,reb,ast].some(x=>x===null)?null:pts+reb+ast;
  if(k.includes("points + rebounds"))return pts===null||reb===null?null:pts+reb;
  if(k.includes("points + assists"))return pts===null||ast===null?null:pts+ast;
  if(k.includes("rebounds + assists"))return reb===null||ast===null?null:reb+ast;
  if(k.includes("3-pointer")||k.includes("3pm"))return threes;
  if(k.includes("rebound")||k==="reb")return reb;
  if(k.includes("assist")||k==="ast")return ast;
  if(k.includes("steal")||k==="stl")return stl;
  if(k.includes("block")||k==="blk")return blk;
  if(k.includes("turnover")||k==="to")return tov;
  if(k.includes("point")||k==="pts")return pts;
  return null;
}
function indexEvents(node,out={}) {
  if(!node||typeof node!=="object")return out;
  if(Array.isArray(node)){for(const item of node)indexEvents(item,out);return out;}
  const id=String(node.eventId||node.id||node.uid||"");
  if(id)out[id]=node;
  for(const value of Object.values(node))if(value&&typeof value==="object")indexEvents(value,out);
  return out;
}
function parseGameRows(payload,market){
  const labels=payload.labels||payload.names||payload.statNames||[];
  const eventMeta=indexEvents(payload.events||{});
  const rows=[];
  for(const season of payload.seasonTypes||[]){
    const seasonName=String(season.displayName||season.name||"").toLowerCase();
    if(seasonName.includes("preseason"))continue;
    for(const category of season.categories||[]){
      for(const row of category.events||[]){
        const id=String(row.eventId||row.id||"");
        const meta=eventMeta[id]||{};
        const stats=statObject(labels,row.stats||[]);
        const value=marketValue(stats,market);
        const date=meta.gameDate||meta.date||row.gameDate||row.date||"";
        if(value===null||!Number.isFinite(value)||!date)continue;
        const opponent=meta.opponent||row.opponent||meta.competitor||row.competitor||{};
        const opponentTeam=opponent.team||opponent;
        const opp=opponent.displayName||opponent.name||opponentTeam.displayName||opponentTeam.name||row.opponentDisplayName||meta.opponentDisplayName||"";
        const teamNames={"Atlanta Hawks":"ATL","Boston Celtics":"BOS","Brooklyn Nets":"BKN","Charlotte Hornets":"CHA","Chicago Bulls":"CHI","Cleveland Cavaliers":"CLE","Dallas Mavericks":"DAL","Denver Nuggets":"DEN","Detroit Pistons":"DET","Golden State Warriors":"GSW","Houston Rockets":"HOU","Indiana Pacers":"IND","LA Clippers":"LAC","Los Angeles Clippers":"LAC","Los Angeles Lakers":"LAL","Memphis Grizzlies":"MEM","Miami Heat":"MIA","Milwaukee Bucks":"MIL","Minnesota Timberwolves":"MIN","New Orleans Pelicans":"NOP","New York Knicks":"NYK","Oklahoma City Thunder":"OKC","Orlando Magic":"ORL","Philadelphia 76ers":"PHI","Phoenix Suns":"PHX","Portland Trail Blazers":"POR","Sacramento Kings":"SAC","San Antonio Spurs":"SAS","Toronto Raptors":"TOR","Utah Jazz":"UTA","Washington Wizards":"WAS"};
        const opponentAbbreviation=String(opponent.abbreviation||opponentTeam.abbreviation||row.opponentAbbreviation||meta.opponentAbbreviation||teamNames[opp]||"").toUpperCase();
        const atVs=String(meta.atVs||row.atVs||meta.homeAway||row.homeAway||"").toLowerCase();
        const homeAway=atVs.includes("@")?"away":atVs.includes("vs")?"home":(meta.homeAway||row.homeAway||"");
        rows.push({date,opponent:opp,opponentAbbreviation,homeAway,value,result:meta.gameResult||row.gameResult||"",gameId:id,stats});
      }
    }
  }
  const unique=[...new Map(rows.map(g=>[g.gameId||g.date,g])).values()];
  return unique.sort((a,b)=>new Date(b.date)-new Date(a.date)).slice(0,10);
}

module.exports = async function handler(req,res){
  res.setHeader("Cache-Control","s-maxage=900, stale-while-revalidate=900");
  res.setHeader("Access-Control-Allow-Origin","*");
  if(req.method!=="GET")return res.status(405).json({error:"Method not allowed"});
  const player=String(req.query?.player||"").trim();
  const market=String(req.query?.market||"Points (PTS)");
  if(!player)return res.status(400).json({error:"Enter a player name."});
  try{
    const sr=await fetch(SEARCH+"?query="+encodeURIComponent(player)+"&limit=15&sport=basketball&league=nba",{headers:{"Accept":"application/json","User-Agent":"Mozilla/5.0"}});
    if(!sr.ok)throw new Error("ESPN player search returned "+sr.status);
    const search=await sr.json();
    const candidates=[...new Map(collectAthletes(search).map(x=>[x.id,x])).values()];
    const exact=candidates.find(x=>clean(x.name)===clean(player));
    const chosen=exact||candidates.find(x=>clean(x.name).includes(clean(player))||clean(player).includes(clean(x.name)));
    if(!chosen)return res.status(404).json({error:"Player not found in ESPN NBA search. Check the full player name.",searchResultCount:candidates.length});
    const gr=await fetch(GAMELOG+encodeURIComponent(chosen.id)+"/gamelog",{headers:{"Accept":"application/json","User-Agent":"Mozilla/5.0"}});
    if(!gr.ok)throw new Error("ESPN game-log request returned "+gr.status);
    const payload=await gr.json();
    const games=parseGameRows(payload,market);
    if(!games.length)return res.status(502).json({error:"ESPN returned no readable completed game rows for this market. No sample data was substituted.",player:chosen.name,availableLabels:payload.labels||payload.names||[]});
    return res.status(200).json({player:chosen.name,playerId:chosen.id,market,source:"ESPN NBA player game log",games,sampleSize:games.length,requestedGames:10,generatedAt:new Date().toISOString()});
  }catch(e){
    return res.status(502).json({error:"Could not load verified ESPN player history.",detail:String(e.message||e)});
  }
};
