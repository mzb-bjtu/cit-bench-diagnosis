(() => {
  "use strict";

  const ns = "http://www.w3.org/2000/svg";
  const roomStyles = {
    unit_test:["#e5edf3","#4b6578"], integrated_test:["#ebe5f1","#75658a"],
    repair:["#f3e7db","#9a7752"], buffer:["#e5eee7","#687f72"],
    parking:["#e1eeec","#5e7c80"], warehouse:["#efe9d7","#8c7852"],
  };
  const stateColors = {
    test:"#397b64", retest:"#4d786d", wait:"#a45d37", repair:"#885365",
    fault:"#a7454a", station:"#45667d", queued:"#537780", pickup:"#6a8598",
    charge:"#987034", reserved:"#604875",
  };
  const vehicleColors = {parked:"#5f7e94", approach:"#718ca0", loaded:"#b27627", returning:"#5f7e94"};
  const el = (tag, attrs = {}, text) => {
    const e = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) if (value != null) e.setAttribute(key, value);
    if (text != null) e.textContent = text;
    return e;
  };
  const group = (p, attrs = {}) => p.appendChild(el("g", attrs));
  const rect = (p, b, style = {}) => p.appendChild(el("rect", {...b, ...style}));
  const title = (p, text) => p.appendChild(el("title", {}, text));
  const circle = (p, x, y, r, opts) => p.appendChild(el("circle", {cx:x,cy:y,r,...opts}));
  const label = (p, x, y, text, size, opts = {}) => p.appendChild(el("text", {
    x,y,"font-size":size,"text-anchor":"middle","dominant-baseline":"middle",
    fill:"#244156","pointer-events":"none",class:"map-label",...opts,
  }, text));
  const pathPoints = points => points.map(p => Array.isArray(p) ? p.join(",") : p.x + "," + p.y).join(" ");
  const hasShape = r => Number.isFinite(r?.x) && r.width > 0 && r.height > 0;
  const idFor = (type,id) => (type + ":" + id);

  class Floor {
    constructor(root,{scale,zoom,select}) {
      this.svg=root;
      this.scale=scale;
      this.zoomValue=zoom;
      this.onSelect=select;
      this.view=null;
      this.flags={geometry:true,labels:true,routes:true};
      this.selected=null;
      this.stationByBay=new Map();
      this.lastFrame=null;
      this.pointer=null;
      this.svg.addEventListener("wheel",e=>{
        if (!this.view) return;
        e.preventDefault();
        this.zoom(Math.exp(-e.deltaY * .0014),this.point(e));
      }, {passive:false});
      this.svg.addEventListener("pointerdown",e=>{
        if (!this.view || e.button!==0) return;
        this.pointer={id:e.pointerId,clientX:e.clientX,clientY:e.clientY, origin:this.point(e),
          box:{...this.view}, entity:e.target.closest("[data-entity]")?.getAttribute("data-entity"), dragging:false};
        this.svg.setPointerCapture(e.pointerId);
      });
      this.svg.addEventListener("pointermove",e=>{
        const p=this.pointer;
        if (!p || p.id!==e.pointerId) return;
        if (!p.dragging && Math.hypot(e.clientX-p.clientX,e.clientY-p.clientY)<5) return;
        p.dragging=true;
        this.svg.classList.add("dragging");
        const ratio=this.pixelScale();
        this.view={...p.box,x:p.box.x-(e.clientX-p.clientX)/ratio,y:p.box.y-(e.clientY-p.clientY)/ratio};
        this.update();
      });
      const finish=e=>{
        const p=this.pointer;
        if (!p || p.id!==e.pointerId) return;
        this.pointer=null;
        this.svg.classList.remove("dragging");
        if (!p.dragging && e.type==="pointerup" && p.entity) this.onSelect(p.entity);
      };
      this.svg.addEventListener("pointerup",finish);
      this.svg.addEventListener("pointercancel",finish);
      new ResizeObserver(()=>this.update()).observe(this.svg);
    }

    pixelScale() {
      return this.view ? Math.min(this.svg.clientWidth/this.view.width,this.svg.clientHeight/this.view.height) || 1 : 1;
    }

    point(e) {
      const matrix=this.svg.getScreenCTM();
      return matrix ? new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse()) : {x:0,y:0};
    }

    set(layout,assets,original) {
      this.layout=layout;
      this.assets=assets;
      this.original=original;
      this.stationByBay.clear();
      this.lastFrame=null;
      this.selected=null;
      this.svg.replaceChildren();
      const defs=this.svg.appendChild(el("defs"));
      const pattern=defs.appendChild(el("pattern",{id:"grid",width:5,height:5,patternUnits:"userSpaceOnUse"}));
      pattern.appendChild(el("path",{d:"M 5 0 H 0 V 5",fill:"none",stroke:"#dfe7ec","stroke-width":.075}));
      const hatch=defs.appendChild(el("pattern",{id:"uncertain",width:.5,height:.5,patternUnits:"userSpaceOnUse",patternTransform:"rotate(45)"}));
      hatch.appendChild(el("path",{d:"M 0 0 V .5",stroke:"#425e73","stroke-width":.12}));
      this.static=group(this.svg);
      const bounds={x:0,y:0,width:layout.width,height:layout.height};
      rect(this.static,bounds,{fill:"#f7fafb",stroke:"#486175","stroke-width":.35});
      rect(this.static,bounds,{fill:"url(#grid)"});
      const rooms=[...layout.rooms,...(assets?.facilities || [])];
      const roomLayer=group(this.static);
      for (const r of rooms) {
        const [fill,stroke]=roomStyles[r.kind] || roomStyles.unit_test;
        const node=group(roomLayer,{"data-entity":idFor("room",r.id)});
        rect(node,{x:r.x,y:r.y,width:r.width,height:r.height},{fill,stroke,
          "stroke-width":.24,"stroke-dasharray":r.kind==="parking"?".8 .45":null});
        title(node,r.id);
      }

      const roads=group(this.static,{"pointer-events":"none"});
      const labelsLayer=group(this.static,{"pointer-events":"none"});
      const arcs=layout.edge_paths || [];
      for (const edge of arcs) {
        if (edge.points.length<2) continue;
        const external=edge.surface_class==="external";
        roads.appendChild(el("polyline",{points:pathPoints(edge.points),fill:"none",
          stroke:external?"#c6d0d8":"#d5dfe5","stroke-width":Math.max(.35, edge.width || 1.2),
          "stroke-linejoin":"round","stroke-linecap":"butt",opacity:external?.90:.77}));
      }
      const arrows=group(this.static,{"pointer-events":"none"});
      for (const edge of arcs) {
        if (edge.role!=="main_lane" || edge.direction!=="forward") continue;
        const a=edge.points[0], b=edge.points.at(-1);
        const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
        if (length<3.3) continue;
        const angle=Math.atan2(b[1]-a[1],b[0]-a[0])*180/Math.PI;
        arrows.appendChild(el("path",{d:"M -.5 -.11 H .11 V -.39 L .67 0 L .11 .39 V .11 H -.5 Z",
          fill:"#60798b", transform:"translate("+((a[0]+b[0])/2)+" "+((a[1]+b[1])/2)+") rotate("+angle+")"}));
      }
      for (const r of rooms) {
        const text=r.kind==="warehouse"?"Storage":r.id;
        label(labelsLayer,r.x+r.width*.5,r.y+Math.min(r.height*.24,1.55),text,Math.min(1.08,r.width*.19),{"font-weight":"650"});
      }
      this.geometry=group(this.static);
      for (const r of assets?.rooms || []) {
        for (const w of r.stations) {
          if (!hasShape(w.module)) continue;
          this.stationByBay.set(w.id,w);
          const node=group(this.geometry,{"data-entity":idFor("bay",w.id)});
          rect(node,w.module,{fill:"#f9fbfc",stroke:"#567085","stroke-width":.16,rx:.07});
          if (hasShape(w.fixture)) rect(node,w.fixture,{fill:"#d4e1e8",stroke:"#6a8496","stroke-width":.12});
          if (hasShape(w.dock)) rect(node,w.dock,{fill:"none",stroke:"#698690","stroke-width":.08,"stroke-dasharray":".17 .14"});
          label(node,w.module.x+w.module.width*.5,w.module.y+.65,w.name,.57);
          title(node,w.id);
        }
        for (const e of r.equipment) {
          if (!hasShape(e)) continue;
          const item=group(this.geometry,{"data-entity":idFor("equipment",e.id)});
          rect(item,{x:e.x,y:e.y,width:e.width,height:e.height},{fill:"#c7ad72",stroke:"#8c774b","stroke-width":.16});
          label(item,e.x+e.width/2,e.y+e.height/2,e.name,.55);
          title(item,e.id+" · "+(original.rooms?.[r.id]?.[e.id] || "Unused equipment slot"));
          if (!original.rooms?.[r.id]?.[e.id]) item.setAttribute("opacity",".38");
        }
      }
      for (const f of assets?.facilities || []) {
        for (const s of f.shelves) if (hasShape(s)) rect(this.geometry,s,{fill:"#c7ad72",stroke:"#8c774b","stroke-width":.16});
        for (const node of f.slots) {
          const p=layout.nodes[node];
          if (!p) continue;
          const e=rect(this.geometry,{x:p.x-.62,y:p.y-.57,width:1.24,height:1.14},
            {fill:"#f7faf9",stroke:"#688891","stroke-width":.09,"stroke-dasharray":".2 .13","data-entity":idFor("bay",node)});
          title(e,node);
        }
      }
      const resources=original.registered_resources;
      for (const [nodes,type] of [[resources.entry_nodes,"Entry"],[resources.exit_nodes,"Exit"]]) {
        for (const name of nodes) {
          const p=layout.nodes[name];
          if (!p) continue;
          const node=group(this.static,{"data-entity":idFor("bay",name)});
          circle(node,p.x,p.y,.65,{fill:type==="Entry"?"#427b64":"#426783",stroke:"white","stroke-width":.15});
          label(node,p.x,p.y+1.65,type,.65,{"font-weight":"650",fill:"#2b4f66"});
          title(node,type+" · "+name);
        }
      }
      this.dynamic=group(this.svg);
      this.fit();
      this.setFlags(this.flags);
    }

    fit() {
      if (!this.layout) return;
      const pad=Math.max(4.0,this.layout.width*.035);
      this.fitView={x:-pad,y:-pad,width:this.layout.width+2*pad,height:this.layout.height+2*pad};
      this.view={...this.fitView};
      this.update();
    }

    zoom(factor, at) {
      if (!this.view) return;
      const b=this.view;
      const center=at || {x:b.x+b.width/2,y:b.y+b.height/2};
      const w=Math.max(this.fitView.width*.18,Math.min(this.fitView.width*1.7,b.width/factor));
      const scale=w/b.width;
      this.view={x:center.x+(b.x-center.x)*scale,y:center.y+(b.y-center.y)*scale,
        width:w,height:b.height*scale};
      this.update();
    }

    update() {
      if (!this.view) return;
      const {x,y,width,height}=this.view;
      this.svg.setAttribute("viewBox",[x,y,width,height].join(" "));
      this.zoomValue.value=Math.round(this.fitView.width/width*100)+"%";
      const scale=this.pixelScale();
      const metres=[1,2,5,10,20,50].find(value=>value*scale>=45) || 50;
      const mark=document.createElement("span");
      mark.style.width=metres*scale+"px";
      mark.textContent=metres+" m";
      this.scale.replaceChildren(mark);
    }

    setFlags(flags) {
      this.flags={...flags};
      this.svg.classList.toggle("hide-map-labels",!flags.labels);
      if (this.geometry) this.geometry.style.display=flags.geometry?"":"none";
      if (this.lastFrame) this.draw(this.lastFrame);
    }

    select(entity) {
      this.selected=entity;
      if (this.lastFrame) this.draw(this.lastFrame);
    }

    draw(frame) {
      if (!this.dynamic) return;
      this.lastFrame=frame;
      const fragment=document.createDocumentFragment();
      const trails=group(fragment,{"pointer-events":"none"});
      const products=group(fragment);
      const fleet=group(fragment);
      const activeBay=new Map();
      for (const row of [...frame.claims,...frame.jobs]) {
        for (const bay of row.positions) {
          if (!activeBay.has(bay)) activeBay.set(bay,[]);
          activeBay.get(bay).push(row);
        }
      }
      for (const [bay, rows] of activeBay) {
        const position=this.layout.nodes[bay];
        if (!position) continue;
        const station=this.stationByBay.get(bay);
        const g=group(products,{"data-entity":idFor("bay",bay)});
        const state=rows.find(row => row.phase!=="reserved") || rows[0];
        const color=stateColors[state.phase] || "#466a80";
        const uncertain=state.positions.length>1;
        if (station && this.flags.geometry) {
          rect(g,station.module,{rx:.1,fill:uncertain?"url(#uncertain)":color,"fill-opacity":uncertain?.35:.33,
            stroke:color,"stroke-width":this.selected===idFor("bay",bay)?.34:.20,
            "stroke-dasharray":uncertain?".35 .22":null});
          const {x,y,width,height}=station.module;
          circle(g,x+width-.35,y+.35,.16,{fill:color});
          if (["test","repair","retest"].includes(state.phase) && state.progress!=null) {
            rect(g,{x:x+.27,y:y+height-.43,width:Math.max(.08,(width-.54)*state.progress),height:.20},{fill:color,rx:.07});
          }
        }
        const visible=rows.filter(r=>r.phase!=="reserved");
        const display=visible.length>1?visible.length.toString():state.job;
        if (state.phase!=="reserved") {
          const marker=group(g,{"data-entity":idFor("job",state.job)});
          circle(marker,position.x,position.y,.37,{fill:color,stroke:"#fff","stroke-width":.12,opacity:uncertain?.50:1});
          if (this.selected===idFor("job",state.job)) circle(marker,position.x,position.y,.61,{fill:"none",stroke:color,"stroke-width":.12});
          label(marker,position.x+.52,position.y-.31,display,.63,{"text-anchor":"start",
            "paint-order":"stroke",stroke:"#fff","stroke-width":.14,fill:color,"font-weight":"650",opacity:uncertain?.72:1});
        }
        title(g,bay+" · "+rows.map(r=>r.job+" "+(window.citReplay.phaseNames[r.phase]||r.phase)).join(" / "));
      }
      for (const v of frame.vehicles) {
        const color=vehicleColors[v.phase];
        const selected=this.selected===idFor("vehicle",v.id);
        const outlines=new Set(), drawn=new Set();
        for (const m of v.markers) {
          if (this.flags.routes && m.path.length>1) {
            const data=pathPoints(m.path.map(n=>this.layout.nodes[n]));
            if (!outlines.has(data)) {
              trails.appendChild(el("polyline",{points:data,fill:"none",stroke:color,opacity:selected?.85:v.ambiguous?.5:.6,
                "stroke-width":selected?.26:.16,"stroke-dasharray":v.ambiguous?".5 .38":".26 .2","stroke-linecap":"round"}));
              outlines.add(data);
            }
          }
          const key=[m.x.toFixed(4),m.y.toFixed(4),m.heading.toFixed(4)].join(":");
          if (drawn.has(key)) continue;
          drawn.add(key);
          const node=group(fleet,{"data-entity":idFor("vehicle",v.id)});
          const moving=group(node,{transform:"translate("+m.x+" "+m.y+") rotate("+(m.heading*180/Math.PI)+")"});
          const pixels=this.pixelScale();
          const length=Math.max(this.assets?.dimensions.length || 2, 15/pixels);
          const width=Math.max(this.assets?.dimensions.width || .9, 7/pixels);
          const uncertain=v.ambiguous && v.markers.some(p=>Math.hypot(p.x-m.x,p.y-m.y)>.02);
          rect(moving,{x:-length/2,y:-width/2,width:length,height:width},{rx:width*.20,
            fill:color,"fill-opacity":uncertain?.42:.99,stroke:selected?"#142d41":"#fff",
            "stroke-width":selected?.20:.09,"stroke-dasharray":uncertain?".28 .18":null});
          moving.appendChild(el("path",{d:"M "+(length*.24)+" "+(-width*.26)+" L "+(length*.46)+" 0 L "+(length*.24)+" "+(width*.26)+" Z",
            fill:"#fff","fill-opacity":.95,"pointer-events":"none"}));
          if (v.phase==="loaded") rect(moving,{x:-length*.39,y:-width*.30,width:length*.42,height:width*.60},{rx:.08,fill:"#f8deac"});
          label(node,m.x,m.y-width*.7-.17,v.label+(v.phase==="loaded"&&v.job?" · "+v.job:""),Math.max(.70,9/pixels),{
            stroke:"#fff","stroke-width":.16,"paint-order":"stroke","font-weight":"700",opacity:uncertain?.68:1});
          title(node,v.label+" · "+window.citReplay.phaseNames[v.phase]+(v.ambiguous?" · Multiple possible routes":""));
        }
      }
      this.dynamic.replaceChildren(fragment);
    }
  }

  window.CitFloor = Floor;
})();

