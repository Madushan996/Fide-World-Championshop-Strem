// Website version of the viewer's server: everything runs in the visitor's browser.
//   - the game comes straight from Lichess's public broadcast API (stream + a check every 15 s),
//   - Stockfish 19 (WebAssembly, lite single-threaded build) runs in a Web Worker,
//   - the page code (app.js) is the same as in the local app; this file sends it the same messages.
import { Chess } from "https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js";

const CFG = window.SITE_CONFIG;
const URL_ = new URLSearchParams(location.search).get("game") || CFG.broadcastUrl;
const MATCH = URL_.match(/\/broadcast\/[^/]+\/[^/]+\/([A-Za-z0-9]{8})(?:\/([A-Za-z0-9]{8}))?/);
const ROUND_ID = MATCH && MATCH[1], GAME_ID = MATCH && MATCH[2];
const POLL_EVERY = 15000, SEND_EVERY = 250, BACKFILL_MS = 150, PV_PLIES = 14;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now() / 1000;

class Flag {                                     // a small asyncio.Event
  constructor() { this.on = false; this.waiters = []; }
  set() { this.on = true; this.waiters.splice(0).forEach((r) => r(true)); }
  clear() { this.on = false; }
  isSet() { return this.on; }
  wait(ms) {
    if (this.on) return Promise.resolve(true);
    return new Promise((resolve) => {
      let timer = null;
      const done = (v) => { clearTimeout(timer); resolve(v); };
      this.waiters.push(done);
      if (ms) timer = setTimeout(() => { const i = this.waiters.indexOf(done); if (i >= 0) this.waiters.splice(i, 1); resolve(false); }, ms);
    });
  }
}

// ------------------------------------------------------------------ PGN
function parseHeaders(text) {
  const h = {};
  for (const m of text.matchAll(/^\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm)) h[m[1]] = m[2].replace(/\\(.)/g, "$1");
  return h;
}

function parseGame(text) {
  const headers = parseHeaders(text);
  const body = text.replace(/^\[.*\]\s*$/gm, " ");
  let c;
  try { c = headers.FEN ? new Chess(headers.FEN) : new Chess(); } catch { return null; }
  const start = c.fen(), moves = [];
  const re = /\{([^}]*)\}|(\()|(\))|(\$\d+)|(\d+\.(?:\.\.)?)|(1-0|0-1|1\/2-1\/2|\*)|([^\s{}()]+)/g;
  let depth = 0, t;
  while ((t = re.exec(body))) {
    if (t[2]) { depth++; continue; }
    if (t[3]) { depth--; continue; }
    if (depth > 0) continue;
    if (t[1] !== undefined) {
      const ck = t[1].match(/\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/);
      if (ck && moves.length) moves[moves.length - 1].clock = +ck[1] * 3600 + +ck[2] * 60 + +ck[3];
      continue;
    }
    if (t[4] || t[5] || t[6]) continue;
    let mv = null;
    try { mv = c.move(t[7].replace(/[!?]+$/, "")); } catch { mv = null; }
    if (!mv) break;
    moves.push({ san: mv.san, uci: mv.from + mv.to + (mv.promotion || ""), fen: c.fen(), clock: null });
  }
  return { headers, start, moves, result: headers.Result || "*" };
}

function ourGame(text) {
  if (!text.includes("[")) return null;
  const game = parseGame(text);
  if (!game) return null;
  const url = game.headers.GameURL || game.headers.ChapterURL || "";
  if (GAME_ID && url && !url.replace(/\/$/, "").endsWith(GAME_ID)) return null;
  return game;
}

const splitRound = (text) => text.replace(/\r\n/g, "\n").split(/\n\s*\n(?=\[Event )/).filter((p) => p.trim());

class PgnSplitter {
  constructor() { this.buf = ""; }
  feed(text) {
    this.buf += text.replace(/\r\n/g, "\n");
    const parts = this.buf.split(/\n\s*\n(?=\[Event )/);
    this.buf = parts.pop();
    if (/(\*|1-0|0-1|1\/2-1\/2)[ \t]*\n[ \t]*\n\s*$/.test(this.buf)) { parts.push(this.buf); this.buf = ""; }
    return parts.filter((p) => p.trim());
  }
  flush() { const r = this.buf; this.buf = ""; return r.trim() ? [r] : []; }
}

function pvToSan(fen, pv) {
  const c = new Chess(fen), out = [];
  for (const uci of pv.slice(0, PV_PLIES)) {
    try {
      const mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      if (!mv) break;
      out.push(mv.san);
    } catch { break; }
  }
  return out;
}

function outcome(fen) {
  try {
    const c = new Chess(fen);
    if (c.isCheckmate()) return c.turn() === "w" ? "0-1" : "1-0";
    if (c.isStalemate() || c.isInsufficientMaterial()) return "1/2-1/2";
  } catch { /* ignore */ }
  return null;
}

// ------------------------------------------------------------------ the backend
window.WebBackend = function (emit) {
  const hub = {
    game: null, fens: [new Chess().fen()], follow: true, viewPly: 0, history: {}, received: now(), turnSince: now(),
    sync: { stream: "connecting", checked: null, check_ok: null, updated: null }, pendingShrink: null,
    checkNow: new Flag(), streamAbort: null,
    video: (() => {
      const id = new URLSearchParams(location.search).get("video") || CFG.videoId;
      return id ? { status: "ok", id, title: CFG.videoTitle || "Live video" }
        : { status: "No live video found when this page was published. Use Change to paste a YouTube link." };
    })(),
  };
  const setSync = (changes) => { Object.assign(hub.sync, changes); emit({ type: "sync", sync: { ...hub.sync } }); };
  const enginesChanged = () => emit({ type: "engines", engines: engines.map((e) => e.meta()) });

  function updateGame(game, source) {
    const old = hub.game;
    if (old && JSON.stringify(old.moves) === JSON.stringify(game.moves) && old.result === game.result
        && JSON.stringify(old.headers) === JSON.stringify(game.headers)) { hub.pendingShrink = null; return false; }
    if (old && game.moves.length < old.moves.length) {
      if (source === "stream") { hub.checkNow.set(); return false; }
      if (hub.pendingShrink !== game.moves.length) { hub.pendingShrink = game.moves.length; return false; }
    }
    hub.pendingShrink = null;
    if (!old || game.moves.length !== old.moves.length) { hub.received = now(); hub.turnSince = hub.received; }
    hub.game = game;
    hub.fens = [game.start, ...game.moves.map((m) => m.fen)];
    for (const p of Object.keys(hub.history)) if (Number(p) >= hub.fens.length) delete hub.history[p];
    emit({ type: "game", game, received: hub.received, turn_since: hub.turnSince });
    setSync({ updated: now() });
    if (hub.follow) setView(hub.fens.length - 1, true);
    else if (hub.viewPly >= hub.fens.length) setView(hub.fens.length - 1, false);
    return true;
  }

  function setView(ply, follow) {
    hub.follow = follow;
    ply = follow ? hub.fens.length - 1 : Math.max(0, Math.min(ply, hub.fens.length - 1));
    hub.viewPly = ply;
    for (const e of engines) e.setTarget(hub.fens[ply], ply);
    emit({ type: "view", ply, follow });
  }

  function record(ply, id, depth, cp, mate) {
    const h = (hub.history[ply] ||= {});
    if (!h[id] || depth >= h[id].depth) h[id] = { depth, cp, mate };
  }

  class WebEngine {
    constructor(cfg) {
      Object.assign(this, { id: cfg.id, name: cfg.name, color: cfg.color, script: cfg.script, options: cfg.options || {} });
      this.uci_name = cfg.name; this.worker = null; this.enabled = !!cfg.enabled; this.status = "stopped";
      this.idle = new Flag(); this.idle.set(); this.wake = new Flag(); this.target = null;
      this.state = { id: this.id, ply: 0, off: true }; this.dirty = false; this.accept = false;
      this.fen = null; this.ply = 0; this.turn = "w"; this.waitToken = null;
    }
    meta() {
      return { id: this.id, name: this.name, uci_name: this.uci_name, color: this.color, options: this.options,
        enabled: this.enabled, status: this.status, running: !!this.worker };
    }
    setStatus(s) { this.status = s; enginesChanged(); }
    send(cmd) { if (this.worker) this.worker.postMessage(cmd); }
    goOff() { this.state = { id: this.id, ply: this.ply, off: true }; this.dirty = true; }
    setTarget(fen, ply) { this.target = [fen, ply]; this.wake.set(); }
    setEnabled(on) { this.enabled = on; this.wake.set(); enginesChanged(); }

    waitFor(token, ms) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.waitToken = null; reject(new Error(`no ${token}`)); }, ms);
        this.waitToken = { token, done: () => { clearTimeout(timer); this.waitToken = null; resolve(); } };
      });
    }

    async start() {
      this.setStatus("starting");
      try {
        const w = new Worker(this.script);
        this.worker = w;
        w.onmessage = (ev) => String(ev.data).split("\n").forEach((l) => this.onLine(l.trim()));
        w.onerror = (ev) => { ev.preventDefault(); if (this.worker === w) this.crash(ev.message || "error"); };
        const ok = this.waitFor("uciok", 180000);   // the first start downloads the engine (NARC: 8 MB)
        this.send("uci");
        await ok;
        for (const [k, v] of Object.entries(this.options)) this.send(`setoption name ${k} value ${v}`);
        const ready = this.waitFor("readyok", 30000);
        this.send("isready");
        await ready;
      } catch (err) {
        this.kill(`failed to start (${err.message})`);
        return false;
      }
      this.idle.set();
      this.setStatus("running");
      return true;
    }

    kill(status = "stopped") {
      this.enabled = false;
      if (this.worker) { this.worker.terminate(); this.worker = null; }
      this.accept = false; this.idle.set(); this.goOff(); this.setStatus(status); this.wake.set();
    }

    crash(msg) {
      if (this.worker) { this.worker.terminate(); this.worker = null; }
      this.enabled = false; this.accept = false; this.idle.set(); this.goOff();
      this.setStatus(`crashed (${msg})`);
    }

    onLine(line) {
      if (!line) return;
      if (line.startsWith("id name ")) this.uci_name = line.slice(8);
      if (this.waitToken && line === this.waitToken.token) { this.waitToken.done(); return; }
      if (line.startsWith("bestmove")) { this.idle.set(); return; }
      if (this.accept && line.startsWith("info") && line.includes(" pv ") && line.includes(" score ")) this.parseInfo(line);
    }

    parseInfo(line) {
      const tok = line.split(/\s+/);
      if (tok.includes("lowerbound") || tok.includes("upperbound")) return;
      if (tok.includes("multipv") && tok[tok.indexOf("multipv") + 1] !== "1") return;
      const num = (k) => (tok.includes(k) ? parseInt(tok[tok.indexOf(k) + 1], 10) : null);
      const i = tok.indexOf("score"), kind = tok[i + 1], value = parseInt(tok[i + 2], 10);
      const sign = this.turn === "w" ? 1 : -1;
      const pv = tok.slice(tok.indexOf("pv") + 1);
      const depth = num("depth") || 0;
      const cp = kind === "cp" ? value * sign : null, mate = kind === "mate" ? value * sign : null;
      const fen = this.fen;
      this.state = { id: this.id, ply: this.ply, fen, depth, seldepth: num("seldepth"), nodes: num("nodes"),
        nps: num("nps"), time: num("time"), cp, mate, best: pv[0] || null, pv: pvToSan(fen, pv), turn: this.turn,
        fullmove: Number(fen.split(" ")[5]) || 1 };
      this.dirty = true;
      record(this.ply, this.id, depth, cp, mate);
    }

    async stopSearch() {
      this.accept = false;
      this.send("stop");
      if (await this.idle.wait(6000)) return true;
      this.kill("not responding, killed");
      return false;
    }

    async run() {
      for (;;) {
        await this.wake.wait();
        this.wake.clear();
        if (!this.target) continue;
        const [fen, ply] = this.target;
        if (!this.enabled) {
          if (this.worker && !this.idle.isSet()) await this.stopSearch();
          if (!this.state.off) this.goOff();
          continue;
        }
        if (!this.worker && !(await this.start())) continue;
        if (this.wake.isSet()) continue;
        if (!this.idle.isSet() && !(await this.stopSearch())) continue;
        if (this.wake.isSet()) continue;
        await this.backfill(ply);
        if (this.wake.isSet() || !this.enabled || !this.worker) continue;
        this.fen = fen; this.ply = ply; this.turn = fen.split(" ")[1];
        this.state = { id: this.id, ply, fen, depth: 0 };
        this.dirty = true;
        const res = outcome(fen);
        if (res) { this.state.terminal = res; continue; }
        this.idle.clear();
        this.accept = true;
        this.send(`position fen ${fen}`);
        this.send("go infinite");
      }
    }

    async backfill(skip) {
      for (let ply = 0; ply < hub.fens.length; ply++) {
        if (this.wake.isSet() || !this.enabled || !this.worker) return;
        if (ply === skip || (hub.history[ply] && hub.history[ply][this.id])) continue;
        const fen = hub.fens[ply], res = outcome(fen);
        if (res) {
          (hub.history[ply] ||= {})[this.id] = { depth: 99, cp: null, mate: null, terminal: res };
          emit({ type: "hist", ply, engine: this.id, depth: 99, terminal: res });
          continue;
        }
        this.fen = fen; this.ply = ply; this.turn = fen.split(" ")[1];
        this.idle.clear(); this.accept = true;
        this.send(`position fen ${fen}`);
        this.send(`go movetime ${BACKFILL_MS}`);
        if (!(await this.idle.wait(BACKFILL_MS + 5000)) && !(await this.stopSearch())) return;
        this.accept = false;
        const h = hub.history[ply] && hub.history[ply][this.id];
        if (h) emit({ type: "hist", ply, engine: this.id, ...h });
      }
    }
  }

  const engines = CFG.engines.map((c) => new WebEngine(c));

  async function streamLoop() {
    const url = `https://lichess.org/api/stream/broadcast/round/${ROUND_ID}.pgn`;
    let delay = 3000;
    for (;;) {
      const ctrl = new AbortController();
      hub.streamAbort = ctrl;
      try {
        setSync({ stream: "connecting" });
        const resp = await fetch(url, { signal: ctrl.signal });
        if (resp.status === 429) { setSync({ stream: "rate limited by Lichess, waiting a minute" }); await sleep(65000); continue; }
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        setSync({ stream: "live" });
        delay = 3000;
        const reader = resp.body.getReader(), dec = new TextDecoder(), sp = new PgnSplitter();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const part of sp.feed(dec.decode(value, { stream: true }))) { const g = ourGame(part); if (g) updateGame(g, "stream"); }
        }
        for (const part of sp.flush()) { const g = ourGame(part); if (g) updateGame(g, "stream"); }
        setSync({ stream: "stream closed, reconnecting" });
      } catch (err) {
        setSync({ stream: `connection problem (${err.name}), retrying` });
      }
      hub.streamAbort = null;
      await sleep(delay);
      delay = Math.min(delay * 2, 60000);
    }
  }

  async function checkLoop() {
    const pgnUrl = `https://lichess.org/api/broadcast/round/${ROUND_ID}.pgn`;
    const infoUrl = `https://lichess.org/api/broadcast/-/-/${ROUND_ID}`;
    let rounds = 0;
    for (;;) {
      rounds++;
      let ok = false;
      try {
        let summary = null;
        const r = await fetch(infoUrl);
        if (r.status === 429) { await sleep(65000); continue; }
        if (r.ok) {
          const games = (await r.json()).games || [];
          summary = games.find((g) => g.id === GAME_ID) || (games.length === 1 ? games[0] : null);
        }
        const ours = hub.game ? hub.game.moves : [];
        const same = summary && ours.length && summary.lastMove === ours[ours.length - 1].uci
          && (summary.status || "*") === hub.game.result;
        if (!same || rounds % 4 === 1 || hub.pendingShrink !== null || hub.checkNow.isSet()) {
          const p = await fetch(pgnUrl);
          if (p.status === 429) { await sleep(65000); continue; }
          if (p.ok) {
            const before = hub.game ? ours.length : -1;
            for (const part of splitRound(await p.text())) {
              const g = ourGame(part);
              if (!g) continue;
              if (updateGame(g, "check") && before >= 0 && g.moves.length > before && hub.streamAbort) hub.streamAbort.abort();
              break;
            }
          }
        }
        ok = !!summary;
        const moves = hub.game ? hub.game.moves : [];
        if (summary && moves.length && summary.lastMove === moves[moves.length - 1].uci && summary.thinkTime != null) {
          const since = now() - Number(summary.thinkTime);
          if (Math.abs(since - hub.turnSince) > 1.5) { hub.turnSince = since; emit({ type: "turn", since }); }
        }
      } catch { /* network problem: try again next time */ }
      setSync({ checked: now(), check_ok: ok });
      hub.checkNow.clear();
      await hub.checkNow.wait(hub.pendingShrink !== null ? 5000 : POLL_EVERY);
    }
  }

  return {
    mode: "web",
    send(path, body = {}) {
      if (path === "/api/view") setView(Number(body.ply) || 0, !!body.follow);
      else if (path === "/api/check") hub.checkNow.set();
      else if (path === "/api/engine") {
        for (const e of engines) {
          if (body.id !== "all" && body.id !== e.id) continue;
          if (body.action === "on" || body.action === "start") e.setEnabled(true);
          else if (body.action === "off") e.setEnabled(false);
          else if (body.action === "kill") e.kill("stopped");
        }
      }
      return Promise.resolve({ ok: true });
    },
    start() {
      if (!ROUND_ID) { setSync({ stream: "not a Lichess broadcast game link" }); return; }
      emit({ type: "snapshot", game: null, sync: { ...hub.sync }, url: URL_, view: { ply: 0, follow: true },
        received: hub.received, turn_since: hub.turnSince, engines: engines.map((e) => e.meta()),
        evals: engines.map((e) => e.state), history: {}, video: hub.video });
      engines.forEach((e) => e.run());
      setInterval(() => { for (const e of engines) if (e.dirty) { e.dirty = false; emit({ type: "eval", engine: e.state }); } }, SEND_EVERY);
      setView(0, true);
      checkLoop();
      streamLoop();
    },
  };
};
