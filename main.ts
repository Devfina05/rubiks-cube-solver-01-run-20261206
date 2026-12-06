// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, implemented from
// scratch in plain JavaScript (no dependencies, no network, no clock).
//
// A cube is a scrambled 3x3x3; cube.txt holds its 54-letter facelet string
// (Kociemba order, faces U, R, F, D, L, B). The program writes, for every
// instance i001..i010 under the input directory, a solution.txt of moves
// (U, U2, U', R, ... B') that solves it, as short as the search budget allows
// in the half-turn metric. Phase 1 drives the cube into the subgroup where
// every corner and edge is oriented and the middle-slice edges sit in the
// slice; phase 2 finishes it with only U, D and half turns of R, L, F, B.
// All pruning tables are built at startup by breadth-first search; the search
// itself is bounded by a fixed node budget, never by the clock, so two runs
// of the program on the same set write the same bytes.
//
// Usage: node main.ts   (reads MAKEFUN_INPUT_DIR, default /input;
//                        writes MAKEFUN_OUTPUT_DIR, default /output)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U R F D L B. Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
const FACES = 'URFDLB';
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// The six clockwise quarter turns, as the definition of what each face turn
// does to a cube: for each corner/edge position, which position its cubie
// comes from, and how much its orientation changes. A move number is
// face * 3 + power (power 0 quarter, 1 half, 2 counter-quarter).
const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet positions (0-based into the 54-letter string) of each cubie.
// Corner i shows its three facelets in this order; edge i its two.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube: cp/co for the 8 corners, ep/eo for the 12 edges, all by position.
function solvedCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
function applyBasic(c, b) {
  const ncp = new Array(8); const nco = new Array(8);
  const nep = new Array(12); const neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    ncp[to] = c.cp[from];
    nco[to] = (c.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    nep[to] = c.ep[from];
    neo[to] = (c.eo[from] + b.eo[to]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}
function applyMove(c, m) {
  const face = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, face);
}
function applyMoves(c, moves) {
  for (const m of moves) applyMove(c, m);
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// The cube a 54-letter facelet string names, or null when it names none.
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates
// twist: corner orientations 0..6 in base 3 (2187). flip: edge orientations
// 0..10 in base 2 (2048). slice: which 4 of the 12 edge slots hold the
// middle-slice edges FR FL BL BR, as a combination rank (495). Phase 2:
// corner permutation (40320), permutation of the 8 U/D edges (40320) and
// permutation of the 4 slice edges within the slice (24).
function twistOf(c) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function flipOf(c) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function sliceOf(c) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  // Combination rank, flipped so the solved cube (slice edges in slots
  // 8..11) is 0: the pruning search starts from 0, the solved state.
  return 494 - (cnk(pos[3], 4) + cnk(pos[2], 3) + cnk(pos[1], 2) + cnk(pos[0], 1));
}
function permIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function cornerPermOf(c) { return permIndex(c.cp); }
function edgePerm8Of(c) {
  // The 8 U/D edges (values 0..7) in slots 0..7, as a permutation of 0..7.
  const p = [];
  for (let i = 0; i < 8; i++) p.push(c.ep[i]);
  return permIndex(p);
}
function slicePermOf(c) {
  // The 4 slice edges (values 8..11) in slots 8..11, as a permutation of 0..3.
  const p = [];
  for (let i = 8; i < 12; i++) p.push(c.ep[i] - 8);
  return permIndex(p);
}
function unpermIndex(idx, n) {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (idx / f) | 0;
    idx -= k * f;
    p[i] = pool.splice(k, 1)[0];
  }
  return p;
}
function untwist(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function unflip(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    sum += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = sum % 2;
  return eo;
}
function unslice(s) {
  // Combination unranking: the 4 slot indices holding slice edges.
  // sliceOf flips the rank, so unrank 494 - s.
  s = 494 - s;
  const pos = [];
  let need = 4;
  for (let slot = 11; slot >= 0 && need > 0; slot--) {
    if (cnk(slot, need) <= s) {
      s -= cnk(slot, need);
      pos.unshift(slot);
      need--;
    }
  }
  return pos;
}

// ------------------------------------------------------------ move tables
// twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m]: the
// phase-1 coordinate after move m. Phase-2 tables use only the ten moves
// U U2 U' D D2 D' R2 L2 F2 B2 (P2 below): cpMove, ep8Move, slicePermMove.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACE = P2.map((m) => (m / 3) | 0);

function buildTwistMove() {
  const tab = new Int32Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co0 = untwist(t);
    for (let m = 0; m < 18; m++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: co0.slice(),
        ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
      applyMove(c, m);
      tab[t * 18 + m] = twistOf(c);
    }
  }
  return tab;
}
function buildFlipMove() {
  const tab = new Int32Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo0 = unflip(f);
    for (let m = 0; m < 18; m++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0),
        ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: eo0.slice() };
      applyMove(c, m);
      tab[f * 18 + m] = flipOf(c);
    }
  }
  return tab;
}
function buildSliceMove() {
  const tab = new Int32Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const pos = unslice(s);
    // Representative: slice edges 8..11 in the slice slots (ascending),
    // U/D edges 0..7 in the remaining slots (ascending).
    const ep0 = new Array(12).fill(-1);
    let v = 8;
    for (const p of pos) ep0[p] = v++;
    v = 0;
    for (let i = 0; i < 12; i++) if (ep0[i] === -1) ep0[i] = v++;
    for (let m = 0; m < 18; m++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0),
        ep: ep0.slice(), eo: new Array(12).fill(0) };
      applyMove(c, m);
      tab[s * 18 + m] = sliceOf(c);
    }
  }
  return tab;
}
function buildCpMove() {
  const tab = new Int32Array(40320 * 10);
  for (let i = 0; i < 40320; i++) {
    const cp0 = unpermIndex(i, 8);
    for (let j = 0; j < 10; j++) {
      const c = { cp: cp0.slice(), co: new Array(8).fill(0),
        ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
      applyMove(c, P2[j]);
      tab[i * 10 + j] = cornerPermOf(c);
    }
  }
  return tab;
}
function buildEp8Move() {
  const tab = new Int32Array(40320 * 10);
  for (let i = 0; i < 40320; i++) {
    const p8 = unpermIndex(i, 8);
    const ep0 = p8.concat([8, 9, 10, 11]);
    for (let j = 0; j < 10; j++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0),
        ep: ep0.slice(), eo: new Array(12).fill(0) };
      applyMove(c, P2[j]);
      tab[i * 10 + j] = edgePerm8Of(c);
    }
  }
  return tab;
}
function buildSlicePermMove() {
  const tab = new Int32Array(24 * 10);
  for (let i = 0; i < 24; i++) {
    const p4 = unpermIndex(i, 4);
    const ep0 = [0, 1, 2, 3, 4, 5, 6, 7].concat(p4.map((v) => v + 8));
    for (let j = 0; j < 10; j++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0),
        ep: ep0.slice(), eo: new Array(12).fill(0) };
      applyMove(c, P2[j]);
      tab[i * 10 + j] = slicePermOf(c);
    }
  }
  return tab;
}

// ------------------------------------------------------------ pruning tables
// Breadth-first depths over a pair of coordinates: flip x slice, twist x
// slice, corner-perm x slice-perm, edge-perm x slice-perm.
function buildPrune(sizeA, sizeB, moveA, moveB, nMoves) {
  const n = sizeA * sizeB;
  const depth = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  depth[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s % sizeB;
    const d = depth[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[a * nMoves + m] * sizeB + moveB[b * nMoves + m];
      if (depth[ns] === -1) {
        depth[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

// ------------------------------------------------------------------- search
// Fixed node budget per cube (counted, never the clock): the search is fully
// deterministic, so two runs write identical solution files.
const NODE_BUDGET = 20000000;
const MAX_PHASE1 = 13;
const STOP_AT = 17; // a solution this short is good enough; stop improving

let twistMove, flipMove, sliceMove, cpMove, ep8Move, slicePermMove;
let flipSlicePrune, twistSlicePrune, cpSlicePrune, epSlicePrune;

function initTables() {
  twistMove = buildTwistMove();
  flipMove = buildFlipMove();
  sliceMove = buildSliceMove();
  cpMove = buildCpMove();
  ep8Move = buildEp8Move();
  slicePermMove = buildSlicePermMove();
  flipSlicePrune = buildPrune(2048, 495, flipMove, sliceMove, 18);
  twistSlicePrune = buildPrune(2187, 495, twistMove, sliceMove, 18);
  cpSlicePrune = buildPrune(40320, 24, cpMove, slicePermMove, 10);
  epSlicePrune = buildPrune(40320, 24, ep8Move, slicePermMove, 10);
}

function opposite(a, b) {
  return (a + 3) % 6 === b;
}

function solveCube(start) {
  const startTwist = twistOf(start);
  const startFlip = flipOf(start);
  const startSlice = sliceOf(start);
  let best = null;
  let bestLen = 23;
  let nodes = 0;
  let over = false;
  const path1 = [];
  const path2 = [];

  // Phase 2: iterative deepening from (cp, ep8, sp) to the solved subgroup.
  function dfs2(cp, ep8, sp, depth, maxDepth, prevFace) {
    if (over) return false;
    if (++nodes > NODE_BUDGET) { over = true; return false; }
    if (cp === 0 && ep8 === 0 && sp === 0) return true;
    if (depth === maxDepth) return false;
    const lb = Math.max(cpSlicePrune[cp * 24 + sp], epSlicePrune[ep8 * 24 + sp]);
    if (lb > maxDepth - depth) return false;
    for (let j = 0; j < 10; j++) {
      const face = P2_FACE[j];
      if (face === prevFace) continue;
      if (prevFace !== -1 && opposite(face, prevFace) && face < prevFace) continue;
      path2.push(P2[j]);
      if (dfs2(cpMove[cp * 10 + j], ep8Move[ep8 * 10 + j], slicePermMove[sp * 10 + j],
        depth + 1, maxDepth, face)) return true;
      path2.pop();
      if (over) return false;
    }
    return false;
  }

  // Try to complete this phase-1 leaf: replay its moves, then phase 2.
  function tryPhase2(d1) {
    if (d1 >= bestLen) return;
    const c = cloneCube(start);
    applyMoves(c, path1);
    const cp = cornerPermOf(c);
    const ep8 = edgePerm8Of(c);
    const sp = slicePermOf(c);
    const lb2 = Math.max(cpSlicePrune[cp * 24 + sp], epSlicePrune[ep8 * 24 + sp]);
    for (let d2 = lb2; d2 < bestLen - d1; d2++) {
      path2.length = 0;
      if (dfs2(cp, ep8, sp, 0, d2, -1)) {
        best = path1.concat(path2);
        bestLen = d1 + d2;
        return;
      }
      if (over) return;
    }
  }

  // Phase 1: depth-first to exactly maxDepth, in the phase-1 coordinates.
  function dfs1(twist, flip, slice, depth, maxDepth, prevFace) {
    if (over) return;
    if (++nodes > NODE_BUDGET) { over = true; return; }
    if (depth === maxDepth) {
      if (twist === 0 && flip === 0 && slice === 0) tryPhase2(maxDepth);
      return;
    }
    const lb = Math.max(
      flipSlicePrune[flip * 495 + slice], twistSlicePrune[twist * 495 + slice]);
    if (lb > maxDepth - depth) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (prevFace !== -1 && opposite(face, prevFace) && face < prevFace) continue;
      path1.push(m);
      dfs1(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m],
        depth + 1, maxDepth, face);
      path1.pop();
      if (over) return;
    }
  }

  const lb1 = Math.max(
    flipSlicePrune[startFlip * 495 + startSlice],
    twistSlicePrune[startTwist * 495 + startSlice]);
  for (let d1 = lb1; d1 <= MAX_PHASE1; d1++) {
    if (d1 >= bestLen || over) break;
    path1.length = 0;
    dfs1(startTwist, startFlip, startSlice, 0, d1, -1);
    if (bestLen <= STOP_AT) break;
  }

  // Emergency fallback: if the budget ran out before any solution, search
  // again with a much larger budget and no improvement pass.
  if (best === null) return solveCubeWithBudget(start, 30000000, 22);
  return best;
}

// Same search, but stop at the first solution of length <= capLen.
function solveCubeWithBudget(start, budget, capLen) {
  const startTwist = twistOf(start);
  const startFlip = flipOf(start);
  const startSlice = sliceOf(start);
  let best = null;
  let nodes = 0;
  let over = false;
  const path1 = [];
  const path2 = [];

  function dfs2(cp, ep8, sp, depth, maxDepth, prevFace) {
    if (over) return false;
    if (++nodes > budget) { over = true; return false; }
    if (cp === 0 && ep8 === 0 && sp === 0) return true;
    if (depth === maxDepth) return false;
    const lb = Math.max(cpSlicePrune[cp * 24 + sp], epSlicePrune[ep8 * 24 + sp]);
    if (lb > maxDepth - depth) return false;
    for (let j = 0; j < 10; j++) {
      const face = P2_FACE[j];
      if (face === prevFace) continue;
      if (prevFace !== -1 && opposite(face, prevFace) && face < prevFace) continue;
      path2.push(P2[j]);
      if (dfs2(cpMove[cp * 10 + j], ep8Move[ep8 * 10 + j], slicePermMove[sp * 10 + j],
        depth + 1, maxDepth, face)) return true;
      path2.pop();
      if (over) return false;
    }
    return false;
  }

  function tryPhase2(d1) {
    const c = cloneCube(start);
    applyMoves(c, path1);
    const cp = cornerPermOf(c);
    const ep8 = edgePerm8Of(c);
    const sp = slicePermOf(c);
    const lb2 = Math.max(cpSlicePrune[cp * 24 + sp], epSlicePrune[ep8 * 24 + sp]);
    for (let d2 = lb2; d2 <= capLen - d1; d2++) {
      path2.length = 0;
      if (dfs2(cp, ep8, sp, 0, d2, -1)) {
        best = path1.concat(path2);
        return true;
      }
      if (over) return false;
    }
    return false;
  }

  function dfs1(twist, flip, slice, depth, maxDepth, prevFace) {
    if (over || best !== null) return;
    if (++nodes > budget) { over = true; return; }
    if (depth === maxDepth) {
      if (twist === 0 && flip === 0 && slice === 0) tryPhase2(maxDepth);
      return;
    }
    const lb = Math.max(
      flipSlicePrune[flip * 495 + slice], twistSlicePrune[twist * 495 + slice]);
    if (lb > maxDepth - depth) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (prevFace !== -1 && opposite(face, prevFace) && face < prevFace) continue;
      path1.push(m);
      dfs1(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m],
        depth + 1, maxDepth, face);
      path1.pop();
      if (over || best !== null) return;
    }
  }

  const lb1 = Math.max(
    flipSlicePrune[startFlip * 495 + startSlice],
    twistSlicePrune[startTwist * 495 + startSlice]);
  for (let d1 = lb1; d1 <= MAX_PHASE1; d1++) {
    path1.length = 0;
    dfs1(startTwist, startFlip, startSlice, 0, d1, -1);
    if (best !== null || over) break;
  }
  return best;
}

// ---------------------------------------------------------------------- main
// Runs only when this file is the program Node was started with; importing
// it (for tests) only defines the solver.
import { pathToFileURL } from 'node:url';

export { cubeFromFacelets, cloneCube, applyMoves, isSolved, solveCube, initTables,
  twistOf, flipOf, sliceOf, cornerPermOf, edgePerm8Of, slicePermOf };

const _isMain = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (_isMain) {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  initTables();
  for (const id of readdirSync(I).sort()) {
    const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    if (moves === null) throw new Error(`no solution found for ${id}`);
    const check = cloneCube(cube);
    applyMoves(check, moves);
    if (!isSolved(check)) throw new Error(`internal error: solution for ${id} does not solve the cube`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}
