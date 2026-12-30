// Joins src/ into one self-contained page:  node build.mjs
//
// The comments stay in src/. The finished page leaves out every line that is only a comment, which
// saves about a tenth of its size and changes nothing the program does.
//
// It also builds the manual from docs/, with the pictures and icons inside the page.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const dir = new URL('./', import.meta.url), rd = f => readFileSync(new URL('src/' + f, dir), 'utf8');
const bareJs = s => s.replace(/^[ \t]*\/\/.*\n/gm, ''); // whole lines only, so "//" inside a text or a web address is safe
const bareCss = s => s.replace(/^[ \t]*\/\*.*\*\/\n/gm, ''), bareHtml = s => s.replace(/^[ \t]*<!--.*-->\n/gm, '');
// Order matters: each file may use what the ones before it define. start() is in ui.js.
const js = ['kernel', 'render', 'state', 'infer', 'tools', 'sandbox', 'photo', 'io', 'dynamic', 'formats', 'ui', 'classic'].map(f => bareJs(rd(f + '.js'))).join('\n') + '\nstart();';
const out = bareHtml(rd('index.html')).replace('/* STYLE */', () => bareCss(rd('style.css')).trim()).replace('/* SCRIPT */', () => '// Built by build.mjs. The commented source is in the src folder.\n' + js);
writeFileSync(new URL('sketch-up-refurbished.html', dir), out);
console.log(`sketch-up-refurbished.html ${(out.length / 1024).toFixed(0)} KB, ${(gzipSync(out).length / 1024).toFixed(0)} KB compressed`);

const doc = f => readFileSync(new URL('docs/' + f, dir));
const manual = bareHtml(doc('manual.src.html').toString()).replace(/src="(img\/[^"]+\.webp)"/g, (_, f) => `src="data:image/webp;base64,${doc(f).toString('base64')}"`).replace(/<body>\n/, () => '<body>\n' + doc('icons.svg').toString());
writeFileSync(new URL('manual.html', dir), manual);
console.log(`manual.html ${(manual.length / 1024).toFixed(0)} KB`);
