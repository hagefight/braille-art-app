import { BrailleError } from './geometry.mjs';
import { boxMinMax, boxRange, clamp, smoothstep } from './ops.mjs';

const RADIUS_3DOT = 12;
const RADIUS_1DOT = 4;
const MORPH_RADII = [1, 3];
const CHROMA_GAIN = 2.4;
const RAD_TO_OCT = 4 / Math.PI;

export function assertFiniteFloat32(arr) {
  if (!(arr instanceof Float32Array)) {
    throw new BrailleError('INTERNAL', '内部配列の型が不正です。「自動に戻す」を押してください。');
  }
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) {
      throw new BrailleError('INTERNAL', '内部計算で異常値が発生しました。「自動に戻す」を押すか別の画像を選んでください。');
    }
  }
}

function scharrGrad(arr, w, h, gx, gy) {
  for (let y = 0; y < h; y++) {
    const r0 = (y > 0 ? y - 1 : 0) * w;
    const r1 = y * w;
    const r2 = (y + 1 < h ? y + 1 : h - 1) * w;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < w ? x + 1 : w - 1;
      const p00 = arr[r0 + xm], p01 = arr[r0 + x], p02 = arr[r0 + xp];
      const p10 = arr[r1 + xm], p12 = arr[r1 + xp];
      const p20 = arr[r2 + xm], p21 = arr[r2 + x], p22 = arr[r2 + xp];
      const idx = r1 + x;
      gx[idx] = (3 * (p02 - p00) + 10 * (p12 - p10) + 3 * (p22 - p20)) * 0.0625;
      gy[idx] = (3 * (p20 - p00) + 10 * (p21 - p01) + 3 * (p22 - p02)) * 0.0625;
    }
  }
}

export function computeResponses(input) {
  if (!input || typeof input !== 'object') {
    throw new BrailleError('BAD_INPUT', '応答計算の入力がありません。別の画像を選んでください。');
  }
  const { L, a, b, L1, subW, subH, sigmaL1, sigmaAb } = input;
  if (!Number.isInteger(subW) || !Number.isInteger(subH) || subW < 1 || subH < 1) {
    throw new BrailleError('BAD_PARAM', '作業格子の寸法が正しくありません。「自動に戻す」を押してください。');
  }
  const n = subW * subH;
  const validArrays =
    L instanceof Float32Array && a instanceof Float32Array &&
    b instanceof Float32Array && L1 instanceof Float32Array &&
    L.length === n && a.length === n && b.length === n && L1.length === n;
  if (!validArrays) {
    throw new BrailleError('BAD_INPUT', '応答計算の作業配列が寸法と一致しません。');
  }
  if (!Number.isFinite(sigmaL1) || !Number.isFinite(sigmaAb) || sigmaL1 <= 0 || sigmaAb <= 0) {
    throw new BrailleError('BAD_PARAM', '雑音推定値が正しくありません。「自動に戻す」を押してください。');
  }
  assertFiniteFloat32(L);
  assertFiniteFloat32(a);
  assertFiniteFloat32(b);
  assertFiniteFloat32(L1);

  const rangeL1 = boxRange(L1, subW, subH, RADIUS_3DOT);
  const dark = new Float32Array(n);
  const light = new Float32Array(n);
  const peakDL = new Float32Array(n);

  for (const r of MORPH_RADII) {
    const { min: eroded, max: dilated } = boxMinMax(L1, subW, subH, r);
    const closed = boxMinMax(dilated, subW, subH, r).min;
    const opened = boxMinMax(eroded, subW, subH, r).max;
    for (let i = 0; i < n; i++) {
      const d = closed[i] - L1[i];
      const l = L1[i] - opened[i];
      if (d > dark[i]) dark[i] = d;
      if (l > light[i]) light[i] = l;
    }
  }

  const minRloc = Math.max(6 * sigmaL1, 0.10);
  const cA = new Float32Array(n);
  const cB = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const rloc = Math.max(rangeL1[i], minRloc);
    const dv = clamp(dark[i] / rloc, 0, 2);
    const lv = clamp(light[i] / rloc, 0, 2);
    dark[i] = dv;
    light[i] = lv;
    peakDL[i] = Math.max(dv, lv);
    const scale = CHROMA_GAIN * smoothstep(0.05, 0.20, L[i]);
    cA[i] = scale * a[i];
    cB[i] = scale * b[i];
  }

  const rangeCA = boxRange(cA, subW, subH, RADIUS_3DOT);
  const rangeCB = boxRange(cB, subW, subH, RADIUS_3DOT);
  const gx0 = new Float32Array(n), gy0 = new Float32Array(n);
  const gx1 = new Float32Array(n), gy1 = new Float32Array(n);
  const gx2 = new Float32Array(n), gy2 = new Float32Array(n);
  scharrGrad(L1, subW, subH, gx0, gy0);
  scharrGrad(cA, subW, subH, gx1, gy1);
  scharrGrad(cB, subW, subH, gx2, gy2);

  const nearDL = boxMinMax(peakDL, subW, subH, RADIUS_1DOT).max;
  const minDenomLab = Math.max(6 * Math.hypot(sigmaL1, CHROMA_GAIN * sigmaAb), 0.10);
  const signThresh = 3 * sigmaL1;
  const edge = new Float32Array(n);
  const edgeSign = new Int8Array(n);

  for (let i = 0; i < n; i++) {
    const x0 = gx0[i], y0 = gy0[i], x1 = gx1[i], y1 = gy1[i], x2 = gx2[i], y2 = gy2[i];
    const gxx = x0 * x0 + x1 * x1 + x2 * x2;
    const gyy = y0 * y0 + y1 * y1 + y2 * y2;
    const gxy = x0 * y0 + x1 * y1 + x2 * y2;
    const diff = gxx - gyy;
    const grad = Math.sqrt(Math.max(0, 0.5 * (gxx + gyy + Math.sqrt(diff * diff + 4 * gxy * gxy))));
    const r0 = rangeL1[i], r1 = rangeCA[i], r2 = rangeCB[i];
    const denom = Math.max(Math.sqrt(r0 * r0 + r1 * r1 + r2 * r2), minDenomLab);
    edge[i] = clamp((grad / denom) * (1 - smoothstep(0.28, 0.38, nearDL[i])), 0, 2);
    if (Math.sqrt(x0 * x0 + y0 * y0) > signThresh) {
      edgeSign[i] = ((Math.round(Math.atan2(-y0, -x0) * RAD_TO_OCT) + 8) & 7) + 1;
    }
  }

  assertFiniteFloat32(dark);
  assertFiniteFloat32(light);
  assertFiniteFloat32(edge);
  return { dark, light, edge, edgeSign };
}
