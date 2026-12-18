/*!
 * Mira Cover Engine v2 —— AI 日报 / 模型更新等栏目封面生成引擎（纯函数，无 DOM 依赖）
 * 浏览器：<script src="cover-engine.js"></script> → window.MiraCover
 * Node：const MiraCover = require('./cover-engine.js')
 * 详见 INTEGRATION.md
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MiraCover = factory();
})(typeof self !== 'undefined' ? self : this, function () {
"use strict";
const FONT_CN = `'PingFang SC','HarmonyOS Sans SC','Noto Sans SC','Microsoft YaHei',sans-serif`;
const FONT_NUM = `'SF Pro Display','Helvetica Neue','PingFang SC',Arial,sans-serif`;
const SIZES = {
  card:   { w:1600, h:1000, name:'16:10 动态卡片', use:'Mira 动态流 / 公众号' },
  cover:  { w:1200, h:1600, name:'3:4 竖封面',     use:'小红书 / 视频号' },
  square: { w:1200, h:1200, name:'1:1 方图',       use:'朋友圈 / 社群' },
  wide:   { w:1920, h:1080, name:'16:9 横版',      use:'B站 / 视频号横版' },
};

/* 8 套配色：同一个色彩家族（紫 / 青 / 蜜桃 / 莓 / 夜蓝 / 暮光），保证随机也统一 */
const PALETTES = {
  violet: { name:'星紫', bg:['#21165c','#6a4bd0','#e5c6f6'], a:'#cdb9ff', b:'#f3a964', c:'#7ad7c9', hi:'#f7d6ff', deep:'#140c3a', ink:'light' },
  teal:   { name:'深青', bg:['#08262d','#0f4a50','#1b6e6a'], a:'#6fe3d2', b:'#a99cf5', c:'#ffd2a8', hi:'#c6f6ee', deep:'#04161a', ink:'light' },
  peach:  { name:'蜜桃', bg:['#fdeacf','#f8c08e','#f0a066'], a:'#e2793b', b:'#fff1de', c:'#c9622a', hi:'#fff6ea', deep:'#a9521f', ink:'dark' },
  mauve:  { name:'莓雾', bg:['#3d1734','#7a3358','#c06a8c'], a:'#ffd2e0', b:'#ffc9a8', c:'#d9849f', hi:'#ffe6ef', deep:'#2a0e24', ink:'light' },
  navy:   { name:'夜航', bg:['#0e2a33','#1c2c4a','#3a2a5e'], a:'#f3a964', b:'#7ad7c9', c:'#b9a7f5', hi:'#dfe7ff', deep:'#081419', ink:'light' },
  dusk:   { name:'暮光', bg:['#1f2160','#6b5aa8','#f2b59a'], a:'#ffd9b0', b:'#b9a3e6', c:'#f4a3a0', hi:'#ffe8c9', deep:'#140f2c', ink:'light' },
  plum:   { name:'梅紫', bg:['#241a55','#4d3d8f','#8f7bd8'], a:'#c3b2f3', b:'#f8cda7', c:'#9fdeca', hi:'#efe8ff', deep:'#120c30', ink:'light' },
  ember:  { name:'晚霞', bg:['#3b2390','#8a55c8','#e9925a'], a:'#ffb27a', b:'#d8c8ff', c:'#fff0e0', hi:'#ffe2c8', deep:'#1d1240', ink:'light' },
};

const SERIES = [
  { key:'daily',    label:'AI 日报',  alias:['ai日报','日报','每日日报'], palette:'violet', heroDate:true },
  { key:'model',    label:'模型更新', alias:['模型','模型上新'],          palette:'teal', badge:'NEW', heroAuto:true },
  { key:'tutorial', label:'实操教程', alias:['教程','实操'],              palette:'peach' },
  { key:'case',     label:'案例拆解', alias:['案例','拆解'],              palette:'mauve' },
  { key:'weekly',   label:'数据周报', alias:['周报','数据'],              palette:'navy' },
  { key:'compare',  label:'对比测评', alias:['对比','测评'],              palette:'ember' },
  { key:'workflow', label:'工作流',   alias:['素材','工作流素材'],        palette:'plum' },
  { key:'insight',  label:'灵感观察', alias:['灵感','观察'],              palette:'dusk' },
];
const WEEK = ['周日','周一','周二','周三','周四','周五','周六'];

const f = n => Number(n).toFixed(1);
const escX = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
let UID = 0;

function todayISO(){ const d=new Date(); return new Date(d.getTime()-d.getTimezoneOffset()*6e4).toISOString().slice(0,10); }
function hashStr(s){ let h=2166136261; for (const ch of s){ h^=ch.charCodeAt(0); h=Math.imul(h,16777619); } return h>>>0; }
function rng(seed){ let a=seed>>>0; return ()=>{ a+=0x6D2B79F5; let t=a; t=Math.imul(t^t>>>15,t|1); t^=t+Math.imul(t^t>>>7,t|61); return ((t^t>>>14)>>>0)/4294967296; }; }
const hex2rgb = h => [0,2,4].map(i=>parseInt(h.replace('#','').slice(i,i+2),16));
const rgb2hex = c => '#'+c.map(v=>Math.round(Math.max(0,Math.min(255,v))).toString(16).padStart(2,'0')).join('');
const mix = (a,b,t) => rgb2hex(hex2rgb(a).map((v,i)=>v+(hex2rgb(b)[i]-v)*t));

function dateParts(iso, epoch){
  const [y,mo,d] = (iso||todayISO()).split('-').map(Number);
  const wd = new Date(y,mo-1,d).getDay();
  const [ey,em,ed] = (epoch||'2026-09-13').split('-').map(Number);
  const issue = Math.round((Date.UTC(y,mo-1,d)-Date.UTC(ey,em-1,ed))/864e5)+1;
  return { y, mo, d, wd, issue, MM:String(mo).padStart(2,'0'), DD:String(d).padStart(2,'0') };
}
function fmtDate(p, style){
  if (style==='full') return `${p.y}.${p.MM}.${p.DD}`;
  if (style==='cn') return `${p.mo}月${p.d}日 ${WEEK[p.wd]}`;
  return `${p.MM}.${p.DD} ${WEEK[p.wd]}`;
}
function textW(s, fs){ let w=0; for (const ch of s){ const cp=ch.codePointAt(0); w += cp>0x2E80 ? fs : ch===' ' ? fs*.3 : /[A-Z0-9]/.test(ch) ? fs*.62 : fs*.54; } return w; }
function wrapLines(s, fs, maxW, maxLines){
  const out=[]; let cur='';
  for (const ch of [...s]){
    if (cur && textW(cur+ch,fs) > maxW){
      out.push(cur); cur = ch===' ' ? '' : ch;
      if (out.length===maxLines){ out[maxLines-1]=[...out[maxLines-1]].slice(0,-1).join('')+'…'; return out; }
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
/* 从标题里识别模型名当封面大字："Seedream 5.5 锁脸更稳了" → hero "Seedream 5.5" + rest "锁脸更稳了" */
function extractHero(title){
  const t=(title||'').trim(); if (!t) return null;
  const mt=t.match(/[A-Za-z][A-Za-z0-9.\-+_]*(?:\s+[A-Za-z0-9][A-Za-z0-9.\-+_]*){0,3}/);
  if (!mt || mt[0].replace(/\s/g,'').length<3){
    const mc=t.match(/([\u4e00-\u9fa5]{1,6})\s*([vV]?\d+(?:\.\d+)*)/);
    if (!mc) return null;
    const hero=`${mc[1]} ${mc[2]}`, rest=(t.slice(0,mc.index)+' '+t.slice(mc.index+mc[0].length)).replace(/\s+/g,' ').replace(/^[\s,，:：|\-–—]+|[\s,，:：|\-–—]+$/g,'').trim();
    return { hero, rest };
  }
  const hero=mt[0].trim();
  const rest=(t.slice(0,mt.index)+' '+t.slice(mt.index+mt[0].length)).replace(/\s+/g,' ').replace(/^[\s,，:：|\-–—]+|[\s,，:：|\-–—]+$/g,'').trim();
  return { hero, rest };
}
function wrapBalanced(s, fs, maxW, maxLines){
  const base = wrapLines(s, fs, maxW, maxLines);
  if (base.length<2 || base[base.length-1].endsWith('…')) return base;
  const even = wrapLines(s, fs, textW(s,fs)/base.length + fs*1.2, maxLines);
  return even.length===base.length && !even[even.length-1].endsWith('…') ? even : base;
}

/* ================= 统一底座：渐变底 + 光晕 + 阴影/模糊滤镜 ================= */
function base(c, glow=true){
  const {w,h,m,u,p}=c;
  const defs=`<linearGradient id="${u}bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.bg[0]}"/><stop offset=".55" stop-color="${p.bg[1]}"/><stop offset="1" stop-color="${p.bg[2]}"/></linearGradient>
    <radialGradient id="${u}gl"><stop offset="0" stop-color="${p.hi}" stop-opacity=".55"/><stop offset="1" stop-color="${p.hi}" stop-opacity="0"/></radialGradient>
    <filter id="${u}sh" x="-40%" y="-40%" width="180%" height="180%"><feDropShadow dx="0" dy="${f(m*.014)}" stdDeviation="${f(m*.022)}" flood-color="${p.deep}" flood-opacity=".38"/></filter>
    <filter id="${u}bl" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${f(m*.012)}"/></filter>
    <filter id="${u}bb" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${f(m*.09)}"/></filter>`;
  const body=`<rect width="${w}" height="${h}" fill="url(#${u}bg)"/>`+(glow?`<circle cx="${f(w*.86)}" cy="${f(h*.06)}" r="${f(m*.7)}" fill="url(#${u}gl)"/><circle cx="${f(w*.06)}" cy="${f(h*1.02)}" r="${f(m*.5)}" fill="url(#${u}gl)" opacity=".45"/>`:'');
  return {d:defs, b:body};
}
function sphereGrad(u,id,col,deep){ return `<radialGradient id="${u}${id}" cx=".5" cy=".5" fx=".34" fy=".3" r=".62"><stop offset="0" stop-color="#ffffff"/><stop offset=".42" stop-color="${col}"/><stop offset="1" stop-color="${mix(col,deep,.6)}"/></radialGradient>`; }
function isoBox(x,y,s,hg,col,deep){
  const top=`${f(x)},${f(y-hg)} ${f(x+s)},${f(y-hg-s/2)} ${f(x+2*s)},${f(y-hg)} ${f(x+s)},${f(y-hg+s/2)}`;
  const left=`${f(x)},${f(y-hg)} ${f(x+s)},${f(y-hg+s/2)} ${f(x+s)},${f(y+s/2)} ${f(x)},${f(y)}`;
  const right=`${f(x+s)},${f(y-hg+s/2)} ${f(x+2*s)},${f(y-hg)} ${f(x+2*s)},${f(y)} ${f(x+s)},${f(y+s/2)}`;
  return `<polygon points="${left}" fill="${col}"/><polygon points="${right}" fill="${mix(col,deep,.38)}"/><polygon points="${top}" fill="${mix(col,'#ffffff',.42)}"/>`;
}
const star=(x,y,s,fill)=>`<path d="M${f(x)} ${f(y-s)} Q${f(x)} ${f(y)} ${f(x+s)} ${f(y)} Q${f(x)} ${f(y)} ${f(x)} ${f(y+s)} Q${f(x)} ${f(y)} ${f(x-s)} ${f(y)} Q${f(x)} ${f(y)} ${f(x)} ${f(y-s)}Z" fill="${fill}"/>`;
const pick=(r,arr)=>arr[Math.floor(r()*arr.length)];
const jit=(r,amt)=>(r()-.5)*2*amt;

/* ================= 24 个画面模板（全部可换配色） ================= */
const MOTIFS = {
  glass:{ name:'玻璃卡片', fn(c){ const {w,h,m,u,p,cy}=c; const B=base(c); let d=B.d, b=B.b;
    d+=`<linearGradient id="${u}gs" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".58"/><stop offset=".6" stop-color="${p.hi}" stop-opacity=".2"/><stop offset="1" stop-color="#fff" stop-opacity=".08"/></linearGradient><linearGradient id="${u}gk" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity=".3"/></linearGradient>`;
    const n=4+Math.floor(c.r()*2), cw=m*(c.portrait?.62:.44), ch=cw*.7, dx=cw*.115, dy=-ch*.03, x0=w*.5-(cw+dx*(n-1))/2, y0=cy-ch/2;
    for (let i=0;i<n;i++) b+=`<g transform="translate(${f(x0+i*dx)} ${f(y0+i*dy)}) skewY(-6)" filter="url(#${u}sh)"><rect width="${f(cw)}" height="${f(ch)}" rx="${f(m*.03)}" fill="url(#${u}gs)" stroke="url(#${u}gk)" stroke-width="${f(m*.004)}"/>${i===n-1?`<path d="M${f(cw*.43)} ${f(ch*.3)} L${f(cw*.65)} ${f(ch*.5)} L${f(cw*.43)} ${f(ch*.7)}Z" fill="#fff" fill-opacity=".95"/>`:''}</g>`;
    return {defs:d, body:b}; }},

  ribbon:{ name:'点阵丝带', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b;
    d+=`<radialGradient id="${u}vg" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".4"/></radialGradient>`;
    const phi=r()*6.28, k=Math.PI*2/(w*(.85+r()*.3)), A=h*(c.portrait?.09:.16), W=Math.min(h*.13,m*.16), c0=hex2rgb(p.a), c1=hex2rgb(p.b), c2=[255,255,255];
    for (let j=0;j<46;j++){ const t=j/45; const col=t<.55?c0.map((v,i)=>v+(c1[i]-v)*t/.55):c1.map((v,i)=>v+(c2[i]-v)*(t-.55)/.45); let path='';
      for (let x=-w*.05;x<=w*1.05;x+=w/150){ const y=cy+A*Math.sin(x*k+phi)+W*Math.cos(Math.PI*t+x*k*.55+phi*.7); path+=(path?'L':'M')+f(x)+' '+f(y); }
      const dot=j%2===1; b+=`<path d="${path}" fill="none" stroke="${rgb2hex(col)}" stroke-opacity="${dot?.9:.5}" stroke-width="${f(m*(dot?.003:.0018))}" stroke-linecap="round"${dot?` stroke-dasharray="${f(m*.0012)} ${f(m*.006)}"`:''}/>`; }
    b+=`<rect width="${w}" height="${h}" fill="url(#${u}vg)"/>`; return {defs:d, body:b}; }},

  arch:{ name:'拱门光影', fn(c){ const {w,h,m,u,p,r}=c; const B=base(c); let d=B.d, b=B.b;
    const baseY=h*(c.portrait?.66:.84), ax=w*(c.portrait?.5:.46+jit(r,.03)), R0=m*(c.portrait?.34:.30), H0=m*(c.portrait?.72:.62), step=m*.06, th=m*.05;
    const arch=(x,y,wd,ht)=>{ const rr=wd/2; return `M${f(x)} ${f(y+ht)} L${f(x)} ${f(y+rr)} A${f(rr)} ${f(rr)} 0 0 1 ${f(x+wd)} ${f(y+rr)} L${f(x+wd)} ${f(y+ht)}Z`; };
    d+=`<linearGradient id="${u}af" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${mix(p.a,p.deep,.3)}"/><stop offset=".55" stop-color="${p.a}"/><stop offset="1" stop-color="${mix(p.a,p.hi,.6)}"/></linearGradient><linearGradient id="${u}as" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${mix(p.a,p.deep,.62)}"/><stop offset="1" stop-color="${mix(p.a,p.deep,.3)}"/></linearGradient>${sphereGrad(u,'sp',p.b,p.deep)}`;
    b+=`<ellipse cx="${f(ax)}" cy="${f(baseY)}" rx="${f(m*.52)}" ry="${f(m*.085)}" fill="${p.hi}" fill-opacity=".9"/>`;
    for (let k=0;k<3;k++){ const R=R0-k*step, Hk=H0-k*step, o=arch(ax-R,baseY-Hk,2*R,Hk), i=arch(ax-R+th,baseY-Hk+th,2*(R-th),Hk-th);
      b+=`<path d="${o} ${i}" fill-rule="evenodd" fill="url(#${u}as)" transform="translate(${f(m*.022)} 0)"/><path d="${o} ${i}" fill-rule="evenodd" fill="url(#${u}af)"/>`;
      if (k===2) b+=`<path d="${i}" fill="${mix(p.a,p.bg[1],.5)}" fill-opacity=".45"/>`; }
    const sr=m*.12, sx=ax+R0*.28; b+=`<ellipse cx="${f(sx)}" cy="${f(baseY)}" rx="${f(sr*1.1)}" ry="${f(sr*.22)}" fill="${p.deep}" fill-opacity=".28" filter="url(#${u}bl)"/><circle cx="${f(sx)}" cy="${f(baseY-sr*1.05)}" r="${f(sr)}" fill="url(#${u}sp)"/>`;
    return {defs:d, body:b}; }},

  dunes:{ name:'波纹沙丘', fn(c){ const {w,h,m,u,p,r}=c; const B=base(c,false); let d=B.d, b=B.b;
    for (let i=0;i<15;i++){ const y0=-h*.08+i*(h*1.2/15), amp=m*(.02+r()*.025), fr=Math.PI*2/w*(1+r()*1.2), ph=r()*6.28; let line='';
      for (let x=-10;x<=w+10;x+=w/80) line+=(line?'L':'M')+f(x)+' '+f(y0+amp*Math.sin(x*fr+ph)+amp*.4*Math.sin(x*fr*2.3+ph*1.7));
      d+=`<linearGradient id="${u}d${i}" gradientUnits="userSpaceOnUse" x1="0" y1="${f(y0-amp)}" x2="0" y2="${f(y0+h*.11)}"><stop offset="0" stop-color="${p.hi}"/><stop offset=".3" stop-color="${mix(p.a,p.bg[1],.4)}"/><stop offset=".75" stop-color="${p.bg[1]}"/><stop offset="1" stop-color="${p.deep}"/></linearGradient>`;
      b+=`<path d="${line} L${w+10} ${h+10} L-10 ${h+10}Z" fill="url(#${u}d${i})"/><path d="${line}" fill="none" stroke="${p.hi}" stroke-opacity=".5" stroke-width="${f(m*.0018)}"/>`; }
    const fs=m*.28, fx=w*(c.portrait?.52:.6+jit(r,.04)), fy=h*(c.portrait?.16:.18);
    b+=`<rect x="${f(fx)}" y="${f(fy)}" width="${f(fs)}" height="${f(fs*.8)}" rx="${f(m*.03)}" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="${f(m*.004)}" stroke-dasharray="${f(m*.012)} ${f(m*.01)}"/><circle cx="${f(fx+fs*.32)}" cy="${f(fy+fs*.4)}" r="${f(m*.07)}" fill="url(#${u}gl)"/><circle cx="${f(fx+fs*.32)}" cy="${f(fy+fs*.4)}" r="${f(m*.02)}" fill="${p.b}"/>`;
    return {defs:d, body:b}; }},

  bars:{ name:'声波条', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b;
    for (const rr of [.18,.28,.38,.48]) b+=`<circle cx="${f(w/2)}" cy="${f(cy)}" r="${f(m*rr)}" fill="none" stroke="#fff" stroke-opacity=".1" stroke-width="${f(m*.002)}"/>`;
    const n=c.portrait?22:34;
    for (let i=0;i<n;i++){ const t=i/(n-1), x=w*(.16+.68*t), env=.35+.65*Math.pow(Math.sin(Math.PI*t),1.2), hh=m*.55*env*(.45+.55*r());
      b+=`<line x1="${f(x)}" y1="${f(cy-hh/2)}" x2="${f(x)}" y2="${f(cy+hh/2)}" stroke="${pick(r,[p.a,p.b,p.c])}" stroke-width="${f(m*.011)}" stroke-linecap="round"/>`; }
    return {defs:d, body:b}; }},

  split:{ name:'左右对比', fn(c){ const {w,h,m,u,p,cy}=c; const B=base(c,false); let d=B.d, b='';
    d+=`<linearGradient id="${u}l" x1="0" y1="0" x2=".4" y2="1"><stop offset="0" stop-color="${p.bg[0]}"/><stop offset="1" stop-color="${p.bg[1]}"/></linearGradient><linearGradient id="${u}r" x1="0" y1="0" x2=".4" y2="1"><stop offset="0" stop-color="${mix(p.b,p.deep,.65)}"/><stop offset="1" stop-color="${p.b}"/></linearGradient>`;
    b+=`<rect width="${f(w/2)}" height="${h}" fill="url(#${u}l)"/><rect x="${f(w/2)}" width="${f(w/2)}" height="${h}" fill="url(#${u}r)"/>`;
    b+=`<circle cx="${f(w*.25)}" cy="${f(cy)}" r="${f(m*.13)}" fill="#fff" fill-opacity=".14"/><circle cx="${f(w*.75)}" cy="${f(cy)}" r="${f(m*.13)}" fill="#fff" fill-opacity=".14"/><line x1="${f(w/2)}" y1="0" x2="${f(w/2)}" y2="${h}" stroke="#fff" stroke-opacity=".4" stroke-width="${f(m*.003)}"/>`;
    b+=`<circle cx="${f(w/2)}" cy="${f(cy)}" r="${f(m*.17)}" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="${f(m*.003)}"/><circle cx="${f(w/2)}" cy="${f(cy)}" r="${f(m*.085)}" fill="${p.deep}" fill-opacity=".6" stroke="#fff" stroke-opacity=".5" stroke-width="${f(m*.003)}"/>`;
    const a=m*.035; b+=`<path d="M${f(w/2-a)} ${f(cy)} L${f(w/2+a)} ${f(cy)} M${f(w/2+a*.35)} ${f(cy-a*.6)} L${f(w/2+a)} ${f(cy)} L${f(w/2+a*.35)} ${f(cy+a*.6)}" fill="none" stroke="#fff" stroke-width="${f(m*.007)}" stroke-linecap="round" stroke-linejoin="round"/>`;
    return {defs:d, body:b}; }},

  uiCards:{ name:'界面卡片', fn(c){ const {w,h,m,u,p,cy}=c; const B=base(c); let d=B.d, b=B.b;
    const cw=w*.24, ch=cw*.7, cols=[p.a,p.b,p.c];
    cols.forEach((col,i)=>{ d+=`<linearGradient id="${u}c${i}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${mix(col,'#ffffff',.25)}"/><stop offset="1" stop-color="${mix(col,p.deep,.18)}"/></linearGradient>`; });
    const xs=[.09,.38,.67], ys=[-.62,-.48,-.56];
    xs.forEach((xf,i)=>{ const x=w*xf, y=cy+ch*ys[i];
      b+=`<g filter="url(#${u}sh)"><rect x="${f(x)}" y="${f(y)}" width="${f(cw)}" height="${f(ch)}" rx="${f(m*.022)}" fill="url(#${u}c${i})"/></g><rect x="${f(x+cw*.08)}" y="${f(y+ch*.12)}" width="${f(cw*.32)}" height="${f(m*.013)}" rx="${f(m*.006)}" fill="#fff" fill-opacity=".55"/><circle cx="${f(x+cw*.78)}" cy="${f(y+ch*.55)}" r="${f(ch*.16)}" fill="#fff" fill-opacity=".35"/>`; });
    const ty=cy+ch*.72; [[.09,.33],[.36,.62],[.65,.91]].forEach(([a,z],i)=>{ b+=`<rect x="${f(w*a)}" y="${f(ty)}" width="${f(w*(z-a))}" height="${f(m*.012)}" rx="${f(m*.006)}" fill="${cols[i]}"/>`; });
    b+=`<line x1="${f(w*.48)}" y1="${f(ty-m*.035)}" x2="${f(w*.48)}" y2="${f(ty+m*.045)}" stroke="#fff" stroke-width="${f(m*.004)}" stroke-linecap="round"/>`;
    return {defs:d, body:b}; }},

  landscape:{ name:'月下山景', fn(c){ const {w,h,m,u,p,r}=c; const B=base(c,false); let d=B.d, b='';
    d+=`<linearGradient id="${u}sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.deep}"/><stop offset=".5" stop-color="${p.bg[1]}"/><stop offset=".9" stop-color="${p.bg[2]}"/></linearGradient>`;
    b+=`<rect width="${w}" height="${h}" fill="url(#${u}sky)"/>`;
    for (let i=0;i<70;i++) b+=`<circle cx="${f(r()*w)}" cy="${f(r()*h*.55)}" r="${f(m*(.001+r()*.0025))}" fill="#fff" fill-opacity="${(.3+r()*.7).toFixed(2)}"/>`;
    const mx=w*(.62+r()*.2), my=h*(c.portrait?.34:.42); b+=`<circle cx="${f(mx)}" cy="${f(my)}" r="${f(m*.24)}" fill="url(#${u}gl)"/><circle cx="${f(mx)}" cy="${f(my)}" r="${f(m*.09)}" fill="${p.hi}"/>`;
    let front=null;
    for (let i=0;i<5;i++){ const col=mix(mix(p.bg[1],p.b,.35),p.deep,i/4.5), baseY=h*((c.portrait?.5:.56)+i*.075), amp=m*(.09-i*.012), p1=r()*6, p2=r()*6, p3=r()*6, f1=Math.PI*2/w*(.8+r()*.6);
      const ridge=x=>baseY+amp*(-.6*Math.sin(x*f1+p1)-.3*Math.sin(x*f1*2.1+p2)-.1*Math.sin(x*f1*4.3+p3)); let path='';
      for (let x=-10;x<=w+10;x+=w/90) path+=(path?'L':'M')+f(x)+' '+f(ridge(x));
      d+=`<linearGradient id="${u}m${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}"/><stop offset="1" stop-color="${p.deep}"/></linearGradient>`;
      b+=`<path d="${path} L${w+10} ${h+10} L-10 ${h+10}Z" fill="url(#${u}m${i})"/>`; if (i===4) front=ridge; }
    const fx=w*.66, fy=front(fx); b+=`<circle cx="${f(fx)}" cy="${f(fy-m*.043)}" r="${f(m*.009)}" fill="${p.deep}"/><path d="M${f(fx-m*.008)} ${f(fy-m*.032)} L${f(fx+m*.008)} ${f(fy-m*.032)} L${f(fx+m*.011)} ${f(fy+2)} L${f(fx-m*.011)} ${f(fy+2)}Z" fill="${p.deep}"/>`;
    return {defs:d, body:b}; }},

  orbits:{ name:'行星轨道', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b; const cx=w*.5, R=m*.44;
    d+=sphereGrad(u,'s0',p.a,p.deep)+sphereGrad(u,'s1',p.b,p.deep)+sphereGrad(u,'s2',p.c,p.deep)+sphereGrad(u,'sc',p.hi,p.deep);
    let g=''; const ks=[1,.78,.56,.36];
    ks.forEach(k=>{ g+=`<ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(R*k)}" ry="${f(R*k*.32)}" fill="none" stroke="#fff" stroke-opacity=".24" stroke-width="${f(m*.0025)}"/>`; });
    g+=`<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(m*.1)}" fill="url(#${u}sc)" filter="url(#${u}sh)"/>`;
    ks.forEach((k,i)=>{ const a=r()*Math.PI*2; g+=`<circle cx="${f(cx+R*k*Math.cos(a))}" cy="${f(cy+R*k*.32*Math.sin(a))}" r="${f(m*(.018+r()*.03))}" fill="url(#${u}s${i%3})"/>`; });
    b+=`<g transform="rotate(${f(-12-r()*10)} ${f(cx)} ${f(cy)})">${g}</g>`; return {defs:d, body:b}; }},

  spheres:{ name:'漂浮球体', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b;
    const cols=[p.a,p.b,p.c,p.hi]; cols.forEach((col,i)=>{ d+=sphereGrad(u,'s'+i,col,p.deep); });
    const lay=[[.32,0,.16],[.58,.1,.12],[.71,-.16,.075],[.45,.24,.06],[.22,.22,.05],[.82,.14,.09]];
    lay.forEach(([x,y,s],i)=>{ const px=w*x+jit(r,m*.03), py=cy+m*y+jit(r,m*.03), rr=m*s*(.85+r()*.3);
      b+=`<ellipse cx="${f(px)}" cy="${f(py+rr*1.25)}" rx="${f(rr*.8)}" ry="${f(rr*.16)}" fill="${p.deep}" fill-opacity=".25" filter="url(#${u}bl)"/><circle cx="${f(px)}" cy="${f(py)}" r="${f(rr)}" fill="url(#${u}s${i%4})"/>`; });
    return {defs:d, body:b}; }},

  grid:{ name:'复古网格', fn(c){ const {w,h,m,u,p,r}=c; const B=base(c,false); let d=B.d, b=B.b; const hz=h*(c.portrait?.48:.56), vp=w*.5, sr=m*.23;
    d+=`<linearGradient id="${u}sun" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.b}"/><stop offset="1" stop-color="${p.a}"/></linearGradient><linearGradient id="${u}fl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.bg[1]}"/><stop offset="1" stop-color="${p.deep}"/></linearGradient>`;
    let stripes=''; for (let i=0;i<5;i++){ const y=hz-sr*.55+i*sr*.13; stripes+=`<rect x="0" y="${f(y)}" width="${w}" height="${f(sr*.035*(i+1))}" fill="#000"/>`; }
    d+=`<mask id="${u}sm"><rect width="${w}" height="${f(hz)}" fill="#fff"/>${stripes}</mask>`;
    b+=`<circle cx="${f(vp)}" cy="${f(hz)}" r="${f(sr*1.9)}" fill="url(#${u}gl)"/><circle cx="${f(vp)}" cy="${f(hz)}" r="${f(sr)}" fill="url(#${u}sun)" mask="url(#${u}sm)"/>`;
    b+=`<rect y="${f(hz)}" width="${w}" height="${f(h-hz)}" fill="url(#${u}fl)"/>`;
    for (let i=-14;i<=14;i++) b+=`<line x1="${f(vp)}" y1="${f(hz)}" x2="${f(vp+i*w*.11)}" y2="${h}" stroke="${p.a}" stroke-opacity=".5" stroke-width="${f(m*.002)}"/>`;
    for (let t=1;t<=10;t++){ const y=hz+(h-hz)*Math.pow(t/10,2); b+=`<line x1="0" y1="${f(y)}" x2="${w}" y2="${f(y)}" stroke="${p.a}" stroke-opacity=".5" stroke-width="${f(m*.002)}"/>`; }
    b+=`<line x1="0" y1="${f(hz)}" x2="${w}" y2="${f(hz)}" stroke="${p.hi}" stroke-opacity=".8" stroke-width="${f(m*.003)}"/>`;
    for (let i=0;i<30;i++) b+=`<circle cx="${f(r()*w)}" cy="${f(r()*hz*.8)}" r="${f(m*(.001+r()*.002))}" fill="#fff" fill-opacity=".7"/>`;
    return {defs:d, body:b}; }},

  blobs:{ name:'色彩光斑', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c,false); let d=B.d, b=B.b;
    [[p.a,.28,.35,.34],[p.b,.72,.38,.3],[p.c,.5,.78,.28],[p.hi,.84,.82,.2]].forEach(([col,x,y,s])=>{ b+=`<circle cx="${f(w*x+jit(r,m*.05))}" cy="${f(h*y+jit(r,m*.05))}" r="${f(m*s)}" fill="${col}" fill-opacity=".72" filter="url(#${u}bb)"/>`; });
    const lx=w*.5, lr=m*.21;
    b+=`<circle cx="${f(lx)}" cy="${f(cy)}" r="${f(lr)}" fill="#fff" fill-opacity=".10" stroke="#fff" stroke-opacity=".6" stroke-width="${f(m*.004)}" filter="url(#${u}sh)"/><path d="M${f(lx-lr*.62)} ${f(cy-lr*.35)} A${f(lr*.75)} ${f(lr*.75)} 0 0 1 ${f(lx-lr*.1)} ${f(cy-lr*.72)}" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="${f(m*.007)}" stroke-linecap="round"/>`;
    b+=star(w*.76,h*.24,m*.035,'#fff')+star(w*.2,h*.7,m*.02,p.hi);
    return {defs:d, body:b}; }},

  rings:{ name:'光环弹簧', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b;
    d+=`<linearGradient id="${u}rg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${p.a}"/><stop offset=".5" stop-color="${p.b}"/><stop offset="1" stop-color="${p.hi}"/></linearGradient>`;
    const n=7, tilt=-8+jit(r,6); let g='';
    for (let i=0;i<n;i++){ const t=i/(n-1), y=cy-m*.2+t*m*.4, rx=m*(.22+.08*Math.sin(Math.PI*t)); g+=`<ellipse cx="${f(w*.5)}" cy="${f(y)}" rx="${f(rx)}" ry="${f(m*.07)}" fill="none" stroke="url(#${u}rg)" stroke-width="${f(m*.026)}" stroke-opacity="${(.55+.45*t).toFixed(2)}"/>`; }
    b+=`<circle cx="${f(w*.5)}" cy="${f(cy)}" r="${f(m*.42)}" fill="url(#${u}gl)"/><g transform="rotate(${f(tilt)} ${f(w*.5)} ${f(cy)})" filter="url(#${u}sh)">${g}</g>`;
    return {defs:d, body:b}; }},

  steps:{ name:'等距增长', fn(c){ const {w,h,m,u,p,cy}=c; const B=base(c); let d=B.d, b=B.b;
    const s=m*.072, n=5, x0=w*.5-n*s*1.15, y0=cy+m*.24;
    b+=`<ellipse cx="${f(w*.5)}" cy="${f(y0+s*.4)}" rx="${f(n*s*1.4)}" ry="${f(s*.9)}" fill="${p.deep}" fill-opacity=".3" filter="url(#${u}bl)"/>`;
    for (let i=n-1;i>=0;i--){ const col=i===n-1?p.b:p.a; b+=isoBox(x0+i*s*2.3, y0-i*s*.32, s, m*(.08+i*.075), col, p.deep); }
    b+=star(x0+(n-1)*s*2.3+s, y0-(n-1)*s*.32-m*(.08+(n-1)*.075)-s*1.4, m*.03, p.hi);
    return {defs:d, body:b}; }},

  frames:{ name:'取景框', fn(c){ const {w,h,m,u,p,cy}=c; const B=base(c); let d=B.d, b=B.b; const ar=w>h?1.4:1;
    for (let k=0;k<5;k++){ const s=1-k*.17, rw=m*.62*s*ar, rh=m*.44*s; b+=`<rect x="${f(w*.5-rw/2)}" y="${f(cy-rh/2-k*m*.012)}" width="${f(rw)}" height="${f(rh)}" rx="${f(m*.03*s)}" fill="#fff" fill-opacity=".03" stroke="#fff" stroke-opacity="${(.55-.09*k).toFixed(2)}" stroke-width="${f(m*.003)}"/>`; }
    const bw=m*.16*ar, bh=m*.11, L=m*.035, x1=w*.5-bw, x2=w*.5+bw, y1=cy-bh-m*.05, y2=cy+bh-m*.05;
    b+=`<path d="M${f(x1)} ${f(y1+L)}V${f(y1)}H${f(x1+L)} M${f(x2-L)} ${f(y1)}H${f(x2)}V${f(y1+L)} M${f(x2)} ${f(y2-L)}V${f(y2)}H${f(x2-L)} M${f(x1+L)} ${f(y2)}H${f(x1)}V${f(y2-L)}" fill="none" stroke="${p.a}" stroke-width="${f(m*.006)}" stroke-linecap="round"/>`;
    b+=`<circle cx="${f(w*.5)}" cy="${f(cy-m*.05)}" r="${f(m*.06)}" fill="url(#${u}gl)"/><circle cx="${f(w*.5)}" cy="${f(cy-m*.05)}" r="${f(m*.014)}" fill="${p.b}"/>`;
    return {defs:d, body:b}; }},

  galaxy:{ name:'粒子星系', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b; let g='';
    for (let i=0;i<650;i++){ const arm=i%3, t=r(), ang=t*3.6*Math.PI+arm*2*Math.PI/3+jit(r,.25), rad=Math.pow(t,.8)*m*.62;
      g+=`<circle cx="${f(Math.cos(ang)*rad+jit(r,m*.02))}" cy="${f(Math.sin(ang)*rad+jit(r,m*.02))}" r="${f(m*(.0018+r()*.004)*(1-t*.5))}" fill="${r()<.2?p.b:mix(p.hi,p.a,t)}" fill-opacity="${(.4+r()*.6).toFixed(2)}"/>`; }
    b+=`<circle cx="${f(w*.5)}" cy="${f(cy)}" r="${f(m*.22)}" fill="url(#${u}gl)"/><g transform="translate(${f(w*.5)} ${f(cy)}) rotate(${f(-20+jit(r,10))}) scale(1 .5)">${g}</g><circle cx="${f(w*.5)}" cy="${f(cy)}" r="${f(m*.035)}" fill="${p.hi}" filter="url(#${u}bl)"/>`;
    return {defs:d, body:b}; }},

  cubes:{ name:'漂浮方块', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b; const cols=[p.a,p.b,p.c];
    const lay=[[.8,-.2,.05],[.55,-.14,.08],[.22,.18,.05],[.45,.2,.06],[.3,-.04,.11],[.68,.08,.13]];
    lay.forEach(([x,y,s],i)=>{ const sz=m*s*(.85+r()*.3), px=w*x+jit(r,m*.03), py=cy+m*y+jit(r,m*.02);
      b+=`<g filter="url(#${u}sh)">${isoBox(px-sz,py+sz/2,sz,sz,cols[i%3],p.deep)}</g>`; });
    return {defs:d, body:b}; }},

  beams:{ name:'舞台光束', fn(c){ const {w,h,m,u,p,r}=c; const B=base(c,false); let d=B.d, b=B.b; const ox=w*.5, oy=-h*.06, L=h*1.4;
    d+=`<linearGradient id="${u}bm" gradientUnits="userSpaceOnUse" x1="0" y1="${f(oy)}" x2="0" y2="${h}"><stop offset="0" stop-color="${p.hi}" stop-opacity=".7"/><stop offset="1" stop-color="${p.hi}" stop-opacity="0"/></linearGradient>${sphereGrad(u,'s0',p.a,p.deep)}${sphereGrad(u,'s1',p.b,p.deep)}`;
    for (let i=0;i<9;i++){ const ang=Math.PI*(.28+.44*i/8)+jit(r,.03), sp=.03+r()*.02;
      const x1=ox+Math.cos(ang-sp)*L, y1=oy+Math.sin(ang-sp)*L, x2=ox+Math.cos(ang+sp)*L, y2=oy+Math.sin(ang+sp)*L;
      b+=`<polygon points="${f(ox)},${f(oy)} ${f(x1)},${f(y1)} ${f(x2)},${f(y2)}" fill="url(#${u}bm)" opacity="${i%2?.55:.3}"/>`; }
    b+=`<ellipse cx="${f(ox)}" cy="${f(h*.95)}" rx="${f(w*.4)}" ry="${f(m*.08)}" fill="${p.hi}" fill-opacity=".35" filter="url(#${u}bb)"/>`;
    [[.36,.55,.05,0],[.62,.48,.075,1],[.52,.72,.035,0]].forEach(([x,y,s,k])=>{ b+=`<circle cx="${f(w*x)}" cy="${f(h*y)}" r="${f(m*s)}" fill="url(#${u}s${k})"/>`; });
    return {defs:d, body:b}; }},

  chat:{ name:'对话气泡', fn(c){ const {w,h,m,u,p,cy}=c; const B=base(c); let d=B.d, b=B.b;
    d+=`<linearGradient id="${u}cb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.a}"/><stop offset="1" stop-color="${mix(p.a,p.b,.6)}"/></linearGradient>`;
    const sc=c.portrait?1.35:1;
    const list=[{x:.14,y:-.26,w:.42,hh:.17,side:'l',kind:'glass'},{x:.40,y:-.03,w:.44,hh:.15,side:'r',kind:'accent'},{x:.17,y:.19,w:.28,hh:.12,side:'l',kind:'typing'}];
    list.forEach(q=>{ const bw=w*q.w*Math.min(sc,1.6), bh=m*q.hh, x=Math.min(w*q.x, w-bw-m*.05), y=cy+m*q.y, rr=bh*.36, tx=q.side==='l'?x+rr:x+bw-rr;
      const fill=q.kind==='accent'?`url(#${u}cb)`:'#fff', fo=q.kind==='accent'?1:.16;
      b+=`<g filter="url(#${u}sh)"><rect x="${f(x)}" y="${f(y)}" width="${f(bw)}" height="${f(bh)}" rx="${f(rr)}" fill="${fill}" fill-opacity="${fo}" stroke="#fff" stroke-opacity="${q.kind==='accent'?0:.45}" stroke-width="${f(m*.003)}"/><path d="M${f(tx-rr*.4)} ${f(y+bh-1)} L${f(q.side==='l'?tx-rr*.9:tx+rr*.9)} ${f(y+bh+rr*.6)} L${f(tx+rr*.4)} ${f(y+bh-1)}Z" fill="${fill}" fill-opacity="${fo}"/></g>`;
      if (q.kind==='typing'){ for (let i=0;i<3;i++) b+=`<circle cx="${f(x+bw*(.3+i*.2))}" cy="${f(y+bh/2)}" r="${f(bh*.1)}" fill="#fff" fill-opacity="${(.5+i*.2).toFixed(2)}"/>`; }
      else { const lc=q.kind==='accent'?p.deep:'#fff'; b+=`<rect x="${f(x+rr)}" y="${f(y+bh*.32)}" width="${f(bw*.6)}" height="${f(bh*.12)}" rx="${f(bh*.06)}" fill="${lc}" fill-opacity=".55"/><rect x="${f(x+rr)}" y="${f(y+bh*.58)}" width="${f(bw*.38)}" height="${f(bh*.12)}" rx="${f(bh*.06)}" fill="${lc}" fill-opacity=".35"/>`; } });
    b+=star(w*.84,cy-m*.3,m*.045,p.hi)+star(w*.9,cy-m*.2,m*.022,p.b);
    return {defs:d, body:b}; }},

  network:{ name:'神经网络', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b; d+=sphereGrad(u,'hub',p.hi,p.a);
    const pts=[]; for (let i=0;i<20;i++) pts.push([w*(.1+r()*.8), cy+jit(r,m*.34)]); const hub=[w*.5,cy]; const cols=[p.a,p.b,p.c]; const seen=new Set();
    pts.forEach((q,i)=>{ const near=pts.map((o,j)=>[j,(o[0]-q[0])**2+(o[1]-q[1])**2]).filter(x=>x[0]!==i).sort((a,b2)=>a[1]-b2[1]).slice(0,2);
      near.forEach(([j])=>{ const key=i<j?i+'-'+j:j+'-'+i; if (seen.has(key)) return; seen.add(key); b+=`<line x1="${f(q[0])}" y1="${f(q[1])}" x2="${f(pts[j][0])}" y2="${f(pts[j][1])}" stroke="#fff" stroke-opacity=".22" stroke-width="${f(m*.0022)}"/>`; }); });
    pts.map((q,i)=>[i,(q[0]-hub[0])**2+(q[1]-hub[1])**2]).sort((a,b2)=>a[1]-b2[1]).slice(0,6).forEach(([i])=>{ b+=`<line x1="${f(hub[0])}" y1="${f(hub[1])}" x2="${f(pts[i][0])}" y2="${f(pts[i][1])}" stroke="${p.a}" stroke-opacity=".6" stroke-width="${f(m*.003)}"/>`; });
    pts.forEach((q,i)=>{ const rr=m*(.006+r()*.009), col=cols[i%3]; b+=`<circle cx="${f(q[0])}" cy="${f(q[1])}" r="${f(rr*3)}" fill="${col}" fill-opacity=".18"/><circle cx="${f(q[0])}" cy="${f(q[1])}" r="${f(rr)}" fill="${col}"/>`; });
    b+=`<circle cx="${f(hub[0])}" cy="${f(hub[1])}" r="${f(m*.14)}" fill="url(#${u}gl)"/><circle cx="${f(hub[0])}" cy="${f(hub[1])}" r="${f(m*.05)}" fill="url(#${u}hub)"/>`;
    return {defs:d, body:b}; }},

  capsules:{ name:'胶囊阵列', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b; const th=m*.085;
    const cmap={a:p.a,b:p.b,c:p.c}; ['a','b','c'].forEach(k=>{ d+=`<linearGradient id="${u}k${k}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${mix(cmap[k],'#ffffff',.3)}"/><stop offset="1" stop-color="${cmap[k]}"/></linearGradient>`; });
    const list=[[-.42,-1,.38,'a'],[.02,-1,.22,'g'],[-.3,0,.26,'b'],[.02,0,.4,'c'],[-.5,1,.3,'g'],[-.12,1,.42,'a'],[.36,1,.16,'b']];
    let g=''; list.forEach(([x,row,len,k])=>{ const L=m*len*(.9+r()*.2), px=w*.5+m*x, py=cy+row*th*1.3-th/2;
      g+= k==='g' ? `<rect x="${f(px)}" y="${f(py)}" width="${f(L)}" height="${f(th)}" rx="${f(th/2)}" fill="#fff" fill-opacity=".16" stroke="#fff" stroke-opacity=".55" stroke-width="${f(m*.003)}"/>`
                  : `<rect x="${f(px)}" y="${f(py)}" width="${f(L)}" height="${f(th)}" rx="${f(th/2)}" fill="url(#${u}k${k})"/>`; });
    b+=`<g transform="rotate(${f(-28+jit(r,6))} ${f(w*.5)} ${f(cy)})" filter="url(#${u}sh)">${g}</g>`; return {defs:d, body:b}; }},

  halftone:{ name:'网点球', fn(c){ const {w,h,m,u,p,cy}=c; const B=base(c); let d=B.d, b=B.b; const st=m*.032, R=m*.34, cx=w*.55, lx=cx-R*.35, ly=cy-R*.35;
    for (let y=st/2;y<h;y+=st) for (let x=st/2;x<w;x+=st){ const dd=Math.hypot(x-cx,y-cy);
      if (dd<R){ const k=Math.max(0,1-Math.hypot(x-lx,y-ly)/(R*1.5)); b+=`<circle cx="${f(x)}" cy="${f(y)}" r="${f(st*.48*(.22+.78*k))}" fill="${mix(p.a,p.b,(y-(cy-R))/(2*R))}"/>`; }
      else if (dd<R*1.9) b+=`<circle cx="${f(x)}" cy="${f(y)}" r="${f(st*.07)}" fill="#fff" fill-opacity=".3"/>`; }
    return {defs:d, body:b}; }},

  contour:{ name:'等高线', fn(c){ const {w,h,m,u,p,r,cy}=c; const B=base(c); let d=B.d, b=B.b; const cx=w*(.5+jit(r,.06)), ar=w>h?1.35:1, ph1=r()*6, ph2=r()*6, N=15;
    for (let k=N-1;k>=0;k--){ const bs=m*(.04+k*.03); let path='';
      for (let a=0;a<=Math.PI*2+.01;a+=Math.PI*2/90){ const rad=bs*(1+.18*Math.sin(3*a+ph1+k*.2)+.1*Math.sin(5*a+ph2)); path+=(path?'L':'M')+f(cx+rad*Math.cos(a)*ar)+' '+f(cy+rad*Math.sin(a)); }
      b+=`<path d="${path}Z" fill="${k===0?p.hi:'none'}" fill-opacity="${k===0?.6:0}" stroke="${mix(p.a,p.b,k/N)}" stroke-opacity=".8" stroke-width="${f(m*.0028)}"/>`; }
    b+=`<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(m*.12)}" fill="url(#${u}gl)"/>`; return {defs:d, body:b}; }},

  film:{ name:'胶片帧', fn(c){ const {w,h,m,u,p,cy}=c; const B=base(c); let d=B.d, b=B.b; const fh=m*.3, fw=fh*1.35, gap=m*.03, cols=[p.a,p.b,p.c,p.hi];
    cols.forEach((col,i)=>{ d+=`<linearGradient id="${u}t${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mix(col,'#ffffff',.2)}"/><stop offset="1" stop-color="${mix(col,p.deep,.35)}"/></linearGradient>`; });
    let g=`<rect x="${f(-w*.2)}" y="${f(cy-fh/2-m*.06)}" width="${f(w*1.4)}" height="${f(fh+m*.12)}" rx="${f(m*.012)}" fill="${p.deep}" fill-opacity=".88"/>`;
    for (let x=-w*.2+m*.02;x<w*1.2;x+=m*.04){ g+=`<rect x="${f(x)}" y="${f(cy-fh/2-m*.045)}" width="${f(m*.018)}" height="${f(m*.022)}" rx="${f(m*.004)}" fill="#fff" fill-opacity=".7"/><rect x="${f(x)}" y="${f(cy+fh/2+m*.023)}" width="${f(m*.018)}" height="${f(m*.022)}" rx="${f(m*.004)}" fill="#fff" fill-opacity=".7"/>`; }
    let i=0; for (let x=-w*.15;x<w*1.15;x+=fw+gap,i++){ const y=cy-fh/2; g+=`<rect x="${f(x)}" y="${f(y)}" width="${f(fw)}" height="${f(fh)}" rx="${f(m*.008)}" fill="url(#${u}t${i%4})"/><circle cx="${f(x+fw*.68)}" cy="${f(y+fh*.38)}" r="${f(fh*.13)}" fill="#fff" fill-opacity=".75"/><path d="M${f(x)} ${f(y+fh*.78)} Q${f(x+fw*.3)} ${f(y+fh*.58)} ${f(x+fw*.55)} ${f(y+fh*.74)} T${f(x+fw)} ${f(y+fh*.68)} V${f(y+fh)} H${f(x)}Z" fill="${p.deep}" fill-opacity=".35"/>`; }
    b+=`<g transform="rotate(-10 ${f(w*.5)} ${f(cy)})" filter="url(#${u}sh)">${g}</g>`; return {defs:d, body:b}; }},
};
const MOTIF_KEYS = Object.keys(MOTIFS);
const PAL_KEYS = Object.keys(PALETTES);

/* ================= 文字层（统一排版规则） ================= */
function overlay(c, o){
  const {w,h,m,u,p}=c; const pad=m*.058; const dark=p.ink==='dark';
  const txt=dark?'#3b1d0c':'#ffffff', pillFill=dark?'rgba(255,255,255,.55)':'rgba(255,255,255,.16)', pillStroke=dark?'rgba(140,70,20,.22)':'rgba(255,255,255,.4)';
  const fs=m*.04, ph=fs*2.0, s=o.series; let defs='', b='';
  const hero = s.heroDate && o.heroDate && !o.headline && !o.heroText;
  if (o.showLabel){
    const pw=textW(o.label,fs)+fs*2.3;
    b+=`<g transform="translate(${f(pad)} ${f(pad)})"><rect width="${f(pw)}" height="${f(ph)}" rx="${f(ph/2)}" fill="${pillFill}" stroke="${pillStroke}" stroke-width="${f(m*.0025)}"/><circle cx="${f(fs*.95)}" cy="${f(ph/2)}" r="${f(fs*.24)}" fill="${dark?p.a:p.a}"/><text x="${f(fs*1.55)}" y="${f(ph/2+fs*.36)}" font-size="${f(fs)}" font-weight="600" fill="${txt}" font-family="${FONT_CN}">${escX(o.label)}</text></g>`;
    if (o.badge){ const bfs=fs*.72, bw=textW(o.badge,bfs)+bfs*1.4, bh=bfs*1.75;
      b+=`<g transform="translate(${f(pad+pw+fs*.4)} ${f(pad+(ph-bh)/2)})"><rect width="${f(bw)}" height="${f(bh)}" rx="${f(bh/2)}" fill="${p.a}"/><text x="${f(bw/2)}" y="${f(bh/2+bfs*.36)}" text-anchor="middle" font-size="${f(bfs)}" font-weight="800" fill="${dark?'#ffffff':'#1d1430'}" font-family="${FONT_CN}">${escX(o.badge)}</text></g>`; }
  }
  if (o.showDate && !hero){
    const dt=(o.showIssue?`No.${String(o.dp.issue).padStart(3,'0')} · `:'')+fmtDate(o.dp,o.dateStyle), dfs=fs*.85, pw=textW(dt,dfs)+dfs*1.6;
    b+=`<g transform="translate(${f(w-pad-pw)} ${f(pad+(ph-dfs*2)/2)})"><rect width="${f(pw)}" height="${f(dfs*2)}" rx="${f(dfs)}" fill="${pillFill}" stroke="${pillStroke}" stroke-width="${f(m*.0025)}"/><text x="${f(pw/2)}" y="${f(dfs*1.36)}" text-anchor="middle" font-size="${f(dfs)}" font-weight="600" fill="${txt}" font-family="${FONT_CN}">${escX(dt)}</text></g>`;
  }
  const bfs=m*.026, brandOn=o.showBrand&&o.brand;
  if (hero){
    const big=m*(c.portrait?.17:.15), sub=m*.032, yBig=h-pad-(brandOn?bfs*1.9:0)-sub*1.9;
    if (!dark){ defs+=`<linearGradient id="${u}hs" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.deep}" stop-opacity="0"/><stop offset="1" stop-color="${p.deep}" stop-opacity=".55"/></linearGradient>`; b+=`<rect y="${f(yBig-big*1.3)}" width="${w}" height="${f(h-yBig+big*1.3)}" fill="url(#${u}hs)"/>`; }
    b+=`<text x="${f(pad-big*.04)}" y="${f(yBig)}" font-size="${f(big)}" font-weight="800" fill="${txt}" font-family="${FONT_NUM}" letter-spacing="${f(-big*.02)}">${o.dp.MM}.${o.dp.DD}</text>`;
    b+=`<text x="${f(pad)}" y="${f(yBig+sub*1.7)}" font-size="${f(sub)}" font-weight="600" fill="${txt}" fill-opacity=".85" font-family="${FONT_CN}" letter-spacing="${f(sub*.06)}">${escX(o.label)} · ${WEEK[o.dp.wd]}${o.showIssue?` · No.${String(o.dp.issue).padStart(3,'0')}`:''}</text>`;
  }
  if (o.heroText){
    const isCJK=/[\u2E80-\uFFFF]/.test(o.heroText);
    const vm=o.heroText.match(/^(.*?\S)(\s+[vV]?\d+(?:\.\d+)*[A-Za-z+]*)$/);
    const name=vm?vm[1]:o.heroText, ver=vm?vm[2]:'';
    const fsH=Math.min(m*(c.portrait?.2:.21), (w-pad*2)*.88/Math.max(1,textW(o.heroText,1)*(isCJK?1:1.06)));
    const restFs=m*.052, subFs=m*.034;
    const lines=o.heroRest?wrapBalanced(o.heroRest,restFs,w-pad*2.4,2):[];
    const blockH=fsH*.78+(lines.length?restFs*.9+lines.length*restFs*1.3:0)+(o.sub?subFs*1.9:0);
    const top=h*(c.portrait?.47:.53)-blockH/2, yHero=top+fsH*.78;
    const onTxt=dark?p.deep:'#ffffff';
    defs+=`<linearGradient id="${u}hg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${dark?mix(p.deep,'#000000',.2):'#ffffff'}"/><stop offset="1" stop-color="${dark?p.deep:p.hi}"/></linearGradient><linearGradient id="${u}vg2" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${p.a}"/><stop offset="1" stop-color="${dark?p.c:p.b}"/></linearGradient><filter id="${u}hsd" x="-20%" y="-40%" width="140%" height="180%"><feDropShadow dx="0" dy="${f(m*.01)}" stdDeviation="${f(m*.02)}" flood-color="${p.deep}" flood-opacity="${dark?.18:.55}"/></filter>`;
    b+=`<ellipse cx="${f(w/2)}" cy="${f(top+blockH/2)}" rx="${f(w*.5)}" ry="${f(blockH*.75+m*.08)}" fill="${dark?p.hi:p.deep}" fill-opacity="${dark?.75:.55}" filter="url(#${u}bb)"/>`;
    b+=`<text x="${f(w/2)}" y="${f(yHero)}" text-anchor="middle" font-size="${f(fsH)}" font-weight="800" fill="url(#${u}hg)" font-family="${isCJK?FONT_CN:FONT_NUM}" letter-spacing="${f(-fsH*.02)}" filter="url(#${u}hsd)">${escX(name)}${ver?`<tspan fill="url(#${u}vg2)">${escX(ver)}</tspan>`:''}</text>`;
    lines.forEach((ln,i)=>{ b+=`<text x="${f(w/2)}" y="${f(yHero+restFs*1.6+i*restFs*1.3)}" text-anchor="middle" font-size="${f(restFs)}" font-weight="700" fill="${onTxt}" fill-opacity=".95" font-family="${FONT_CN}">${escX(ln)}</text>`; });
    if (o.sub) b+=`<text x="${f(w/2)}" y="${f(yHero+restFs*1.6+lines.length*restFs*1.3+subFs*.6)}" text-anchor="middle" font-size="${f(subFs)}" font-weight="600" fill="${onTxt}" fill-opacity=".75" font-family="${FONT_CN}">${escX(o.sub)}</text>`;
  }
  if (o.headline){
    const hfs=m*(c.portrait?.082:.072), lh=hfs*1.28, subFs=hfs*.42, lines=wrapBalanced(o.headline,hfs,w-pad*2,c.portrait?3:2);
    const lastY=h-pad-(brandOn?bfs*1.8:0)-hfs*.2, firstY=lastY-(lines.length-1)*lh, top=firstY-hfs-(o.sub?subFs*2.2:0)-pad*1.6;
    defs+=`<linearGradient id="${u}scrim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0f0a1e" stop-opacity="0"/><stop offset="1" stop-color="#0f0a1e" stop-opacity=".66"/></linearGradient>`;
    b+=`<rect y="${f(top)}" width="${w}" height="${f(h-top)}" fill="url(#${u}scrim)"/>`;
    if (o.sub) b+=`<text x="${f(pad)}" y="${f(firstY-hfs-subFs*.5)}" font-size="${f(subFs)}" font-weight="600" fill="#fff" fill-opacity=".82" font-family="${FONT_CN}">${escX(o.sub)}</text>`;
    lines.forEach((ln,i)=>{ b+=`<text x="${f(pad)}" y="${f(firstY+i*lh)}" font-size="${f(hfs)}" font-weight="800" fill="#fff" font-family="${FONT_CN}" letter-spacing="${f(-hfs*.01)}">${escX(ln)}</text>`; });
  }
  if (brandOn){
    const onScrim=o.headline||(hero&&!dark), left=o.headline||hero;
    b+=`<text x="${f(left?pad:w-pad)}" y="${f(h-pad*.85)}" text-anchor="${left?'start':'end'}" font-size="${f(bfs)}" font-weight="600" fill="${onScrim?'#fff':txt}" fill-opacity=".72" font-family="${FONT_CN}" letter-spacing="${f(bfs*.06)}">${escX(o.brand)}</text>`;
  }
  return {defs, body:b};
}

/* ================= 抽模板 ================= */
function chooseTemplate(seedKey, x, avoid){
  const s=SERIES.find(v=>v.key===x.series)||SERIES[0];
  const lockM = x.lockMotif||'random', lockP = x.lockPal||'random';
  const mp = MOTIF_KEYS.filter(k=>(x.motifPool||MOTIF_KEYS).includes(k)), pp = PAL_KEYS.filter(k=>(x.palPool||PAL_KEYS).includes(k));
  const mPool = lockM!=='random' && MOTIFS[lockM] ? [lockM] : (mp.length ? mp : MOTIF_KEYS);
  const pPool = lockP!=='random' && PALETTES[lockP] ? [lockP] : x.seriesPal ? [s.palette] : (pp.length ? pp : PAL_KEYS);
  const r=rng(hashStr(seedKey));
  let cand=mPool.filter(k=>!avoid||!avoid.has(k)); if (!cand.length) cand=mPool;
  return { motif: cand[Math.floor(r()*cand.length)], palette: pPool[Math.floor(r()*pPool.length)] };
}

function renderSVG(x, opt={}){
  const size=SIZES[opt.size||x.size]||SIZES.card, w=size.w, h=size.h, m=Math.min(w,h);
  const s=SERIES.find(v=>v.key===x.series)||SERIES[0];
  const tpl = opt.tpl || x.pin || chooseTemplate(`${s.key}|${x.date}|${x.variant||0}`, x);
  const u='k'+(UID++)+'_', p=PALETTES[tpl.palette], portrait=h>w*1.05;
  const dp=dateParts(x.date, x.epoch); if (x.issueOverride) dp.issue=Number(x.issueOverride);
  const o={...x, ...opt, dp, series:s, label:(opt.label ?? x.label) || s.label};
  { let heroText=(o.hero||'').trim(), rest=o.headline||'';
    if (!heroText && s.heroAuto && o.heroAuto!==false && rest){ const ex=extractHero(rest); if (ex){ heroText=ex.hero; rest=ex.rest; } }
    else if (heroText && rest.includes(heroText)) rest=rest.replace(heroText,'').replace(/^[\s,，:：|\-–—]+|[\s,，:：|\-–—]+$/g,'').trim();
    o.heroText=heroText; o.heroRest=heroText?rest:''; if (heroText) o.headline=''; }
  const c={w,h,m,u,p,o,portrait,cy:h*(portrait?(o.headline?.34:.40):(o.headline?.40:.5)),r:rng(hashStr(`${tpl.motif}|${tpl.palette}|${x.date}|${x.variant||0}`))};
  const art=MOTIFS[tpl.motif].fn(c), ov=overlay(c,o);
  const grainOn = opt.grain ?? x.grain;
  const gD = grainOn ? `<filter id="${u}gr" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>` : '';
  const gR = grainOn ? `<rect width="${w}" height="${h}" filter="url(#${u}gr)" opacity=".06"/>` : '';
  return { svg:`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs>${art.defs}${ov.defs}${gD}</defs>${art.body}${gR}${ov.body}</svg>`, tpl };
}

/* ================= 对外高层 API（给 Mira 集成用） ================= */
const DEFAULTS = {
  series:'daily', size:'card', date:null, variant:0, issueOverride:'', epoch:'2026-09-13',
  headline:'', sub:'', badge:null, brand:'Mira · miraduo.cn', label:'', dateStyle:'md', hero:'', heroAuto:true,
  showLabel:true, showDate:true, showIssue:true, showBrand:true, heroDate:true, grain:true,
  seriesPal:false, lockMotif:'random', lockPal:'random', motifPool:null, palPool:null, pin:null,
};
function normalize(opts){
  const o = Object.assign({}, DEFAULTS, opts||{});
  if (opts && opts.title != null) o.headline = opts.title;
  if (opts && opts.subtitle != null) o.sub = opts.subtitle;
  if (opts && opts.issue != null) o.issueOverride = opts.issue;
  if (opts && opts.motif) o.lockMotif = opts.motif;
  if (opts && opts.palette) o.lockPal = opts.palette;
  if (opts && opts.seed != null) o.variant = opts.seed;
  if (!o.date) o.date = todayISO();
  const s = SERIES.find(v=>v.key===o.series) || SERIES[0]; o.series = s.key;
  if (o.badge == null) o.badge = s.badge || '';
  o.motifPool = o.motifPool || MOTIF_KEYS.slice(); o.palPool = o.palPool || PAL_KEYS.slice();
  return o;
}
function fileNameFor(x){ const s=SERIES.find(v=>v.key===x.series)||SERIES[0]; const iss=x.issueOverride||dateParts(x.date,x.epoch).issue;
  return `${x.date}_${(x.label||s.label).replace(/[\s·/\\:*?"<>|]+/g,'')}_No${String(iss).padStart(3,'0')}.png`; }
/** 单张：MiraCover.render({ series:'model', title:'Seedream 5.5 锁脸更稳了', date:'2026-12-18', size:'card' }) */
function render(opts){
  const o = normalize(opts); const size = SIZES[o.size]||SIZES.card;
  const res = renderSVG(o, o.pin ? {tpl:o.pin} : {});
  return { svg:res.svg, width:size.w, height:size.h, template:{ motif:res.tpl.motif, motifName:MOTIFS[res.tpl.motif].name, palette:res.tpl.palette, paletteName:PALETTES[res.tpl.palette].name }, fileName:fileNameFor(o) };
}
/** 批量：同一批内画面不重复。items: [{series,title,date,badge}]，shared: 公共参数 */
function batch(items, shared){
  const used = new Set(); const salt = (shared && shared.batchSalt) || 0;
  return (items||[]).map((it,i)=>{
    const o = normalize(Object.assign({}, shared, it));
    const poolN = o.lockMotif!=='random' ? 1 : o.motifPool.length; if (used.size>=poolN) used.clear();
    const tpl = it.pin || chooseTemplate(`${o.series}|${o.date}|batch${salt}|${i}`, o, used); used.add(tpl.motif);
    const res = renderSVG(o, {tpl}); const size = SIZES[o.size]||SIZES.card;
    return { svg:res.svg, width:size.w, height:size.h, template:{ motif:tpl.motif, motifName:MOTIFS[tpl.motif].name, palette:tpl.palette, paletteName:PALETTES[tpl.palette].name }, tpl, fileName:fileNameFor(o) };
  });
}

async function svgToPng(svg){
  const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml;charset=utf-8'}));
  try{ const img=new Image(); await new Promise((res,rej)=>{ img.onload=res; img.onerror=()=>rej(new Error('SVG 渲染失败')); img.src=url; });
    const cv=document.createElement('canvas'); cv.width=img.naturalWidth||img.width; cv.height=img.naturalHeight||img.height; cv.getContext('2d').drawImage(img,0,0);
    return await new Promise(res=>cv.toBlob(res,'image/png')); } finally { URL.revokeObjectURL(url); }
}

const CRC_T=(()=>{ const t=new Uint32Array(256); for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c=c&1?0xEDB88320^(c>>>1):c>>>1; t[n]=c>>>0; } return t; })();
function crc32(buf){ let c=0xFFFFFFFF; for(let i=0;i<buf.length;i++) c=CRC_T[(c^buf[i])&0xFF]^(c>>>8); return (c^0xFFFFFFFF)>>>0; }
function makeZip(files){
  const enc=new TextEncoder(), parts=[], central=[]; let offset=0;
  for (const fl of files){ const name=enc.encode(fl.name), data=fl.data, crc=crc32(data);
    const lh=new DataView(new ArrayBuffer(30)); lh.setUint32(0,0x04034b50,true); lh.setUint16(4,20,true); lh.setUint16(6,0x0800,true); lh.setUint16(12,0x21,true); lh.setUint32(14,crc,true); lh.setUint32(18,data.length,true); lh.setUint32(22,data.length,true); lh.setUint16(26,name.length,true);
    parts.push(new Uint8Array(lh.buffer),name,data);
    const ch=new DataView(new ArrayBuffer(46)); ch.setUint32(0,0x02014b50,true); ch.setUint16(4,20,true); ch.setUint16(6,20,true); ch.setUint16(8,0x0800,true); ch.setUint16(14,0x21,true); ch.setUint32(16,crc,true); ch.setUint32(20,data.length,true); ch.setUint32(24,data.length,true); ch.setUint16(28,name.length,true); ch.setUint32(42,offset,true);
    central.push(new Uint8Array(ch.buffer),name); offset+=30+name.length+data.length; }
  const cd=central.reduce((a,q)=>a+q.length,0), end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true); end.setUint16(8,files.length,true); end.setUint16(10,files.length,true); end.setUint32(12,cd,true); end.setUint32(16,offset,true);
  return new Blob([...parts,...central,new Uint8Array(end.buffer)],{type:'application/zip'});
}

return { SIZES, PALETTES, SERIES, MOTIFS, MOTIF_KEYS, PAL_KEYS, WEEK, DEFAULTS, dateParts, fmtDate, chooseTemplate, renderSVG, render, batch, fileNameFor, svgToPng, makeZip };
});
