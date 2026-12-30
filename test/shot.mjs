// Opens the built page, prints any errors and saves a picture:  node test/shot.mjs [file.png]
import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 1280, height: 800 } });
p.on('console', m => console.log(m.type(), m.text())); p.on('pageerror', e => console.log('ERR', e.stack));
await p.goto(new URL('../sketch-up-refurbished.html', import.meta.url).href); await p.waitForTimeout(900); await p.screenshot({ path: process.argv[2] || 'shot.png' }); await b.close();
