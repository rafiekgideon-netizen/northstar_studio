/**
 * Build the isolated local reader from lockfile-pinned packages. No network.
 * Avoid the upstream browser adapter's IndexedDB import entirely, even in dead code.
 */
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import { strict as assert } from 'node:assert'

const out = 'public/reader'
const licences = 'docs/reader-licences'
for (const path of [out + '/standard_fonts', licences]) await mkdir(path, { recursive: true })
const copy = (from, to) => copyFile('node_modules/' + from, to)
for (const id of ['pdf', 'pdf.worker']) {
  await copy(`pdfjs-dist/build/${id}.min.mjs`, `${out}/${id}.mjs`)
}
for (const name of await readdir('node_modules/pdfjs-dist/standard_fonts')) {
  await copy(
    'pdfjs-dist/standard_fonts/' + name,
    name.startsWith('LICENSE') ? licences + '/' + name : out + '/standard_fonts/' + name,
  )
}
for (const id of ['js', 'wasm']) {
  const filename = 'tesseract-core-lstm.' + id
  await copy('tesseract.js-core/' + filename, out + '/' + filename)
}
await copy('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', out + '/eng.traineddata.gz')
await copy('pdfjs-dist/LICENSE', licences + '/PDF.js.txt')
await copy('tesseract.js/LICENSE.md', licences + '/Tesseract.js.md')
await copy('tesseract.js-core/LICENSE', licences + '/Tesseract-core.txt')
await copy('@tesseract.js-data/eng/package.json', licences + '/English-package.json')

// The pinned dispatch protocol uses only a local English model and scalar LSTM core.
// Refuse to use any other URL, even if a future caller omits these options.
const bundle = await build({
  entryPoints: ['node_modules/tesseract.js/src/worker-script/browser/index.js'],
  bundle: true,
  preserveSymlinks: true,
  minify: true,
  platform: 'browser',
  define: { global: 'self' },
  metafile: true,
  drop: ['console'],
  outfile: out + '/ocr.worker.js',
  banner: {
    js: `
const localFetch = self.fetch.bind(self);
self.fetch = (url, init) => {
 const target = new URL(url, self.location.href);
 if (target.origin !== self.location.origin ||
    !['/reader/tesseract-core-lstm.wasm','/reader/eng.traineddata.gz'].includes(target.pathname) ||
    target.search || target.hash) throw Error('Unknown OCR asset');
 return localFetch(target.href, { ...init, redirect:'error' });
};
console.log=console.warn=console.error=()=>{};
`,
  },
  plugins: [
    {
      name: 'volatile-only',
      setup(build) {
        build.onResolve({ filter: /^\.\/(?:cache|getCore|gunzip)$/ }, (args) => {
          if (args.resolveDir === resolve('node_modules/tesseract.js/src/worker-script/browser'))
            return { path: args.path, namespace: 'volatile' }
        })
        build.onLoad({ filter: /.*/, namespace: 'volatile' }, ({ path }) => ({
          resolveDir: process.cwd(),
          contents:
            path === './gunzip'
              ? "const {Zlib}=require('zlibjs/bin/gunzip.min.js');module.exports=data=>new Zlib.Gunzip(data).decompress();"
              : path === './cache'
                ? `const forbidden=()=>{throw Error('Persistent OCR cache disabled')};
          module.exports={readCache:forbidden,writeCache:forbidden,deleteCache:forbidden};`
                : `module.exports=async function (_lstmOnly,corePath) {
             if(corePath!=='/reader/tesseract-core-lstm.js') throw Error('Unknown core');
             if(!self.TesseractCore) self.importScripts(corePath);
             return self.TesseractCore;
           }`,
        }))
      },
    },
  ],
})
const source = await readFile(out + '/ocr.worker.js', 'utf8')
assert.doesNotMatch(source, /indexeddb|idb-keyval|localstorage/i)
const inputs = Object.keys(bundle.metafile.inputs)
const packages = new Set(
  inputs.filter((name) => name.startsWith('node_modules/')).map((name) => name.split('/')[1]),
)
for (const name of packages) {
  if (name === 'tesseract.js') continue
  const file = (await readdir('node_modules/' + name)).find((f) => /^licen[cs]e/i.test(f))
  if (file) await copy(name + '/' + file, licences + '/' + name + '.txt')
}
await writeFile(
  licences + '/README.md',
  `# Local reader distributions

PDF.js and worker are the matching minified upstream builds. The standard Latin fonts retain their respective Foxit and Liberation licences. Tesseract.js uses the browser worker with local-only asset loading, no persistent adapter and suppressed diagnostic output. Its upstream scalar LSTM core and English trained data are unmodified. The trained data is the English integer model from the Tesseract project (Apache 2.0, see Tesseract-core.txt), distributed via the MIT-labelled npm package identified in English-package.json. The lockfile records exact versions. No recogniser is downloaded at runtime from a third party.

OCR script dependencies detected by the bundler include ${[...packages].join(', ')}.
`,
)
console.log('Prepared local PDF.js and English OCR assets.')
