(() => {
  "use strict";

  const id = name => document.getElementById(name);
  const release = new URL("../", window.location.href);
  const types = {small:"Small workload",medium:"Medium workload",high:"Large workload",large:"Large workload"};
  const splits = {train:"Training split",val:"Validation split",test:"Test split"};
  const profiles = {I:"Type I faults",II:"Type II faults",mixed:"Mixed faults"};
  const n = new Intl.NumberFormat("en-US",{maximumFractionDigits:1, minimumFractionDigits:1});
  const fmt = value => n.format(value)+" s";
  const fileMode = window.location.protocol==="file:";
  const files=new Map(), layouts=new Map(), assets=new Map(), assetRequests=new Map();
  const rowsPerPage=10;
  let catalog=[], selectedCase=null, caseData=null, model=null, current=null;
  let request=0, page=0, selectedEntity=null, downloadObject=null, playing=false, previous=null;
  let renderAt=0, nextAnimation=null, clock=0, lastSideAt=0, lastSideSignature=null;

  window.citSpatialRegister = record => assets.set(record.layout_id,record);
  const floor = new window.CitFloor(id("floor"), {
    scale:id("scale"), zoom:id("zoom-value"), select:entity=>selectEntity(entity),
  });
  const {kinds, phaseNames, create} = window.citReplay;

  function element(tag,text = null) {
    const node=document.createElement(tag);
    if (text != null) node.textContent=text;
    return node;
  }

  function show(message,error=false) {
    id("notice").textContent=message;
    id("notice").classList.toggle("error",error);
  }

  function publicPath(path) {
    if (!/^(?:(?:cases|layouts)\/[\w.-]+\.json(?:\.gz)?|index\.json)$/.test(path)) {
      throw new Error("The catalog contains an invalid file path.");
    }
    return path;
  }

  async function decode(blob) {
    const magic=new Uint8Array(await blob.slice(0,2).arrayBuffer());
    if (magic[0]===31 && magic[1]===139) {
      if (typeof DecompressionStream!=="function") throw new Error("This browser cannot decompress case files. Use a current version of Edge, Chrome, or Firefox.");
      const reader=new Response(blob.stream().pipeThrough(new DecompressionStream("gzip")));
      return reader.json();
    }
    return JSON.parse(await blob.text());
  }

  async function load(path) {
    const name=publicPath(path);
    const local=files.get(name);
    if (local) return decode(local);
    if (fileMode) throw new Error("Cannot find "+name+". Select the dataset folder containing index.json, cases, and layouts.");
    const reply=await fetch(new URL(name,release));
    if (!reply.ok) throw new Error("Cannot read "+name+" (HTTP "+reply.status+").");
    return decode(await reply.blob());
  }

  async function spatialFor(item, geometry) {
    if (!/^LAYOUT-F0[1-8]-[a-f0-9]{12}$/.test(item.layout_id)) throw new Error("The catalog contains an invalid layout ID.");
    if (!assets.has(item.layout_id)) {
      if (!assetRequests.has(item.layout_id)) {
        const pending=new Promise((resolve,reject)=>{
          const script=element("script");
          script.src="spatial/"+item.layout_id+".js";
          script.onload=()=>assets.has(item.layout_id)?resolve():reject(new Error("The trajectory data could not be initialized."));
          script.onerror=()=>reject(new Error("Could not load the trajectory data for this layout."));
          document.head.appendChild(script);
        }).catch(error=>{ assetRequests.delete(item.layout_id); throw error; });
        assetRequests.set(item.layout_id,pending);
      }
      await assetRequests.get(item.layout_id);
    }
    const data=assets.get(item.layout_id);
    if (data.geometry_hash!==geometry.geometry_hash) throw new Error("The trajectory data do not match this layout.");
    if (!data.cases[item.case_id]) throw new Error("Trajectory data are unavailable for this case.");
    return data;
  }

  function setCatalog(index) {
    if (!Array.isArray(index?.cases) || !index.cases.length) throw new Error("No cases found in index.json.");
    catalog=index.cases;
    page=0;
    id("family").replaceChildren(new Option("All layout families",""));
    for (const family of new Set(catalog.map(row=>row.family))) id("family").add(new Option("F"+String(family).padStart(2,"0"),family));
    renderCatalog();
  }

  function renderCatalog() {
    const q=id("query").value.trim().toLowerCase(), fam=id("family").value;
    const matching=catalog.filter(row=>(!fam || String(row.family)===fam) &&
      [row.case_id,row.layout_id].some(name=>name.toLowerCase().includes(q)));
    const total=Math.max(1,Math.ceil(matching.length/rowsPerPage));
    page=Math.min(Math.max(page,0),total-1);
    id("catalog-count").textContent=matching.length+" / "+catalog.length+" cases";
    id("page-count").value=(page+1)+" / "+total;
    id("prev-page").disabled=page===0;
    id("next-page").disabled=page>=total-1;
    const items=matching.slice(page*rowsPerPage,(page+1)*rowsPerPage).map(row=>{
      const li=element("li"), button=element("button",row.case_id);
      button.type="button";
      if (selectedCase?.case_id===row.case_id) button.setAttribute("aria-current","true");
      button.append(element("small",[types[row.scale],profiles[row.profile],splits[row.split]].filter(Boolean).join(" · ")));
      button.addEventListener("click",()=>{ id("catalog").close(); openCase(row); });
      li.append(button);
      return li;
    });
    id("cases").replaceChildren(...items);
  }

  async function importDirectory(selection) {
    const provided=[...selection];
    const index=provided.filter(file=>file.name==="index.json").sort((a,b)=>a.webkitRelativePath.length-b.webkitRelativePath.length)[0];
    if (!index) throw new Error("No index.json found. Select the unzipped dataset folder.");
    const prefix=index.webkitRelativePath.slice(0,-"index.json".length);
    files.clear();
    layouts.clear();
    for (const file of provided) {
      if (file.webkitRelativePath.startsWith(prefix)) files.set(file.webkitRelativePath.slice(prefix.length),file);
    }
    setCatalog(await decode(index));
    await openCase(catalog[0]);
  }

  function panel(name, focus=false) {
    for (const key of ["live","layout","ranks"]) {
      const tab=id("tab-"+key);
      tab.setAttribute("aria-selected",key===name?"true":"false");
      tab.tabIndex=key===name?0:-1;
      id("panel-"+key).hidden=key!==name;
      if (focus && key===name) tab.focus();
    }
  }

  function dimensions(geometry, spatial) {
    const resources=caseData.original.registered_resources;
    const stats=[
      ["Workshop dimensions",geometry.width.toFixed(1)+" × "+geometry.height.toFixed(1)+" m"],
      ["Unit test / integration test / repair rooms",["unit_test","integrated_test","repair"].map(key=>geometry.rooms.filter(r=>r.kind===key).length).join(" / ")],
      ["Workstations",spatial?.rooms.reduce((s,r)=>s+r.stations.length,0) ?? "—"],
      ["Active AGVs / registered berths",caseData.original.active_vehicle_ids.length+" / "+Object.keys(resources.home_nodes).length],
      ["Buffer areas",Object.keys(resources.buffers).length],
      ["Trips with reconstructed routes",spatial?Object.keys(spatial.cases[caseData.case_id].routes).length+" / "+model.tripCount:"—"],
      ["Trips with one matching route",spatial?model.uniqueTrips+" / "+model.tripCount:"—"],
    ];
    id("layout-stats").replaceChildren(...stats.map(([name,value])=>{
      const row=element("div");
      row.append(element("dt",name),element("dd",value));
      return row;
    }));
    id("map-provenance").textContent=spatial?
      "The vehicle positions are reconstructed from the published road graph and the durations of the three recorded transport legs. Dashed paths and translucent markers show multiple compatible routes or positions.":
      "The layout and events are available. Vehicle trajectory data are unavailable for this case.";
    id("inventory").replaceChildren(...Object.entries(caseData.original.rooms).map(([r,room])=>{
      const counter=new Map();
      for (const v of Object.values(room)) counter.set(v,(counter.get(v)||0)+1);
      const div=element("div",r+" · "+[...counter].map(([name,count])=>name+" ×"+count).join("、"));
      div.className="inventory-row";
      return div;
    }));
  }

  function ranks() {
    const ref=caseData.reference;
    const table=element("table");
    const header=table.createTHead().insertRow();
    for (const h of ["Scope","Rank","Makespan","Savings"]) {
      const th=element("th",h);
      th.scope="col"; header.append(th);
    }
    const body=table.createTBody();
    const avg=ref.baseline_confirm_s.reduce((s,v)=>s+v,0)/ref.baseline_confirm_s.length;
    for (const scope of ref.reference_order) {
      const row=body.insertRow(), rank=ref.reference_positions[scope], mean=ref.labels[scope].mean_confirm_s;
      if (rank===1) row.className="first";
      for (const v of [scope,rank,(mean/60).toFixed(2),((avg-mean)/60).toFixed(2)]) row.insertCell().textContent=v;
    }
    id("ranking").replaceChildren(table);
  }

  function filesForDownload(item) {
    if (downloadObject) URL.revokeObjectURL(downloadObject);
    const chosen=files.get(item.path);
    downloadObject=chosen?URL.createObjectURL(chosen):null;
    const a=id("download");
    a.hidden=false;
    a.href=downloadObject || new URL(publicPath(item.path),release);
    a.download=item.path.split("/").at(-1);
  }

  async function openCase(item) {
    const token=++request;
    pause();
    show("Loading "+item.case_id+"…");
    try {
      const geometryPromise=layouts.has(item.layout_id)?Promise.resolve(layouts.get(item.layout_id)):load(item.layout_path);
      const [payload,geometry]=await Promise.all([load(item.path),geometryPromise]);
      if (token!==request) return;
      if (item.case_id!==payload.case_id || geometry.layout_id!==item.layout_id ||
          payload.original?.layout_id!==geometry.layout_id || !Array.isArray(payload.observation?.events) ||
          !Array.isArray(payload.reference?.reference_order)) throw new Error("The case, layout, or observation does not match the catalog.");
      layouts.set(item.layout_id,geometry);
      let spatial, assetWarning="";
      try { spatial=await spatialFor(item,geometry); }
      catch(error) { assetWarning=error.message; }
      if (token!==request) return;
      selectedCase=item;
      caseData=payload;
      selectedEntity=null;
      floor.set(geometry,spatial,payload.original);
      model=create(payload,geometry,spatial);
      id("sample-title").textContent=item.case_id;
      id("sample-meta").textContent=[types[item.scale],profiles[item.profile],splits[item.split]].filter(Boolean).join(" · ");
      id("sample-summary").textContent=payload.original.jobs.length+" products · "+
        payload.original.active_vehicle_ids.length+" active AGVs · "+model.tripCount+" transport trips";
      id("layout-id").textContent=item.layout_id;
      id("duration").textContent=fmt(model.end);
      id("scrub").min=model.start;
      id("scrub").max=model.end;
      dimensions(geometry,spatial);
      ranks();
      filesForDownload(item);
      id("workspace").hidden=false;
      id("transport").hidden=false;
      floor.fit();
      lastSideSignature=null;
      setTime(model.start,true);
      renderCatalog();
      show(assetWarning?"Showing the static layout and recorded events. "+assetWarning:"");
      if (!fileMode) {
        const url=new URL(window.location.href);
        url.searchParams.set("case",item.case_id);
        window.history.replaceState(null,"",url);
      }
    } catch(error) {
      if (token===request) show(error.message,true);
    }
  }

  function mode(row) {
    return phaseNames[row.phase] || row.phase;
  }

  function selectEntity(entity) {
    selectedEntity=entity;
    floor.select(entity);
    panel("live");
    if (current) displaySelection(current);
  }

  function detailsOf(entity,frame) {
    const split=entity.indexOf(":");
    const [kind,name]=[entity.slice(0,split),entity.slice(split+1)];
    if (kind==="vehicle") {
      const details=frame.vehicles.find(v=>v.id===name);
      return [details?.label || name,details?mode(details)+(details.ambiguous?" · Multiple possible positions":""):"No status available",
        details?.job?("Product "+details.job+(details.to.length?" → "+details.to.join(" / "):"")):""];
    }
    if (kind==="job") {
      const row=frame.jobs.find(v=>v.job===name);
      return [name,row?mode(row):"No current workstation or buffer position",row?.positions.join(" / ") || ""];
    }
    if (kind==="bay") {
      const active=[...frame.jobs,...frame.claims].filter(row=>row.positions.includes(name));
      return [name,active.length?active.map(r=>r.job+" · "+mode(r)).join(" / "):"Currently idle",
        active.some(row => row.positions.length>1)?"This position is one of several matches.":""];
    }
    if (kind==="equipment") {
      const room=name.split(":")[0], equipment=caseData.original.rooms[room]?.[name];
      return [name,equipment || "Unused equipment slot",room];
    }
    const active=frame.jobs.filter(r=>r.positions.some(bay=>bay.startsWith(name+":")));
    return [name,active.length+" products at a known or possible position",active.map(r=>r.job+" · "+mode(r)).join(" / ")];
  }

  function displaySelection(frame) {
    const out=id("selection");
    out.hidden=!selectedEntity;
    if (!selectedEntity) return;
    const [name,state,detail]=detailsOf(selectedEntity,frame);
    out.replaceChildren(element("strong",name),element("span",state),element("small",detail));
  }

  function updateSide(frame) {
    id("live-time").textContent=fmt(frame.time);
    id("delivered").textContent=frame.delivered+" / "+caseData.original.jobs.length;
    id("transporting").textContent=frame.moving;
    id("working").textContent=frame.working;
    id("blocked").textContent=frame.blocked;
    const signature=JSON.stringify([frame.vehicles.map(v=>[v.id,v.phase,v.ambiguous]),frame.recent.map(e=>e.id)]);
    if (signature!==lastSideSignature) {
      id("vehicle-list").replaceChildren(...frame.vehicles.map(v=>{
        const li=element("li"), button=element("button");
        button.type="button";
        button.append(element("strong",v.label),element("small",mode(v)+(v.ambiguous?" · Multiple positions":"")));
        button.addEventListener("click",()=>selectEntity("vehicle:"+v.id));
        li.append(button);
        return li;
      }));
      id("event-list").replaceChildren(...frame.recent.map(e=>{
        const li=element("li"), button=element("button");
        button.type="button";
        button.append(element("span",fmt(e.time_s)),element("span",kinds[e.kind]+(e.job?" · "+e.job:"")));
        button.addEventListener("click",()=>{ pause(); setTime(e.time_s,true); });
        li.append(button);
        return li;
      }));
      lastSideSignature=signature;
    }
    displaySelection(frame);
  }

  function setTime(value, force=false) {
    if (!model) return;
    current=model.frame(value);
    clock=current.time;
    id("scrub").value=clock;
    id("scrub").setAttribute("aria-valuetext",fmt(clock));
    id("clock").value=fmt(clock);
    floor.draw(current);
    if (force || performance.now()-lastSideAt>165) {
      updateSide(current);
      lastSideAt=performance.now();
    }
  }

  function updatePlay() {
    id("play").textContent=playing?"Ⅱ":"▶";
    id("play").setAttribute("aria-label",playing?"Pause":"Play");
    id("play").title=playing?"Pause":"Play";
  }

  function pause() {
    playing=false;
    previous=null;
    if (nextAnimation!=null) cancelAnimationFrame(nextAnimation);
    nextAnimation=null;
    updatePlay();
    if (current) updateSide(current);
  }

  function animate(now) {
    if (!playing || !model) return;
    if (previous!==null && now-renderAt>=29) {
      setTime(Math.min(model.end,clock+Math.min(.2,(now-previous)/1000)*Number(id("speed").value)));
      previous=now;
      renderAt=now;
    } else if (previous===null) {
      previous=now;
      renderAt=now;
    }
    if (clock>=model.end) pause();
    else nextAnimation=requestAnimationFrame(animate);
  }

  function play() {
    if (!model) return;
    if (playing) { pause(); return; }
    if (clock>=model.end) setTime(model.start,true);
    playing=true;
    updatePlay();
    nextAnimation=requestAnimationFrame(animate);
  }

  id("catalog-button").addEventListener("click",()=>id("catalog").showModal());
  id("close-catalog").addEventListener("click",()=>id("catalog").close());
  id("open-folder").addEventListener("click",()=>id("folder-input").click());
  id("folder-input").addEventListener("change",event=>{
    const items=[...event.target.files];
    event.target.value="";
    if (items.length) importDirectory(items).catch(error=>show(error.message,true));
  });
  for (const field of ["query","family"]) id(field).addEventListener("input",()=>{page=0;renderCatalog();});
  id("prev-page").addEventListener("click",()=>{page--;renderCatalog();});
  id("next-page").addEventListener("click",()=>{page++;renderCatalog();});
  const tabs=["live","layout","ranks"];
  for (const k of tabs) {
    const tab=id("tab-"+k);
    tab.addEventListener("click",()=>panel(k));
    tab.addEventListener("keydown",event=>{
      if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
      event.preventDefault();
      const dest=event.key==="Home"?0:event.key==="End"?tabs.length-1:
        (tabs.indexOf(k)+(event.key==="ArrowLeft"?-1:1)+tabs.length)%tabs.length;
      panel(tabs[dest],true);
    });
  }
  for (const field of ["geometry","labels","routes"]) id(field).addEventListener("change",()=>{
    floor.setFlags(Object.fromEntries(["geometry","labels","routes"].map(k=>[k,id(k).checked])));
  });
  id("zoom-in").addEventListener("click",()=>floor.zoom(1.23));
  id("zoom-out").addEventListener("click",()=>floor.zoom(1/1.23));
  id("fit").addEventListener("click",()=>floor.fit());
  id("scrub").addEventListener("input",()=>{pause();setTime(Number(id("scrub").value),true);});
  id("play").addEventListener("click",play);
  id("reset").addEventListener("click",()=>{pause();if(model) setTime(model.start,true);});
  for (const [button,direction] of [["previous-event",-1],["next-event",1]]) {
    id(button).addEventListener("click",()=>{pause();if(model) setTime(model.adjacent(clock,direction),true);});
  }

  if (fileMode) {
    show("Select Open local dataset, then choose the folder containing index.json.");
  } else {
    load("index.json").then(index=>{
      setCatalog(index);
      const requested=new URLSearchParams(window.location.search).get("case");
      return openCase(catalog.find(row=>row.case_id===requested) || catalog[0]);
    }).catch(error=>show(error.message+" Use Open local dataset to select the unzipped dataset folder.",true));
  }
})();

