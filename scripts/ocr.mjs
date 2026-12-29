// Puts the photo reader's files beside the app, so reading text works with no internet.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const to = "public/ocr/", from = "node_modules/";
mkdirSync(to, { recursive: true });
copyFileSync(from + "tesseract.js-core/tesseract-core-simd-lstm.wasm.js", to + "core-simd.js");
copyFileSync(from + "tesseract.js-core/tesseract-core-lstm.wasm.js", to + "core.js");
copyFileSync(from + "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", to + "english.bin");
// tesseract.js 7.0.0 mixes up a language's name and its data when the data is handed over directly, and then hangs.
const wrong = '"string"==typeof t?t:t.data})).join("+")', right = '"string"==typeof t?t:t.code})).join("+")';
const worker = readFileSync(from + "tesseract.js/dist/worker.min.js", "utf8");
if (!worker.includes(wrong) && !worker.includes(right)) throw new Error("tesseract.js has changed. Check photo reading, then update scripts/ocr.mjs.");
writeFileSync(to + "worker.js", worker.replace(wrong, right));
