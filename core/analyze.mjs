import { BrailleError, resolveGeometry, validateImage } from './geometry.mjs';
import { toWork } from './color.mjs';
import { boxMean, boxRange, clamp, clampSigned } from './ops.mjs';
import { assertFiniteFloat32, computeResponses } from './responses.mjs';

const OPAQUE_ALPHA = 0.15;
const MIN_SIGMA = 0.003;
const DIFF_MEDIAN_NORM = 0.954;
const RADIUS_3DOT = 12;
const RADIUS_6DOT = 24;
const HIST_BINS = 65536;
const LN_06 = Math.log(0.6);

function selectKth(arr, len, k) {
  let left = 0, right = len - 1;
  while (left < right) {
    const mid = (left + right) >> 1;
    const v0 = arr[left], v1 = arr[mid], v2 = arr[right];
    const pivot = v0 < v1 ? (v1 < v2 ? v1 : v0 < v2 ? v2 : v0) : (v0 < v2 ? v0 : v1 < v2 ? v2 : v1);
    let lt = left, i = left, gt = right;
    while (i <= gt) {
      const v = arr[i];
      if (v < pivot) {
        arr[i++] = arr[lt];
        arr[lt++] = v;
      } else if (v > pivot) {
        arr[i] = arr[gt];
        arr[gt--] = v;
      } else {
        i++;
      }
    }
    if (k < lt) right = lt - 1;
    else if (k > gt) left = gt + 1;
    else return pivot;
  }
  return arr[left];
}

function estimateSigma(arr, isOpaque, w, h, scratch) {
  let count = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      if (!isOpaque[idx]) continue;
      const v = arr[idx];
      if (x + 1 < w && isOpaque[idx + 1]) scratch[count++] = Math.abs(arr[idx + 1] - v);
      if (y + 1 < h && isOpaque[idx + w]) scratch[count++] = Math.abs(arr[idx + w] - v);
    }
  }
  if (count === 0) return MIN_SIGMA;
  const k = count >> 1;
  const upper = selectKth(scratch, count, k);
  let med = upper;
  if ((count & 1) === 0) {
    let lower = scratch[0];
    for (let i = 1; i < k; i++) if (scratch[i] > lower) lower = scratch[i];
    med = (lower + upper) * 0.5;
  }
  return Math.max(MIN_SIGMA, med / DIFF_MEDIAN_NORM);
}

function weightedQuantiles(values, weights, isOpaque, qs, histW, histVW) {
  let minVal = Infinity, maxVal = -Infinity;
  const n = values.length;
  for (let i = 0; i < n; i++) {
    if (!isOpaque[i]) continue;
    const v = values[i];
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  if (!(maxVal > minVal)) return qs.map(() => minVal);

  histW.fill(0);
  histVW.fill(0);
  const scale = (HIST_BINS - 1) / (maxVal - minVal);
  let totalW = 0;
  for (let i = 0; i < n; i++) {
    if (!isOpaque[i]) continue;
    const w = weights[i];
    if (w <= 0) continue;
    const v = values[i];
    const bin = clamp(Math.floor((v - minVal) * scale), 0, HIST_BINS - 1);
    histW[bin] += w;
    histVW[bin] += v * w;
    totalW += w;
  }

  const eps = 1e-12 * totalW;
  return qs.map((q) => {
    const target = q * totalW;
    let acc = 0, lastVal = minVal;
    for (let b = 0; b < HIST_BINS; b++) {
      const bw = histW[b];
      if (bw <= 0) continue;
      lastVal = histVW[b] / bw;
      acc += bw;
      if (acc > target + eps) return lastVal;
      if (acc >= target - eps) {
        for (let nb = b + 1; nb < HIST_BINS; nb++) {
          if (histW[nb] > 0) return 0.5 * (lastVal + histVW[nb] / histW[nb]);
        }
        return lastVal;
      }
    }
    return lastVal;
  });
}

function downsampleDot4x4(subArr, dotW, dotH, subW) {
  const out = new Float32Array(dotW * dotH);
  for (let dy = 0; dy < dotH; dy++) {
    const syBase = dy * 4, dotRow = dy * dotW;
    for (let dx = 0; dx < dotW; dx++) {
      const sxBase = dx * 4;
      let sum = 0;
      for (let oy = 0; oy < 4; oy++) {
        const off = (syBase + oy) * subW + sxBase;
        sum += subArr[off] + subArr[off + 1] + subArr[off + 2] + subArr[off + 3];
      }
      out[dotRow + dx] = clamp(sum * 0.0625, 0, 1);
    }
  }
  return out;
}

export function assertFiniteAnalysis(out) {
  const { cols, rows, dotW, dotH, subW, subH, dotAlpha, dotL1, dotTs, dark, light, edge, stats } = out;
  for (const v of [cols, rows, dotW, dotH, subW, subH, stats?.sigmaL1, stats?.sigmaAb, stats?.p2, stats?.p98, stats?.gamma]) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new BrailleError('INTERNAL', '内部統計値に異常値が発生しました。「自動に戻す」を押すか別の画像を選んでください。');
    }
  }
  if (typeof stats?.structured !== 'boolean') {
    throw new BrailleError('INTERNAL', '内部構造判定が不正です。「自動に戻す」を押してください。');
  }
  for (const arr of [dotAlpha, dotL1, dotTs, dark, light, edge]) assertFiniteFloat32(arr);
}

export function analyze(image, geom) {
  validateImage(image);
  const g = resolveGeometry(image.width, image.height, geom);
  const { cols, rows, aspect, dotW, dotH, subW, subH } = g;
  const { L, a, b, alpha, subAlpha } = toWork(image, g);
  const n = subW * subH;

  const isOpaque = new Uint8Array(n);
  let opaqueCount = 0;
  let minL = Infinity, maxL = -Infinity, minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
  for (let i = 0; i < n; i++) {
    const al = subAlpha[i], lv = L[i], av = a[i], bv = b[i];
    if (!Number.isFinite(al) || !Number.isFinite(lv) || !Number.isFinite(av) || !Number.isFinite(bv)) {
      throw new BrailleError('INTERNAL', '作業面の画素値に異常値が発生しました。「自動に戻す」を押してください。');
    }
    if (al >= OPAQUE_ALPHA) {
      isOpaque[i] = 1;
      opaqueCount++;
      if (lv < minL) minL = lv;
      if (lv > maxL) maxL = lv;
      if (av < minA) minA = av;
      if (av > maxA) maxA = av;
      if (bv < minB) minB = bv;
      if (bv > maxB) maxB = bv;
    }
  }
  if (opaqueCount === 0) {
    throw new BrailleError('ALL_TRANSPARENT', '画像がすべて透明です。不透明な部分がある別の画像を選んでください。');
  }

  const scratch = new Float32Array(2 * n);
  const sigmaL = estimateSigma(L, isOpaque, subW, subH, scratch);
  const sigmaA = estimateSigma(a, isOpaque, subW, subH, scratch);
  const sigmaB = estimateSigma(b, isOpaque, subW, subH, scratch);
  if (maxL - minL <= 3 * sigmaL && maxA - minA <= 3 * sigmaA && maxB - minB <= 3 * sigmaB) {
    throw new BrailleError('FLAT_IMAGE', '画像に十分な明暗や色の変化がありません（無地）。透明背景の単色線画は白背景を付けて選んでください。');
  }

  const rL = boxRange(L, subW, subH, RADIUS_3DOT);
  const rA = boxRange(a, subW, subH, RADIUS_3DOT);
  const rB = boxRange(b, subW, subH, RADIUS_3DOT);
  const weights = new Float32Array(n);
  let sumW = 0;
  for (let i = 0; i < n; i++) {
    if (!isOpaque[i]) continue;
    const w = rL[i] + 1.5 * Math.sqrt(rA[i] * rA[i] + rB[i] * rB[i]);
    weights[i] = w;
    sumW += weights[i];
  }
  if (sumW < 1e-6) {
    for (let i = 0; i < n; i++) weights[i] = isOpaque[i];
  }

  const histW = new Float64Array(HIST_BINS), histVW = new Float64Array(HIST_BINS);
  const [p2, p98] = weightedQuantiles(L, weights, isOpaque, [0.02, 0.98], histW, histVW);
  const rawSpan = Math.max(0, p98 - p2);
  const span = Math.max(rawSpan, 8 * sigmaL, 0.12);
  const lo = Math.max(0, p2 - (span - rawSpan) * p2);
  const sigmaL1 = sigmaL / span;
  const sigmaAb = Math.hypot(sigmaA, sigmaB);

  const L1 = new Float32Array(n);
  for (let i = 0; i < n; i++) L1[i] = clamp((L[i] - lo) / span, 0, 1);

  const [p50_1] = weightedQuantiles(L1, weights, isOpaque, [0.5], histW, histVW);
  const gamma = clamp(LN_06 / Math.log(clamp(p50_1, 0.15, 0.75)), 0.45, 1.05);

  const Lg = new Float32Array(n);
  const Lg2 = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lToe = clamp((L1[i] - 0.045) / 0.955, 0, 1);
    const v = lToe ** gamma;
    Lg[i] = v;
    Lg2[i] = v * v;
  }
  const Bmid = boxMean(Lg, subW, subH, RADIUS_6DOT);
  const meanSq = boxMean(Lg2, subW, subH, RADIUS_6DOT);
  const minLocDenom = Math.max(4 * sigmaL1, 0.05);
  const Ts = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const varLoc = Math.max(0, meanSq[i] - Bmid[i] * Bmid[i]);
    const denom = Math.max(Math.sqrt(varLoc), minLocDenom);
    Ts[i] = clamp(Lg[i] + 0.18 * clampSigned((Lg[i] - Bmid[i]) / denom), 0, 1);
  }

  const dotAlpha = new Float32Array(alpha.length);
  for (let i = 0; i < alpha.length; i++) dotAlpha[i] = clamp(alpha[i], 0, 1);
  const dotL1 = downsampleDot4x4(L1, dotW, dotH, subW);
  const dotTs = downsampleDot4x4(Ts, dotW, dotH, subW);
  const { dark, light, edge, edgeSign } = computeResponses({ L, a, b, L1, subW, subH, sigmaL1, sigmaAb });

  let hasPoint = false, strongSum = 0;
  for (let i = 0; i < n; i++) {
    if (!isOpaque[i]) continue;
    const peak = Math.max(dark[i], light[i], edge[i]);
    if (peak >= 0.50) {
      hasPoint = true;
      break;
    }
    if (peak >= 0.38) strongSum += peak;
  }

  const stats = { sigmaL1, sigmaAb, p2, p98, gamma, structured: hasPoint || strongSum >= 1.1 };
  const result = { cols, rows, aspect, dotW, dotH, subW, subH, dotAlpha, dotL1, dotTs, dark, light, edge, edgeSign, stats };
  assertFiniteAnalysis(result);
  return result;
}
