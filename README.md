# Nonogram Solver — make.fun `nonogram-solver-01-run-20261202`

One program (`main.ts`, Node 22, plain JavaScript, no dependencies) answers all
10 nonogram puzzles of a set in a single run, within the 60-second wall budget.

## How it works

- **DP line solver.** Each row/column is solved exactly with forward/backward
  feasibility DP over block placements: a cell is forced filled when it is filled
  in every valid placement and empty in none (and vice versa). No placement
  enumeration, so long lines with many blocks stay cheap.
- **Propagation to a fixed point.** A work queue re-solves only the lines whose
  cells changed, so each guess re-propagates incrementally.
- **Deterministic DFS.** When propagation stalls, the search branches on the
  most-constrained line's most balanced unknown cell (placement counts from the
  same DP, capped). All budgets are by search nodes, never by the wall clock,
  so two executions write byte-identical outputs.
- **Budgets.** 2,500 search nodes per puzzle, 12,000 nodes for the whole set
  (smallest puzzles first). Measured on the practice set: 5/10 solved in ~9 s.

## Practice-set results (grade-local, `--driver process`)

| Puzzle | Size | Solved | Nodes | Time |
|---|---|---|---|---|
| i001 | 22x17 | yes | 2 | 8 ms |
| i002 | 23x20 | yes | 5 | 3 ms |
| i004 | 26x21 | yes | 3 | 7 ms |
| i003 | 30x24 | yes | 2 | 4 ms |
| i005 | 44x43 | no | 2,500 (cap) | 849 ms |
| i006 | 49x40 | yes | 175 | 146 ms |
| i008 | 60x67 | no | 2,500 (cap) | 3,335 ms |
| i007 | 61x66 | no | 2,500 (cap) | 2,120 ms |
| i010 | 65x68 | no | 2,500 (cap) | 1,748 ms |
| i009 | 65x69 | no | 1,813 (budget out) | 1,074 ms |

**Practice score: 500,000** (5/10 solved) — above the house baseline
line-guess 1.0.0, which scores 200,000 (2/10) on the same set.

The 40–70-side puzzles are random Bernoulli grids at ~50% density: line
solving alone leaves ~99% of cells unknown and single-cell probing forces
almost nothing, so the search tree is enormous (i005 not solved in 200,000
nodes; randomized restarts with 10 restarts / 200,000 nodes also failed).
The node caps therefore bank the solvable puzzles first and keep the whole
run near 9 s, far inside the 60 s wall.

## Layout

- `main.ts` — the whole solver (entrypoint, `node /bot/main.ts`).
- `LICENSE` — MIT.
