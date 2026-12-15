const DIR8_X = [0, 1, 1, 0, -1, -1, -1, 0, 1];
const DIR8_Y = [0, 0, 1, 1, 1, 0, -1, -1, -1];
const NMS_PX = [-1, -1, 0, 1], NMS_PY = [0, -1, -1, -1];
const NMS_NX = [1, 1, 0, -1], NMS_NY = [0, 1, 1, 1];
const PRIO_COLOR = 1, PRIO_CORE = 2, PRIO_PEAK = 3, PRIO_BLOCK = 4;

const clampIdx = (i, n) => (i < 0 ? 0 : i >= n ? n - 1 : i);
const inGrid = (x, y, w, h) => x >= 0 && x < w && y >= 0 && y < h;

function compareRank(pA, sA, dA, iA, pB, sB, dB, iB) {
  return pA !== pB ? pB - pA : sA !== sB ? sB - sA : dA !== dB ? dA - dB : iA - iB;
}

function hysteresisFilter(vals, subW, subH, tauHi, tauLo, sMin, peaks, queue, comp) {
  const subN = subW * subH, out = new Uint8Array(subN), seen = new Uint8Array(subN);
  for (let i = 0; i < subN; i++) {
    if (seen[i] || vals[i] < tauHi) continue;
    let head = 0, tail = 0, compLen = 0, sum = 0, hasPeak = false;
    seen[i] = 1;
    queue[tail++] = i;
    while (head < tail) {
      const cur = queue[head++], cx = cur % subW, cy = (cur - cx) / subW;
      comp[compLen++] = cur;
      sum += vals[cur];
      if (peaks && peaks[cur]) hasPeak = true;
      for (let k = 1; k <= 8; k++) {
        const nx = cx + DIR8_X[k], ny = cy + DIR8_Y[k];
        if (!inGrid(nx, ny, subW, subH)) continue;
        const ni = ny * subW + nx;
        if (!seen[ni] && vals[ni] >= tauLo) {
          seen[ni] = 1;
          queue[tail++] = ni;
        }
      }
    }
    if (sum >= sMin || hasPeak) {
      for (let c = 0; c < compLen; c++) out[comp[c]] = 1;
    }
  }
  return out;
}

function dropInfoR2(map, sx, sy, subW, subH, v, peakDiff) {
  let cnt = 0, mask = 0;
  for (let k = 1; k <= 8; k++) {
    const rx = clampIdx(sx + 2 * DIR8_X[k], subW), ry = clampIdx(sy + 2 * DIR8_Y[k], subH);
    if (v - map[ry * subW + rx] >= peakDiff) {
      cnt++;
      mask |= 1 << k;
    }
  }
  return { cnt, mask };
}

function isPointExtremum(map, sx, sy, subW, subH, v, peakDiff) {
  const { cnt, mask } = dropInfoR2(map, sx, sy, subW, subH, v, peakDiff);
  if (cnt < 6) return false;
  for (let k = 1; k <= 4; k++) {
    if (!(mask & (1 << k)) && !(mask & (1 << (k + 4)))) return false;
  }
  let flatAxes = 0;
  for (let k = 1; k <= 4; k++) {
    const ax = sx + DIR8_X[k], ay = sy + DIR8_Y[k], bx = sx - DIR8_X[k], by = sy - DIR8_Y[k];
    const aFlat = inGrid(ax, ay, subW, subH) && v - map[ay * subW + ax] < peakDiff;
    const bFlat = inGrid(bx, by, subW, subH) && v - map[by * subW + bx] < peakDiff;
    if (aFlat && bFlat) flatAxes++;
  }
  if (flatAxes === 1) return false;
  for (let k = 1; k <= 8; k++) {
    const dx = DIR8_X[k], dy = DIR8_Y[k], nx = sx + dx, ny = sy + dy;
    if (!inGrid(nx, ny, subW, subH)) continue;
    const nv = map[ny * subW + nx];
    if (nv > v) return false;
    if (nv === v) {
      const nCnt = dropInfoR2(map, nx, ny, subW, subH, nv, peakDiff).cnt;
      if (nCnt > cnt) return false;
      if (nCnt === cnt && (dy < 0 || (dy === 0 && dx < 0))) return false;
    }
  }
  return true;
}

function thinChannel(map, subW, subH, tauHi, tauLo, sMin, pMin, peakDiff, allowPeak, queue, comp) {
  const subN = subW * subH, nms = new Float32Array(subN);
  const peaks = allowPeak ? new Uint8Array(subN) : null;
  for (let sy = 0; sy < subH; sy++) {
    for (let sx = 0; sx < subW; sx++) {
      const idx = sy * subW + sx, v = map[idx];
      if (v < tauLo) continue;
      if (allowPeak && v >= pMin && isPointExtremum(map, sx, sy, subW, subH, v, peakDiff)) {
        peaks[idx] = 1;
        nms[idx] = v;
        continue;
      }
      let jxx = 0, jyy = 0, jxy = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const qy = clampIdx(sy + dy, subH), row = qy * subW;
        const qyU = clampIdx(qy - 1, subH) * subW, qyD = clampIdx(qy + 1, subH) * subW;
        for (let dx = -1; dx <= 1; dx++) {
          const qx = clampIdx(sx + dx, subW);
          const gx = map[row + clampIdx(qx + 1, subW)] - map[row + clampIdx(qx - 1, subW)];
          const gy = map[qyD + qx] - map[qyU + qx];
          jxx += gx * gx;
          jyy += gy * gy;
          jxy += gx * gy;
        }
      }
      let theta = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
      if (theta < 0) theta += Math.PI;
      const dir = Math.round((theta * 4) / Math.PI) & 3;
      const px = sx + NMS_PX[dir], py = sy + NMS_PY[dir], nx = sx + NMS_NX[dir], ny = sy + NMS_NY[dir];
      const prevV = inGrid(px, py, subW, subH) ? map[py * subW + px] : -1;
      const nextV = inGrid(nx, ny, subW, subH) ? map[ny * subW + nx] : -1;
      if (v > prevV && v >= nextV) nms[idx] = v;
    }
  }
  return { skel: hysteresisFilter(nms, subW, subH, tauHi, tauLo, sMin, peaks, queue, comp), peaks };
}

function makePool(dotN) {
  return {
    active: new Uint8Array(dotN), votes: new Uint16Array(dotN), coreVotes: new Uint16Array(dotN),
    hasPeak: new Uint8Array(dotN), isBlock: new Uint8Array(dotN), prio: new Uint8Array(dotN),
    str: new Float32Array(dotN), dist: new Float32Array(dotN).fill(Infinity),
    subIdx: new Int32Array(dotN).fill(0x7fffffff), srcMask: new Uint8Array(dotN),
    blkCov: new Uint8Array(dotN), blkStr: new Float32Array(dotN).fill(-1),
    blkDist: new Float32Array(dotN).fill(Infinity), blkIdx: new Int32Array(dotN).fill(0x7fffffff),
  };
}

function recordVote(pool, d, dx, dy, tx, ty, subW, v, p, srcBit, isMainCore) {
  pool.votes[d]++;
  if (isMainCore) pool.coreVotes[d]++;
  if (p === PRIO_PEAK) pool.hasPeak[d] = 1;
  pool.srcMask[d] |= srcBit;
  const d2 = (tx - (4 * dx + 1.5)) ** 2 + (ty - (4 * dy + 1.5)) ** 2, sIdx = ty * subW + tx;
  if (compareRank(p, v, d2, sIdx, pool.prio[d], pool.str[d], pool.dist[d], pool.subIdx[d]) < 0) {
    pool.prio[d] = p;
    pool.str[d] = v;
    pool.dist[d] = d2;
    pool.subIdx[d] = sIdx;
  }
}

function recordBlockSub(pool, d, sx, sy, si, v) {
  pool.blkCov[d]++;
  const d2 = ((sx & 3) - 1.5) ** 2 + ((sy & 3) - 1.5) ** 2;
  if (compareRank(1, v, d2, si, 1, pool.blkStr[d], pool.blkDist[d], pool.blkIdx[d]) < 0) {
    pool.blkStr[d] = v;
    pool.blkDist[d] = d2;
    pool.blkIdx[d] = si;
  }
}

function finalizePool(pool, dotN) {
  for (let d = 0; d < dotN; d++) {
    if (pool.blkCov[d] >= 8) {
      pool.isBlock[d] = pool.active[d] = 1;
      pool.prio[d] = PRIO_BLOCK;
      pool.str[d] = pool.blkStr[d];
      pool.dist[d] = pool.blkDist[d];
      pool.subIdx[d] = pool.blkIdx[d];
      pool.srcMask[d] |= 1;
    } else if (pool.votes[d] >= 2 || pool.hasPeak[d]) {
      pool.active[d] = 1;
    }
  }
}

function pruneLCorners(active, prio, dotW, dotH) {
  const at = (x, y) => (inGrid(x, y, dotW, dotH) ? active[y * dotW + x] : 0);
  for (let y = 0; y < dotH; y++) {
    for (let x = 0; x < dotW; x++) {
      const i = y * dotW + x;
      if (!active[i] || prio[i] >= PRIO_PEAK) continue;
      const n = at(x, y - 1), e = at(x + 1, y), s = at(x, y + 1), w = at(x - 1, y);
      if (n + e + s + w !== 2 || n === s) continue;
      if ((n && e && !at(x - 1, y + 1)) || (e && s && !at(x - 1, y - 1)) || (s && w && !at(x + 1, y - 1)) || (w && n && !at(x + 1, y + 1))) {
        active[i] = 0;
      }
    }
  }
}

function localTsMean(dotTs, dotAlpha, dx, dy, dotW, dotH) {
  let sum = 0, cnt = 0, allSum = 0, allCnt = 0;
  for (let ny = Math.max(0, dy - 1); ny <= Math.min(dotH - 1, dy + 1); ny++) {
    for (let nx = Math.max(0, dx - 1); nx <= Math.min(dotW - 1, dx + 1); nx++) {
      const i = ny * dotW + nx;
      allSum += dotTs[i];
      allCnt++;
      if (dotAlpha[i] >= 0.15) {
        sum += dotTs[i];
        cnt++;
      }
    }
  }
  return cnt > 0 ? sum / cnt : allSum / allCnt;
}

export function extractStructure(a, detail = 0) {
  const { dotW, dotH, subW, subH } = a;
  const dotN = dotW * dotH, subN = subW * subH, scale = 2 ** -detail;
  const tauHi = 0.38 * scale, tauLo = 0.19 * scale, sMin = 1.1 * scale, pMin = 0.5 * scale;
  const peakDiff = Math.max(2 * a.stats.sigmaL1, 0.04);
  const queue = new Int32Array(subN), comp = new Int32Array(subN);

  const darkCh = thinChannel(a.dark, subW, subH, tauHi, tauLo, sMin, pMin, peakDiff, true, queue, comp);
  const lightCh = thinChannel(a.light, subW, subH, tauHi, tauLo, sMin, pMin, peakDiff, true, queue, comp);
  const edgeCh = thinChannel(a.edge, subW, subH, tauHi, tauLo, sMin, pMin, peakDiff, false, queue, comp);
  const darkBlk = hysteresisFilter(a.dark, subW, subH, tauHi, tauLo, 0, null, queue, comp);
  const lightBlk = hysteresisFilter(a.light, subW, subH, tauHi, tauLo, 0, null, queue, comp);

  const darkP = makePool(dotN), lightP = makePool(dotN);
  const maxDark = new Float32Array(dotN), maxLight = new Float32Array(dotN), maxEdge = new Float32Array(dotN);

  for (let sy = 0; sy < subH; sy++) {
    for (let sx = 0; sx < subW; sx++) {
      const si = sy * subW + sx, dx = sx >> 2, dy = sy >> 2, d = dy * dotW + dx;
      if (a.dark[si] > maxDark[d]) maxDark[d] = a.dark[si];
      if (a.light[si] > maxLight[d]) maxLight[d] = a.light[si];
      if (a.edge[si] > maxEdge[d]) maxEdge[d] = a.edge[si];
      if (darkBlk[si]) recordBlockSub(darkP, d, sx, sy, si, a.dark[si]);
      if (lightBlk[si]) recordBlockSub(lightP, d, sx, sy, si, a.light[si]);
      if (darkCh.skel[si]) recordVote(darkP, d, dx, dy, sx, sy, subW, a.dark[si], darkCh.peaks[si] ? PRIO_PEAK : PRIO_CORE, 1, !darkCh.peaks[si]);
      if (lightCh.skel[si]) recordVote(lightP, d, dx, dy, sx, sy, subW, a.light[si], lightCh.peaks[si] ? PRIO_PEAK : PRIO_CORE, 1, !lightCh.peaks[si]);
      if (edgeCh.skel[si]) {
        const sign = a.edgeSign[si];
        if (sign >= 1 && sign <= 8) {
          const step = DIR8_X[sign] !== 0 && DIR8_Y[sign] !== 0 ? 1 : 2;
          const tx = clampIdx(sx + step * DIR8_X[sign], subW), ty = clampIdx(sy + step * DIR8_Y[sign], subH);
          const edx = tx >> 2, edy = ty >> 2;
          recordVote(darkP, edy * dotW + edx, edx, edy, tx, ty, subW, a.edge[si], PRIO_CORE, 2, false);
        } else {
          const pool = localTsMean(a.dotTs, a.dotAlpha, dx, dy, dotW, dotH) >= 0.5 ? darkP : lightP;
          recordVote(pool, d, dx, dy, sx, sy, subW, a.edge[si], PRIO_COLOR, 2, false);
        }
      }
    }
  }

  finalizePool(darkP, dotN);
  finalizePool(lightP, dotN);
  pruneLCorners(darkP.active, darkP.prio, dotW, dotH);
  pruneLCorners(lightP.active, lightP.prio, dotW, dotH);

  const fixed = new Int8Array(dotN).fill(-1), valleyCand = new Uint8Array(dotN);
  const isVal = (d) => !darkP.isBlock[d] && (darkP.coreVotes[d] >= 2 || (darkP.coreVotes[d] >= 1 && darkP.hasPeak[d]));
  const losers = [];
  for (let d = 0; d < dotN; d++) {
    const hd = darkP.active[d] === 1, hl = lightP.active[d] === 1;
    if (!hd && !hl) continue;
    if (hd && hl) {
      const dw = compareRank(darkP.prio[d], darkP.str[d], darkP.dist[d], darkP.subIdx[d], lightP.prio[d], lightP.str[d], lightP.dist[d], lightP.subIdx[d]) <= 0;
      fixed[d] = dw ? 0 : 1;
      if (dw && isVal(d)) valleyCand[d] = 1;
      const lp = dw ? lightP : darkP;
      losers.push({ pol: dw ? 1 : 0, d, p: lp.prio[d], s: lp.str[d], dist: lp.dist[d], si: lp.subIdx[d], mask: lp.srcMask[d], val: !dw && isVal(d) });
    } else {
      fixed[d] = hd ? 0 : 1;
      if (hd && isVal(d)) valleyCand[d] = 1;
    }
  }

  losers.sort((u, v) => compareRank(u.p, u.s, u.dist, u.d, v.p, v.s, v.dist, v.d));
  let unresolved = 0;
  for (const l of losers) {
    const dx = l.d % dotW, dy = (l.d - dx) / dotW, sx = l.si % subW, sy = (l.si - sx) / subW;
    const mainMax = l.pol === 0 ? maxDark : maxLight;
    let bestN = -1, bestSup = -1, bestDist = Infinity;
    for (let k = 1; k <= 8; k++) {
      const nx = dx + DIR8_X[k], ny = dy + DIR8_Y[k], ni = ny * dotW + nx;
      if (!inGrid(nx, ny, dotW, dotH) || fixed[ni] !== -1 || a.dotAlpha[ni] < 0.15) continue;
      const sup = Math.max(l.mask & 1 ? mainMax[ni] : 0, l.mask & 2 ? maxEdge[ni] : 0);
      if (sup < tauLo) continue;
      const nd2 = (sx - (4 * nx + 1.5)) ** 2 + (sy - (4 * ny + 1.5)) ** 2;
      if (compareRank(1, sup, nd2, ni, 1, bestSup, bestDist, bestN) < 0) {
        bestSup = sup;
        bestDist = nd2;
        bestN = ni;
      }
    }
    if (bestN !== -1) {
      fixed[bestN] = l.pol;
      if (l.val) valleyCand[bestN] = 1;
    } else unresolved++;
  }

  const darkValley = new Uint8Array(dotN);
  for (let d = 0; d < dotN; d++) {
    if (fixed[d] !== 0 || !valleyCand[d]) continue;
    const dx = d % dotW, dy = (d - dx) / dotW;
    for (let k = 1; k <= 8; k++) {
      const nx = dx + DIR8_X[k], ny = dy + DIR8_Y[k];
      if (inGrid(nx, ny, dotW, dotH) && fixed[ny * dotW + nx] === 0) {
        darkValley[d] = 1;
        break;
      }
    }
  }
  return { fixed, darkValley, unresolved };
}
