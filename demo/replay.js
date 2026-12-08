(() => {
  "use strict";

  const kinds = {
    release: "Product released", delivered: "Product delivered", trip_dispatch: "AGV dispatched",
    trip_pickup: "AGV picked up product", trip_drop: "AGV dropped off product", trip_return: "AGV returned to berth",
    test_start: "Test started", test_end: "Test finished", equipment_wait_begin: "Equipment wait started",
    equipment_wait_end: "Equipment wait ended", fault_reveal: "Fault detected", repair_setup_start: "In-place repair started",
    repair_setup_end: "In-place repair finished", repair_service_start: "Repair started",
    repair_service_end: "Repair finished", origin_claim: "Retest station reserved", origin_release: "Retest station released",
    charge_wait_begin: "Waiting to charge", charge_wait_end: "Charging wait ended",
  };
  const products = {
    release: "queued", trip_dispatch: "pickup", trip_pickup: "loaded", trip_drop: "station",
    test_start: "test", test_end: "station", equipment_wait_begin: "wait", equipment_wait_end: "station",
    repair_setup_start: "repair", repair_service_start: "repair", repair_setup_end: "station",
    repair_service_end: "station", fault_reveal: "fault", delivered: "delivered",
    charge_wait_begin: "charge", charge_wait_end: "station",
  };
  const phaseNames = {
    parked:"Parked", approach:"Traveling to pickup", loaded:"Carrying product", returning:"Returning empty",
    queued:"Queued at entry", pickup:"Awaiting pickup", station:"Waiting at station", test:"Testing", retest:"Retesting",
    wait:"Waiting for equipment", repair:"In repair", fault:"Fault detected", charge:"Waiting to charge", delivered:"Delivered",
    reserved:"Retest station reserved",
  };
  const tripPhases = ["trip_dispatch", "trip_pickup", "trip_drop", "trip_return"];
  const wrap = value => Math.atan2(Math.sin(value), Math.cos(value));

  function upperBound(values, time, key = value => value) {
    let first = 0, last = values.length;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if (key(values[middle]) <= time) first = middle + 1;
      else last = middle;
    }
    return first;
  }

  function append(index, key, value) {
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(value);
  }

  function chooseMotion(paths, nodes, heading, homeHeading, speed, turnRate, handling, clock) {
    let h = heading;
    const legs = paths.map((path, index) => {
      let elapsed = 0;
      const spans = [];
      const begin = nodes[path[0]];
      const finish = nodes[path.at(-1)];
      function span(duration, a, b, h0, h1) {
        if (duration > 1e-10) {
          spans.push({from: a, to: b, h0, h1, start: elapsed, end: elapsed + duration});
          elapsed += duration;
        }
      }
      function turn(at, target) {
        const delta = wrap(target - h);
        span(Math.abs(delta) / turnRate, at, at, h, h + delta);
        h += delta;
      }
      for (let i = 1; i < path.length; i++) {
        const a = nodes[path[i - 1]], b = nodes[path[i]];
        turn(a, Math.atan2(b.y - a.y, b.x - a.x));
        span(Math.hypot(b.x - a.x, b.y - a.y) / speed, a, b, h, h);
      }
      if (index < 2) span(handling, finish, finish, h, h);
      else turn(finish, homeHeading);
      return {begin, finish, spans, angle: h, duration: elapsed, path,
        start: clock[index], end: clock[index + 1]};
    });
    return legs;
  }

  function positionAt(leg, time) {
    const fraction = Math.max(0, Math.min(1, (time - leg.start) / (leg.end - leg.start)));
    if (!leg.spans.length) return {...leg.begin, heading: leg.angle};
    const q = Math.min(leg.duration, fraction * leg.duration);
    const k = Math.min(leg.spans.length - 1, upperBound(leg.spans, q, span => span.end));
    const segment = leg.spans[k], f = (q - segment.start) / (segment.end - segment.start);
    return {
      x: segment.from.x + (segment.to.x - segment.from.x) * f,
      y: segment.from.y + (segment.to.y - segment.from.y) * f,
      heading: segment.h0 + (segment.h1 - segment.h0) * f,
    };
  }

  function create(caseData, layout, assets) {
    const spatial = assets?.cases[caseData.case_id];
    const events = caseData.observation.events.filter(e => Number.isFinite(e.time_s))
      .slice().sort((a, b) => a.time_s - b.time_s || a.seq - b.seq);
    const start = Math.min(0, events[0]?.time_s ?? 0);
    const end = Math.max(start + 1, events.at(-1)?.time_s ?? start + 1);
    const ticks = [...new Set(events.filter(event => kinds[event.kind]).map(event => event.time_s))];
    const trips = new Map(), vehicleTrips = new Map(), productHistory = new Map(), stationClaims = new Map();
    const delivered = [];
    const annotations = [];

    for (const event of events) {
      if (tripPhases.includes(event.kind)) {
        if (!trips.has(event.trip)) trips.set(event.trip, {});
        trips.get(event.trip)[event.kind] = event;
      }
      if (event.kind === "delivered") delivered.push(event.time_s);
      if (event.kind in kinds) annotations.push(event);
      if (event.kind === "origin_claim" || event.kind === "origin_release") append(stationClaims, event.bay, event);
      if (!(event.kind in products)) continue;
      const local = event.location || event.bay || (event.kind === "trip_drop" ? event.target :
        event.kind === "trip_dispatch" ? event.source : null);
      const phase = event.kind === "test_start" && event.attempt === 2 ? "retest" : products[event.kind];
      const history = productHistory.get(event.job) || [];
      append(productHistory, event.job, {
        job: event.job,
        phase,
        local: local || history.at(-1)?.local,
        time: event.time_s,
        until: null,
        operation: event.operation || history.at(-1)?.operation,
        label: kinds[event.kind],
      });
    }
    for (const rows of productHistory.values()) {
      for (let i = 0; i < rows.length; i++) rows[i].until = rows[i + 1]?.time ?? null;
    }

    const alias = spatial?.aliases || {};
    const alternatives = spatial?.alternatives || {};
    function locations(token) {
      if (!token) return [];
      if (alias[token]) return [alias[token]];
      if (layout?.nodes?.[token]) return [token];
      return alternatives[token] || [];
    }
    const motionCache = new Map();
    for (const [id, record] of trips) {
      if (!tripPhases.every(k => record[k])) continue;
      const [dispatch, pickup, drop, back] = tripPhases.map(k => record[k]);
      const clock = [dispatch.time_s, pickup.time_s, drop.time_s, back.time_s];
      const codes = spatial?.routes[id] || [];
      append(vehicleTrips, dispatch.vehicle, {id, dispatch, clock, codes});
    }
    for (const records of vehicleTrips.values()) records.sort((a, b) => a.clock[0] - b.clock[0]);

    const homes = caseData.original.registered_resources.home_nodes;
    const physicalFleet = caseData.original.active_vehicle_ids;
    const mappedVehicles = new Set([...vehicleTrips.keys()].flatMap(code =>
      alias[code] ? [alias[code]] : alternatives[code] || []));
    const unseenVehicles = spatial || !vehicleTrips.size ? physicalFleet.filter(v => !mappedVehicles.has(v)) : [];
    const handling = caseData.original.handling_seconds;

    function poses(trip, phaseIndex, time) {
      if (!assets || !layout) return [];
      if (!motionCache.has(trip.id)) {
        const motions = trip.codes.map(code => {
          const [vehicle, ...paths] = assets.routes[code];
          const homeHeading = assets.home_headings[vehicle];
          const legs = chooseMotion(paths, layout.nodes, homeHeading, homeHeading, assets.speed,
            assets.turn_rate_rad_s, handling, trip.clock);
          return {vehicle, legs};
        });
        motionCache.set(trip.id, motions);
      }
      const result = [];
      const seen = new Set();
      for (const {vehicle, legs} of motionCache.get(trip.id)) {
        const leg = legs[phaseIndex], pose = positionAt(leg, time);
        const key = [vehicle, pose.x.toFixed(4), pose.y.toFixed(4), pose.heading.toFixed(4), leg.path.join("/")].join("|");
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({...pose, path: leg.path, vehicle});
      }
      return result;
    }

    function parking(vehicles) {
      const found = [];
      for (const name of vehicles) {
        const home = layout?.nodes?.[homes[name]];
        if (home) found.push({...home, heading: assets?.home_headings?.[name] ?? 0, vehicle: name, path: []});
      }
      return found;
    }

    function vehicleFrame(time) {
      const rows = [];
      for (const [id, records] of vehicleTrips) {
        const index = upperBound(records, time, trip => trip.clock[0]) - 1;
        const trip = records[index];
        const label = alias[id] || id;
        if (!trip || time >= trip.clock[3]) {
          const names = alias[id] ? [label] : alternatives[id] || [];
          const markers = parking(names);
          rows.push({id, label, phase:"parked", markers, ambiguous:markers.length>1});
          continue;
        }
        const phaseIndex = time < trip.clock[1] ? 0 : time < trip.clock[2] ? 1 : 2;
        const phase = ["approach", "loaded", "returning"][phaseIndex];
        const markers = poses(trip, phaseIndex, time);
        rows.push({id, label, phase, markers, ambiguous:markers.length>1, job:trip.dispatch.job,
          from:locations(trip.dispatch.source), to:locations(trip.dispatch.target),
          trip:trip.id, start:trip.clock[0], end:trip.clock[3]});
      }
      for (const name of unseenVehicles) {
        rows.push({id:name,label:name,phase:"parked",markers:parking([name]),ambiguous:false});
      }
      return rows;
    }

    function frame(time) {
      const t = Math.max(start, Math.min(end, time));
      const jobs = [];
      for (const history of productHistory.values()) {
        const state = history[upperBound(history, t, row => row.time) - 1];
        if (!state || state.phase === "delivered" || state.phase === "loaded") continue;
        jobs.push({...state, positions:locations(state.local),
          progress:state.until > state.time ? Math.max(0,(t-state.time)/(state.until-state.time)) : null});
      }
      const claims = [];
      for (const [key, rows] of stationClaims) {
        const row = rows[upperBound(rows,t,event=>event.time_s)-1];
        if (row?.kind === "origin_claim") claims.push({job:row.job, phase:"reserved", local:key, positions:locations(key)});
      }
      const vehicles = vehicleFrame(t);
      const count = upperBound(annotations, t, event => event.time_s);
      return {
        time: t, vehicles, jobs, claims, delivered: upperBound(delivered, t),
        moving: vehicles.filter(row => row.phase !== "parked").length,
        working: jobs.filter(row => ["test","retest"].includes(row.phase)).length,
        blocked: jobs.filter(row => ["wait","repair","charge"].includes(row.phase)).length,
        recent: annotations.slice(Math.max(0, count - 7), count).reverse(),
      };
    }

    function adjacent(time, direction) {
      const i = direction < 0 ? upperBound(ticks,time - 1e-7) - 1 : upperBound(ticks,time + 1e-7);
      return ticks[i] ?? (direction < 0 ? start : end);
    }

    return {start, end, frame, adjacent, locations, alias, assets, spatial,
      tripCount:trips.size, uniqueTrips:spatial ? Object.values(spatial.routes).filter(x=>x.length===1).length : 0};
  }

  window.citReplay = {create, kinds, phaseNames};
})();

