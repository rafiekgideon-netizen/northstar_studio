# Local reader distributions

PDF.js and worker are the matching minified upstream builds. The standard Latin fonts retain their respective Foxit and Liberation licences. Tesseract.js uses the browser worker with local-only asset loading, no persistent adapter and suppressed diagnostic output. Its upstream scalar LSTM core and English trained data are unmodified. The trained data is the English integer model from the Tesseract project (Apache 2.0, see Tesseract-core.txt), distributed via the MIT-labelled npm package identified in English-package.json. The lockfile records exact versions. No recogniser is downloaded at runtime from a third party.

OCR script dependencies detected by the bundler include regenerator-runtime, is-url, tesseract.js, bmp-js, zlibjs.
