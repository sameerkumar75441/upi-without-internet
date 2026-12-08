import React,{useEffect,useRef,useState} from "react";
import {Icon} from "./Visuals.jsx";
const colors={SENDER:"#dafa87",RELAY:"#bad9ff",BRIDGE:"#ffdaab",BACKEND:"#cde9da"};
export function Topology({nodes,select,selected,deliveries}){
 const [zoom,setZoom]=useState(1),area=useRef(null),previous=useRef(null);
 const [pulse,setPulse]=useState([]);
 useEffect(()=>{
  const ids=new Set(deliveries.map(d=>d._id));
  const fresh=previous.current?deliveries.filter(d=>!previous.current.has(d._id)&&d.path.length>1):[];
  previous.current=ids;
  if(!fresh.length)return;
  setPulse(fresh.map(d=>d.path.slice(-2).join(":")));
  const timer=setTimeout(()=>setPulse([]),1200);return()=>{clearTimeout(timer);setPulse([]);};
 },[deliveries]);
 const backend={nodeId:"backend",name:"Backend",type:"BACKEND",active:true};
 const items=nodes.length?[...nodes,backend]:[];
 const width=Math.max(440,items.length*125),height=190;
 const pos=new Map(items.map((n,i)=>[n.nodeId,[65+125*i,i%2?111:52]]));
 const edges=nodes.flatMap(n=>[...n.neighbors,...(n.type==="BRIDGE"&&n.internet?["backend"]:[])].filter(id=>pos.has(id)).map(id=>[n.nodeId,id]));
 return <section className="network-map" aria-label="Simulated network topology">
 <header><strong>Network topology</strong><div>{[["Zoom in",.25],["Zoom out",-.25],["Fit graph",0]].map(([title,delta])=><button key={title} onClick={()=>{setZoom(delta?Math.max(.5,Math.min(3,zoom+delta)):1);if(!delta)area.current.scrollLeft=0;}}>{title}</button>)}</div></header>
 <div className="mesh-canvas" ref={area} tabIndex={0} role="region" aria-label="Scrollable network graph">{!items.length?<p>Create a simulated node to start a network.</p>:<svg viewBox={`0 0 ${width} ${height}`} style={{width:zoom*100+"%"}}><defs><marker id="forward-tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="var(--muted)"/></marker></defs>
 {edges.map(([a,b])=>{const [x,y]=pos.get(a),[u,v]=pos.get(b),len=Math.hypot(u-x,v-y)||1;return <line key={a+b} className={pulse.includes(a+":"+b)?"forwarding":""} x1={x+(u-x)*25/len} y1={y+(v-y)*25/len} x2={u-(u-x)*27/len} y2={v-(v-y)*27/len} stroke="var(--muted)" strokeDasharray={b==="backend"?"3 4":undefined} markerEnd="url(#forward-tip)"/>;})}
 {items.map(n=><g key={n.nodeId} role={n===backend?"img":"button"} tabIndex={n===backend?undefined:0} aria-label={n===backend?"Settlement endpoint":"Select "+n.name} onKeyDown={e=>{if(n!==backend&&["Enter"," "].includes(e.key)){e.preventDefault();select(n.nodeId);}}} onClick={()=>n!==backend&&select(n.nodeId)} transform={`translate(${pos.get(n.nodeId).join(" ")})`}><rect x="-23" y="-23" width="46" height="46" rx="13" fill={colors[n.type]} stroke={selected===n.nodeId?"var(--ink)":"none"} strokeWidth="3"/><Icon name={n.type} x="-10" y="-10" size={20} color="#173c30"/>{n!==backend&&<circle cx="19" cy="-18" r="5" fill={n.active?"#18734b":"#737373"} stroke="white"/>}<text textAnchor="middle" y="41" fill="var(--ink)" fontSize="12">{n.name.slice(0,16)}</text></g>)}</svg>}</div>
 <div className="map-legend"><button aria-label="Pan left" onClick={()=>area.current.scrollBy({left:-120})}>←</button><button aria-label="Pan right" onClick={()=>area.current.scrollBy({left:120})}>→</button>{Object.keys(colors).map(t=><span key={t}><i style={{background:colors[t]}}/>{t.toLowerCase()}</span>)}</div></section>;
}
