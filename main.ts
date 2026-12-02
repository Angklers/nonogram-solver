// Nonogram solver for make.fun — nonogram-solver-01-run-20261202.
// Own work, written from scratch: a DP line solver (forward/backward feasibility over
// block placements) plus constraint propagation to a fixed point, then deterministic
// depth-first search on the most constrained line. No solver code from the kit is copied.
// Deterministic by construction: fixed node budgets (never the wall clock), fixed
// tie-breaking order, no randomness, no environment reads except the harness's own
// MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR (as the starter does).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

/** Parse puzzle.txt: "W H", then H row clues, then W column clues ('0' = no blocks). */
export function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

/** solution.txt text for a grid: '#' filled, '.' anything else, one line a row. */
export function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

/** Recompute a line's block lengths from filled cells; used by the dev driver to verify. */
export function clueOfLine(cells) {
  const out = [];
  let run = 0;
  for (const c of cells) {
    if (c === FILLED) run++;
    else if (run > 0) { out.push(run); run = 0; }
  }
  if (run > 0) out.push(run);
  return out;
}

/** True when the grid satisfies every row and column clue. */
export function verifyGrid(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    const row = [];
    for (let x = 0; x < W; x++) row.push(grid[y * W + x]);
    if (!same(clueOfLine(row), puzzle.rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!same(clueOfLine(col), puzzle.cols[x])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Line solver
// ---------------------------------------------------------------------------
// cells: Int8Array length n (UNKNOWN/FILLED/EMPTY). clues: block lengths.
// Forward F[i][j]: first j blocks fit in the first i cells.
// Backward G[i][j]: blocks j..k-1 fit in cells [i..n).
// A cell is forced filled when it is filled in every valid placement and empty in
// none; forced empty when the reverse holds. Returns
// { status: 'contradiction' | 'solved' | 'progress' | 'stuck', changes: [[i, v]] }.
// Scratch buffers reused across solveLine calls (single-threaded, no reentrancy:
// solveLine never calls itself or propagate). Sized far above the largest line
// the competition can draw (side <= 70, blocks <= 35). Reusing them avoids
// allocating four arrays per line solve in the hot propagation loop.
const SCR_N = 256;
const SCR_K = 128;
const SCR_STRIDE = SCR_K + 1;
const _F = new Uint8Array((SCR_N + 1) * SCR_STRIDE);
const _G = new Uint8Array((SCR_N + 2) * SCR_STRIDE);
const _prefEmpty = new Int32Array(SCR_N + 1);
const _fillDiff = new Int32Array(SCR_N + 1);
const _colCells = new Int8Array(SCR_N);

export function solveLine(cells, clues) {
  const n = cells.length;
  const k = clues.length;
  const prefEmpty = _prefEmpty;
  prefEmpty[0] = 0;
  for (let i = 0; i < n; i++) prefEmpty[i + 1] = prefEmpty[i] + (cells[i] === EMPTY ? 1 : 0);
  // cells[a..b) all filled-compatible (none EMPTY).
  const rangeFillable = (a, b) => prefEmpty[b] - prefEmpty[a] === 0;

  if (k === 0) {
    const changes = [];
    for (let i = 0; i < n; i++) {
      if (cells[i] === FILLED) return { status: 'contradiction', changes: [] };
      if (cells[i] === UNKNOWN) changes.push([i, EMPTY]);
    }
    return finishLine(cells, changes);
  }

  const stride = SCR_STRIDE;
  const F = _F;
  F[0] = 1;
  for (let j = 1; j <= k; j++) F[j] = 0;
  for (let i = 1; i <= n; i++) {
    F[i * stride] = cells[i - 1] !== FILLED && F[(i - 1) * stride] ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let ok = 0;
      if (cells[i - 1] !== FILLED && F[(i - 1) * stride + j]) ok = 1; // cell i-1 empty
      const b = clues[j - 1];
      if (i >= b && rangeFillable(i - b, i)) {
        const prev = i - b - 1;
        if (prev < 0) { if (j - 1 === 0) ok = 1; }
        else if (F[prev * stride + (j - 1)] && cells[prev] !== FILLED) ok = 1;
      }
      F[i * stride + j] = ok;
    }
  }
  if (!F[n * stride + k]) return { status: 'contradiction', changes: [] };

  const G = _G;
  G[n * stride + k] = 1;
  for (let j = 0; j < k; j++) G[n * stride + j] = 0;
  for (let i = n - 1; i >= 0; i--) {
    G[i * stride + k] = cells[i] !== FILLED && G[(i + 1) * stride + k] ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      let ok = 0;
      if (cells[i] !== FILLED && G[(i + 1) * stride + j]) ok = 1; // cell i empty
      const b = clues[j];
      if (i + b <= n && rangeFillable(i, i + b)) {
        const next = i + b;
        if (next === n) { if (j + 1 === k) ok = 1; }
        else if (G[(next + 1) * stride + (j + 1)] && cells[next] !== FILLED) ok = 1;
      }
      G[i * stride + j] = ok;
    }
  }

  // filled-possible: union over every valid block start of its covered range.
  const fillDiff = _fillDiff;
  fillDiff.fill(0, 0, n + 1);
  for (let j = 0; j < k; j++) {
    const b = clues[j];
    for (let s = 0; s + b <= n; s++) {
      if (!rangeFillable(s, s + b)) continue;
      if (s > 0 && cells[s - 1] === FILLED) continue;
      if (s + b < n && cells[s + b] === FILLED) continue;
      let pre = 0;
      if (s === 0) pre = j === 0 ? 1 : 0;
      else pre = F[(s - 1) * stride + j];
      if (!pre) continue;
      let suf = 0;
      if (s + b === n) suf = j + 1 === k ? 1 : 0;
      else suf = G[(s + b + 1) * stride + (j + 1)];
      if (!suf) continue;
      fillDiff[s]++;
      fillDiff[s + b]--;
    }
  }
  const changes = [];
  let run = 0;
  for (let p = 0; p < n; p++) {
    run += fillDiff[p];
    const filledPossible = run > 0;
    let emptyPossible = false;
    if (cells[p] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (F[p * stride + j] && G[(p + 1) * stride + j]) { emptyPossible = true; break; }
      }
    }
    if (!filledPossible && !emptyPossible) return { status: 'contradiction', changes: [] };
    if (cells[p] === UNKNOWN) {
      if (filledPossible && !emptyPossible) changes.push([p, FILLED]);
      else if (emptyPossible && !filledPossible) changes.push([p, EMPTY]);
    }
  }
  return finishLine(cells, changes);
}

function finishLine(cells, changes) {
  if (changes.length > 0) return { status: 'progress', changes };
  for (let i = 0; i < cells.length; i++) if (cells[i] === UNKNOWN) return { status: 'stuck', changes };
  return { status: 'solved', changes };
}

// Count a line's valid placements (capped) and, per cell, how many of them fill it.
// Used only to pick the branching cell; never during propagation.
const COUNT_CAP = 1000000;
export function linePlacements(cells, clues) {
  const n = cells.length;
  const k = clues.length;
  const prefEmpty = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) prefEmpty[i + 1] = prefEmpty[i] + (cells[i] === EMPTY ? 1 : 0);
  const rangeFillable = (a, b) => prefEmpty[b] - prefEmpty[a] === 0;
  const cap = (v) => (v > COUNT_CAP ? COUNT_CAP : v);
  const stride = k + 1;
  // CF[i][j]: ways to place the first j blocks in the first i cells.
  const CF = new Float64Array((n + 1) * stride);
  CF[0] = 1;
  for (let i = 1; i <= n; i++) {
    CF[i * stride] = cells[i - 1] !== FILLED ? CF[(i - 1) * stride] : 0;
    for (let j = 1; j <= k; j++) {
      let v = cells[i - 1] !== FILLED ? CF[(i - 1) * stride + j] : 0;
      const b = clues[j - 1];
      if (i >= b && rangeFillable(i - b, i)) {
        const prev = i - b - 1;
        if (prev < 0) { if (j - 1 === 0) v += 1; }
        else if (cells[prev] !== FILLED) v += CF[prev * stride + (j - 1)];
      }
      CF[i * stride + j] = cap(v);
    }
  }
  // CG[i][j]: ways to place blocks j..k-1 in cells [i..n).
  const CG = new Float64Array((n + 2) * stride);
  CG[n * stride + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    CG[i * stride + k] = cells[i] !== FILLED ? CG[(i + 1) * stride + k] : 0;
    for (let j = k - 1; j >= 0; j--) {
      let v = cells[i] !== FILLED ? CG[(i + 1) * stride + j] : 0;
      const b = clues[j];
      if (i + b <= n && rangeFillable(i, i + b)) {
        const next = i + b;
        if (next === n) { if (j + 1 === k) v += 1; }
        else if (cells[next] !== FILLED) v += CG[(next + 1) * stride + (j + 1)];
      }
      CG[i * stride + j] = cap(v);
    }
  }
  const total = CF[n * stride + k];
  const filledCount = new Float64Array(n);
  for (let j = 0; j < k; j++) {
    const b = clues[j];
    for (let s = 0; s + b <= n; s++) {
      if (!rangeFillable(s, s + b)) continue;
      if (s > 0 && cells[s - 1] === FILLED) continue;
      if (s + b < n && cells[s + b] === FILLED) continue;
      let pre = 0;
      if (s === 0) pre = j === 0 ? 1 : 0;
      else pre = CF[(s - 1) * stride + j];
      if (!pre) continue;
      let suf = 0;
      if (s + b === n) suf = j + 1 === k ? 1 : 0;
      else suf = CG[(s + b + 1) * stride + (j + 1)];
      if (!suf) continue;
      const ways = cap(pre * suf);
      for (let p = s; p < s + b; p++) filledCount[p] = cap(filledCount[p] + ways);
    }
  }
  return { total, filledCount };
}

// ---------------------------------------------------------------------------
// Propagation + search
// ---------------------------------------------------------------------------
// Propagate one grid to a fixed point with a work queue of lines.
// `seeds` are the line ids to start from (null = all lines: the first call on a
// fresh grid). A child grid differs from its parent in one cell only, so its
// propagation seeds just that cell's row and column — every other line is already
// at a fixed point. Returns 'solved' | 'stuck' | 'contradiction'. Mutates grid.
export function propagate(grid, puzzle, seeds) {
  const { width: W, height: H } = puzzle;
  const inQ = new Uint8Array(H + W);
  const queue = [];
  const initial = seeds ?? Array.from({ length: H + W }, (_, i) => i);
  for (const i of initial) { queue.push(i); inQ[i] = 1; }
  let qi = 0;
  while (qi < queue.length) {
    const id = queue[qi++];
    inQ[id] = 0;
    let cells, clues, isRow, hasUnknown;
    if (id < H) {
      isRow = true;
      clues = puzzle.rows[id];
      // Row cells are contiguous in the grid: a view, no copy.
      cells = grid.subarray(id * W, (id + 1) * W);
      hasUnknown = false;
      for (let x = 0; x < W; x++) if (cells[x] === UNKNOWN) { hasUnknown = true; break; }
    } else {
      isRow = false;
      const x = id - H;
      clues = puzzle.cols[x];
      // Column cells are strided: copy into the shared scratch buffer.
      cells = _colCells.subarray(0, H);
      hasUnknown = false;
      for (let y = 0; y < H; y++) {
        cells[y] = grid[y * W + x];
        if (cells[y] === UNKNOWN) hasUnknown = true;
      }
    }
    // A line with no unknown cell cannot change: solving it again is wasted work.
    if (!hasUnknown) continue;
    const r = solveLine(cells, clues);
    if (r.status === 'contradiction') return 'contradiction';
    for (const [idx, val] of r.changes) {
      if (isRow) {
        const x = idx, y = id;
        if (grid[y * W + x] !== UNKNOWN) continue;
        grid[y * W + x] = val;
        const cid = H + x;
        if (!inQ[cid]) { queue.push(cid); inQ[cid] = 1; }
      } else {
        const x = id - H, y = idx;
        if (grid[y * W + x] !== UNKNOWN) continue;
        grid[y * W + x] = val;
        if (!inQ[y]) { queue.push(y); inQ[y] = 1; }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return 'solved';
}

// Pick the branching cell: the line with the fewest unknown cells, then within it
// the unknown cell whose filled-count is closest to half the line's placements
// (most balanced split). Fixed tie-breaking: rows before columns, lowest index.
export function chooseBranch(grid, puzzle) {
  const { width: W, height: H } = puzzle;
  let bestLine = -1; // <H: row, >=H: column (id - H)
  let bestUnk = Infinity;
  for (let y = 0; y < H; y++) {
    let unk = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) unk++;
    if (unk > 0 && unk < bestUnk) { bestUnk = unk; bestLine = y; }
  }
  for (let x = 0; x < W; x++) {
    let unk = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) unk++;
    if (unk > 0 && unk < bestUnk) { bestUnk = unk; bestLine = H + x; }
  }
  let cells, clues;
  if (bestLine < H) {
    clues = puzzle.rows[bestLine];
    cells = new Int8Array(W);
    for (let x = 0; x < W; x++) cells[x] = grid[bestLine * W + x];
  } else {
    const x = bestLine - H;
    clues = puzzle.cols[x];
    cells = new Int8Array(H);
    for (let y = 0; y < H; y++) cells[y] = grid[y * W + x];
  }
  const { total, filledCount } = linePlacements(cells, clues);
  const half = total / 2;
  let bestIdx = -1;
  let bestGap = Infinity;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] !== UNKNOWN) continue;
    const gap = Math.abs(filledCount[i] - half);
    if (gap < bestGap) { bestGap = gap; bestIdx = i; }
  }
  if (bestLine < H) return [bestIdx, bestLine];
  return [bestLine - H, bestIdx];
}

// Depth-first search with propagation. budget: { used, limit } shared across the
// whole run; local: { used, limit } per puzzle. Returns the solved grid, or null
// when the budget is exhausted or the puzzle is unsatisfiable (never happens for
// generated puzzles, which always have a solution).
function dfs(grid, puzzle, budget, local, seeds) {
  if (budget.used >= budget.limit || local.used >= local.limit) return null;
  budget.used++;
  local.used++;
  const st = propagate(grid, puzzle, seeds);
  if (st === 'solved') return grid;
  if (st === 'contradiction') return null;
  const [x, y] = chooseBranch(grid, puzzle);
  const idx = y * puzzle.width + x;
  const childSeeds = [y, puzzle.height + x];
  const g1 = grid.slice();
  g1[idx] = FILLED;
  const r1 = dfs(g1, puzzle, budget, local, childSeeds);
  if (r1) return r1;
  if (budget.used >= budget.limit || local.used >= local.limit) return null;
  const g2 = grid.slice();
  g2[idx] = EMPTY;
  return dfs(g2, puzzle, budget, local, childSeeds);
}

// Solve one puzzle. Returns { grid, solved, nodes } — grid is the solved grid, or
// the best partial grid (unknowns written as '.' by gridText) when the budget ran out.
export function solvePuzzle(puzzle, perPuzzleNodes, budget) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const local = { used: 0, limit: perPuzzleNodes };
  const solved = dfs(grid, puzzle, budget, local, null);
  if (solved) return { grid: solved, solved: true, nodes: local.used };
  return { grid, solved: false, nodes: local.used };
}

// ---------------------------------------------------------------------------
// Entry point: node /bot/main.ts — one run answers every instance in /input.
// Budgets are by work (search nodes), never by the clock.
export const PER_PUZZLE_NODES = 2500;
export const TOTAL_NODES = 12000;

export function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  const puzzles = ids.map((id) => ({
    id,
    puzzle: parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8')),
  }));
  // Smallest first, so the easy puzzles are banked before the big ones.
  puzzles.sort((a, b) =>
    (a.puzzle.width * a.puzzle.height) - (b.puzzle.width * b.puzzle.height) ||
    (a.id < b.id ? -1 : 1));
  const budget = { used: 0, limit: TOTAL_NODES };
  for (const { id, puzzle } of puzzles) {
    const { grid } = solvePuzzle(puzzle, PER_PUZZLE_NODES, budget);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) main();
