# FIDE World Championship Live

A live viewer for the FIDE World Chess Championship 2026 broadcast, with the official live video and live
evaluations from **Stockfish 19** and **NARC Genesys 5.2** running in your own browser.

**Open:** <https://madushan996.github.io/Fide-World-Championshop-Strem/>

- **Board, clocks and moves** straight from the [Lichess broadcast](https://lichess.org/broadcast/fide-world-chess-championship-2026/qfkdt8mn)
  (live stream, checked every 15 s). The clock of the player to move counts down like the official clock.
- **Live video**: FIDE's current YouTube live stream (muted at start; click it to unmute). **Change** shows any
  other YouTube link, **Hide** removes it.
- **Two engines**, each in its own Web Worker and **off by default**: switch one on to see its evaluation bar,
  best-move arrow, main line and the evaluation graph. **Kill** ends it at once.
  - **Stockfish 19**: WebAssembly lite build, single thread.
  - **NARC Genesys 5.2** by Madushan Dissanayake (Sri Lanka): its TLH network (Twin-Lane + Hidden NNUE) is built
    in; compiled to WebAssembly with SIMD, single thread. Its search is identical to the Windows engine
    (same bench signature); it analyses in back-to-back slices of up to 1 s, so it reacts within a second.
- Step through the game with ← / →, click a move or the graph; **L** returns to the live position, **F** flips.
- Another broadcast game: add `?game=<Lichess broadcast game URL>` to the address.

## Credits and licences

- Stockfish (GPLv3) via [stockfish.js](https://github.com/nmrugg/stockfish.js) 19.0.1 by Chess.com; licence in
  `engine/Copying.txt`; Stockfish source: <https://github.com/official-stockfish/Stockfish>.
- NARC Genesys 5.2 © Madushan Dissanayake (`engine/narc/`, WebAssembly build of the engine and its network).
- [chess.js](https://github.com/jhlywa/chess.js) 1.4.0 (BSD-2-Clause), loaded from jsDelivr.
- Chess pieces: "cburnett" set by Colin M.L. Burnett (GPLv2+ / BSD / GFDL), as shipped in python-chess.
- Game data: Lichess broadcast API. Video: FIDE's YouTube channel (embedded YouTube player).
