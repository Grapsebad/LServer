"use strict";
const http=require("node:http"),crypto=require("node:crypto"),fs=require("node:fs"),path=require("node:path");
const {LaterisCore:C}=require("./core.js");
const ALPHABET="23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const tokenRE=/^[0-9a-f]{32,64}$/;
const codeRE=/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const randomCode=()=>Array.from({length:8},()=>ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
const fail=(code,message)=>Object.assign(new Error(message),{code});
function createService(options={}){
 const instance=crypto.randomUUID(),rooms=new Map(),created=new Map(),limits=new Map();
 const pollMs=options.pollMs??20000,leaseMs=options.leaseMs??45000,waitingMs=options.waitingMs??10*60000,idleMs=options.idleMs??30*60000,finishedMs=options.finishedMs??10*60000,maxRooms=options.maxRooms??32,maxPlaying=options.maxPlaying??16,maxBoardBytes=options.maxBoardBytes??128*1024*1024;
 const maxSpectators=options.maxSpectators??10,maxWatching=options.maxWatching??48;
 const now=options.now||Date.now;
 const roomById=id=>typeof id==="string"?[...rooms.values()].find(r=>r.id===id):null;
 const watcherCount=()=>[...rooms.values()].reduce((n,r)=>n+r.watchers.size,0);
 const nameOf=s=>typeof s==="string"?Array.from(s.replace(/[\p{Cc}\p{Cf}]/gu," ").trim()).slice(0,40).join(""):"";
 let html=null;try{html=fs.readFileSync(path.join(__dirname,"index.html"));}catch{}
 const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
 function send(res,status,data){if(res.destroyed||res.writableEnded)return;res.writeHead(status,{...headers,"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify({...data,instance,protocol:1}));}
 function snapshot(r,seat){
  return {room:seat===null?null:r.code,id:r.id,created:r.created,revision:r.revision,settings:r.settings,seat,spectators:r.watchers.size,spectatorLimit:maxSpectators,phase:r.phase,connected:r.seats.map(s=>!!s?.connected),moves:r.moves,scores:r.board?[...r.board.scores]:r.final?.scores??[0,0],turn:r.board?.turn??r.final?.turn??r.settings.first,outcome:r.board?.outcome()??r.final?.outcome??"ongoing",result:r.result};
 }
 function finishWait(r,p,error=null){const s=r.seats[p],w=s?.wait;if(!w)return;
  s.wait=null;clearTimeout(w.timer);
  send(w.res,error?409:200,error?{ok:false,error: error.code,message:error.message}:{ok:true,state:snapshot(r,p)});
 }
 function finishWatch(r,w,error=null){const pending=w.wait;if(!pending)return;
  w.wait=null;clearTimeout(pending.timer);
  send(pending.res,error?409:200,error?{ok:false,error:error.code,message:error.message}:{ok:true,state:snapshot(r,null)});
 }
 function bump(r){r.revision++;for(let p=0;p<2;p++)finishWait(r,p);for(const w of r.watchers.values())finishWatch(r,w);}
 function removeWatcher(r,key,error=null){const w=r.watchers.get(key);if(!w)return;r.watchers.delete(key);finishWatch(r,w,error||fail("watch_expired","Your spectator session has ended."));}
 function watchingRoom(d){const r=roomById(d.roomId);if(!r)throw fail("room_unavailable","Room not found or expired.");return r;}
 function listRooms(){return [...rooms.values()].sort((a,b)=>a.created-b.created).map(r=>({
  id:r.id,name:r.settings.name,public:r.settings.public,allowSpectators:r.settings.allowSpectators,total:r.settings.total,
  phase:r.phase,ply:r.moves.length,seats:r.seats.filter(Boolean).length,connected:r.seats.filter(s=>s?.connected).length,
  spectators:r.watchers.size,spectatorLimit:maxSpectators,canJoin:r.phase==="waiting"&&!!r.seats[r.settings.hostColor]?.connected
 }));}
 function watchCommand(d,res){
  const r=watchingRoom(d);
  if(!r.settings.allowSpectators)throw fail("watch_disabled","Spectators are not allowed in this room.");
  const respondWatch=()=>send(res,200,{ok:true,state:snapshot(r,null)});
  let w=r.watchers.get(d.token);
  if(d.type==="watch"){
   if(created.has(d.token))throw fail("token_in_use","This device token is already in use by a player.");
   if(!w){
    if(r.watchers.size>=maxSpectators||watcherCount()>=maxWatching)throw fail("spectators_full","Spectator limit reached. Try again later.");
    w={seen:now(),wait:null};r.watchers.set(d.token,w);
   }
   w.seen=now();return respondWatch();
  }
  if(d.type==="watch_leave"){removeWatcher(r,d.token);return send(res,200,{ok:true});}
  if(!w)throw fail("watch_expired","Spectator connection expired. Rejoin to continue watching.");
  if(!Number.isSafeInteger(d.since)||d.since<0)throw fail("bad_request","Invalid revision.");
  w.seen=now();
  if(d.since!==r.revision||r.phase==="finished")return respondWatch();
  finishWatch(r,w);
  const pending={res,timer:null};w.wait=pending;
  pending.timer=setTimeout(()=>finishWatch(r,w),pollMs);
  res.on("close",()=>{if(w.wait===pending){clearTimeout(pending.timer);w.wait=null;}});
 }
 function touch(r,p){const s=r.seats[p];s.seen=now();if(!s.connected){s.connected=true;bump(r);}}
 function drop(r,reason){rooms.delete(r.code);for(const s of r.seats)if(s)created.delete(s.token);for(let p=0;p<2;p++)finishWait(r,p,fail("room_unavailable",reason));for(const key of r.watchers.keys())removeWatcher(r,key,fail("room_unavailable",reason));}
 function finish(r,reason,winner){r.phase="finished";r.result={reason,winner};r.final={scores:[...r.board.scores],turn:r.board.turn,outcome:r.board.outcome()};r.board=null;r.activity=now();bump(r);}
 function sweep(){
  const t=now();
  for(const r of rooms.values()){
   const age=t-r.activity;
   if(age>(r.phase==="waiting"?waitingMs:r.phase==="finished"?finishedMs:idleMs)){drop(r,"The room has expired.");continue;}
   let changed=false;
   for(let p=0;p<2;p++){const s=r.seats[p];if(s?.connected&&t-s.seen>leaseMs){s.connected=false;changed=true;}}
   if(changed)bump(r);
   for(const [key,w] of r.watchers)if(t-w.seen>leaseMs)removeWatcher(r,key);
  }
  for(const [ip,b] of limits)if(t-b.start>60000)limits.delete(ip);
 }
 function validSettings(s){return s&&Number.isSafeInteger(s.total)&&s.total>=2&&s.total<=600&&s.total%2===0&&[0,1].includes(s.first)&&[0,1].includes(s.hostColor)&&typeof s.tie==="boolean";}
 function newSeat(token){return {token,connected:true,seen:now(),wait:null};}
 function authenticate(d){
  if(d.instance&&d.instance!==instance)throw fail("server_restarted","The server has restarted. This room is no longer available.");
  if(typeof d.room!=="string"||!codeRE.test(d.room))throw fail("bad_room","Enter a valid eight-character room code.");
  const r=rooms.get(d.room);if(!r)throw fail("room_unavailable","Room not found or expired.");
  const p=r.seats.findIndex(s=>s?.token===d.token);
  if(p<0)throw fail("not_seated","This device does not have a seat in that room.");
  return [r,p];
 }
 function respond(res,r,p){send(res,200,{ok:true,state:snapshot(r,p)});}
 function command(d,res){
  if(!d||typeof d!=="object"||Array.isArray(d)||typeof d.token!=="string"||!tokenRE.test(d.token))throw fail("bad_request","Invalid request or seat token.");
  if(d.instance&&d.instance!==instance)throw fail("server_restarted","The server has restarted. This room is no longer available.");
  if(d.type==="list")return send(res,200,{ok:true,rooms:listRooms()});
  if(["watch","watch_poll","watch_leave"].includes(d.type))return watchCommand(d,res);
  // A watcher credential is never usable as a playing credential.
  if([...rooms.values()].some(r=>r.watchers.has(d.token)))throw fail("read_only","Spectators cannot act as players.");
  if(d.type==="create"){
   const prior=created.get(d.token);
   if(prior&&rooms.has(prior.code)){const p=prior.seats.findIndex(s=>s?.token===d.token);touch(prior,p);return respond(res,prior,p);}
   if(!validSettings(d.settings))throw fail("bad_settings","Choose a valid even game length and starting options.");
   if(rooms.size>=maxRooms)throw fail("server_full","The server is full. Try again later.");
   let code;do{code=randomCode();}while(rooms.has(code));
   const s=d.settings,settings={total:s.total,first:s.first,tie:s.tie,hostColor:s.hostColor,name:nameOf(s.name),public:s.public===true,allowSpectators:s.allowSpectators===true};
   const r={code,id:crypto.randomUUID(),created:now(),activity:now(),revision:1,settings,seats:[null,null],watchers:new Map(),phase:"waiting",moves:[],board:null,result:null};
   r.seats[s.hostColor]=newSeat(d.token);rooms.set(code,r);created.set(d.token,r);return respond(res,r,s.hostColor);
  }
  if(d.type==="join"){
   if(d.instance&&d.instance!==instance)throw fail("server_restarted","The server has restarted. This room is no longer available.");
   let r;
   if(d.roomId!==undefined){
    r=roomById(d.roomId);if(!r)throw fail("room_unavailable","Room not found or expired.");
    if(d.room!==undefined&&d.room!==r.code)throw fail("bad_code","The code does not match this room.");
    if(!r.settings.public&&d.room!==r.code)throw fail("code_required","Enter the private room's code.");
   }else{
    if(typeof d.room!=="string"||!codeRE.test(d.room))throw fail("bad_room","Enter a valid eight-character room code.");
    r=rooms.get(d.room);if(!r)throw fail("room_unavailable","Room not found or expired.");
   }
   const p=r.seats.findIndex(s=>s?.token===d.token);
   if(p>=0){touch(r,p);return respond(res,r,p);}
   if(r.phase!=="waiting")throw fail("room_full","Both seats in this room are taken.");
   if(d.roomId!==undefined&&!r.seats[r.settings.hostColor]?.connected)throw fail("host_away","The host is away. Refresh the room list.");
   if(created.has(d.token))throw fail("token_in_use","This device token is already in use.");
   const active=[...rooms.values()].filter(r=>r.board&&r.phase==="playing");
   // The unchanged dense engine has eight byte arrays and three Int32
   // arrays per cell. Bound aggregate board allocation, not just room count.
   const cells=(2*r.settings.total+6)*(2*r.settings.total+5);
   if(active.length>=maxPlaying||active.reduce((n,r)=>n+r.board.width*r.board.height*20,0)+cells*20>maxBoardBytes)throw fail("server_full","Too many matches are active. Try again shortly.");
   const guest=1-r.settings.hostColor;
   r.board=new C.Board(C.liveStandard(r.settings.total,r.settings.first,r.settings.tie));
   r.seats[guest]=newSeat(d.token);created.set(d.token,r);r.phase="playing";r.activity=now();
   if(r.board.finished())finish(r,"played",r.board.outcome());else bump(r);
   return respond(res,r,guest);
  }
  const [r,p]=authenticate(d);
  if(d.type==="leave"){
   if(r.phase==="waiting"){drop(r,"The host cancelled the room.");return send(res,200,{ok:true,cancelled:true});}
   const s=r.seats[p];s.connected=false;bump(r);return respond(res,r,p);
  }
  touch(r,p);
  if(d.type==="poll"){
   if(!Number.isSafeInteger(d.since)||d.since<0)throw fail("bad_request","Invalid revision.");
   if(d.since!==r.revision||r.phase==="finished")return respond(res,r,p);
   finishWait(r,p);
   const s=r.seats[p],w={res,timer:null};s.wait=w;
   w.timer=setTimeout(()=>finishWait(r,p),pollMs);
   // A terminated HTTP poll is not by itself conclusive: browsers may
   // replace connections. The short presence lease covers this case.
   res.on("close",()=>{if(s.wait===w){clearTimeout(w.timer);s.wait=null;}});
   return;
  }
  if(d.type==="resign"){
   if(r.phase==="finished")return respond(res,r,p);
   if(r.phase!=="playing")throw fail("not_playing","The game has not started.");
   finish(r,"resigned",p===0?"white":"red");return respond(res,r,p);
  }
  if(d.type!=="move")throw fail("bad_request","Unknown request.");
  if(r.phase!=="playing")throw fail("not_playing","The game is not in progress.");
  if(!r.seats.every(s=>s?.connected))throw fail("opponent_away","Wait for the other player to reconnect.");
  if(!Number.isSafeInteger(d.ply)||d.ply!==r.moves.length)throw fail("stale_move","The board has changed. Check the updated position.");
  const b=r.board;
  if(b.turn!==p)throw fail("out_of_turn","It is not your turn.");
  const [q,u]=Array.isArray(d.coord)&&d.coord.length===2?d.coord:[null,null];
  if(!Number.isSafeInteger(q)||!Number.isSafeInteger(u)||q<b.minQ||q>=b.minQ+b.width||u<b.minR||u>=b.minR+b.height||!b.play(b.id(q,u)))throw fail("illegal_move","That placement is not legal.");
  r.moves.push([q,u]);r.activity=now();
  if(b.finished())finish(r,"played",b.outcome());else bump(r);
  return respond(res,r,p);
 }
 const server=http.createServer(async(req,res)=>{
  try{
   if(req.method==="OPTIONS"){res.writeHead(204,headers);return res.end();}
   if(req.method==="GET"&&req.url==="/health")return send(res,200,{ok:true,service:"lateris",features:{roomList:true,spectators:true}});
   if(req.method==="GET"&&(req.url==="/"||req.url?.startsWith("/?"))&&html){res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"});return res.end(html);}
   if(req.method!=="POST"||req.url!=="/api/v1")return send(res,404,{ok:false,error:"not_found",message:"Lateris endpoint not found."});
   // Bounded request sizes and per-IP request rates. No accounts or secrets in URLs.
   const ip=String(req.headers["x-forwarded-for"]||req.socket.remoteAddress||"").split(",").at(-1).trim();
   let rate=limits.get(ip);if(!rate||now()-rate.start>=60000){if(limits.size>=4096)limits.delete(limits.keys().next().value);rate={start:now(),count:0};limits.set(ip,rate);}
   if(++rate.count>(options.rate??360))return send(res,429,{ok:false,error:"rate_limit",message:"Too many requests. Wait a moment and try again."});
   if(!String(req.headers["content-type"]||"").startsWith("application/json"))throw fail("bad_request","Expected JSON.");
   let size=0,chunks=[];for await(const chunk of req){size+=chunk.length;if(size>8192){send(res,413,{ok:false,error:"bad_request",message:"Request too large."});return;}chunks.push(chunk);}
   let d;try{d=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw fail("bad_request","Invalid JSON.");}
   sweep();command(d,res);
  }catch(e){if(!e.code)console.error("Lateris request failed:",e.message);send(res,e.code?409:500,{ok:false,error:e.code||"server_error",message:e.code?e.message:"The server encountered an error."});}
 });
 server.requestTimeout=15000;server.headersTimeout=10000;server.maxConnections=256;
 const timer=setInterval(sweep,1000);timer.unref();
 server.on("close",()=>clearInterval(timer));
 return {server,instance,sweep,rooms,close(){for(const r of rooms.values())drop(r,"The server is shutting down.");clearInterval(timer);return new Promise(resolve=>server.close(resolve));}};
}
if(require.main===module){const service=createService();const port=Number(process.env.PORT)||3000;service.server.listen(port,"0.0.0.0",()=>console.log("Lateris listening on "+port));}
module.exports={createService};
