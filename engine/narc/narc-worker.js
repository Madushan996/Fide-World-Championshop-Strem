// NARC Genesys 5.2 (WebAssembly) as a UCI Web Worker, so the page can use it like stockfish.js.
// The WebAssembly build has no threads: "go" returns only when its search is done. So "go infinite" is run as
// back-to-back searches of the same position (0.25 s, 0.5 s, then 1 s each): the hash table keeps what was found,
// every slice goes deeper, and "stop" ends the analysis at the end of the current slice. Only info lines deeper than
// before are passed on, with node counts added up over the slices. CorrDecay is set to 100 because NARC 5.2 fades
// its correction history at the start of every search, which should happen once per position here, not every slice.
importScripts("narc-genesys.js");

let engine = null, infinite = false, stopRequested = false;
let lastBest = null, maxDepth = 0, slice = 0, nodesBefore = 0, sliceNodes = 0, timeBefore = 0, sliceTime = 0;
const queue = [];

function onPrint(line) {
  if (!infinite) { postMessage(line); return; }
  if (line.startsWith("bestmove")) { lastBest = line; nodesBefore += sliceNodes; timeBefore += sliceTime; return; }
  const m = line.match(/^info depth (\d+)/);
  if (!m) { postMessage(line); return; }
  const nodes = line.match(/ nodes (\d+)/), time = line.match(/ time (\d+)/);
  if (nodes) sliceNodes = Number(nodes[1]);
  if (time) sliceTime = Number(time[1]);
  const depth = Number(m[1]);
  if (depth <= maxDepth) return;
  maxDepth = depth;
  postMessage(line.replace(/ nodes \d+/, ` nodes ${nodesBefore + sliceNodes}`)
                  .replace(/ time \d+/, ` time ${timeBefore + sliceTime}`));
}

function run(cmd) { engine.ccall("narc_command", null, ["string"], [cmd]); }

function drain() {
  if (!engine) return;
  while (queue.length) {
    if (infinite) {                       // anything during the analysis waits until it has stopped
      if (queue[0] === "stop") queue.shift();
      stopRequested = true;
      return;
    }
    const cmd = queue.shift();
    if (cmd === "stop" || cmd === "quit") continue;
    if (/^go\b/.test(cmd) && /\binfinite\b/.test(cmd)) {
      infinite = true; stopRequested = false; lastBest = null; maxDepth = 0; slice = 0;
      nodesBefore = sliceNodes = timeBefore = sliceTime = 0;
      setTimeout(nextSlice, 0);
      return;
    }
    run(cmd);
  }
}

function nextSlice() {
  if (stopRequested) {
    infinite = false;
    postMessage(lastBest || "bestmove 0000");
    drain();
    return;
  }
  slice++;
  sliceNodes = sliceTime = 0;
  run(`go movetime ${Math.min(250 * 2 ** (slice - 1), 1000)}`);
  setTimeout(nextSlice, 0);              // lets "stop" and other messages arrive between slices
}

onmessage = (e) => { queue.push(String(e.data).trim()); drain(); };

NarcGenesys({ print: onPrint, printErr: () => {} }).then((m) => {
  engine = m;
  run("setoption name CorrDecay value 100");
  drain();
});
