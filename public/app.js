// Live 2D animated view of the hotel + SSE client.
(() => {
  "use strict";

  const canvas = document.getElementById("hotel");
  const ctx = canvas.getContext("2d");
  const clockEl = document.getElementById("clock");
  const stAssigned = document.getElementById("st-assigned");
  const stReplied = document.getElementById("st-replied");
  const stCleaned = document.getElementById("st-cleaned");
  const stRepaired = document.getElementById("st-repaired");
  const toastsEl = document.getElementById("toasts");
  const noticesEl = document.getElementById("notices");
  const messagesEl = document.getElementById("messages");
  const logEl = document.getElementById("log");

  // ---- State ----
  let snapshot = null;
  let finished = false;

  // ---- Layout ----
  let W = 0, H = 0, dpr = 1;
  function resize() {
    dpr = window.devicePixelRatio || 1;
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener("resize", resize);

  const L = { left: 70, right: 70, top: 46, bottom: 110 };
  function geom() {
    const bw = W - L.left - L.right;
    const fh = (H - L.top - L.bottom) / 4;
    const rw = bw / 5;
    return { bw, fh, rw };
  }
  function roomRect(room) {
    const g = geom();
    const floor = Math.floor(room / 100);
    const idx = (room % 100) - 1;
    const x = L.left + idx * g.rw;
    const y = L.top + (4 - floor) * g.fh;
    return { x, y, w: g.rw, h: g.fh, floor, idx };
  }

  const TYPECOLOR = { single: "#58a6ff", double: "#3fb950", family: "#bc8cff" };
  const TYPEBEDS = { single: 1, double: 2, family: 3 };

  // ---- Actors (lerped positions) ----
  const actors = {
    cleaner: [ { x: 0, y: 0, room: null }, { x: 0, y: 0, room: null } ],
    repair: { x: 0, y: 0, room: null },
  };
  function initActorPos() {
    for (const c of actors.cleaner) if (!c.room) { c.x = L.left + 20; c.y = H - 60; }
    if (!actors.repair.room) { actors.repair.x = L.left + 50; actors.repair.y = H - 60; }
  }

  // ---- Transient effects ----
  const particles = [];
  const walkers = [];
  const flashes = []; // {room, color, life}

  function spawnParticles(x, y, emoji, n = 6, color = "#fff") {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1 + Math.random() * 2;
      particles.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 1,
        life: 1, emoji, color,
      });
    }
  }

  function addWalker(emoji, name, from, to, onDone) {
    walkers.push({ emoji, name, fx: from.x, fy: from.y, tx: to.x, ty: to.y, t: 0, dur: 40, onDone, room: to.room });
  }

  function toast(text, kind = "info") {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = text;
    if (kind === "warn") el.style.borderLeftColor = "var(--amber)";
    if (kind === "bad") el.style.borderLeftColor = "var(--red)";
    toastsEl.appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }

  function roomCenter(room) {
    const r = roomRect(room);
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }
  const entrance = () => ({ x: W / 2, y: H - 30 });

  // ---- Happenings -> effects ----
  function onHappening(h) {
    const d = h.data || {};
    switch (h.type) {
      case "assign":
        if (d.room) {
          const c = roomCenter(d.room);
          spawnParticles(c.x, c.y, "🔑", 5, "#ffd166");
          toast(`${d.guest || d.booking_id} → room ${d.room}`, "info");
        }
        break;
      case "arrive": {
        const room = d.room;
        if (room) {
          addWalker("🧑", d.guest || "guest", entrance(), roomCenter(room));
        } else {
          toast(`🚪 ${d.guest || d.booking_id} arrived`);
        }
        break;
      }
      case "checkout": {
        const room = d.room;
        if (room) {
          addWalker("🧳", d.guest || "guest", roomCenter(room), entrance());
        } else {
          toast(`👋 ${d.guest || d.booking_id} checked out`);
        }
        break;
      }
      case "message": {
        const room = d.room;
        if (room) {
          const c = roomCenter(room);
          spawnParticles(c.x, c.y - 14, "💬", 3, "#9ecbff");
          flashes.push({ room, color: "#58a6ff", life: 1 });
        }
        toast(`💬 ${d.guest || ""}: "${(d.text || "").slice(0, 50)}"`, d.escalate ? "bad" : "info");
        break;
      }
      case "reply":
        toast(`✅ Replied (${(d.topics || []).join(", ")})`);
        break;
      case "clean_start": {
        const c = roomCenter(d.room);
        spawnParticles(c.x, c.y, "🧽", 4, "#7ee787");
        break;
      }
      case "clean_finish": {
        const c = roomCenter(d.room);
        spawnParticles(c.x, c.y, "✨", 10, "#7ee787");
        break;
      }
      case "repair_start": {
        const c = roomCenter(d.room);
        spawnParticles(c.x, c.y, "🔧", 4, "#ff7b72");
        flashes.push({ room: d.room, color: "#f85149", life: 1 });
        break;
      }
      case "repair_finish": {
        const c = roomCenter(d.room);
        spawnParticles(c.x, c.y, "🛠️", 6, "#7ee787");
        break;
      }
      case "notice":
        toast("🛎️ NOTICE — check the panel!", "bad");
        break;
      case "cancel":
        toast(`❌ ${d.booking_id} cancelled`);
        break;
    }
  }

  // ---- Payload apply ----
  function applyPayload(p) {
    if (p.snapshot) snapshot = p.snapshot;
    if (p.finished) finished = true;
    if (Array.isArray(p.happenings)) for (const h of p.happenings) onHappening(h);
    if (Array.isArray(p.logs)) renderLog(p.logs);
    renderDOM();
  }

  function renderLog(logs) {
    logEl.innerHTML = "";
    for (const e of logs.slice(-60)) {
      const row = document.createElement("div");
      row.className = "l" + (e.level === "warn" ? " warn" : "");
      const t = document.createElement("span");
      t.className = "t";
      t.textContent = fmt(e.time);
      const m = document.createElement("span");
      m.className = "m";
      m.textContent = e.msg;
      row.appendChild(t);
      row.appendChild(m);
      logEl.appendChild(row);
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  function fmt(min) {
    const m = ((Math.round(min) % 1440) + 1440) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  }

  function renderDOM() {
    if (!snapshot) return;
    clockEl.textContent = snapshot.timeStr;
    const s = snapshot.stats || {};
    stAssigned.textContent = s.assigned || 0;
    stReplied.textContent = s.replied || 0;
    stCleaned.textContent = s.cleaned || 0;
    stRepaired.textContent = s.repaired || 0;

    // Notices.
    noticesEl.innerHTML = "";
    for (const n of snapshot.notices || []) {
      const b = document.createElement("div");
      b.className = "notice-banner";
      const h = document.createElement("h3");
      h.textContent = "⚠️ Operational notice";
      const p = document.createElement("p");
      p.textContent = n.text;
      const dl = document.createElement("div");
      dl.className = "deadline";
      dl.textContent = n.deadline != null ? `Deadline: ${fmt(n.deadline)}` : "Deadline: ASAP";
      b.appendChild(h);
      b.appendChild(p);
      b.appendChild(dl);
      noticesEl.appendChild(b);
    }

    // Messages.
    messagesEl.innerHTML = "";
    const msgs = (snapshot.messages || []).slice().reverse();
    if (!msgs.length) {
      messagesEl.innerHTML = '<div style="color:var(--muted);font-size:12px">No messages yet.</div>';
    }
    for (const m of msgs) {
      const el = document.createElement("div");
      el.className = "msg";
      const who = document.createElement("div");
      who.className = "who";
      const b = document.createElement("b");
      b.textContent = m.guest || "Guest";
      who.appendChild(b);
      if (m.room) {
        const r = document.createElement("span");
        r.style.color = "var(--muted)";
        r.textContent = `· room ${m.room}`;
        who.appendChild(r);
      }
      const badge = document.createElement("span");
      badge.className = "badge " + (m.replied ? "ok" : (m.escalate ? "escalate" : "wait"));
      badge.textContent = m.replied ? "answered" : (m.escalate ? "ESCALATE" : "pending");
      who.appendChild(badge);
      el.appendChild(who);
      const body = document.createElement("div");
      body.className = "body";
      body.textContent = m.text;
      el.appendChild(body);
      const topics = document.createElement("div");
      topics.className = "topics";
      for (const t of m.topics || []) {
        const s2 = document.createElement("span");
        s2.className = "topic";
        s2.textContent = t;
        topics.appendChild(s2);
      }
      el.appendChild(topics);
      messagesEl.appendChild(el);
    }
  }

  // ---- Drawing ----
  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawBackground() {
    // Sky gradient.
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#0e1522");
    g.addColorStop(1, "#0b1017");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // Stars.
    ctx.fillStyle = "rgba(255,255,255,0.25)";
    for (let i = 0; i < 40; i++) {
      const x = (i * 137.5) % W, y = (i * 61.8) % (L.top - 6);
      ctx.fillRect(x, y, 1.5, 1.5);
    }
    // Ground.
    ctx.fillStyle = "#10161f";
    ctx.fillRect(0, H - 80, W, 80);
    ctx.fillStyle = "#1a2330";
    ctx.fillRect(0, H - 80, W, 2);
  }

  function drawBuilding() {
    if (!snapshot) return;
    const g = geom();
    // Building body.
    const bx = L.left - 10, by = L.top - 10, bw = g.bw + 20, bh = g.fh * 4 + 20;
    ctx.fillStyle = "#141c28";
    rr(bx, by, bw, bh, 8);
    ctx.fill();
    ctx.strokeStyle = "#2b3440";
    ctx.lineWidth = 1.5;
    rr(bx, by, bw, bh, 8);
    ctx.stroke();

    // Roof.
    ctx.fillStyle = "#1c2736";
    rr(bx - 6, by - 12, bw + 12, 14, 4);
    ctx.fill();

    // Floor labels.
    ctx.fillStyle = "rgba(139,152,165,0.7)";
    ctx.font = "10px sans-serif";
    ctx.textAlign = "right";
    for (let f = 1; f <= 4; f++) {
      const y = L.top + (4 - f) * g.fh + g.fh / 2 + 3;
      ctx.fillText(`Floor ${f}`, L.left - 16, y);
    }

    // Rooms.
    const rooms = snapshot.rooms || [];
    for (const room of rooms) drawRoom(room);
  }

  function drawRoom(room) {
    const r = roomRect(room.room);
    const c = TYPECOLOR[room.type] || "#888";
    const pad = 3;
    // Fill (dim when dirty).
    const clean = room.clean;
    const occupied = !!room.occupied_by;
    const reserved = !occupied && room.reserved_for;

    ctx.globalAlpha = 1;
    // Base.
    let fill;
    if (occupied) {
      fill = mix(c, "#0b0f14", 0.55);
    } else if (!clean) {
      fill = mix("#6b4a2b", "#0b0f14", 0.5);
    } else {
      fill = mix(c, "#0b0f14", 0.72);
    }
    ctx.fillStyle = fill;
    rr(r.x + pad, r.y + pad, r.w - pad * 2, r.h - pad * 2, 6);
    ctx.fill();

    // Border (type accent).
    ctx.strokeStyle = clean ? c : "#5a4630";
    ctx.lineWidth = occupied ? 2.2 : 1;
    rr(r.x + pad, r.y + pad, r.w - pad * 2, r.h - pad * 2, 6);
    ctx.stroke();

    // Type strip + room number.
    ctx.fillStyle = c;
    ctx.font = "bold 11px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(String(room.room), r.x + 8, r.y + 16);

    // Bed icons (top-right).
    const beds = TYPEBEDS[room.type] || 1;
    for (let i = 0; i < beds; i++) {
      const bx = r.x + r.w - 12 - i * 12;
      const by = r.y + 10;
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.beginPath();
      ctx.arc(bx, by, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Occupied / reserved / dirty indicators.
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2 + 4;
    if (occupied) {
      ctx.font = "26px serif";
      ctx.textAlign = "center";
      ctx.fillText("🧑", cx, cy + 8);
      // Guest name.
      ctx.font = "10px sans-serif";
      ctx.fillStyle = "#e6edf3";
      const name = (room.guest || room.occupied_by || "").split(" ")[0];
      ctx.fillText(name, cx, r.y + r.h - 10);
    } else if (reserved) {
      ctx.font = "22px serif";
      ctx.textAlign = "center";
      ctx.globalAlpha = 0.6;
      ctx.fillText("🪑", cx, cy + 7);
      ctx.globalAlpha = 1;
      ctx.font = "9px sans-serif";
      ctx.fillStyle = "#8b98a5";
      ctx.fillText("reserved", cx, r.y + r.h - 8);
    } else if (!clean) {
      ctx.font = "18px serif";
      ctx.textAlign = "center";
      ctx.globalAlpha = 0.55;
      ctx.fillText("🧹", cx, cy + 6);
      ctx.globalAlpha = 1;
    }

    // Cleaner inside overlay.
    if (room.cleaner_inside) {
      ctx.fillStyle = "rgba(127,231,135,0.14)";
      rr(r.x + pad, r.y + pad, r.w - pad * 2, r.h - pad * 2, 6);
      ctx.fill();
      const t = Date.now() / 300;
      ctx.font = "20px serif";
      ctx.textAlign = "center";
      ctx.fillText("🧽", cx + Math.sin(t) * 8, cy + 4);
    }
  }

  function mix(a, b, t) {
    // a,b are hex colors.
    const pa = hex(a), pb = hex(b);
    const r = Math.round(pa[0] + (pb[0] - pa[0]) * t);
    const g = Math.round(pa[1] + (pb[1] - pa[1]) * t);
    const bl = Math.round(pa[2] + (pb[2] - pa[2]) * t);
    return `rgb(${r},${g},${bl})`;
  }
  function hex(c) {
    const s = c.replace("#", "");
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }

  function drawEntrance() {
    // Door.
    const ex = W / 2, ey = H - 78;
    ctx.fillStyle = "#1c2736";
    ctx.fillRect(ex - 22, ey, 44, 60);
    ctx.strokeStyle = "#3a465a";
    ctx.lineWidth = 2;
    ctx.strokeRect(ex - 22, ey, 44, 60);
    ctx.fillStyle = "#58a6ff";
    ctx.font = "18px serif";
    ctx.textAlign = "center";
    ctx.fillText("🚪", ex, ey + 34);
    // "ENTRANCE" label.
    ctx.fillStyle = "#8b98a5";
    ctx.font = "9px sans-serif";
    ctx.fillText("ENTRANCE", ex, H - 6);
  }

  function drawActors() {
    if (!snapshot) return;
    // Cleaners.
    const cleaners = snapshot.cleaners || [];
    for (let i = 0; i < actors.cleaner.length; i++) {
      const a = actors.cleaner[i];
      const info = cleaners[i] || {};
      let tx, ty, emoji = "🧹", busy = false;
      if (info.room) {
        const c = roomCenter(info.room);
        tx = c.x; ty = c.y + 10;
        busy = true; emoji = "🧽";
      } else {
        tx = L.left + 20 + i * 30; ty = H - 60;
      }
      a.x += (tx - a.x) * 0.12;
      a.y += (ty - a.y) * 0.12;
      const bob = busy ? Math.sin(Date.now() / 120) * 3 : 0;
      ctx.font = "22px serif";
      ctx.textAlign = "center";
      ctx.fillText(emoji, a.x, a.y + bob);
      ctx.font = "8px sans-serif";
      ctx.fillStyle = "#8b98a5";
      ctx.fillText(`cleaner ${i + 1}`, a.x, a.y + 20);
    }
    // Repair person.
    const rp = snapshot.repair || {};
    const a = actors.repair;
    let tx, ty, busy = false;
    if (rp.room) {
      const c = roomCenter(rp.room);
      tx = c.x; ty = c.y - 8; busy = true;
    } else {
      tx = L.left + 80; ty = H - 60;
    }
    a.x += (tx - a.x) * 0.12;
    a.y += (ty - a.y) * 0.12;
    const bob = busy ? Math.sin(Date.now() / 120) * 3 : 0;
    ctx.font = "22px serif";
    ctx.textAlign = "center";
    ctx.fillText("🔧", a.x, a.y + bob);
    ctx.font = "8px sans-serif";
    ctx.fillStyle = "#ff7b72";
    ctx.fillText("repair", a.x, a.y + 20);
  }

  function drawWalkers() {
    for (let i = walkers.length - 1; i >= 0; i--) {
      const w = walkers[i];
      w.t++;
      const p = Math.min(1, w.t / w.dur);
      const e = ease(p);
      const x = w.fx + (w.tx - w.fx) * e;
      const y = w.fy + (w.ty - w.fy) * e;
      ctx.font = "24px serif";
      ctx.textAlign = "center";
      ctx.fillText(w.emoji, x, y);
      ctx.font = "9px sans-serif";
      ctx.fillStyle = "#e6edf3";
      ctx.fillText(w.name || "", x, y + 16);
      if (p >= 1) {
        if (w.onDone) w.onDone();
        walkers.splice(i, 1);
      }
    }
  }

  function ease(t) {
    return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
  }

  function drawParticles() {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.05;
      p.life -= 0.02;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.font = "14px serif";
      ctx.textAlign = "center";
      ctx.fillText(p.emoji, p.x, p.y);
      ctx.globalAlpha = 1;
    }
  }

  function drawFlashes() {
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i];
      f.life -= 0.04;
      if (f.life <= 0) { flashes.splice(i, 1); continue; }
      const r = roomRect(f.room);
      ctx.globalAlpha = f.life * 0.5;
      ctx.strokeStyle = f.color;
      ctx.lineWidth = 3;
      rr(r.x + 3, r.y + 3, r.w - 6, r.h - 6, 6);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  function render() {
    resize();
    ctx.clearRect(0, 0, W, H);
    drawBackground();
    drawBuilding();
    drawEntrance();
    drawActors();
    drawWalkers();
    drawParticles();
    drawFlashes();
    if (finished) {
      ctx.fillStyle = "rgba(0,0,0,0.5)";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#3fb950";
      ctx.font = "bold 40px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("DAY FINISHED", W / 2, H / 2);
    }
    requestAnimationFrame(render);
  }

  // ---- Wire up SSE ----
  function connect() {
    const es = new EventSource("/api/stream");
    es.onmessage = (e) => {
      try {
        applyPayload(JSON.parse(e.data));
      } catch (err) {
        console.error("SSE parse error", err);
      }
    };
    es.onerror = () => {
      // EventSource auto-reconnects.
    };
  }

  // Initial state fetch as a safety net.
  fetch("/api/state")
    .then((r) => r.json())
    .then((s) => { snapshot = s; renderDOM(); })
    .catch(() => {});

  connect();
  initActorPos();
  requestAnimationFrame(render);
})();
