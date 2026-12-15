import { CELL_W, CELL_H, DOT_X, DOT_Y } from './pitch.mjs';

const fail = (msg) => { throw new TypeError(msg); };

export function renderBrailleBuffer(dots, cols, rows, opts = {}) {
  if (!Number.isInteger(cols) || cols < 1 || !Number.isInteger(rows) || rows < 1) fail('invalid cols or rows');
  const dotW = cols * 2;
  const dotH = rows * 4;
  if (!(dots instanceof Uint8Array) || dots.length !== dotW * dotH) fail('invalid dots buffer');
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) fail('opts must be an object');

  const { scale = 1, background = 'black', dotRadius = 2.6 } = opts;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) fail('invalid scale');
  if (background !== 'black' && background !== 'white') fail("background must be 'black' or 'white'");
  if (typeof dotRadius !== 'number' || !Number.isFinite(dotRadius) || dotRadius <= 0) fail('invalid dotRadius');

  const width = Math.round(cols * CELL_W * scale);
  const height = Math.round(rows * CELL_H * scale);
  if (width < 1 || height < 1) fail('scaled dimensions must be at least 1x1');

  const data = new Uint8ClampedArray(width * height * 4);
  const isBlack = background === 'black';
  if (isBlack) {
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
  } else {
    data.fill(255);
  }

  const rOuter = dotRadius * scale + 0.5;
  const rOuterSq = rOuter * rOuter;
  for (let y = 0; y < dotH; y++) {
    const rowOff = y * dotW;
    const cy = ((y >> 2) * CELL_H + DOT_Y[y & 3]) * scale;
    const py0 = Math.max(0, Math.floor(cy - rOuter));
    const py1 = Math.min(height - 1, Math.ceil(cy + rOuter));
    for (let x = 0; x < dotW; x++) {
      if (dots[rowOff + x] === 0) continue;
      const cx = ((x >> 1) * CELL_W + DOT_X[x & 1]) * scale;
      const px0 = Math.max(0, Math.floor(cx - rOuter));
      const px1 = Math.min(width - 1, Math.ceil(cx + rOuter));
      for (let py = py0; py <= py1; py++) {
        const dy = py + 0.5 - cy;
        const dySq = dy * dy;
        const pRow = py * width;
        for (let px = px0; px <= px1; px++) {
          const dx = px + 0.5 - cx;
          const distSq = dx * dx + dySq;
          if (distSq >= rOuterSq) continue;
          const ink = Math.round(255 * Math.min(1, rOuter - Math.sqrt(distSq)));
          const off = (pRow + px) * 4;
          if (isBlack) {
            if (ink > data[off]) data[off] = data[off + 1] = data[off + 2] = ink;
          } else {
            const v = 255 - ink;
            if (v < data[off]) data[off] = data[off + 1] = data[off + 2] = v;
          }
        }
      }
    }
  }
  return { width, height, data };
}
