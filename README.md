# Rubik's Cube Solver — Kociemba Two-Phase

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Dimasskuy/makefun-rubiks-cube-solver-20261201/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Dimasskuy/makefun-rubiks-cube-solver-20261201/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A make.fun entry for [`rubiks-cube-solver-01-run-20261129`](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129):
one program that solves every scrambled 3x3x3 cube in a set, as short as it can.

## How it works

Kociemba's two-phase algorithm, written from scratch in pure Node.js
(no dependencies):

- **Cubie model** (`cp`/`co`/`ep`/`eo`) with the 6 face turns composed
  into all 18 moves.
- **Phase 1** drives the cube into the subgroup `<U, D, R2, L2, F2, B2>`
  using three coordinates (corner twist 3^7, edge flip 2^11, slice
  position C(12,4)) with BFS pruning tables.
- **Phase 2** solves inside the subgroup using three more coordinates
  (corner permutation 8!, UD-edge permutation 8!, slice-edge permutation
  4!) with BFS pruning tables.
- **Search** is IDA* over both phases. It keeps searching after its
  first solution for shorter ones until a fixed per-cube node budget
  is spent — the search counts nodes, never the clock, so two runs
  write the same bytes (the bounty requires determinism).

Scoring rewards short solutions hard: solved earns
`200 + 800 * min(1, par/moves)^2` per cube, par = scramble length − 2.
So the node budget goes into shortening, not into finding the first
solution fast.

## Results on the kit's practice set (10 cubes, 16–18 move scrambles)

| | this solver | house baseline (two-phase 1.0.0) |
|---|---|---|
| Score | **658,015** | 564,967 |
| Avg. solution | 19.4 moves | 21.5 moves |
| Wall, whole set | ~16 s (limit 60 s) | ~2.4 s |

## Run it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=path/to/kit/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is plain JavaScript in a `.ts` file (Node 22 strips types
natively). It reads `/input/<id>/cube.txt` and writes
`/output/<id>/solution.txt` for every instance.
