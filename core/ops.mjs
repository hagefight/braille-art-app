import { BrailleError } from './geometry.mjs';

export function clamp(x, lo = 0, hi = 1) {
  return x < lo ? lo : x > hi ? hi : x;
}

export function clampSigned(x, limit = 1, hi) {
  const lo = hi === undefined ? -limit : limit;
  const up = hi === undefined ? limit : hi;
  return x < lo ? lo : x > up ? up : x;
}

export function smoothstep(edge0, edge1, x) {
  if (Number.isNaN(x) || Number.isNaN(edge0) || Number.isNaN(edge1)) return NaN;
  if (edge1 <= edge0) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function checkGridAndParam(arr, w, h, val, name) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
    throw new BrailleError('BAD_PARAM', '配列の幅と高さが正しくありません。');
  }
  if (!arr || typeof arr.length !== 'number' || arr.length !== w * h) {
    throw new BrailleError('BAD_INPUT', '作業配列の長さが寸法と一致しません。');
  }
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    throw new BrailleError('BAD_PARAM', `${name}の設定値が正しくありません。「自動に戻す」を押してください。`);
  }
}

function separable2D(arr, w, h, pass1D) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const maxLen = w > h ? w : h;
  const lineIn = new Float32Array(maxLen);
  const lineOut = new Float32Array(maxLen);

  for (let y = 0; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) lineIn[x] = arr[off + x];
    pass1D(lineIn, lineOut, w);
    for (let x = 0; x < w; x++) tmp[off + x] = lineOut[x];
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) lineIn[y] = tmp[y * w + x];
    pass1D(lineIn, lineOut, h);
    for (let y = 0; y < h; y++) out[y * w + x] = lineOut[y];
  }
  return out;
}

export function boxMean(arr, w, h, radius) {
  checkGridAndParam(arr, w, h, radius, '半径');
  const r = Math.floor(radius);
  if (r === 0) return Float32Array.from(arr);

  const prefix = new Float64Array((w > h ? w : h) + 1);
  return separable2D(arr, w, h, (inp, out, n) => {
    prefix[0] = 0;
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + inp[i];
    for (let i = 0; i < n; i++) {
      const lo = i - r > 0 ? i - r : 0;
      const hi = i + r < n - 1 ? i + r : n - 1;
      out[i] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
    }
  });
}

function extremum1D(inp, out, n, r, q, isMax) {
  let head = 0, tail = 0, right = 0;
  for (let i = 0; i < n; i++) {
    const hi = i + r < n - 1 ? i + r : n - 1;
    while (right <= hi) {
      const v = inp[right];
      while (tail > head && (isMax ? inp[q[tail - 1]] <= v : inp[q[tail - 1]] >= v)) tail--;
      q[tail++] = right++;
    }
    const lo = i - r > 0 ? i - r : 0;
    while (head < tail && q[head] < lo) head++;
    out[i] = inp[q[head]];
  }
}

export function boxMinMax(arr, w, h, radius) {
  checkGridAndParam(arr, w, h, radius, '半径');
  const r = Math.floor(radius);
  if (r === 0) return { min: Float32Array.from(arr), max: Float32Array.from(arr) };
  const q = new Int32Array(w > h ? w : h);
  const min = separable2D(arr, w, h, (inp, out, n) => extremum1D(inp, out, n, r, q, false));
  const max = separable2D(arr, w, h, (inp, out, n) => extremum1D(inp, out, n, r, q, true));
  return { min, max };
}

export function boxRange(arr, w, h, radius) {
  const { min, max } = boxMinMax(arr, w, h, radius);
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = max[i] - min[i];
  return out;
}

export function gaussianBlur(arr, w, h, sigma) {
  checkGridAndParam(arr, w, h, sigma, 'ぼかし幅');
  if (sigma === 0) return Float32Array.from(arr);

  const r = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float64Array(2 * r + 1);
  const inv2s2 = 1 / (2 * sigma * sigma);
  let sum = 0;
  for (let d = -r; d <= r; d++) {
    const wgt = Math.exp(-d * d * inv2s2);
    kernel[d + r] = wgt;
    sum += wgt;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  return separable2D(arr, w, h, (inp, out, n) => {
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let d = -r; d <= r; d++) {
        const idx = i + d < 0 ? 0 : i + d >= n ? n - 1 : i + d;
        acc += inp[idx] * kernel[d + r];
      }
      out[i] = acc;
    }
  });
}
