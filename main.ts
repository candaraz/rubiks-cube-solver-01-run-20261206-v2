// Rubik's Cube solver v2: Kociemba two-phase over three axes, with inverse views,
// per-view node budgets, and an exact solution-shortening pass.
//
// One program answers 10 scrambled cubes (i001..i010) in a single run. Each cube is
// a 54-letter facelet string (Kociemba order, faces U R F D L B). The answer per cube
// is a space-separated move string in the half-turn metric, written to
// /output/<id>/solution.txt. Everything is budgeted by WORK (fixed node counts),
// never by the wall clock, so two executions write the same bytes.
//
// Algorithm (my own implementation of Herbert Kociemba's two-phase algorithm):
//   Phase 1 drives the cube into the subgroup <U,D,R2,F2,L2,B2> (all edges oriented,
//   slice edges in the slice) by iterative deepening with BFS pruning tables.
//   Phase 2 solves inside the subgroup, optimally per phase-1 candidate, with its
//   own pruning tables. The search is run from three axes (which opposite face pair
//   is U/D) and on the inverse cube, each view with its own node budget, and the
//   shortest solution over all views wins. A final exact pass tries removing 2-4
//   moves from the solution and repairing the rest with at most 2 moves.
// Node 22, erasable TypeScript only, stdlib only. No clock or environment reads
// except MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR (the kit's local-run convention;
// both executions of a grading run see the same values).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ config
// Tuned on the kit practice set with the kit scorer (see README for the
// measured lever results). nodeBudget is per cube, split evenly over views.
const CONFIG = {
  axes: [0, 1, 2], // which whole-cube rotations to try (0 = identity)
  inverse: true, // also solve the inverse cube per axis
  candPerDepth: 1600, // max phase-1 candidates tried per depth, per view
  maxD1: 12, // deepest phase-1 enumeration
  nodeBudget: 12000000, // total search nodes per cube
  phase2Cap: 20000, // max phase-2 nodes spent on one candidate
  optimizerK: 4, // deepest removal the shortening pass tries (2..4)
  maxLength: 22, // never return a solution longer than this
  selectByBound: false, // collect phase-1 candidates, run phase 2 on the best by lower bound first
  collectCap: 20000, // max phase-1 candidates collected per depth in select mode
};

// ------------------------------------------------------------------ cubies
// The six face turns as cubie permutations and orientation changes (cubejs's
// Cube.moves, faces U R F D L B). Corners URF UFL ULB UBR DFR DLF DBL DRB,
// edges UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
const FACES = 'URFDLB';
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Inverse of one move number (quarter <-> counter-quarter, half stays).
const invMove = (m) => (m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2));
// Inverse of a whole move list: reverse order, invert each move.
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) out[i] = invMove(moves[moves.length - 1 - i]);
  return out;
}

// A cube in cubie form: cp/co (8 corners), ep/eo (12 edges).
class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }
  cornerMultiply(m) {
    const cp = new Array(8); const co = new Array(8);
    for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = this.cp[from]; co[to] = (this.co[from] + m.co[to]) % 3; }
    this.cp = cp; this.co = co; return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12); const eo = new Array(12);
    for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = this.ep[from]; eo[to] = (this.eo[from] + m.eo[to]) % 2; }
    this.ep = ep; this.eo = eo; return this;
  }
  // Move number m: face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  // The inverse cube: the permutation inverse with orientations negated.
  inverse() {
    const c = new Cube();
    for (let i = 0; i < 8; i++) { c.cp[this.cp[i]] = i; c.co[this.cp[i]] = (3 - this.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { c.ep[this.ep[i]] = i; c.eo[this.ep[i]] = this.eo[i]; }
    return c;
  }
  // Short string key of the full cubie state (for the shortening pass).
  key() { return this.cp.join(',') + '|' + this.co.join('') + '|' + this.ep.join(',') + '|' + this.eo.join(''); }
}

// Facelet positions of each cubie in Kociemba's 54-letter string (faces U R F D
// L B, nine facelets each, read row by row as the face is seen from outside,
// U up for the side faces, F at the bottom of U's picture and at the top of D's).
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a facelet string names, or null when it names none a cube can be in.
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ------------------------------------------------------------------ rotations
// Whole-cube rotations, for the three axes: each face's outward normal and its
// in-picture row/column directions (x right, y up, z out of F; rows top->bottom,
// columns left->right as the face is seen from outside).
const FACE_GEO = [
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1] }, // U
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, -1, 0] }, // R
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, -1, 0] }, // F
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, -1] }, // D
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, -1, 0] }, // L
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, -1, 0] }, // B
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
// Rotation matrices (rows) as [x', y', z'] in terms of [x, y, z]:
//   0 identity; 1 about the F axis, U->R (old R/L pair becomes the new U/D);
//   2 about the R axis, U->F (old F/B pair becomes the new U/D).
// The full rotation group (24) is the closure of 1 and 2 under composition.
const ROT_MATS_BASE = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[0, 1, 0], [-1, 0, 0], [0, 0, 1]],
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
];
function matMul(A, B) {
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i][j] += A[i][k] * B[k][j];
  return C;
}
function matKey(M) { return M.flat().join(','); }
const ROT_MATS = (() => {
  const seen = new Map();
  const queue = [ROT_MATS_BASE[0]];
  seen.set(matKey(ROT_MATS_BASE[0]), ROT_MATS_BASE[0]);
  // Seed with the two nontrivial generators so the identity-first ordering
  // keeps indices 0,1,2 the same as before.
  for (const g of [ROT_MATS_BASE[1], ROT_MATS_BASE[2]]) {
    if (!seen.has(matKey(g))) { seen.set(matKey(g), g); queue.push(g); }
  }
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const g of [ROT_MATS_BASE[1], ROT_MATS_BASE[2]]) {
      const nxt = matMul(g, cur);
      const k = matKey(nxt);
      if (!seen.has(k)) { seen.set(k, nxt); queue.push(nxt); }
    }
  }
  return [...seen.values()];
})();
function applyMat(M, p) {
  return [M[0][0] * p[0] + M[0][1] * p[1] + M[0][2] * p[2], M[1][0] * p[0] + M[1][1] * p[1] + M[1][2] * p[2], M[2][0] * p[0] + M[2][1] * p[1] + M[2][2] * p[2]];
}
// For rotation r: facelet permutation of the 54-letter string and the move
// face map (a move on rotated face g is a move on original face map[g]).
function buildRotation(r) {
  const M = ROT_MATS[r];
  const Mt = [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
  const perm = new Array(54);
  const faceMap = new Array(6);
  for (let g = 0; g < 6; g++) {
    const geo = FACE_GEO[g];
    const nSrc = applyMat(Mt, geo.n);
    const f = FACE_GEO.findIndex((h) => h.n[0] === nSrc[0] && h.n[1] === nSrc[1] && h.n[2] === nSrc[2]);
    faceMap[g] = f;
    for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
      const pDest = [geo.n[0] + geo.u[0] * (col - 1) + geo.v[0] * (row - 1), geo.n[1] + geo.u[1] * (col - 1) + geo.v[1] * (row - 1), geo.n[2] + geo.u[2] * (col - 1) + geo.v[2] * (row - 1)];
      const pSrc = applyMat(Mt, pDest);
      const fg = FACE_GEO[f];
      const dc = dot([pSrc[0] - nSrc[0], pSrc[1] - nSrc[1], pSrc[2] - nSrc[2]], fg.u) + 1;
      const dr = dot([pSrc[0] - nSrc[0], pSrc[1] - nSrc[1], pSrc[2] - nSrc[2]], fg.v) + 1;
      perm[g * 9 + row * 3 + col] = f * 9 + dr * 3 + dc;
    }
  }
  // Letter relabelling for the conjugation: a sticker of home face f, carried
  // by the rotation, now belongs to face R(f). faceMap[g] = R^-1(g), so R(f)
  // is the g with faceMap[g] = f.
  const relabel = new Array(6);
  for (let g = 0; g < 6; g++) relabel[faceMap[g]] = FACES[g];
  return { perm, faceMap, relabel };
}
const ROTATIONS = ROT_MATS.map((_, r) => buildRotation(r));
// The conjugated facelet string of s under rotation r (R C R^-1): the sticker
// at position q is the relabelled sticker C had at R^-1(q). Unlike a physical
// rotation, conjugation keeps the centres fixed, so the result still names a
// cube in the canonical frame.
function rotateFacelets(s, r) {
  const { perm, relabel } = ROTATIONS[r];
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = relabel[FACES.indexOf(s[perm[i]])];
  return out.join('');
}
// A move list found on the rotated cube, mapped back to the original faces.
function unrotateMoves(moves, r) {
  const faceMap = ROTATIONS[r].faceMap;
  return moves.map((m) => faceMap[(m / 3) | 0] * 3 + (m % 3));
}

// ------------------------------------------------------------------ coordinates
// Kociemba coordinates: corner twist (2187), edge flip (2048), the four slice
// edges FR-FL-BL-BR among the 12 edge slots (11880), corners URF..DLF (20160),
// edges UR..DF (20160), edges UR..UL (1320) and UB..DF (1320).
const Cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const rotateLeft = (a, l, r) => { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; };
const rotateRight = (a, l, r) => { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; };

// Permutation index of the cubies start..end (corners or edges) of a cube:
// a combination part (which slots they sit in) times a permutation part.
function permutationIndex(corners, start, end, fromEnd = false) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(maxOur + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { rotateRight(our, 0, j); k--; }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = Cnk(maxAll - j, x + 1);
          if (a - c >= 0) { perm[j] = our[maxOur - x]; a -= c; x--; }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0; let b = 0; let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) { a += Cnk(maxAll - j, x + 1); our[maxOur - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) { a += Cnk(j, x + 1); our[x] = perm[j]; x++; }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { rotateLeft(our, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { const ori = twist % 3; twist = (twist / 3) | 0; cube.co[i] = ori; parity += ori; }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i]; return v; },
  },
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { const ori = flip % 2; flip = (flip / 2) | 0; cube.eo[i] = ori; parity += ori; }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i]; return v; },
  },
  URFtoDLF: permutationIndex(true, 0, 5),
  URtoUL: permutationIndex(false, 0, 2),
  UBtoDF: permutationIndex(false, 3, 5),
  URtoDF: permutationIndex(false, 0, 5),
  FRtoBR: permutationIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ tables
const N_TWIST = 2187; const N_FLIP = 2048; const N_FRtoBR = 11880;
const N_SLICE1 = 495; const N_SLICE2 = 24;
const N_URFtoDLF = 20160; const N_URtoDF = 20160;
const N_URtoUL = 1320; const N_UBtoDF = 1320; const N_PARITY = 2;
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
// Phase 2's moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
// Moves allowed after a move of face `last` (6 = none): no face twice running,
// opposite faces only in the order U D, R L, F B.
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));

const T = {};
function moveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) { cube[apply](BASIC[j]); table[i * 18 + j * 3 + k] = COORD[coord].get(cube); }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}
function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  // Merge URtoUL x UBtoDF -> URtoDF. After phase 1 the three UR/UF/UL edges
  // (and UB/DF/DL) sit in the 8 non-slice slots, so each coordinate is < 336.
  T.merge = new Int32Array(336 * 336);
  const a = new Cube(); const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ------------------------------------------------------------------ search
// One view's starting coordinates (a rotated and/or inverted cube).
function viewCoords(cube) {
  return {
    flip: COORD.flip.get(cube), twist: COORD.twist.get(cube),
    frtobr: COORD.FRtoBR.get(cube), parity: cornerParity(cube),
    urftodlf: COORD.URFtoDLF.get(cube), urtoul: COORD.URtoUL.get(cube),
    ubtodf: COORD.UBtoDF.get(cube),
  };
}

// Solve one view of one cube within a node budget. Returns the best move list
// found (in the view's own frame) and how many nodes it spent. Shared state:
// `best`/`bestLen` live on the search object so views compete on total length.
function makeSearcher() {
  const S = {
    spent: 0, budget: 0, limit: 0, best: null, bestLen: CONFIG.maxLength + 1,
    collected: [],
    path: new Int8Array(64),
    dist1(flip, twist, slice) { return Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice]); },
    dist2(urtodf, urftodlf, frtobr, parity) {
      return Math.max(
        T.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity],
        T.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity]);
    },
  };

  // Phase 2: optimal completion of a phase-1 candidate, IDA* over d2.
  S.phase2 = function (depth, togo, urtodf, urftodlf, frtobr, parity, last, cap) {
    if (++S.spent > S.limit || ++S.p2spent > cap) return false;
    if (togo === 0) return S.dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (S.dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      S.path[depth] = m;
      if (S.phase2(depth + 1, togo - 1, T.URtoDF[urtodf * 18 + m], T.URFtoDLF[urftodlf * 18 + m], T.FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0, cap)) return true;
      if (S.spent > S.limit || S.p2spent > cap) return false;
    }
    return false;
  };

  // Run phase 2 for one phase-1 candidate of length d1.
  S.tryPhase2 = function (d1, vc) {
    let urftodlf = vc.urftodlf; let frtobr = vc.frtobr; let parity = vc.parity;
    let urtoul = vc.urtoul; let ubtodf = vc.ubtodf;
    for (let i = 0; i < d1; i++) {
      const m = S.path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (S.path[d1 - 1] / 3) | 0;
    const d2min = S.dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < S.bestLen; d2++) {
      S.p2spent = 0;
      if (S.phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last, CONFIG.phase2Cap)) {
        S.best = Array.from(S.path.subarray(0, d1 + d2));
        S.bestLen = d1 + d2;
        return;
      }
      if (S.spent > S.limit) return;
    }
  };

  // Phase-2 lower bound of the phase-1 candidate in S.path[0..d1): replay the
  // path through the move tables, merge the edge halves, read the tables.
  // Returns -1 when the merge fails (cannot happen after a real phase 1).
  S.candidateBound = function (d1, vc) {
    let urftodlf = vc.urftodlf; let frtobr = vc.frtobr; let parity = vc.parity;
    let urtoul = vc.urtoul; let ubtodf = vc.ubtodf;
    for (let i = 0; i < d1; i++) {
      const m = S.path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return -1;
    return S.dist2(urtodf, urftodlf, frtobr, parity);
  };

  // Phase 1: enumerate candidates at exactly depth d1 (at most `cap` of them),
  // running phase 2 on each. DFS in canonical move order.
  S.phase1 = function (depth, togo, flip, twist, slice, last, vc, d1, cap, state) {
    if (++S.spent > S.limit) return;
    if (togo === 0) {
      if (S.dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[S.path[depth - 1]])) {
        if (++state.found > cap) return;
        if (CONFIG.selectByBound) {
          const d2min = S.candidateBound(depth, vc);
          if (d2min >= 0) S.collected.push({ path: Array.from(S.path.subarray(0, depth)), d2min });
        } else {
          S.tryPhase2(depth, vc);
        }
      }
      return;
    }
    if (S.dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      S.path[depth] = m;
      S.phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0, vc, d1, cap, state);
      if (S.spent > S.limit || state.found > cap) return;
    }
  };

  // One view: iterative deepening d1 = 0..maxD1 with its own sub-budget,
  // enforced inside the recursion so one view cannot eat the other views'.
  S.runView = function (vc, subBudget) {
    const startSpent = S.spent;
    S.limit = Math.min(S.budget, startSpent + subBudget);
    const slice0 = (vc.frtobr / 24) | 0;
    for (let d1 = 0; d1 <= CONFIG.maxD1 && d1 < S.bestLen; d1++) {
      if (S.spent >= S.limit) break;
      const state = { found: 0 };
      S.collected.length = 0;
      S.phase1(0, d1, vc.flip, vc.twist, slice0, 6, vc, d1, CONFIG.selectByBound ? CONFIG.collectCap : CONFIG.candPerDepth, state);
      if (CONFIG.selectByBound) {
        // Cheapest lower bounds first: the candidates most likely to complete
        // shortest get phase 2 before the view's budget runs out.
        S.collected.sort((a, b) => (a.d2min - b.d2min) || (a.path.length - b.path.length));
        const n = Math.min(CONFIG.candPerDepth, S.collected.length);
        for (let k = 0; k < n; k++) {
          if (S.spent >= S.limit) break;
          const cand = S.collected[k];
          for (let i = 0; i < cand.path.length; i++) S.path[i] = cand.path[i];
          S.tryPhase2(cand.path.length, vc);
        }
        S.collected.length = 0;
      }
      if (S.spent >= S.limit) break;
    }
    S.limit = S.budget;
  };
  return S;
}

// ------------------------------------------------------------------ optimizer
// All cube states within 2 moves of solved: state key -> shortest sequence
// producing it. Built once; the shortening pass looks removed-move remainders
// up in it (a remainder 1-2 moves from solved means the removed moves were
// redundant and the fix is their inverse).
let SHORT = null;
function buildShort() {
  if (SHORT) return SHORT;
  SHORT = new Map();
  const put = (moves) => {
    const c = new Cube().apply(moves);
    const k = c.key();
    if (!SHORT.has(k)) SHORT.set(k, moves.slice());
  };
  put([]);
  for (let a = 0; a < 18; a++) put([a]);
  for (let a = 0; a < 18; a++) for (const b of NEXT1[(a / 3) | 0]) put([a, b]);
  return SHORT;
}
// Merge adjacent same-face moves (U U -> U2, U U' -> nothing, ...).
function canonicalize(moves) {
  const out = [];
  for (const m of moves) {
    const top = out.length - 1;
    if (top >= 0 && ((out[top] / 3) | 0) === ((m / 3) | 0)) {
      const sum = (out[top] % 3) + (m % 3);
      // quarter powers add mod 4: 0=+1, 1=+2, 2=+3; total 4 (or 0) cancels.
      const total = (out[top] % 3 === 1 ? 2 : out[top] % 3 === 0 ? 1 : 3) + (m % 3 === 1 ? 2 : m % 3 === 0 ? 1 : 3);
      out.pop();
      if (total % 4 !== 0) out.push(((m / 3) | 0) * 3 + (total % 4 === 1 ? 0 : total % 4 === 2 ? 1 : 2));
    } else out.push(m);
  }
  return out;
}
// Try removing k moves (k = 2..optimizerK) and repairing with <= k-2 moves.
// Repeats until no removal shortens the solution.
function shorten(cube, moves) {
  buildShort();
  let cur = canonicalize(moves);
  for (;;) {
    let improved = false;
    for (let k = 2; k <= CONFIG.optimizerK && !improved; k++) {
      const n = cur.length;
      const idx = new Array(k).fill(0);
      // Iterate combinations of k positions out of n (lexicographic).
      const nextCombo = () => {
        for (let p = k - 1; p >= 0; p--) {
          if (idx[p] < n - k + p) { idx[p]++; for (let q = p + 1; q < k; q++) idx[q] = idx[q - 1] + 1; return true; }
        }
        return false;
      };
      for (let p = 0; p < k; p++) idx[p] = p;
      do {
        const drop = new Set(idx);
        const rest = [];
        for (let i = 0; i < n; i++) if (!drop.has(i)) rest.push(cur[i]);
        const rem = cube.clone().apply(rest);
        const fixSeq = SHORT.get(rem.key());
        if (fixSeq !== undefined) {
          const fix = invertMoves(fixSeq);
          if (rest.length + fix.length < n) {
            cur = canonicalize(rest.concat(fix));
            improved = true;
            break;
          }
        }
      } while (nextCombo());
    }
    if (!improved) break;
  }
  return cur;
}

// ------------------------------------------------------------------ driver
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  buildShort();
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(facelets);
    let out = '';
    if (cube !== null) {
      // Re-run the search tracking which view won, so moves map back correctly.
      const searcher = makeSearcher();
      searcher.budget = CONFIG.nodeBudget;
      let win = null;
      const views = [];
      for (const axis of CONFIG.axes) {
        const rotated = axis === 0 ? cube : cubeFromFacelets(rotateFacelets(facelets, axis));
        if (rotated === null) continue;
        views.push({ cube: rotated, axis, inverted: false });
        if (CONFIG.inverse) views.push({ cube: rotated.inverse(), axis, inverted: true });
      }
      const perView = Math.max(1, (CONFIG.nodeBudget / Math.max(1, views.length)) | 0);
      for (const v of views) {
        if (searcher.spent >= searcher.budget) break;
        const prevLen = searcher.bestLen;
        const prevBest = searcher.best;
        searcher.runView(viewCoords(v.cube), perView);
        if (searcher.best !== prevBest && searcher.bestLen < prevLen) win = v;
      }
      if (searcher.best !== null && win !== null) {
        let moves = searcher.best;
        if (win.axis !== 0) moves = unrotateMoves(moves, win.axis);
        if (win.inverted) moves = invertMoves(moves);
        moves = shorten(cube, moves);
        // Internal verification: never emit a solution that does not solve.
        if (cube.clone().apply(moves).isSolved()) out = moves.map(moveName).join(' ');
      }
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), out + '\n');
  }
}
main();
