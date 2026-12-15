import { BrailleError, normalizeCrop, validateImage } from './geometry.mjs';

export function srgb8ToLinear(c8) {
  const s = c8 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

const SRGB_LUT = new Float64Array(256);
const ALPHA_LUT = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  SRGB_LUT[i] = srgb8ToLinear(i);
  ALPHA_LUT[i] = i / 255;
}

export function linearRgbToOklab(r, g, b, out = []) {
  const rr = r < 0 ? 0 : r;
  const gg = g < 0 ? 0 : g;
  const bb = b < 0 ? 0 : b;
  const l = Math.cbrt(0.4122214708 * rr + 0.5363325363 * gg + 0.0514459929 * bb);
  const m = Math.cbrt(0.2119034982 * rr + 0.6806995451 * gg + 0.1073969566 * bb);
  const s = Math.cbrt(0.0883024619 * rr + 0.2817188376 * gg + 0.6299787005 * bb);
  out[0] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  out[1] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  out[2] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return out;
}

function buildAxisWeights(srcLen, dstLen) {
  const starts = new Int32Array(dstLen);
  const counts = new Int32Array(dstLen);
  const offsets = new Int32Array(dstLen);
  const list = [];
  let maxCount = 1;
  const scale = srcLen / dstLen;

  for (let d = 0; d < dstLen; d++) {
    offsets[d] = list.length;
    if (dstLen > srcLen) {
      const u = (d + 0.5) * scale - 0.5;
      if (u <= 0 || u >= srcLen - 1) {
        starts[d] = u <= 0 ? 0 : srcLen - 1;
        counts[d] = 1;
        list.push(1);
      } else {
        const i0 = Math.floor(u);
        starts[d] = i0;
        counts[d] = 2;
        maxCount = 2;
        list.push(1 - (u - i0), u - i0);
      }
    } else {
      const u0 = d * scale;
      const u1 = d === dstLen - 1 ? srcLen : (d + 1) * scale;
      const i0 = Math.floor(u0);
      const i1 = Math.min(srcLen - 1, Math.ceil(u1) - 1);
      const cnt = i1 - i0 + 1;
      starts[d] = i0;
      counts[d] = cnt;
      if (cnt > maxCount) maxCount = cnt;
      let sum = 0;
      for (let i = i0; i <= i1; i++) {
        const w = Math.min(u1, i + 1) - Math.max(u0, i);
        list.push(w);
        sum += w;
      }
      const inv = sum > 0 ? 1 / sum : 1 / cnt;
      for (let k = offsets[d]; k < list.length; k++) list[k] *= inv;
    }
  }
  return { starts, counts, offsets, weights: Float64Array.from(list), maxCount };
}

export function toWork(image, g) {
  validateImage(image);
  if (!g || typeof g !== 'object') {
    throw new BrailleError('BAD_PARAM', '作業格子の設定が正しくありません。「自動に戻す」を押してください。');
  }
  const { dotW, dotH, subW, subH } = g;
  const validGrid =
    Number.isInteger(dotW) && Number.isInteger(dotH) && dotW >= 1 && dotH >= 1 &&
    subW === 4 * dotW && subH === 4 * dotH;
  if (!validGrid) {
    throw new BrailleError('BAD_PARAM', '作業格子の寸法が正しくありません。「自動に戻す」を押してください。');
  }
  const { x: cropX, y: cropY, w: srcW, h: srcH } = normalizeCrop(image.width, image.height, g.crop);

  const xAxis = buildAxisWeights(srcW, subW);
  const yAxis = buildAxisWeights(srcH, subH);
  const totalSub = subW * subH;
  const L = new Float32Array(totalSub);
  const a = new Float32Array(totalSub);
  const b = new Float32Array(totalSub);
  const subAlpha = new Float32Array(totalSub);

  const slotSize = subW * 4;
  const ringRows = yAxis.maxCount;
  const ring = new Float64Array(ringRows * slotSize);
  const lab = new Float64Array(3);
  const { data, width: imgW } = image;
  let cachedUpTo = -1;

  for (let sy = 0; sy < subH; sy++) {
    const yStart = yAxis.starts[sy];
    const yCount = yAxis.counts[sy];
    const yEnd = yStart + yCount - 1;

    while (cachedUpTo < yEnd) {
      cachedUpTo++;
      const rowBase = ((cropY + cachedUpTo) * imgW + cropX) * 4;
      const dstBase = (cachedUpTo % ringRows) * slotSize;
      for (let sx = 0; sx < subW; sx++) {
        const i0 = xAxis.starts[sx];
        const cnt = xAxis.counts[sx];
        let wIdx = xAxis.offsets[sx];
        let accR = 0, accG = 0, accB = 0, accA = 0;
        for (let k = 0; k < cnt; k++) {
          const p = rowBase + (i0 + k) * 4;
          const wx = xAxis.weights[wIdx++];
          const al = ALPHA_LUT[data[p + 3]];
          const invA = 1 - al;
          accR += (SRGB_LUT[data[p]] * al + invA) * wx;
          accG += (SRGB_LUT[data[p + 1]] * al + invA) * wx;
          accB += (SRGB_LUT[data[p + 2]] * al + invA) * wx;
          accA += al * wx;
        }
        const o = dstBase + sx * 4;
        ring[o] = accR;
        ring[o + 1] = accG;
        ring[o + 2] = accB;
        ring[o + 3] = accA;
      }
    }

    const outRow = sy * subW;
    const yOff = yAxis.offsets[sy];
    for (let sx = 0; sx < subW; sx++) {
      let r = 0, gVal = 0, bVal = 0, al = 0;
      let wIdx = yOff;
      const x4 = sx * 4;
      for (let k = 0; k < yCount; k++) {
        const wy = yAxis.weights[wIdx++];
        const slot = ((yStart + k) % ringRows) * slotSize + x4;
        r += ring[slot] * wy;
        gVal += ring[slot + 1] * wy;
        bVal += ring[slot + 2] * wy;
        al += ring[slot + 3] * wy;
      }
      linearRgbToOklab(r, gVal, bVal, lab);
      const idx = outRow + sx;
      L[idx] = lab[0];
      a[idx] = lab[1];
      b[idx] = lab[2];
      subAlpha[idx] = al < 0 ? 0 : al > 1 ? 1 : al;
    }
  }

  const alpha = new Float32Array(dotW * dotH);
  for (let dy = 0; dy < dotH; dy++) {
    const syBase = dy * 4;
    const dotRow = dy * dotW;
    for (let dx = 0; dx < dotW; dx++) {
      const sxBase = dx * 4;
      let sum = 0;
      for (let oy = 0; oy < 4; oy++) {
        const rowOff = (syBase + oy) * subW + sxBase;
        sum += subAlpha[rowOff] + subAlpha[rowOff + 1] + subAlpha[rowOff + 2] + subAlpha[rowOff + 3];
      }
      alpha[dotRow + dx] = sum * 0.0625;
    }
  }
  return { L, a, b, alpha, subAlpha };
}
