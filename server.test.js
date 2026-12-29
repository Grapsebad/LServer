"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),crypto=require("node:crypto");
const {createService}=require("./server.js"),{LaterisCore:C}=require("./core.js");
const token=()=>crypto.randomBytes(24).toString("hex");
async function fixture(t,opts={}){
 const s=createService({pollMs:50,rate:10000,...opts});
 await new Promise((res,rej)=>{s.server.once("error",rej);s.server.listen(0,"127.0.0.1",res);});
 t.after(()=>s.close());
 const url="http://127.0.0.1:"+s.server.address().port;
 const req=async d=>(await fetch(url+"/api/v1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(d)})).json();
 return {s,url,req};
}
const settings=(total=60,first=0,hostColor=0,tie=false)=>({total,first,hostColor,tie});
async function room(req,cfg=settings()){
 const a=token(),b=token();
 const r=await req({type:"create",token:a,settings:cfg});assert(r.ok);
 const common={room:r.state.room,instance:r.instance};
 const act=(p,type,extra={})=>req({...common,token:p===cfg.hostColor?a:b,type,...extra});
 return {a,b,common,act,host:r.state,join:()=>act(1-cfg.hostColor,"join")};
}
test("room creation, secure seats, long-poll notification, validation, reconnect, resignation",async t=>{
 const {req,url,s}=await fixture(t,{pollMs:150});
 const health=await (await fetch(url+"/health")).json();assert.equal(health.service,"lateris");
 assert.equal((await fetch(url+"/")).status,200);
 assert.equal((await fetch(url+"/api/v1",{method:"OPTIONS",headers:{Origin:"null"}})).headers.get("access-control-allow-origin"),"*");
 const r=await room(req);assert.equal(r.host.phase,"waiting");
 const repeated=await req({type:"create",token:r.a,settings:settings()});assert.equal(repeated.state.room,r.common.room);
 const waiting=r.act(0,"poll",{since:r.host.revision});const guest=await r.join();assert.equal(guest.state.seat,1);assert.equal(guest.state.phase,"playing");
 const host=await waiting;assert.equal(host.state.phase,"playing");
 assert.equal((await r.join()).state.seat,1);
 assert.equal((await req({...r.common,type:"join",token:token()})).error,"room_full");
 assert.equal((await req({...r.common,type:"poll",token:token(),since:0})).error,"not_seated");
 assert(!JSON.stringify(host).includes(r.b));assert(!JSON.stringify(guest).includes(r.a));
 const board=new C.Board(C.liveStandard(60,0,false)),move=board.coord(board.legal().moves[0]);
 assert.equal((await r.act(1,"move",{ply:0,coord:move})).error,"out_of_turn");
 for(const bad of [[0,0],[100000,1],[0.1,0],[0,100000],[0,0,0]])assert.equal((await r.act(0,"move",{ply:0,coord:bad})).error,"illegal_move");
 const poll=r.act(1,"poll",{since:guest.state.revision});
 const [x,y]=await Promise.all([r.act(0,"move",{ply:0,coord:move}),r.act(0,"move",{ply:0,coord:move})]);
 assert.equal([x,y].filter(v=>v.ok).length,1);assert.equal([x,y].find(v=>!v.ok).error,"stale_move");
 const latest=await poll;assert.deepEqual(latest.state.moves,[move]);
 await r.act(1,"leave");const away=await r.act(0,"poll",{since:0});assert.deepEqual(away.state.connected,[true,false]);
 const rejoined=await r.act(1,"poll",{since:0});assert.deepEqual(rejoined.state.connected,[true,true]);assert.deepEqual(rejoined.state.moves,[move]);
 const done=await r.act(1,"resign");assert.equal(done.state.result.winner,"red");assert.equal(done.state.outcome,"ongoing");assert.equal(done.state.phase,"finished");
 assert.equal((await r.act(0,"move",{ply:1,coord:move})).error,"not_playing");assert.equal(s.rooms.get(r.common.room).board,null);
});
test("full legal match, unusual lengths, both start colours, tie rules and scores agree",async t=>{
 const {req}=await fixture(t);
 for(const cfg of [settings(2,1,1,true),settings(18,1,0,false),settings(60,0,1,true),settings(240,1,1,true),settings(600,0,0,false)]){
  const r=await room(req,cfg);let result=await r.join();const b=new C.Board(C.liveStandard(cfg.total,cfg.first,cfg.tie));
  let ply=0;
  while(!b.finished()){
   const moves=b.legal().moves,move=b.coord(moves[(ply*19+3)%moves.length]),p=b.turn;
   assert(b.play(b.id(...move)));
   result=await r.act(p,"move",{ply,coord:move});assert(result.ok,result.message);
   assert.deepEqual(result.state.scores,b.scores);assert.equal(result.state.turn,b.turn);assert.equal(result.state.moves.length,++ply);
  }
  assert.equal(result.state.phase,"finished");assert.deepEqual(result.state.result,{reason:"played",winner:b.outcome()});
 }
});
test("presence lease, room expiry, restart identity, capacity and waiting cancellation",async t=>{
 let time=10000;const {req,s}=await fixture(t,{now:()=>time,leaseMs:100,waitingMs:500,idleMs:1000,maxRooms:2,maxPlaying:1});
 const r=await room(req),r2=await room(req);assert.equal((await req({type:"create",token:token(),settings:settings()})).error,"server_full");
 await r.join();assert.equal((await r2.join()).error,"server_full");
 time+=110;s.sweep();const state=await r.act(0,"poll",{since:0});assert.deepEqual(state.state.connected,[true,false]);
 const coord=new C.Board(C.liveStandard(60,0,false)).coord(new C.Board(C.liveStandard(60,0,false)).legal().moves[0]);assert.equal((await r.act(0,"move",{ply:0,coord})).error,"opponent_away");
 assert.equal((await r.act(0,"poll",{since:0,instance:crypto.randomUUID()})).error,"server_restarted");
 await r2.act(0,"leave");assert.equal((await r2.join()).error,"room_unavailable");
 time+=1100;s.sweep();assert.equal((await r.act(0,"poll",{since:0})).error,"room_unavailable");
 const r3=await room(req);time+=501;s.sweep();assert.equal((await r3.join()).error,"room_unavailable");
});
test("dense-board memory admission releases capacity after game ends",async t=>{
 const {req}=await fixture(t,{maxBoardBytes:400000});
 const r=await room(req,settings(60)),r2=await room(req,settings(60));
 assert((await r.join()).ok);assert.equal((await r2.join()).error,"server_full");
 await r.act(0,"resign");assert((await r2.join()).ok);
});

test("room list never discloses private codes or tokens, public and private seats enforced",async t=>{
 const {req}=await fixture(t);
 const privateRoom=await room(req,{...settings(),name:"  Friends’ game  ",public:false,allowSpectators:true});
 const publicRoom=await room(req,{...settings(),name:"Open game",public:true,allowSpectators:false});
 const list=await req({type:"list",token:token()});assert(list.ok);
 assert.equal(list.rooms.length,2);const [p,q]=list.rooms;
 assert.equal(p.name,"Friends’ game");assert.equal(p.public,false);assert.equal(p.allowSpectators,true);assert.equal(p.canJoin,true);
 assert.equal(q.public,true);assert.equal(q.allowSpectators,false);
 for(const secret of [privateRoom.a,privateRoom.b,privateRoom.common.room,publicRoom.a,publicRoom.common.room])assert(!JSON.stringify(list).includes(secret));
 const guest=token();
 assert.equal((await req({type:"join",roomId:p.id,token:guest})).error,"code_required");
 assert.equal((await req({type:"join",roomId:p.id,room:publicRoom.common.room,token:guest})).error,"bad_code");
 assert.equal((await req({type:"join",roomId:p.id,room:privateRoom.common.room,token:guest})).state.phase,"playing");
 assert.equal((await req({type:"join",roomId:q.id,token:token()})).state.phase,"playing");
 assert.equal((await req({type:"join",roomId:q.id,token:token()})).error,"room_full");
 assert.equal((await req({type:"watch",roomId:q.id,token:token()})).error,"watch_disabled");
 assert.equal((await req({type:"list",token:token()})).rooms.every(r=>r.seats===2&&!r.canJoin),true);
 const unnamed=await room(req,{...settings(),name:"\u0000"+'x'.repeat(80),public:false,allowSpectators:false});
 const row=(await req({type:"list",token:token()})).rooms.find(r=>r.id===unnamed.host.id);assert.equal(row.name,"x".repeat(40));
});

test("ten independent spectators see waiting, play and final state without modifying a playing seat",async t=>{
 const {req,s}=await fixture(t,{pollMs:1000});
 const r=await room(req,{...settings(8),allowSpectators:true});
 const watchTokens=Array.from({length:10},token),watch=(i,type="watch",extra={})=>req({roomId:r.host.id,instance:r.common.instance,token:watchTokens[i],type,...extra});
 const spectators=await Promise.all(watchTokens.map((_,i)=>watch(i)));
 assert(spectators.every(v=>v.ok&&v.state.phase==="waiting"&&v.state.seat===null&&v.state.room===null));
 assert.equal((await req({type:"watch",roomId:r.host.id,token:token()})).error,"spectators_full");
 assert.equal((await req({type:"watch",roomId:r.host.id,token:r.a})).error,"token_in_use");
 const before=s.rooms.get(r.common.room).revision;
 for(const type of ["move","resign","leave","poll","join","create"]){
  const d=await req({...r.common,token:watchTokens[0],type,roomId:r.host.id,settings:settings(),ply:0,coord:[0,1],since:0});
  assert.equal(d.error,"read_only",type);
 }
 assert.equal(s.rooms.get(r.common.room).revision,before);
 const waiting=watch(0,"watch_poll",{since:spectators[0].state.revision});
 await r.join();assert.equal((await waiting).state.phase,"playing");
 const b=new C.Board(C.liveStandard(8,0,false));
 const v=await watch(0,"watch_poll",{since:0});const next=watch(0,"watch_poll",{since:v.state.revision});
 const move=b.coord(b.legal().moves[0]);assert(b.play(b.id(...move)));
 assert((await r.act(0,"move",{ply:0,coord:move})).ok);
 assert.deepEqual((await next).state.moves,[move]);
 const currentRevision=s.rooms.get(r.common.room).revision;
 await watch(9,"watch_leave");assert.equal(s.rooms.get(r.common.room).revision,currentRevision);
 assert.deepEqual((await r.act(0,"poll",{since:0})).state.connected,[true,true]);
 assert.equal((await req({type:"watch",roomId:r.host.id,token:token()})).state.spectators,10);
 // All nine remaining original spectators receive the server's resignation result.
 const polls=await Promise.all(watchTokens.slice(0,9).map((_,i)=>watch(i,"watch_poll",{since:0})));
 const finalPolls=polls.map((v,i)=>watch(i,"watch_poll",{since:v.state.revision}));
 await r.act(1,"resign");
 const finals=await Promise.all(finalPolls);assert(finals.every(v=>v.state.result.winner==="red"&&v.state.phase==="finished"&&v.state.room===null));
 assert(!JSON.stringify(finals).includes(r.common.room));assert(!JSON.stringify(finals).includes(r.a));
});

test("spectator expiry, global limit and room cancellation free slots without keeping rooms alive",async t=>{
 let time=1000;
 const {req,s}=await fixture(t,{now:()=>time,leaseMs:100,waitingMs:500,maxWatching:2});
 const a=await room(req,{...settings(),allowSpectators:true}),b=await room(req,{...settings(),allowSpectators:true});
 const tokenA=token(),tokenB=token(),tokenC=token();
 const watch=(r,token,type="watch",since=0)=>req({type,roomId:r.host.id,token,since});
 assert((await watch(a,tokenA)).ok);assert((await watch(a,tokenB)).ok);
 assert.equal((await watch(b,tokenC)).error,"spectators_full");
 time+=101;s.sweep();assert.equal((await watch(a,tokenA,"watch_poll")).error,"watch_expired");
 assert((await watch(b,tokenC)).ok);assert((await watch(a,tokenA)).ok);
 await a.act(0,"leave");assert.equal((await watch(a,tokenA,"watch_poll")).error,"room_unavailable");
 time+=400;assert.equal((await watch(b,tokenC,"watch_poll")).error,"room_unavailable");
});
