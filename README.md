# Rubik's Cube Solver v2

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/candaraz/rubiks-cube-solver-01-run-20261206-v2/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/candaraz/rubiks-cube-solver-01-run-20261206-v2/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

Built for the [make.fun Rubik's Cube Solver bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).

A Kociemba two-phase solver for the make.fun Rubik's Cube solver competition
(rubiks-cube-solver-01-run-20261206). One program answers all 10 cubes of a set
in a single run, in the half-turn metric, with every budget counted in search
nodes — never by the wall clock — so two executions write the same bytes.

## Algorithm

- **Coordinates and tables.** Corner twist (2187), edge flip (2048), the four
  slice edges (11880), corners URF..DLF (20160), edges UR..DF (20160),
  UR..UL / UB..DF (1320 each), built as move tables at startup, plus BFS
  pruning tables for phase 1 (slice x twist, slice x flip) and phase 2
  (slice x URFtoDLF x parity, slice x URtoDF x parity), and the 336 x 336
  merge table for the two edge halves. All tables are computed at runtime
  from the six quarter-turns; nothing is shipped as data.
- **Phase 1** drives the cube into the subgroup `<U,D,R2,F2,L2,B2>` by
  iterative deepening (depth 0..12), enumerating up to 1,600 candidates per
  depth in canonical move order (no face twice running, opposite faces only
  in the order U D, R L, F B).
- **Phase 2** completes each candidate optimally inside the subgroup with
  IDA* over the phase-2 pruning tables, capped at 20,000 nodes per candidate
  so one bad candidate cannot starve the rest.
- **Six views.** The search runs from three axes (which opposite face pair is
  U/D, via whole-cube conjugation, which keeps the centres fixed) and on the
  inverse cube per axis. Each view gets an equal, separately enforced share
  of the 12,000,000-node per-cube budget — enforced inside the recursion, so
  one view cannot eat the other views' share. The shortest solution over all
  six views wins; its moves are mapped back through the inverse rotation and,
  for inverse views, inverted.
- **Shortening pass.** The final solution is checked against every state
  within 2 moves of solved: removing 2–4 moves and repairing the rest with at
  most 2 moves shortens the solution whenever the removed moves were
  redundant. Every emitted solution is verified internally to solve its cube.

## Measured results (kit practice set, kit scorer)

Practice score **700,906** (10/10 answered, average 19.1 moves, ~8.4 s wall
for the whole set, two runs byte-identical), against the house baseline's
practice score of 585,405 and v1's 652,124. Per-instance points:
i001 767,313 (19 moves), i002 592,000 (20), i003 650,000 (20),
i004 634,349 (19), i005 767,313 (19), i006 634,349 (19), i007 712,000 (20),
i008 698,615 (19), i009 650,000 (20), i010 903,125 (16).

Levers tried, each measured on the practice set with the kit scorer (the
v1 baseline for comparison is 652,124 at 1,600 candidates/depth, 3 axes,
2M nodes/cube):

| Lever | Measured practice score |
|---|---|
| v1-equivalent config, 3 axes only, 2M nodes | 626,759 |
| Deeper phase 1 (depth 14) | 626,777 — no gain |
| More candidates (3,200/depth) | 626,777 — no gain |
| Phase-2 cap 1,000 / 5,000 / 20,000 | 626,777 / 626,777 / 636,435 |
| 6M nodes/cube | 647,940 |
| **Inverse views (6 views total)** | **665,160** |
| Inverse + 6M nodes | 686,431 |
| **Inverse + 12M nodes, phase-2 cap 20,000** | **700,906** |
| 24M nodes | 700,906 — saturated, no gain |
| All 24 orientations (48 views) | 670,691–674,317 — budget dilution hurts |
| Candidate selection by phase-2 lower bound | 692,488 — DFS order is better |
| Shortening pass on/off | identical — no redundancy on this set (verified to work on a synthetic redundant solution) |

Two things the measurements taught: the per-view budget must be enforced
inside the recursion (a single view otherwise spends the whole per-cube
budget during one deep phase-1 depth and the other axes never run), and the
rotations must be conjugations, not physical rotations (a physical rotation
moves the centres, so the rotated facelet string names no cube).

## Run

```
node main.ts            # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

Local practice run: `MAKEFUN_INPUT_DIR=<kit>/practice/input
MAKEFUN_OUTPUT_DIR=out node main.ts`, then score with the kit scorer.

## License

MIT
