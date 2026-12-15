import { analyze, compose, BrailleError } from './core/index.mjs';
import { renderBrailleBuffer } from './core/display-model.mjs';
import { CELL_W } from './core/pitch.mjs';

const MAX_PIXELS = 16_000_000;
const $ = (id) => document.getElementById(id);
const fileEl = $('file'), dropEl = $('drop'), resetEl = $('reset'), copyEl = $('copy');
const colBtns = [26, 40, 60, 80].map((cols) => ({ cols, el: $(`col-${cols}`) }));
const ratioDenseEl = $('ratio-dense'), ratioNaturalEl = $('ratio-natural');
const bgBlackEl = $('bg-black'), bgWhiteEl = $('bg-white');
const toneEl = $('tone'), detailEl = $('detail'), toneValEl = $('tone-val'), detailValEl = $('detail-val');
const infoEl = $('info'), warnEl = $('warn'), errEl = $('err');
const fallbackEl = $('fallback'), previewWrapEl = $('preview-wrap'), previewEl = $('preview');

const state = {
  cols: 26, aspect: 'dense', background: 'black', tone: 0, detail: 0,
  image: null, analysis: null, result: null, hasError: false, loading: false,
};
let loadSeq = 0;
let copySeq = 0;

function clearTransientUI() {
  errEl.textContent = '';
  errEl.hidden = true;
  fallbackEl.hidden = true;
  fallbackEl.value = '';
  previewEl.classList.remove('stale');
  copyEl.textContent = 'コピー';
}

function syncUI() {
  for (const b of colBtns) b.el.setAttribute('aria-pressed', String(b.cols === state.cols));
  ratioDenseEl.setAttribute('aria-pressed', String(state.aspect === 'dense'));
  ratioNaturalEl.setAttribute('aria-pressed', String(state.aspect === 'natural'));
  bgBlackEl.setAttribute('aria-pressed', String(state.background === 'black'));
  bgWhiteEl.setAttribute('aria-pressed', String(state.background === 'white'));
  toneValEl.textContent = (state.tone > 0 ? '+' : '') + state.tone.toFixed(2);
  detailValEl.textContent = (state.detail > 0 ? '+' : '') + state.detail.toFixed(2);
}

function enterError(err, invalidateLoad = true) {
  if (invalidateLoad) loadSeq++;
  copySeq++;
  state.loading = false;
  state.hasError = true;
  clearTransientUI();
  if (previewEl.dataset.ready) previewEl.classList.add('stale');
  copyEl.disabled = true;
  errEl.textContent = typeof err === 'string'
    ? err
    : (err instanceof BrailleError || (err && typeof err.code === 'string' && err.message))
      ? err.message
      : `処理中に問題が起きました（${err?.message || '不明なエラー'}）。「自動に戻す」を押すか、別の画像を選んでください。`;
  errEl.hidden = false;
}

function computePreviewScale(cols) {
  const wrapW = previewWrapEl.clientWidth || 720;
  const fullW = cols * CELL_W;
  if (cols >= 80) return Math.max(0.15, Math.min(1, Math.min(wrapW, 960) / fullW));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  return Math.max(0.15, Math.min(1, Math.max(620, Math.min(1440, wrapW * dpr)) / fullW));
}

function applyResult(result, nextImage, nextAnalysis) {
  const buf = renderBrailleBuffer(result.dots, result.cols, result.rows, {
    scale: computePreviewScale(result.cols), background: state.background,
  });
  const ctx = previewEl.getContext('2d');
  if (!ctx) throw new BrailleError('INTERNAL', 'プレビュー描画用のCanvasを初期化できませんでした。別の画像を選ぶか再読み込みしてください。');
  const imgData = new ImageData(buf.data, buf.width, buf.height);
  previewEl.width = buf.width;
  previewEl.height = buf.height;
  ctx.putImageData(imgData, 0, 0);
  previewEl.dataset.ready = '1';
  state.image = nextImage;
  state.analysis = nextAnalysis;
  state.result = result;
  state.hasError = false;
  state.loading = false;
  copySeq++;
  clearTransientUI();
  copyEl.disabled = false;
  const ratioText = state.aspect === 'dense' ? '見本密度・縦約1.4倍' : '自然比率';
  infoEl.textContent = `${result.cols}列×${result.rows}行（${ratioText}） LF${result.counts.charsLF}字 / CRLF${result.counts.charsCRLF}字`;
  const hasWarn = Array.isArray(result.warnings) && result.warnings.length > 0;
  warnEl.textContent = hasWarn ? result.warnings.map((w) => w.message).join('\n') : '';
  warnEl.hidden = !hasWarn;
}

function runConvert(needAnalyze, nextImage = state.image) {
  if (!nextImage) return;
  try {
    const analysis = needAnalyze ? analyze(nextImage, { cols: state.cols, aspect: state.aspect }) : state.analysis;
    if (!analysis) return;
    const result = compose(analysis, { background: state.background, tone: state.tone, detail: state.detail });
    applyResult(result, nextImage, analysis);
  } catch (err) {
    enterError(err, false);
  }
}

async function decodeImageBlob(blob) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new BrailleError('BAD_INPUT', '画像を読み込めませんでした。JPEG・PNG等の対応形式で、1,600万画素以下の画像を選んでください。');
  }
  try {
    const { width, height } = bitmap;
    if (width < 1 || height < 1) throw new BrailleError('BAD_INPUT', '画像サイズが不正です。別の画像を選んでください。');
    if (width * height > MAX_PIXELS) {
      throw new BrailleError('TOO_LARGE', `画像が大きすぎます（${width}×${height}画素、上限1,600万画素）。縮小してから読み込んでください。`);
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new BrailleError('INTERNAL', '画像展開用のCanvasを初期化できませんでした。別の画像を選ぶか再読み込みしてください。');
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    canvas.width = canvas.height = 0;
    return { width, height, data };
  } finally {
    bitmap.close();
  }
}

async function loadBlob(blob) {
  const seq = ++loadSeq;
  copySeq++;
  state.loading = true;
  copyEl.disabled = true;
  fallbackEl.hidden = true;
  fallbackEl.value = '';
  infoEl.textContent = '画像を読み込み中…';
  try {
    const image = await decodeImageBlob(blob);
    if (seq === loadSeq) runConvert(true, image);
  } catch (err) {
    if (seq === loadSeq) enterError(err, false);
  }
}

fileEl.addEventListener('change', () => {
  const file = fileEl.files?.[0];
  fileEl.value = '';
  if (file) loadBlob(file);
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
dropEl.addEventListener('dragover', (e) => { e.preventDefault(); dropEl.classList.add('dragover'); });
dropEl.addEventListener('dragleave', (e) => { if (!dropEl.contains(e.relatedTarget)) dropEl.classList.remove('dragover'); });
dropEl.addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();
  dropEl.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (!file) return enterError('画像ファイルが見つかりません。画像ファイルをドロップしてください。');
  loadBlob(file);
});
window.addEventListener('paste', (e) => {
  const items = Array.from(e.clipboardData?.items || []);
  const blob = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'))?.getAsFile()
    || Array.from(e.clipboardData?.files || []).find((f) => f.type.startsWith('image/'));
  e.preventDefault();
  if (!blob) return enterError('貼り付けられたデータに画像がありません。画像をコピーして貼り付けるか、画像ファイルを選んでください。');
  loadBlob(blob);
});
for (const b of colBtns) {
  b.el.addEventListener('click', () => {
    state.cols = b.cols;
    state.aspect = b.cols === 26 ? 'dense' : 'natural';
    syncUI();
    if (!state.hasError && !state.loading) runConvert(true);
  });
}
function bindToggle(pairs, key, needAnalyze) {
  for (const [val, el] of pairs) {
    el.addEventListener('click', () => {
      if (state[key] === val && !state.hasError) return;
      state[key] = val;
      syncUI();
      if (!state.hasError && !state.loading) runConvert(needAnalyze);
    });
  }
}
bindToggle([['dense', ratioDenseEl], ['natural', ratioNaturalEl]], 'aspect', true);
bindToggle([['black', bgBlackEl], ['white', bgWhiteEl]], 'background', false);
for (const [key, el] of [['tone', toneEl], ['detail', detailEl]]) {
  el.addEventListener('input', () => {
    state[key] = Number(el.value);
    syncUI();
    if (!state.hasError && !state.loading) runConvert(false);
  });
}
resetEl.addEventListener('click', () => {
  loadSeq++;
  copySeq++;
  state.loading = false;
  state.tone = state.detail = 0;
  toneEl.value = detailEl.value = '0';
  syncUI();
  if (!state.image) {
    state.hasError = false;
    clearTransientUI();
    copyEl.disabled = true;
    return;
  }
  runConvert(!state.analysis || state.analysis.cols !== state.cols || state.analysis.aspect !== state.aspect);
});
copyEl.addEventListener('click', async () => {
  if (!state.result || state.hasError || state.loading) return;
  const startedResult = state.result;
  const myCopySeq = ++copySeq;
  const lfText = startedResult.text.replace(/\r\n?/g, '\n');
  try {
    if (!navigator.clipboard?.writeText) throw new Error('unavailable');
    await navigator.clipboard.writeText(lfText);
    if (myCopySeq !== copySeq || state.hasError || state.loading || state.result !== startedResult) return;
    fallbackEl.hidden = true;
    fallbackEl.value = '';
    copyEl.textContent = 'コピーしました';
  } catch {
    if (myCopySeq !== copySeq || state.hasError || state.loading || state.result !== startedResult) return;
    fallbackEl.value = lfText;
    fallbackEl.hidden = false;
    fallbackEl.focus();
    fallbackEl.select();
    fallbackEl.setSelectionRange(0, lfText.length);
    copyEl.textContent = '下の欄からコピーしてください';
  }
});
toneEl.value = detailEl.value = '0';
clearTransientUI();
syncUI();
