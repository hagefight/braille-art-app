import { BrailleError } from './geometry.mjs';

const BIT_OFF = [0, 1, 2, 6, 3, 4, 5, 7];

export function packCells(dots, cols, rows) {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
    throw new BrailleError('BAD_PARAM', '点字変換の列数と行数が正しくありません。');
  }
  const dotW = cols * 2, dotH = rows * 4;
  if (!(dots instanceof Uint8Array) || dots.length !== dotW * dotH) {
    throw new BrailleError('BAD_INPUT', 'ドット配列の形式または長さが寸法と一致しません。');
  }
  const lines = new Array(rows), rowChars = new Array(cols);
  for (let cy = 0; cy < rows; cy++) {
    const base = cy * 4 * dotW;
    for (let cx = 0; cx < cols; cx++) {
      const x0 = base + cx * 2;
      let code = 0x2800;
      for (let dy = 0; dy < 4; dy++) {
        if (dots[x0 + dy * dotW]) code |= 1 << BIT_OFF[dy];
        if (dots[x0 + dy * dotW + 1]) code |= 1 << BIT_OFF[dy + 4];
      }
      rowChars[cx] = String.fromCharCode(code);
    }
    lines[cy] = rowChars.join('');
  }
  return lines.join('\n');
}
