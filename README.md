# FIDE World Championship Live

A live viewer for the FIDE World Chess Championship 2026 broadcast, with the official live video and a live
Stockfish 19 evaluation that runs in your own browser.

**Open:** <https://madushan996.github.io/Fide-World-Championshop-Strem/>

- **Board, clocks and moves** straight from the [Lichess broadcast](https://lichess.org/broadcast/fide-world-chess-championship-2026/qfkdt8mn)
  (live stream, checked every 15 s). The clock of the player to move counts down like the official clock.
- **Live video**: FIDE's current YouTube live stream (muted at start; click it to unmute). **Change** shows any
  other YouTube link, **Hide** removes it.
- **Stockfish 19** in a Web Worker (WebAssembly lite build, single thread). It is **off by default**: switch it on
  to see its evaluation bar, best-move arrow, main line and the evaluation graph. **Kill** ends it at once.
- Step through the game with ← / →, click a move or the graph; **L** returns to the live position, **F** flips.
- Another broadcast game: add `?game=<Lichess broadcast game URL>` to the address.

## Credits and licences

- Stockfish (GPLv3) via [stockfish.js](https://github.com/nmrugg/stockfish.js) 19.0.1 by Chess.com; licence in
  `engine/Copying.txt`; Stockfish source: <https://github.com/official-stockfish/Stockfish>.
- [chess.js](https://github.com/jhlywa/chess.js) 1.4.0 (BSD-2-Clause), loaded from jsDelivr.
- Chess pieces: "cburnett" set by Colin M.L. Burnett (GPLv2+ / BSD / GFDL), as shipped in python-chess.
- Game data: Lichess broadcast API. Video: FIDE's YouTube channel (embedded YouTube player).
