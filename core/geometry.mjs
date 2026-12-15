const MAX_PIXELS = 16_000_000;
const MAX_COLS = 120;
const MAX_ROWS = 600;
const MAX_SUB_PIXELS = 16_000_000;
const isPosInt = (v) => Number.isInteger(v) && v >= 1;

export class BrailleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BrailleError';
    this.code = code;
  }
}

function validateDimensions(width, height) {
  if (!isPosInt(width) || !isPosInt(height)) {
    throw new BrailleError('BAD_INPUT', '画像の幅と高さが正しくありません。別の画像を選んでください。');
  }
  if (width * height > MAX_PIXELS) {
    throw new BrailleError(
      'TOO_LARGE',
      `画像サイズ（${width}×${height}）が大きすぎます（上限1600万画素）。縮小するか別の画像を選んでください。`,
    );
  }
}

export function validateImage(image) {
  if (!image || typeof image !== 'object') {
    throw new BrailleError('BAD_INPUT', '画像データがありません。別の画像を選んでください。');
  }
  const { width, height, data } = image;
  validateDimensions(width, height);
  if (!(data instanceof Uint8ClampedArray || data instanceof Uint8Array) || data.length !== width * height * 4) {
    throw new BrailleError('BAD_INPUT', '画像のRGBA画素データが正しくありません。別の画像を選んでください。');
  }
  return image;
}

export function normalizeCrop(width, height, rawCrop) {
  if (rawCrop === undefined || rawCrop === null) {
    return { x: 0, y: 0, w: width, h: height };
  }
  if (typeof rawCrop !== 'object') {
    throw new BrailleError('BAD_PARAM', '切り抜き範囲の指定が正しくありません。範囲を見直してください。');
  }
  const { x, y, w, h } = rawCrop;
  const validCoords = Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0;
  if (!validCoords || !isPosInt(w) || !isPosInt(h) || x + w > width || y + h > height) {
    throw new BrailleError('BAD_PARAM', '切り抜き範囲が画像の範囲外か不正です。範囲を見直してください。');
  }
  return { x, y, w, h };
}

export function resolveGeometry(width, height, geom) {
  validateDimensions(width, height);
  if (!geom || typeof geom !== 'object') {
    throw new BrailleError('BAD_PARAM', '変換設定がありません。「自動に戻す」を押してください。');
  }
  const { cols, aspect = 'dense', crop: rawCrop } = geom;
  if (!isPosInt(cols) || cols > MAX_COLS) {
    throw new BrailleError('BAD_PARAM', '列数は1〜120の整数で指定してください。「自動に戻す」を押してください。');
  }
  if (aspect !== 'dense' && aspect !== 'natural') {
    throw new BrailleError('BAD_PARAM', '縦横比の指定が正しくありません。「自動に戻す」を押してください。');
  }
  const crop = normalizeCrop(width, height, rawCrop);
  const aspectFactor = aspect === 'natural' ? 1.43 : 1;
  const rows = Math.max(1, Math.round((cols * crop.h) / crop.w / aspectFactor));
  const dotW = 2 * cols;
  const dotH = 4 * rows;
  const subW = 4 * dotW;
  const subH = 4 * dotH;
  if (rows > MAX_ROWS || subW * subH > MAX_SUB_PIXELS) {
    throw new BrailleError(
      'TOO_LARGE',
      `出力行数（${cols}列×${rows}行）が大きすぎます。列数を下げるか別の画像を選んでください。`,
    );
  }
  return { cols, rows, aspect, crop, dotW, dotH, subW, subH };
}
