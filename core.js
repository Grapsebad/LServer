// Lateris 0.2 portable browser engine.
// Dense board, same rules, gain/feature caches and coordinate convention as C++.
// Standard browser games are capped at 600 total pieces; custom sparse/huge
// positions are supported by the native engine instead.
"use strict";
(function (exports) {
const DIR = [[1,0],[0,1],[-1,1],[-1,0],[0,-1],[1,-1]];
const AXIS = [[1,0],[0,1],[1,-1]];
const RULES="open-entrance-v1",LEGACY_RULES="simplified-2-4-v0.1";
const entranceTable=new Uint8Array(64),legacyTable=new Uint8Array(64);
for(let mask=0;mask<64;mask++){
  let n=0;for(let k=0;k<6;k++)n+=(mask>>k)&1;
  const vacant=(~mask)&63;
  legacyTable[mask]=+(n>=2&&n<=4);
  entranceTable[mask]=+(legacyTable[mask]&&!!(vacant&((vacant<<1)|(vacant>>5))));
}
function standard(total=60,first=0,secondWinsTies=false) {
  if (!Number.isInteger(total)||total<2||total>600||total%2||![0,1].includes(first)) throw Error("Choose an even total of 2–600 pieces.");
  return {pieces:[[0,0,0],[1,0,1]],remaining:[total/2-1,total/2-1],turn:first,first,secondWinsTies:!!secondWinsTies};
}
// Live default, separate from historical replay standard (red-left).
function liveStandard(total=60,first=1,secondWinsTies=false){
  return {...standard(total,first,secondWinsTies),pieces:[[0,0,1],[1,0,0]]};
}
function mix(n) {
  n = (n ^ (n >>> 16)) >>> 0;
  n = Math.imul(n, 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return (n ^ (n >>> 16)) >>> 0;
}
class Board {
  constructor(s=standard()) {
    if (!Array.isArray(s.pieces)||!Array.isArray(s.remaining)||s.remaining.length!==2||
        ![0,1].includes(s.turn)||![0,1].includes(s.first)||
        s.remaining.some(v=>!Number.isInteger(v)||v<0)||s.pieces.length+s.remaining[0]+s.remaining[1]>600||
        ![0,1].includes(s.remaining[s.turn]-s.remaining[1-s.turn])) throw Error("Invalid setup or piece supply.");
    for (const p of s.pieces) if(p.length!==3||!Number.isSafeInteger(p[0])||!Number.isSafeInteger(p[1])||
      Math.abs(p[0])>1e9||Math.abs(p[1])>1e9||![0,1].includes(p[2])) throw Error("Invalid browser coordinate or piece.");
    this.rules=s.rules??RULES;
    if(![RULES,LEGACY_RULES].includes(this.rules))throw Error("Unsupported Lateris rules.");
    this.accessTable=this.rules===RULES?entranceTable:legacyTable;
    const pad=s.remaining[0]+s.remaining[1]+4;
    const bounds=s.pieces.length?s.pieces:[[0,0]];
    this.minQ=Math.min(...bounds.map(p=>p[0]))-pad;
    this.minR=Math.min(...bounds.map(p=>p[1]))-pad;
    this.width=Math.max(...bounds.map(p=>p[0]))+pad-this.minQ+1;
    this.height=Math.max(...bounds.map(p=>p[1]))+pad-this.minR+1;
    const n=this.width*this.height;
    if(n>2_000_000) throw Error("Custom board is too spread out for browser version; native engine supports sparse boards.");
    this.dirs=DIR.map(([q,r])=>q+r*this.width);
    this.axes=AXIS.map(([q,r])=>q+r*this.width);
    this.colour=new Uint8Array(n); this.contacts=new Uint8Array(n);this.masks=new Uint8Array(n);
    this.gain=[new Uint8Array(n),new Uint8Array(n)];
    this.pairs=[new Uint8Array(n),new Uint8Array(n)];
    this.bucket=new Uint8Array(n);
    this.bucketIndex=new Int32Array(n);
    this.threatIndex=[new Int32Array(n).fill(-1),new Int32Array(n).fill(-1)];
    this.regular=[]; this.single=[]; this.threats=[[],[]];
    // Features: normal gain, single gain, normal pairs, single pairs.
    this.features=[[0,0,0,0,0],[0,0,0,0,0]];
    this.scores=[0,0]; this.remaining=[...s.remaining]; this.turn=s.turn;
    this.first=s.first; this.secondWinsTies=!!s.secondWinsTies;
    this.pieces=[]; this.history=[]; this.hashLo=0; this.hashHi=0;
    for(const [q,r,p] of s.pieces) {
      const i=this.id(q,r);
      if(this.colour[i]) throw Error("Duplicate starting piece.");
      this.scores[p]+=this.gain[p][i];
      this.pieces.push(i); this.toggleHash(i,p); this.update(i,p+1,1);
    }
  }
  id(q,r) { return (q-this.minQ)+(r-this.minR)*this.width; }
  coord(i) {return [i%this.width+this.minQ,Math.floor(i/this.width)+this.minR];}
  compare(a,b){return a%this.width-b%this.width || a-b;}
  snapshot(){return {pieces:this.pieces.map(i=>[...this.coord(i),this.colour[i]-1]),remaining:[...this.remaining],turn:this.turn,first:this.first,secondWinsTies:this.secondWinsTies,rules:this.rules};}
  finished(){return this.remaining[0]+this.remaining[1]===0;}
  outcome(){
    if(!this.finished()) return "ongoing";
    if(this.scores[0]!==this.scores[1])return this.scores[0]>this.scores[1]?"red":"white";
    return this.secondWinsTies?(this.first===0?"white":"red"):"draw";
  }
  toggleHash(i,p) {
    const x=(i*2+p+1)>>>0;
    this.hashLo=(this.hashLo ^ mix(x^0x8bbabdf1))>>>0;
    this.hashHi=(this.hashHi ^ mix(x^0xcc398ea1))>>>0;
  }
  keyLo(){return (this.hashLo ^ mix(this.remaining[0]*1024+this.remaining[1]+(this.turn<<20)))>>>0;}
  keyHi(){return (this.hashHi ^ mix(this.remaining[1]*1024+this.remaining[0]+(this.turn<<21)))>>>0;}
  // Search-only read of the hash a legal placement would produce. No board mutation.
  childHashPrefix(){const p=this.turn,r0=this.remaining[0]-(p===0),r1=this.remaining[1]-(p===1),next=1-p;
    return [(this.hashLo^mix(r0*1024+r1+(next<<20)))>>>0,(this.hashHi^mix(r1*1024+r0+(next<<21)))>>>0];}
  childKeyLo(i,prefix){return (prefix^mix(((i*2+this.turn+1)>>>0)^0x8bbabdf1))>>>0;}
  childKeyHi(i,prefix){return (prefix^mix(((i*2+this.turn+1)>>>0)^0xcc398ea1))>>>0;}
  changeBucket(i,b) {
    const old=this.bucket[i];
    if(old===b)return;
    if(old){const l=old===1?this.regular:this.single,k=this.bucketIndex[i],end=l.pop();
      if(k<l.length){l[k]=end;this.bucketIndex[end]=k;}}
    this.bucket[i]=b;
    if(b){const l=b===1?this.regular:this.single;this.bucketIndex[i]=l.length;l.push(i);}
  }
  changeThreat(i,p,yes){
    const indices=this.threatIndex[p],k=indices[i],list=this.threats[p];
    if((k>=0)===yes)return;
    if(yes){indices[i]=list.length;list.push(i);}
    else{const end=list.pop();if(k<list.length){list[k]=end;indices[end]=k;}indices[i]=-1;}
  }
  // Number of consecutive pieces of a colour on both rays, capped at 3 per ray.
  axisLengths(i,d) {
    let red=0,white=0;
    for(let sign=-1;sign<=1;sign+=2){
      const step=d*sign, c=this.colour[i+step];if(!c)continue;
      let n=1;
      if(this.colour[i+2*step]===c){n++;if(this.colour[i+3*step]===c)n++;}
      if(c===1)red+=n;else white+=n;
    }
    return [red,white];
  }
  normalAccessible(i){return Number.isInteger(i)&&i>=0&&i<this.colour.length&&!this.colour[i]&&this.accessTable[this.masks[i]]===1;}
  refresh(i) {
    const old=this.bucket[i],contacts=this.contacts[i],occupied=this.colour[i];
    const b=occupied?0:contacts===1?2:this.accessTable[this.masks[i]]?1:0;
    if(!old&&!contacts&&!occupied)return;
    // Hot path: read the two ray lengths into scalars; avoid temporary
    // [red, white] arrays and repeated typed-array writes for each axis.
    const g0=this.gain[0],g1=this.gain[1],p0=this.pairs[0],p1=this.pairs[1];
    if(old){
      const f0=this.features[0],f1=this.features[1];
      f0[old-1]-=g0[i];f1[old-1]-=g1[i];
      f0[old+1]-=p0[i];f1[old+1]-=p1[i];
      if(old===1){if(p0[i]>=2)f0[4]--;if(p1[i]>=2)f1[4]--;}
    }
    this.changeBucket(i,b);
    let rg=0,wg=0,rp=0,wp=0;
    if(!occupied&&contacts){
      const colour=this.colour;
      for(let a=0;a<3;a++){
        const d=this.axes[a];let red=0,white=0;
        const c=colour[i+d],e=colour[i-d];
        if(c){let n=1;if(colour[i+2*d]===c){n++;if(colour[i+3*d]===c)n++;}if(c===1)red+=n;else white+=n;}
        if(e){let n=1;if(colour[i-2*d]===e){n++;if(colour[i-3*d]===e)n++;}if(e===1)red+=n;else white+=n;}
        if(red>2)rg+=red-2;else if(red===2)rp++;
        if(white>2)wg+=white-2;else if(white===2)wp++;
      }
    }
    g0[i]=rg;g1[i]=wg;p0[i]=rp;p1[i]=wp;
    for(let p=0;p<2;p++){
      if(b){const f=this.features[p];f[b-1]+=this.gain[p][i];f[b+1]+=this.pairs[p][i];if(b===1&&this.pairs[p][i]>=2)f[4]++;}
      this.changeThreat(i,p,b===1&&this.gain[p][i]>0);
    }
  }
  update(i,c,delta) {
    this.colour[i]=c;
    for(let k=0;k<6;k++){
      const j=i+this.dirs[k];this.contacts[j]+=delta;this.masks[j]^=1<<((k+3)%6);
    }
    this.refresh(i);
    for(const d of this.axes)for(let k=1;k<=3;k++){this.refresh(i+d*k);this.refresh(i-d*k);}
  }
  violatesParallel(i,p) {
    if(this.colour[i]||!this.gain[p][i])return false;
    const enemy=2-p,own=p+1;
    for(const axis of this.axes){
      if(this.axisLengths(i,axis)[p]<3)continue;
      for(const offset of this.dirs) {
        if(offset===axis||offset===-axis)continue;
        const end=i+offset;
        if(this.colour[end]||this.contacts[end]!==1)continue;
        for(const step of [axis,-axis]){
          const first=end+step;
          if(this.colour[first]!==enemy||this.colour[end+step*2]!==enemy||
             this.colour[end+step*3]!==enemy||this.colour[end+step*4]!==enemy)continue;
          if(this.dirs.includes(first-i)||(this.colour[i+step]===own&&this.dirs.includes(first-i-step)))return true;
        }
      }
    } return false;
  }
  generate(out=[]) {
    out.length=0;
    const rules={tier:"normal",mandatory:false,relaxed:false};
    if(this.finished()){rules.tier="finished";return rules;}
    let pool=this.regular;
    if(this.threats[1-this.turn].length){rules.mandatory=true;pool=this.threats[1-this.turn];}
    else if(!pool.length){
      if(this.single.length){rules.tier="one_neighbour";pool=this.single;}
      else{if(this.pieces.length)throw Error("No outward position");rules.tier="empty_origin";out.push(this.id(0,0));return rules;}
    }
    for(const i of pool)if(!this.violatesParallel(i,this.turn))out.push(i);
    if(!out.length){rules.relaxed=true;for(const i of pool)out.push(i);}
    return rules;
  }
  legal(){const moves=[];const rules=this.generate(moves);return {moves,rules};}
  play(i){const l=this.legal();if(!l.moves.includes(i))return false;this.make(i);return true;}
  make(i) {
    const p=this.turn,g=this.gain[p][i];
    this.history.push([i,g]);this.pieces.push(i);this.scores[p]+=g;
    this.remaining[p]--;this.toggleHash(i,p);this.update(i,p+1,1);this.turn=1-p;
  }
  undo(){
    if(!this.history.length)return false;
    const [i,g]=this.history.pop(),p=1-this.turn;this.turn=p;this.pieces.pop();
    this.remaining[p]++;this.scores[p]-=g;this.toggleHash(i,p);this.update(i,0,-1);return true;
  }
}
exports.LaterisCore={Board,standard,liveStandard,DIR,AXIS,RULES,LEGACY_RULES};
})(typeof module!=="undefined"&&module.exports?module.exports:globalThis);
