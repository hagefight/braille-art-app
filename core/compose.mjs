import { BrailleError } from './geometry.mjs';
import { clamp } from './ops.mjs';
import { extractStructure } from './structure.mjs';
import { packCells } from './pack.mjs';

const BAYER4X4 = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
const fail = (code, msg) => { throw new BrailleError(code, msg); };
const isUnitVal = (v) => typeof v === 'number' && Number.isFinite(v) && v >= -1 && v <= 1;

function checkF32(arr, len, label) {
  if (!(arr instanceof Float32Array) || arr.length !== len) {
    fail('BAD_INPUT', `解析データ（${label}）の形式または長さが正しくありません。`);
  }
  for (let i = 0; i < len; i++) {
    if (!Number.isFinite(arr[i])) fail('INTERNAL', `内部計算で数値異常（${label}）が発生しました。別の画像を選んでください。`);
  }
}

function validateAnalysis(a) {
  if (!a || typeof a !== 'object') fail('BAD_INPUT', '解析データがありません。別の画像を選んでください。');
  const { cols, rows, aspect, dotW, dotH, subW, subH, stats } = a;
  const okDim =
    Number.isInteger(cols) && cols >= 1 && cols <= 120 && Number.isInteger(rows) && rows >= 1 &&
    (aspect === 'dense' || aspect === 'natural') &&
    dotW === cols * 2 && dotH === rows * 4 && subW === dotW * 4 && subH === dotH * 4;
  if (!okDim || !stats || typeof stats !== 'object' || typeof stats.structured !== 'boolean' || typeof stats.sigmaL1 !== 'number') {
    fail('BAD_INPUT', '解析データの構造または寸法が正しくありません。');
  }
  for (const key of ['sigmaL1', 'sigmaAb', 'p2', 'p98', 'gamma']) {
    if (stats[key] !== undefined && (typeof stats[key] !== 'number' || !Number.isFinite(stats[key]))) {
      fail('INTERNAL', '内部統計値の計算で異常が発生しました。別の画像を選んでください。');
    }
  }
  if (stats.sigmaL1 < 0) fail('INTERNAL', '内部統計値（sigmaL1）が不正です。');

  const dotN = dotW * dotH, subN = subW * subH;
  checkF32(a.dotAlpha, dotN, 'dotAlpha');
  checkF32(a.dotL1, dotN, 'dotL1');
  checkF32(a.dotTs, dotN, 'dotTs');
  checkF32(a.dark, subN, 'dark');
  checkF32(a.light, subN, 'light');
  checkF32(a.edge, subN, 'edge');
  if (!(a.edgeSign instanceof Int8Array) || a.edgeSign.length !== subN) {
    fail('BAD_INPUT', '解析データ（edgeSign）の形式または長さが正しくありません。');
  }
  for (let i = 0; i < subN; i++) {
    if (a.edgeSign[i] < 0 || a.edgeSign[i] > 8) fail('BAD_INPUT', '解析データ（edgeSign）の値が範囲外です。');
  }
}

function validateParams(params) {
  if (params === undefined) return { background: 'black', tone: 0, detail: 0 };
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    fail('BAD_PARAM', '変換設定の形式が正しくありません。「自動に戻す」を押してください。');
  }
  const { background = 'black', tone = 0, detail = 0 } = params;
  if (background !== 'black' && background !== 'white') fail('BAD_PARAM', '背景色は黒または白を指定してください。「自動に戻す」を押してください。');
  if (!isUnitVal(tone)) fail('BAD_PARAM', '明るさは-1〜1の範囲で指定してください。「自動に戻す」を押してください。');
  if (!isUnitVal(detail)) fail('BAD_PARAM', '線の強さは-1〜1の範囲で指定してください。「自動に戻す」を押してください。');
  return { background, tone, detail };
}

export function compose(a, params) {
  validateAnalysis(a);
  const { background, tone, detail } = validateParams(params);
  const { cols, rows, dotW, dotH, dotAlpha, dotL1, dotTs, stats } = a;
  const dotN = dotW * dotH, { sigmaL1 } = stats;

  const { fixed, darkValley, unresolved } = extractStructure(a, detail);
  const tc = 0.82 + 0.08 * clamp((cols - 26) / 26, 0, 1), invSpan = 1 / (tc - 0.06);
  const dots = new Uint8Array(dotN);

  for (let y = 0; y < dotH; y++) {
    const bayerRow = BAYER4X4[y & 3], y0 = Math.max(0, y - 3), y1 = Math.min(dotH - 1, y + 3);
    for (let x = 0; x < dotW; x++) {
      const i = y * dotW + x;
      if (fixed[i] !== -1) {
        dots[i] = fixed[i];
        continue;
      }
      let t1 = dotTs[i];
      const baseL = dotL1[i], x0 = Math.max(0, x - 3), x1 = Math.min(dotW - 1, x + 3);
      for (let ny = y0; ny <= y1; ny++) {
        const dy2 = (ny - y) * (ny - y), row = ny * dotW;
        for (let nx = x0; nx <= x1; nx++) {
          if ((nx - x) * (nx - x) + dy2 > 9 || !darkValley[row + nx]) continue;
          const delta = baseL - dotL1[row + nx];
          if (delta > sigmaL1) {
            const lift = 0.34 * clamp(sigmaL1 > 0 ? (delta - sigmaL1) / sigmaL1 : 1, 0, 1);
            if (lift > t1) t1 = lift;
          }
        }
      }
      const t = clamp(t1 + 0.15 * tone, 0, 1);
      const p = t >= tc ? 1 : t <= 0.06 ? 0 : (t - 0.06) * invSpan;
      dots[i] = p > (bayerRow[x & 3] + 0.5) / 16 ? 1 : 0;
    }
  }

  if (background === 'white') {
    for (let i = 0; i < dotN; i++) dots[i] ^= 1;
  }
  let opaqueCnt = 0, opaqueOnes = 0;
  for (let i = 0; i < dotN; i++) {
    if (dotAlpha[i] < 0.15) dots[i] = 0;
    else {
      opaqueCnt++;
      opaqueOnes += dots[i];
    }
  }
  if (stats.structured && tone === 0 && (opaqueOnes === 0 || opaqueOnes === opaqueCnt)) {
    fail('BLANK_OUTPUT', '変換結果が一色になりました。列数を変えてから画像を選び直すか、別の画像を選んでください。');
  }

  const text = packCells(dots, cols, rows);
  const cells = cols * rows, charsLF = cells + (rows - 1), charsCRLF = cells + 2 * (rows - 1);
  const warnings = [];
  if (rows > 45) warnings.push({ code: 'ROWS_OVER', message: `行数が${rows}行あります（目安45行超、切り詰めず全文出力）。` });
  if (charsCRLF > 2000) warnings.push({ code: 'CHARS_OVER', message: `文字数がCRLF換算で${charsCRLF}字あります（目安2000字超、切り詰めず全文出力）。` });
  if (unresolved > 0) warnings.push({ code: 'UNRESOLVED', message: `細部の競合が${unresolved}か所残りました。列数を増やすと改善します。` });

  return { text, cols, rows, dots, counts: { cells, charsLF, charsCRLF }, unresolved, warnings };
}
