"use strict";
// World Championship live viewer: renders the broadcast game and the engines' live analysis sent by server.py.

const $ = (id) => document.getElementById(id);
const FILES = "abcdefgh";
const PIECES = window.PIECE_BASE || "/pieces/";   // the website serves them from its own folder
for (const p of ["K", "Q", "R", "B", "N", "P"]) for (const c of ["w", "b"]) new Image().src = `${PIECES}${c}${p}.svg`;

const S = {
  game: null, engines: [], evals: {}, history: {}, view: { ply: 0, follow: true },
  flipped: false, arrows: true, received: Date.now() / 1000, url: "",
  sync: { stream: "connecting" }, video: {}, serverDown: false,
};

// ------------------------------------------------------------------ helpers
function parseFen(fen) {
  const [placement, turn] = fen.split(" ");
  const board = {};
  placement.split("/").forEach((row, ri) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += Number(ch);
      else { board[FILES[f] + (8 - ri)] = ch; f++; }
    }
  });
  return { board, turn };
}
const plies = () => (S.game ? S.game.moves.length : 0);
const fenAt = (ply) => (!S.game ? "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
  : ply === 0 ? S.game.start : S.game.moves[ply - 1].fen);

function winPct(ev) {
  if (!ev) return 50;
  if (ev.terminal) return ev.terminal === "1-0" ? 100 : ev.terminal === "0-1" ? 0 : 50;
  if (ev.mate != null) return ev.mate > 0 ? 100 : ev.mate < 0 ? 0 : 50;
  if (ev.cp == null) return 50;
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * ev.cp)) - 1);
}
function scoreText(ev) {
  if (!ev) return "…";
  if (ev.terminal) return ev.terminal === "1/2-1/2" ? "½-½" : ev.terminal;
  if (ev.mate != null) return ev.mate > 0 ? `#${ev.mate}` : `#-${Math.abs(ev.mate)}`;
  if (ev.cp == null) return "…";
  const v = ev.cp / 100;
  return (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(2);
}
function shortScore(ev) {
  if (!ev || (ev.cp == null && ev.mate == null && !ev.terminal)) return "";
  if (ev.terminal) return ev.terminal === "1/2-1/2" ? "½" : ev.terminal === "1-0" ? "1-0" : "0-1";
  if (ev.mate != null) return `M${Math.abs(ev.mate)}`;
  const v = Math.abs(ev.cp) / 100;
  return v >= 10 ? v.toFixed(0) : v.toFixed(1);
}
function fmtNum(n) {
  if (n == null) return "–";
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "G";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(0) + "k";
  return String(n);
}
function fmtClock(sec) {
  if (sec == null || isNaN(sec)) return "–";
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(s).padStart(2, "0");
}
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const isOn = (e) => !!e.enabled;
const hhmmss = (t) => (t ? new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "–");
const evalFor = (id) => {
  const ev = S.evals[id], e = S.engines.find((x) => x.id === id);
  return ev && !ev.off && e && isOn(e) && ev.ply === S.view.ply ? ev : null;
};

// ------------------------------------------------------------------ board
function sqCenter(sq) {
  const file = sq.charCodeAt(0) - 97, rank = Number(sq[1]);
  const col = S.flipped ? 7 - file : file, row = S.flipped ? rank - 1 : 8 - rank;
  return [col * 100 + 50, row * 100 + 50];
}

function renderBoard() {
  const { board, turn } = parseFen(fenAt(S.view.ply));
  const last = S.view.ply > 0 && S.game ? S.game.moves[S.view.ply - 1] : null;
  const hl = last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : [];
  const checkKing = last && /[+#]$/.test(last.san) ? (turn === "w" ? "K" : "k") : null;
  let html = "";
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const file = S.flipped ? 7 - c : c, rank = S.flipped ? r + 1 : 8 - r;
      const sq = FILES[file] + rank, piece = board[sq];
      const cls = ["sq", (file + rank) % 2 === 0 ? "d" : "l"];
      if (hl.includes(sq)) cls.push("hl");
      if (piece && piece === checkKing) cls.push("check");
      let inner = "";
      if (piece) {
        const white = piece === piece.toUpperCase();
        inner += `<img class="pc" src="${PIECES}${white ? "w" : "b"}${piece.toUpperCase()}.svg" alt="" draggable="false">`;
      }
      if (r === 7) inner += `<span class="coord f">${FILES[file]}</span>`;
      if (c === 0) inner += `<span class="coord r">${rank}</span>`;
      html += `<div class="${cls.join(" ")}">${inner}</div>`;
    }
  }
  $("board").innerHTML = html;
  renderArrows();
}

function arrowShape(from, to, color, width, opacity) {
  const [x1, y1] = sqCenter(from), [x2, y2] = sqCenter(to);
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len, head = Math.min(width * 2.6, len * 0.6), hw = width * 1.55;
  const sx = x1 + ux * 22, sy = y1 + uy * 22;                 // start a little away from the centre
  const bx = x2 - ux * head, by = y2 - uy * head;
  const px = -uy, py = ux;
  const pts = [
    [sx + px * width / 2, sy + py * width / 2], [bx + px * width / 2, by + py * width / 2],
    [bx + px * hw, by + py * hw], [x2, y2], [bx - px * hw, by - py * hw],
    [bx - px * width / 2, by - py * width / 2], [sx - px * width / 2, sy - py * width / 2],
  ].map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ");
  return `<polygon points="${pts}" fill="${color}" fill-opacity="${opacity}" stroke="rgba(0,0,0,0.35)" stroke-width="1.2"/>`;
}

function renderArrows() {
  if (!S.arrows) { $("arrows").innerHTML = ""; return; }
  const widths = [17, 13.5, 10, 7];
  let svg = "";
  S.engines.forEach((e, i) => {
    const ev = evalFor(e.id);
    if (ev && ev.best && ev.best.length >= 4) {
      svg += arrowShape(ev.best.slice(0, 2), ev.best.slice(2, 4), e.color, widths[i] ?? 8, 0.82);
    }
  });
  $("arrows").innerHTML = svg;
}

// ------------------------------------------------------------------ eval bars and engine cards
function renderBars() {
  const wrap = $("bars");
  if (wrap.children.length !== S.engines.length) {
    wrap.innerHTML = S.engines.map((e) => `
      <div class="bar" title="${esc(e.uci_name)}">
        <div class="barTrack"><div class="barFill" id="fill-${e.id}"></div><div class="barMid"></div>
          <div class="barScore" id="bs-${e.id}"></div></div>
        <div class="barTag" style="background:${e.color}"></div>
      </div>`).join("");
    const lead = S.engines.length * 22 + Math.max(0, S.engines.length - 1) * 8 + 12;
    document.documentElement.style.setProperty("--lead", lead + "px");
  }
  for (const e of S.engines) {
    const ev = evalFor(e.id), pct = winPct(ev);
    const fill = $("fill-" + e.id), label = $("bs-" + e.id);
    fill.closest(".bar").classList.toggle("off", !isOn(e));
    fill.style.height = (S.flipped ? 100 - pct : pct) + "%";
    fill.style.bottom = S.flipped ? "auto" : "0";
    fill.style.top = S.flipped ? "0" : "auto";
    fill.style.background = S.flipped ? "#2b2b2b" : "#f4f4f4";
    wrap.querySelector(`#fill-${e.id}`).parentElement.style.background = S.flipped ? "#f4f4f4" : "#2b2b2b";
    const whiteAhead = pct >= 50;
    const atBottom = whiteAhead !== S.flipped;
    label.textContent = isOn(e) ? shortScore(ev) : "off";
    label.style.top = atBottom ? "auto" : "3px";
    label.style.bottom = atBottom ? "3px" : "auto";
    label.style.color = whiteAhead ? "#222" : "#eee";
  }
}

function pvHtml(ev, color) {
  if (!ev.pv || !ev.pv.length) return "";
  let num = ev.fullmove, white = ev.turn === "w", out = [];
  ev.pv.forEach((san, i) => {
    let prefix = "";
    if (white) prefix = `<span class="mn">${num}.</span>`;
    else if (i === 0) prefix = `<span class="mn">${num}…</span>`;
    out.push(prefix + `<span class="${i === 0 ? "first" : ""}">${esc(san)}</span>`);
    if (!white) num++;
    white = !white;
  });
  return out.join(" ");
}

function renderEngines() {
  const wrap = $("engines");
  if (wrap.children.length !== S.engines.length) {
    wrap.innerHTML = S.engines.map((e) => `
      <div class="eng" style="--c:${e.color}" id="eng-${e.id}">
        <div class="engTop"><span class="engName">${esc(e.uci_name || e.name)}</span>
          <span class="engMeta" id="meta-${e.id}"></span>
          <label class="sw" title="Analysis on / off"><input type="checkbox" data-eng="${e.id}">
            <span class="swTrack"></span><span class="swText"></span></label></div>
        <div class="engRow"><span class="engScore" id="score-${e.id}">…</span>
          <span class="pv" id="pv-${e.id}"></span></div>
        <div class="engFoot"><span class="proc" id="proc-${e.id}"></span>
          <button class="small" id="pbtn-${e.id}" data-proc="${e.id}"></button></div>
      </div>`).join("");
  }
  for (const e of S.engines) {
    const ev = evalFor(e.id);
    const card = $("eng-" + e.id), box = card.querySelector("input");
    const bad = /crash|not responding|failed|missing/.test(e.status || "");
    box.checked = isOn(e);
    card.querySelector(".swText").textContent = isOn(e) ? "On" : "Off";
    card.classList.toggle("off", !isOn(e));
    const proc = $("proc-" + e.id), pbtn = $("pbtn-" + e.id);
    proc.textContent = e.running ? `process running${e.status === "starting" ? " (starting…)" : ""}`
      : `process ${e.status === "stopped" ? "not running" : e.status}`;
    proc.className = "proc" + (bad ? " bad" : e.running ? " ok" : "");
    pbtn.textContent = e.running ? "Kill" : "Start";
    pbtn.className = "small" + (e.running ? " danger" : "");
    pbtn.title = e.running ? "End this engine's process at once" : "Start this engine and analyse";
    if (!isOn(e)) {
      $("score-" + e.id).textContent = bad ? "!" : "off";
      $("pv-" + e.id).innerHTML = bad
        ? `<span class="engErr">${esc(e.status)}. Press Start to run it again.</span>`
        : `<span class="hint">${e.running ? "Analysis off; the process is idle" : "Off, not using the CPU"}</span>`;
      $("meta-" + e.id).textContent = "";
      continue;
    }
    $("score-" + e.id).textContent = ev ? scoreText(ev) : "…";
    $("pv-" + e.id).innerHTML = ev ? (ev.terminal ? "game over" : pvHtml(ev, e.color))
      : e.status === "starting"
        ? (backend.mode === "web" ? "downloading and starting the engine (first time only; can take a minute)…" : "starting…")
        : "thinking…";
    $("meta-" + e.id).textContent = ev && ev.depth
      ? `depth ${ev.depth}${ev.seldepth ? "/" + ev.seldepth : ""} · ${fmtNum(ev.nps)} nps · ${fmtNum(ev.nodes)} nodes` : "";
  }
}

// ------------------------------------------------------------------ players, clocks, header
function clockAt(color, ply) {
  if (!S.game) return null;
  const moves = S.game.moves;
  for (let i = Math.min(ply, moves.length) - 1; i >= 0; i--) {
    if ((i % 2 === 0) === (color === "w") && moves[i].clock != null) return moves[i].clock;
  }
  return null;
}

function playerHtml(color) {
  if (!S.game) return "";
  const h = S.game.headers, W = color === "w";
  const name = h[W ? "White" : "Black"] || "?", title = h[W ? "WhiteTitle" : "BlackTitle"] || "";
  const elo = h[W ? "WhiteElo" : "BlackElo"] || "";
  let clock = clockAt(color, S.view.ply);
  const turn = parseFen(fenAt(S.view.ply)).turn;
  const running = S.game.result === "*" && S.view.ply === plies() && turn === color && clock != null;
  if (running) clock -= Date.now() / 1000 - (S.turnSince || S.received);
  let res = "";
  if (S.game.result !== "*") {
    const r = S.game.result;
    res = r === "1/2-1/2" ? "½" : (r === "1-0") === W ? "1" : "0";
  }
  return `<span class="dot ${color}"></span>${title ? `<span class="title">${esc(title)}</span>` : ""}
    <span class="name">${esc(name)}</span>${elo ? `<span class="elo">${esc(elo)}</span>` : ""}
    ${res ? `<span class="res">${res}</span>` : ""}
    <span class="clock${running ? " running" : ""}">${fmtClock(clock)}</span>`;
}

function renderPlayers() {
  $("playerTop").innerHTML = playerHtml(S.flipped ? "w" : "b");
  $("playerBottom").innerHTML = playerHtml(S.flipped ? "b" : "w");
}

function renderHeader() {
  const live = S.game && S.game.result === "*";
  $("liveBadge").textContent = !S.game ? "…" : live ? "Live" : "Finished " + S.game.result.replace("1/2-1/2", "½-½");
  $("liveBadge").className = "badge" + (live ? " live" : "");
  const sy = S.sync || {};
  let conn;
  if (S.serverDown) conn = "viewer not reachable, retrying…";
  else {
    const stream = sy.stream === "live" ? "Lichess live" : `Lichess: ${sy.stream || "connecting"}`;
    conn = `${stream} · last move ${hhmmss(S.received)} · checked ${hhmmss(sy.checked)}`;
  }
  $("conn").textContent = conn;
  $("conn").classList.toggle("warn", S.serverDown || (sy.stream && sy.stream !== "live") || sy.check_ok === false);
  if (!S.game) return;
  const h = S.game.headers;
  $("event").textContent = h.BroadcastName || h.Event || "Broadcast";
  const round = (h.Round || "").split(".")[0];
  $("sub").textContent = [round ? "Game " + round : "", h.Site, h.Date && h.Date.replace(/\./g, "-")].filter(Boolean).join(" · ");
  $("opening").textContent = [h.ECO, h.Opening].filter(Boolean).join(" · ") || "Moves";
  $("moveCount").textContent = plies() ? `${Math.ceil(plies() / 2)} moves` : "";
  $("source").innerHTML = `Source: <a href="${esc(S.url)}" target="_blank" rel="noopener">Lichess broadcast</a>`;
  document.title = `${h.White || "?"} – ${h.Black || "?"} · ${live ? "Live" : S.game.result}`;
}

// ------------------------------------------------------------------ moves and graph
function renderMoves() {
  if (!S.game) return;
  const moves = S.game.moves;
  let html = "";
  for (let i = 0; i < moves.length; i += 2) {
    html += `<div class="mnum">${i / 2 + 1}.</div>`;
    for (const j of [i, i + 1]) {
      if (j < moves.length) {
        html += `<div class="mv${S.view.ply === j + 1 ? " cur" : ""}" data-ply="${j + 1}">${esc(moves[j].san)}` +
          (moves[j].clock != null ? `<span class="clk">${fmtClock(moves[j].clock)}</span>` : "") + `</div>`;
      } else html += `<div></div>`;
    }
  }
  const list = $("moveList");
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.innerHTML = html;
  const cur = list.querySelector(".mv.cur");
  if (cur && !(S.view.follow && nearBottom)) cur.scrollIntoView({ block: "nearest" });
  else if (S.view.follow) list.scrollTop = list.scrollHeight;
}

function renderGraph() {
  const W = 600, H = 150, n = Math.max(plies(), 1);
  const x = (p) => (p / n) * (W - 10) + 5, y = (pct) => H - 6 - (pct / 100) * (H - 12);
  let svg = `<rect x="0" y="0" width="${W}" height="${H / 2}" fill="#ffffff" fill-opacity="0.04"/>`;
  svg += `<line x1="0" x2="${W}" y1="${y(50)}" y2="${y(50)}" stroke="#56627a" stroke-dasharray="4 4" stroke-width="1"/>`;
  svg += `<line x1="${x(S.view.ply)}" x2="${x(S.view.ply)}" y1="0" y2="${H}" stroke="#f0b35a" stroke-width="1.5"/>`;
  for (const e of S.engines) {
    const pts = [];
    for (let p = 0; p <= plies(); p++) {
      const h = S.history[p] && S.history[p][e.id];
      if (h) pts.push(`${x(p).toFixed(1)},${y(winPct(h)).toFixed(1)}`);
    }
    if (pts.length > 1) svg += `<polyline points="${pts.join(" ")}" fill="none" stroke="${e.color}" stroke-width="2" stroke-linejoin="round"/>`;
    for (const pt of pts.length === 1 ? pts : []) {
      const [cx, cy] = pt.split(",");
      svg += `<circle cx="${cx}" cy="${cy}" r="3" fill="${e.color}"/>`;
    }
  }
  $("graph").innerHTML = svg;
}

let graphPending = false;
function scheduleGraph() {
  if (graphPending) return;
  graphPending = true;
  requestAnimationFrame(() => { graphPending = false; renderGraph(); });
}

function renderAll() {
  renderHeader(); renderPlayers(); renderBoard(); renderBars(); renderEngines(); renderMoves(); renderGraph();
  renderEngineCount();
  $("live").classList.toggle("on", S.view.follow);
}

// ------------------------------------------------------------------ navigation
let postTimer = null;
function setView(ply, follow) {
  ply = Math.max(0, Math.min(ply, plies()));
  if (follow) ply = plies();
  S.view = { ply, follow };
  renderAll();
  clearTimeout(postTimer);
  postTimer = setTimeout(() => {
    post("/api/view", { ply, follow }).catch(() => {});
  }, 120);
}

$("first").onclick = () => setView(0, false);
$("prev").onclick = () => setView(S.view.ply - 1, false);
$("next").onclick = () => { const p = S.view.ply + 1; setView(p, p >= plies() && S.game && S.game.result === "*" ? true : false); };
$("last").onclick = () => setView(plies(), S.game && S.game.result === "*");
$("live").onclick = () => setView(plies(), true);
$("flip").onclick = () => { S.flipped = !S.flipped; renderAll(); };
$("arrowsBtn").onclick = () => { S.arrows = !S.arrows; $("arrowsBtn").classList.toggle("on", S.arrows); renderArrows(); };
// The local app talks to server.py; the website (web-backend.js) supplies the same messages from the browser.
const backend = window.WebBackend ? window.WebBackend(handle) : {
  mode: "local",
  start: connect,
  send: (path, body) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}) }),
};
const post = (path, body) => backend.send(path, body);
function engineAction(id, action) {
  for (const e of S.engines) {
    if (id !== "all" && e.id !== id) continue;
    if (action === "on" || action === "start") e.enabled = true;
    if (action === "off" || action === "kill") e.enabled = false;
    if (action === "kill") { e.running = false; e.status = "stopped"; }
  }
  renderBars(); renderEngines(); renderArrows(); renderEngineCount();
  post("/api/engine", { id, action }).catch(() => {});
}
function renderEngineCount() {
  const on = S.engines.filter(isOn).length, running = S.engines.filter((e) => e.running).length;
  $("engineCount").textContent = `${on} of ${S.engines.length} analysing · ${running} running`;
}
$("engines").onchange = (ev) => {
  const box = ev.target.closest("input[data-eng]");
  if (box) engineAction(box.dataset.eng, box.checked ? "on" : "off");
};
$("engines").onclick = (ev) => {
  const b = ev.target.closest("button[data-proc]");
  if (!b) return;
  const e = S.engines.find((x) => x.id === b.dataset.proc);
  engineAction(e.id, e.running ? "kill" : "start");
};
$("allOn").onclick = () => engineAction("all", "on");
$("allOff").onclick = () => engineAction("all", "off");
$("killAll").onclick = () => engineAction("all", "kill");
$("syncNow").onclick = () => post("/api/check").catch(() => {});
$("quitApp").onclick = () => {
  if (!confirm("Close the viewer and stop every engine?")) return;
  post("/api/quit").finally(() => { S.quitting = true; $("closed").hidden = false; });
};

// ------------------------------------------------------------------ live video
const VIDEO_KEY = "wcv.video";
function videoPrefs() { try { return JSON.parse(localStorage.getItem(VIDEO_KEY)) || {}; } catch { return {}; } }
function saveVideoPrefs(p) { try { localStorage.setItem(VIDEO_KEY, JSON.stringify(p)); } catch { /* private mode */ } }
function youtubeId(text) {
  const m = String(text || "").match(/(?:v=|youtu\.be\/|embed\/|live\/|shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : /^[A-Za-z0-9_-]{11}$/.test(text || "") ? text : null;
}
let shownVideo = null;
function renderVideo() {
  const prefs = videoPrefs(), hidden = !!prefs.hidden;
  const id = prefs.custom || (S.video && S.video.id);
  const src = prefs.custom ? null : S.video && S.video.src;     // the website embeds the channel's live stream
  $("videoToggle").textContent = hidden ? "Show" : "Hide";
  $("videoPanel").classList.toggle("collapsed", hidden);
  $("videoTitle").textContent = prefs.custom ? "Video (your link)"
    : S.video && S.video.title ? `Live · ${S.video.title}` : "Live video";
  $("videoTitle").title = $("videoTitle").textContent;
  const box = $("videoBox");
  if (hidden) { box.innerHTML = ""; shownVideo = null; return; }      // removing the player frees its CPU
  if (!id && src) {
    if (shownVideo !== src) {
      shownVideo = src;
      box.innerHTML = `<iframe src="${esc(src)}" title="Live video"
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`;
    }
    return;
  }
  if (!id) {
    shownVideo = null;
    box.innerHTML = `<div class="videoMsg">${esc((S.video && S.video.status) || "Looking for the live stream…")}</div>`;
    return;
  }
  if (shownVideo === id) return;
  shownVideo = id;
  box.innerHTML = `<iframe src="https://www.youtube.com/embed/${id}?autoplay=1&mute=1&playsinline=1&rel=0"
    title="Live video" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`;
}
$("videoToggle").onclick = () => { const p = videoPrefs(); p.hidden = !p.hidden; saveVideoPrefs(p); renderVideo(); };
$("videoLink").onclick = () => {
  const p = videoPrefs();
  const text = prompt("YouTube link to show (leave empty for the official live stream):", p.custom ? `https://youtu.be/${p.custom}` : "");
  if (text === null) return;
  const id = youtubeId(text.trim());
  if (text.trim() && !id) { alert("That does not look like a YouTube link."); return; }
  p.custom = id || null; p.hidden = false; saveVideoPrefs(p); renderVideo();
};
$("moveList").onclick = (ev) => { const el = ev.target.closest(".mv"); if (el) setView(Number(el.dataset.ply), false); };
$("graph").onclick = (ev) => {
  const r = $("graph").getBoundingClientRect();
  setView(Math.round(((ev.clientX - r.left) / r.width) * Math.max(plies(), 1)), false);
};
document.addEventListener("keydown", (ev) => {
  if (ev.target.tagName === "INPUT") return;
  const k = ev.key;
  if (k === "ArrowLeft") $("prev").click();
  else if (k === "ArrowRight") $("next").click();
  else if (k === "Home") $("first").click();
  else if (k === "End") $("last").click();
  else if (k === "f" || k === "F") $("flip").click();
  else if (k === "l" || k === "L") $("live").click();
  else if (k === "a" || k === "A") $("arrowsBtn").click();
  else return;
  ev.preventDefault();
});

// ------------------------------------------------------------------ server events
function recordHistory(ev) {
  if (ev.ply == null || (!ev.depth && !ev.terminal)) return;
  const h = (S.history[ev.ply] ||= {}), prev = h[ev.id];
  if (!prev || (ev.depth || 0) >= (prev.depth || 0)) h[ev.id] = { depth: ev.depth, cp: ev.cp, mate: ev.mate, terminal: ev.terminal };
}

function handle(msg) {
  switch (msg.type) {
    case "snapshot":
      S.game = msg.game; S.engines = msg.engines; S.sync = msg.sync; S.view = msg.view; S.url = msg.url;
      S.received = msg.received; S.turnSince = msg.turn_since;
      S.history = msg.history || {}; S.evals = {}; S.video = msg.video || {};
      S.serverDown = false;
      for (const ev of msg.evals) if (ev) { S.evals[ev.id] = ev; recordHistory(ev); }
      $("bars").innerHTML = ""; $("engines").innerHTML = "";
      renderAll(); renderVideo();
      break;
    case "sync":
      S.sync = msg.sync; renderHeader();
      break;
    case "video":
      S.video = msg.video; renderVideo();
      break;
    case "turn":
      S.turnSince = msg.since; renderPlayers();
      break;
    case "game":
      S.game = msg.game; S.received = msg.received; S.turnSince = msg.turn_since;
      if (S.view.follow) S.view.ply = plies();
      for (const p of Object.keys(S.history)) if (Number(p) > plies()) delete S.history[p];
      renderAll();
      break;
    case "view":
      S.view = { ply: msg.ply, follow: msg.follow };
      renderAll();
      break;
    case "eval":
      S.evals[msg.engine.id] = msg.engine;
      recordHistory(msg.engine);
      renderBars(); renderEngines(); renderArrows(); renderGraph();
      break;
    case "hist": {
      const h = (S.history[msg.ply] ||= {}), prev = h[msg.engine];
      if (!prev || (msg.depth || 0) >= (prev.depth || 0))
        h[msg.engine] = { depth: msg.depth, cp: msg.cp, mate: msg.mate, terminal: msg.terminal };
      scheduleGraph();
      break;
    }
    case "engines":
      S.engines = msg.engines;
      renderBars(); renderEngines(); renderArrows(); renderEngineCount();
      break;
  }
}

function connect() {
  const es = new EventSource("/events");
  es.onmessage = (e) => handle(JSON.parse(e.data));
  es.onerror = () => {
    if (S.quitting) { es.close(); return; }
    S.serverDown = true; renderHeader();
  };
}
if (backend.mode === "web") document.body.classList.add("web");
backend.start();
renderAll();
renderVideo();
setInterval(() => { renderPlayers(); renderHeader(); }, 1000);
