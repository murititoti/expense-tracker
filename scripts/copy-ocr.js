/**
 * Copies the OCR engine (Tesseract.js + WebAssembly core + Romanian/English language data)
 * from node_modules into www/vendor/tesseract, so receipt scanning works fully offline
 * inside the mobile app. Runs automatically after `npm install`.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'www', 'vendor', 'tesseract');
const nm = (...p) => path.join(root, 'node_modules', ...p);

const files = [
  [nm('tesseract.js', 'dist', 'tesseract.min.js'), 'tesseract.min.js'],
  [nm('tesseract.js', 'dist', 'worker.min.js'), 'worker.min.js'],
  // LSTM-only engine builds (plain / SIMD / relaxed SIMD); the worker picks the best one the device supports.
  ...fs.readdirSync(nm('tesseract.js-core'))
    .filter((f) => /^tesseract-core.*-lstm\.wasm\.js$/.test(f))
    .map((f) => [nm('tesseract.js-core', f), `core/${f}`]),
  // "best_int" models: good accuracy, small download.
  [nm('@tesseract.js-data', 'ron', '4.0.0_best_int', 'ron.traineddata.gz'), 'lang/ron.traineddata.gz'],
  [nm('@tesseract.js-data', 'eng', '4.0.0_best_int', 'eng.traineddata.gz'), 'lang/eng.traineddata.gz'],
];

let bytes = 0;
for (const [src, rel] of files) {
  if (!fs.existsSync(src)) {
    console.warn(`[copy-ocr] missing ${path.relative(root, src)}; run "npm install" first`);
    continue;
  }
  const dest = path.join(out, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  bytes += fs.statSync(dest).size;
}
console.log(`[copy-ocr] OCR engine copied to www/vendor/tesseract (${(bytes / 1e6).toFixed(1)} MB)`);
