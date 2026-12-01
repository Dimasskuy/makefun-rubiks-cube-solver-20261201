// Rubik's Cube solver — Kociemba two-phase, written from scratch for
// make.fun "Build the best Rubik's Cube solver, 29 November 2026".
//
// Reads every /input/<id>/cube.txt (54-letter facelet string, Kociemba order,
// faces U R F D L B) and writes /output/<id>/solution.txt with a move string
// that solves it, as short as the node budget allows.
//
// Design: cubie model (cp/co/ep/eo) + six coordinates (twist, flip, slice
// for phase 1; corner permutation, UD-edge permutation, slice-edge
// permutation for phase 2) + move tables + BFS pruning tables + IDA*.
// The search counts nodes, never the clock, so two runs write the same
// bytes. Pure Node.js, no dependencies.
//
// Scoring reminder (kit): solved earns 200 + 800 * min(1, par/moves)^2,
// par = scramble length - 2 (14..16). Shorter is worth a lot: at par 15,
// 20 moves scores 650, 18 moves 755, 16 moves 903, <= 15 moves 1000.
// So this solver keeps searching after its first solution for shorter
// ones until its per-cube node budget is spent.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ------------------------------------------------------------------ constants

const FACES = 'URFDLB';
// Corner positions: URF UFL ULB UBR DFR DLF DBL DRB.
// Facelet indices into the 54-char string (face order U R F D L B, 9 each).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
// Edge positions: UR UF UL UB DR DF DL DB FR FL BL BR.
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six face turns as cubie moves. For a move m, the cubie now at
// position `to` came from position m.cp[to] (corners) / m.ep[to] (edges),
// with the orientation change m.co[to] / m.eo[to] added. These are the
// geometric definitions of the six quarter turns (U/R/F/D/L/B order).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Move m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
// MOVE_FACE[m], MOVE_NAME[m]; OPP[f] is the opposite face of f.
const MOVE_FACE = [];
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) {
    MOVE_FACE.push(f);
    MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);
  }
}
const OPP = [3, 4, 5, 0, 1, 2];
// Phase-2 moves: the subgroup <U, D, R2, L2, F2, B2> (10 moves).
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const IN_G1 = new Uint8Array(18);
for (const m of G1_MOVES) IN_G1[m] = 1;

// Coordinate sizes.
const N_TWIST = 2187; // 3^7
const N_FLIP = 2048; // 2^11
const N_SLICE = 495; // C(12,4)
const N_CP = 40320; // 8!
const N_UDEP = 40320; // 8!
const N_SEP = 24; // 4!

// ------------------------------------------------------------------ cubie cube

function identityCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Compose two cubie moves: apply `b` after `a` (a as a cube, b as a move).
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves as cubie moves.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  MOVES.push(BASIC[f]);
  MOVES.push(composeMove(BASIC[f], BASIC[f]));
  MOVES.push(composeMove(MOVES[f * 3 + 1], BASIC[f]));
}

// Apply move number m to a cubie cube, in place.
function applyMove(c, m) {
  const mv = MOVES[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = c.cp[mv.cp[to]];
    co[to] = (c.co[mv.cp[to]] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = c.ep[mv.ep[to]];
    eo[to] = (c.eo[mv.ep[to]] + mv.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Parse a 54-letter facelet string into a cubie cube, or null if invalid.
// Corner orientation = where the U/D colour sits among the corner's three
// facelets; edge orientation = whether the two facelets read in the
// edge's own colour order (0) or swapped (1).
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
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

// Facelet string of a cubie cube (round-trip check for tests).
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// Parse a move string ("R U' F2") into move numbers, or null if invalid.
function parseMoves(text) {
  const out = [];
  for (const tok of text.split(/\s+/)) {
    if (tok === '') continue;
    const m = /^([URFDLB])([2']?)$/.exec(tok);
    if (m === null) return null;
    out.push(FACES.indexOf(m[1]) * 3 + (m[2] === '' ? 0 : m[2] === '2' ? 1 : 2));
  }
  return out;
}

// ------------------------------------------------------------------ coordinates

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s = (s * (n - i)) / (i + 1); }
  return s;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Twist: base-3 number of co[0..6]; co[7] follows from sum(co) % 3 == 0.
function twistEncode(co) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function twistDecode(v) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; v = (v / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

// Flip: base-2 number of eo[0..10]; eo[11] follows from sum(eo) % 2 == 0.
function flipEncode(eo) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}
function flipDecode(v) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v % 2; v = (v / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}

// Slice: which 4 of the 12 edge positions hold a slice edge (FR/FL/BL/BR).
// Colexicographic rank of those positions, flipped so 0 is the solved
// state (slice edges home at FR, FL, BL, BR): index = 494 - rank.
function sliceEncode(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return (N_SLICE - 1) - (cnk(pos[0], 1) + cnk(pos[1], 2) + cnk(pos[2], 3) + cnk(pos[3], 4));
}
function sliceDecode(v) {
  const isSlice = new Array(12).fill(false);
  let rest = (N_SLICE - 1) - v;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (cnk(p + 1, k) <= rest) p++;
    isSlice[p] = true;
    rest -= cnk(p, k);
  }
  return isSlice;
}

// Corner permutation: Lehmer code (factorial number system) of cp[0..7].
function permEncode8(p) {
  let v = 0;
  for (let i = 0; i < 8; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (p[j] < p[i]) c++;
    v += c * FACT[7 - i];
  }
  return v;
}
function permDecode8(v) {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  const p = new Array(8);
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const c = (v / f) | 0;
    v %= f;
    p[i] = avail.splice(c, 1)[0];
  }
  return p;
}

// Slice-edge permutation: Lehmer code of (ep[8..11] - 8).
function sliceEpEncode(ep) {
  let v = 0;
  for (let i = 0; i < 4; i++) {
    let c = 0;
    for (let j = i + 1; j < 4; j++) if (ep[8 + j] < ep[8 + i]) c++;
    v += c * FACT[3 - i];
  }
  return v;
}
function sliceEpDecode(v) {
  const avail = [0, 1, 2, 3];
  const p = new Array(4);
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const c = (v / f) | 0;
    v %= f;
    p[i] = avail.splice(c, 1)[0];
  }
  return p;
}

// ------------------------------------------------------------------ move tables

// twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m]
// (18 moves); cpMove[c * 10 + k], udMove[u * 10 + k], seMove[s * 10 + k]
// (10 G1 moves, k indexes G1_MOVES).
let twistMove, flipMove, sliceMove, cpMove, udMove, seMove;

function buildMoveTables() {
  twistMove = new Uint16Array(N_TWIST * 18);
  flipMove = new Uint16Array(N_FLIP * 18);
  sliceMove = new Uint16Array(N_SLICE * 18);
  cpMove = new Uint16Array(N_CP * 10);
  udMove = new Uint16Array(N_UDEP * 10);
  seMove = new Uint16Array(N_SEP * 10);

  for (let t = 0; t < N_TWIST; t++) {
    const co = twistDecode(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const co2 = new Array(8);
      for (let to = 0; to < 8; to++) co2[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      twistMove[t * 18 + m] = twistEncode(co2);
    }
  }
  for (let f = 0; f < N_FLIP; f++) {
    const eo = flipDecode(f);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const eo2 = new Array(12);
      for (let to = 0; to < 12; to++) eo2[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      flipMove[f * 18 + m] = flipEncode(eo2);
    }
  }
  for (let s = 0; s < N_SLICE; s++) {
    const is = sliceDecode(s);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const is2 = new Array(12);
      for (let to = 0; to < 12; to++) is2[to] = is[mv.ep[to]];
      const pos = [];
      for (let i = 0; i < 12; i++) if (is2[i]) pos.push(i);
      sliceMove[s * 18 + m] = (N_SLICE - 1) - (cnk(pos[0], 1) + cnk(pos[1], 2) + cnk(pos[2], 3) + cnk(pos[3], 4));
    }
  }
  for (let c = 0; c < N_CP; c++) {
    const cp = permDecode8(c);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[G1_MOVES[k]];
      const cp2 = new Array(8);
      for (let to = 0; to < 8; to++) cp2[to] = cp[mv.cp[to]];
      cpMove[c * 10 + k] = permEncode8(cp2);
    }
  }
  for (let u = 0; u < N_UDEP; u++) {
    const ud = permDecode8(u);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[G1_MOVES[k]];
      const ud2 = new Array(8);
      for (let to = 0; to < 8; to++) ud2[to] = ud[mv.ep[to]];
      udMove[u * 10 + k] = permEncode8(ud2);
    }
  }
  for (let s = 0; s < N_SEP; s++) {
    const se = sliceEpDecode(s);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[G1_MOVES[k]];
      const se2 = new Array(4);
      for (let to = 0; to < 4; to++) se2[to] = se[mv.ep[8 + to] - 8];
      let v = 0;
      for (let i = 0; i < 4; i++) {
        let cc = 0;
        for (let j = i + 1; j < 4; j++) if (se2[j] < se2[i]) cc++;
        v += cc * FACT[3 - i];
      }
      seMove[s * 10 + k] = v;
    }
  }
}

// ------------------------------------------------------------------ pruning tables

// prunSliceTwist[slice * 2187 + twist], prunSliceFlip[slice * 2048 + flip],
// prunSliceCp[sep * 40320 + cp], prunSliceUd[sep * 40320 + udep].
// BFS from solved; 255 = unvisited.
let prunSliceTwist, prunSliceFlip, prunSliceCp, prunSliceUd;

function bfsPrune(size, indexOf, nextOf, moves) {
  const depth = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  depth[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur] + 1;
    for (let k = 0; k < moves; k++) {
      const nxt = nextOf(cur, k);
      if (depth[nxt] === 255) {
        depth[nxt] = d;
        queue[tail++] = nxt;
      }
    }
  }
  return depth;
}

function buildPruningTables() {
  prunSliceTwist = bfsPrune(N_SLICE * N_TWIST, null, (cur, m) => {
    const slice = (cur / N_TWIST) | 0;
    const twist = cur % N_TWIST;
    return sliceMove[slice * 18 + m] * N_TWIST + twistMove[twist * 18 + m];
  }, 18);
  prunSliceFlip = bfsPrune(N_SLICE * N_FLIP, null, (cur, m) => {
    const slice = (cur / N_FLIP) | 0;
    const flip = cur % N_FLIP;
    return sliceMove[slice * 18 + m] * N_FLIP + flipMove[flip * 18 + m];
  }, 18);
  prunSliceCp = bfsPrune(N_SEP * N_CP, null, (cur, k) => {
    const sep = (cur / N_CP) | 0;
    const cp = cur % N_CP;
    return seMove[sep * 10 + k] * N_CP + cpMove[cp * 10 + k];
  }, 10);
  prunSliceUd = bfsPrune(N_SEP * N_UDEP, null, (cur, k) => {
    const sep = (cur / N_UDEP) | 0;
    const ud = cur % N_UDEP;
    return seMove[sep * 10 + k] * N_UDEP + udMove[ud * 10 + k];
  }, 10);
}

let tablesReady = false;
function initTables() {
  if (tablesReady) return;
  buildMoveTables();
  buildPruningTables();
  tablesReady = true;
}

// ------------------------------------------------------------------ the search

// Shortest solution of `cube` found within `nodes` search nodes and
// `maxLength` moves. With `first`, stops at the first solution (like a
// plain two-phase solver); otherwise keeps searching for shorter ones
// until the node budget is spent. Returns {moves, nodes}; moves is null
// when none fits maxLength. Deterministic: counts nodes, never the clock.
function solve(cube, { maxLength = 22, nodes = Infinity, first = false } = {}) {
  initTables();
  const flip0 = flipEncode(cube.eo);
  const twist0 = twistEncode(cube.co);
  const slice0 = sliceEncode(cube.ep);
  const path = new Int8Array(40);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const h1 = (flip, twist, slice) => Math.max(
    prunSliceTwist[slice * N_TWIST + twist],
    prunSliceFlip[slice * N_FLIP + flip],
  );
  const h2 = (cp, udep, sep) => Math.max(
    prunSliceCp[sep * N_CP + cp],
    prunSliceUd[sep * N_UDEP + udep],
  );

  function phase2(d, togo, cp, udep, sep, lastFace, prevFace) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return h2(cp, udep, sep) === 0;
    if (h2(cp, udep, sep) > togo) return false;
    for (let k = 0; k < 10; k++) {
      const m = G1_MOVES[k];
      const f = MOVE_FACE[m];
      if (f === lastFace) continue;
      if (prevFace >= 0 && f === prevFace && OPP[f] === lastFace) continue;
      path[d] = m;
      if (phase2(d + 1, togo - 1, cpMove[cp * 10 + k], udMove[udep * 10 + k], seMove[sep * 10 + k], f, lastFace)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    // Replay the phase-1 path on a copy of the cube, then read the
    // phase-2 coordinates off it.
    const c = cloneCube(cube);
    for (let i = 0; i < d1; i++) applyMove(c, path[i]);
    const cp = permEncode8(c.cp);
    const udep = permEncode8(c.ep.slice(0, 8));
    const sep = sliceEpEncode(c.ep);
    const lastFace = d1 === 0 ? -1 : MOVE_FACE[path[d1 - 1]];
    const prevFace = d1 < 2 ? -1 : MOVE_FACE[path[d1 - 2]];
    const d2min = h2(cp, udep, sep);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, cp, udep, sep, lastFace, prevFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(d, togo, flip, twist, slice, lastFace, prevFace) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      // Last phase-1 move already a G1 move: that G1 state was covered
      // from the shorter prefix (phase 2 there had a bigger budget).
      if (h1(flip, twist, slice) === 0 && (d === 0 || !IN_G1[path[d - 1]])) startPhase2(d);
      return;
    }
    if (h1(flip, twist, slice) > togo) return;
    for (let m = 0; m < 18; m++) {
      const f = MOVE_FACE[m];
      if (f === lastFace) continue;
      if (prevFace >= 0 && f === prevFace && OPP[f] === lastFace) continue;
      path[d] = m;
      phase1(d + 1, togo - 1, flipMove[flip * 18 + m], twistMove[twist * 18 + m], sliceMove[slice * 18 + m], f, lastFace);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, -1, -1);
  }
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// Per-cube node budget for the graded run. Calibrated on the practice
// set: table build ~1.2 s, search ~20 M nodes/s on one CPU, so 30 M
// nodes/cube is ~1.5 s/cube, ~16 s for the whole set locally — inside
// the 60 s wall even if the grader's CPU is ~3x slower (a timeout
// earns nothing on any column, so the margin matters more than the
// last few thousand points a bigger budget would add).
const NODES_PER_CUBE = 30000000;

function solveCube(cube) {
  let r = solve(cube, { maxLength: 22, nodes: NODES_PER_CUBE });
  if (r.moves === null) {
    // Insurance: a first-solution pass at a longer cap. Scrambles are
    // 16-18 moves, so this should never trigger.
    r = solve(cube, { maxLength: 24, nodes: 2000000, first: true });
  }
  if (r.moves === null) r = solve(cube, { maxLength: 26, nodes: 5000000, first: true });
  return r.moves ?? [];
}

// ------------------------------------------------------------------ driver

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    let text = '';
    try {
      const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
      if (cube !== null) text = solveCube(cube).map((m) => MOVE_NAME[m]).join(' ');
    } catch { text = ''; }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), text + '\n');
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();

export {
  BASIC, MOVES, MOVE_NAME, G1_MOVES,
  identityCube, cloneCube, composeMove, applyMove, isSolved,
  fromFacelets, toFacelets, parseMoves,
  twistEncode, twistDecode, flipEncode, flipDecode,
  sliceEncode, sliceDecode, permEncode8, permDecode8, sliceEpEncode, sliceEpDecode,
  initTables, solve, solveCube, NODES_PER_CUBE,
};
