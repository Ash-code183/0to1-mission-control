// Render the design file: states.json + one image per frame + an optional contact sheet.
// node shots.cjs <project-dir> [--labels A1,B2] [--devices web,phone] [--theme dark] [--sheet] [--z .3]
//   no --labels      every frame (first round). Later rounds: pass only the changed labels.
//   --sheet          also shots/sheet-<device>.png: all selected frames in one image (one image to review)
// Exit 2 = parity gap (a frame lacks a device and has no na reason). Prints one JSON line.
const path = require('path'), fs = require('fs');
function findPw() {
  if (process.env.PW_CORE) return process.env.PW_CORE;
  const root = path.join(process.env.HOME, '.npm/_npx');
  for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const p = path.join(root, d, 'node_modules/playwright-core');
    if (fs.existsSync(path.join(p, 'package.json')) && require(path.join(p, 'package.json')).version === '1.64.1') return p;
  }
  throw new Error('playwright-core 1.64.1 not found; run: npx -y playwright-core@1.64.1 --version  (or set PW_CORE)');
}
function findChrome() {
  for (const c of [path.join(process.env.HOME, '.cache/ms-playwright'), path.join(process.env.HOME, 'Library/Caches/ms-playwright')]) {
    const dirs = fs.existsSync(c) ? fs.readdirSync(c).filter(d => /^chromium-\d+$/.test(d)).sort((a, b) => +b.split('-')[1] - +a.split('-')[1]) : [];
    for (const d of dirs) for (const sub of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(c, d, sub); if (fs.existsSync(p)) return p;
    }
  }
  return undefined;
}
const { chromium } = require(findPw());
const a = process.argv.slice(2), dir = path.resolve(a[0] || '.'), opt = {};
for (let i = 1; i < a.length; i++) { const k = a[i].replace(/^--/, ''); opt[k] = k === 'sheet' ? true : a[++i]; }
const VIEW = { web: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const file = 'file://' + path.join(dir, 'design.html'), theme = opt.theme ? '&theme=' + opt.theme : '';
(async () => {
  const b = await chromium.launch({ executablePath: findChrome(), headless: true });
  const errs = [];
  const page = async d => { const p = await (await b.newContext({ viewport: VIEW[d], isMobile: d === 'phone', hasTouch: d === 'phone' })).newPage();
    p.on('pageerror', e => errs.push(e.message.slice(0, 160))); return p; };
  const p0 = await page('web');
  await p0.goto(file, { waitUntil: 'networkidle' });
  const version = await p0.evaluate(() => window.DESIGN && DESIGN.version), frames = await p0.evaluate(() => window.DESIGN ? DESIGN.frames() : []);
  if (!frames.length) { console.log(JSON.stringify({ error: 'no frames (window.DESIGN missing?)', errs })); await b.close(); process.exit(1); }
  const devices = (opt.devices || 'web,phone').split(','), want = opt.labels ? opt.labels.split(',') : frames.map(f => f.label);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  const gaps = [], files = [];
  for (const f of frames) {
    f.shots = {}; f.url = {};
    for (const d of ['web', 'phone']) {
      if (!f[d]) { if (!f.na[d]) gaps.push(`${f.label} ${d}`); continue; }
      f.shots[d] = `shots/${f.label}-${d}.png`; f.url[d] = `design.html?only=${f.label}&device=${d}`;
    }
  }
  for (const d of devices) {
    const p = await page(d);
    for (const f of frames.filter(f => want.includes(f.label) && f[d])) {
      await p.goto(`${file}?only=${f.label}&device=${d}${theme}`, { waitUntil: 'networkidle' });
      await p.screenshot({ path: path.join(dir, f.shots[d]), fullPage: true }); files.push(f.shots[d]);
    }
    if (opt.sheet) {
      const s = `shots/sheet-${d}.png`;
      await p.setViewportSize({ width: 1568, height: 900 });
      await p.goto(`${file}?sheet=${want.join(',')}&device=${d}&z=${opt.z || (d === 'web' ? .2 : .3)}${theme}`, { waitUntil: 'networkidle' });
      await p.screenshot({ path: path.join(dir, s), fullPage: true }); files.push(s);
    }
  }
  fs.writeFileSync(path.join(dir, 'states.json'), JSON.stringify({ version, generated: new Date().toISOString().slice(0, 10), frames }, null, 1));
  await b.close();
  console.log(JSON.stringify({ version, frames: frames.length, shots: files.length, files: files.slice(0, 12), parityGaps: gaps, errs }));
  process.exit(gaps.length ? 2 : 0);
})();
