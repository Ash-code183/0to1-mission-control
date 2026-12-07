// Capture one page state over CDP: screenshots + a JSON summary (title, height, headings, buttons, links, text, console errors).
// Works for the live site, a signed-in browser on the laptop, or local design boards served on 127.0.0.1.
//
// node capture.cjs --cdp http://127.0.0.1:9333 --url <url> --out <prefix> [options]
//   --w 1440 --h 900          viewport (phone: --w 390 --h 844 --mobile)
//   --mobile                  phone emulation (touch, mobile UA metrics)
//   --mode full|slices|clip   full = one full-page shot (default); slices = N viewport shots while scrolling; clip = regions
//   --n 3                     slices count
//   --clip x,y,w,h            clip region (repeat --clip for more; files get -0, -1 ...)
//   --act "<js>"              async JS run before the shot, with `p` = page. Example: "await p.getByRole('button',{name:'Deposit'}).first().click()"
//   --reuse                   use the browser's existing context (keeps the owner's login). Needed for the signed-in laptop browser.
//   --wait 3500               ms to wait after load
// Prints one JSON line. Screenshots use CSS pixels (scale 'css'), so retina Macs give 1x images.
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
const { chromium } = require(findPw());
const a = process.argv.slice(2), opt = { clip: [] };
for (let i = 0; i < a.length; i++) {
  const k = a[i].replace(/^--/, '');
  if (['mobile', 'reuse'].includes(k)) opt[k] = true;
  else if (k === 'clip') opt.clip.push(a[++i]);
  else opt[k] = a[++i];
}
const W = +(opt.w || 1440), H = +(opt.h || 900), mode = opt.mode || (opt.clip.length ? 'clip' : 'full');
(async () => {
  const b = await chromium.connectOverCDP(opt.cdp || 'http://127.0.0.1:9333');
  let ctx, p;
  if (opt.reuse) {
    ctx = b.contexts()[0]; p = await ctx.newPage();
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: !!opt.mobile });
    if (opt.mobile) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  } else {
    ctx = await b.newContext({ viewport: { width: W, height: H }, isMobile: !!opt.mobile, hasTouch: !!opt.mobile });
    p = await ctx.newPage();
  }
  const errs = [];
  p.on('pageerror', e => errs.push(e.message.slice(0, 160)));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
  await p.goto(opt.url, { waitUntil: 'networkidle', timeout: 45000 }).catch(e => errs.push('goto: ' + e.message.slice(0, 120)));
  await p.waitForTimeout(+(opt.wait || 3500));
  if (opt.act) {
    await eval('(async () => {' + opt.act + '})()').catch(e => errs.push('act: ' + e.message.split('\n')[0]));
    await p.waitForTimeout(2500);
  }
  const files = [];
  if (mode === 'full') { await p.screenshot({ path: opt.out + '.png', fullPage: true, scale: 'css' }); files.push(opt.out + '.png'); }
  if (mode === 'slices') for (let i = 0; i < +(opt.n || 3); i++) {
    await p.evaluate(y => window.scrollTo(0, y), i * (H - 100)); await p.waitForTimeout(700);
    const f = `${opt.out}-${i}.png`; await p.screenshot({ path: f, scale: 'css' }); files.push(f);
  }
  if (mode === 'clip') for (let i = 0; i < opt.clip.length; i++) {
    const [x, y, cw, ch] = opt.clip[i].split(',').map(Number);
    const f = `${opt.out}-${i}.png`; await p.screenshot({ path: f, clip: { x, y, width: cw, height: ch }, fullPage: true, scale: 'css' }); files.push(f);
  }
  const info = await p.evaluate(() => ({
    url: location.href, title: document.title, w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight,
    heads: [...document.querySelectorAll('h1,h2,h3')].map(e => e.innerText.trim()).filter(Boolean).slice(0, 40),
    buttons: [...new Set([...document.querySelectorAll('button')].map(e => e.innerText.trim().replace(/\s+/g, ' ')).filter(t => t && t.length < 40))].slice(0, 50),
    links: [...new Set([...document.querySelectorAll('a[href]')].map(e => e.getAttribute('href')))].slice(0, 60),
    text: document.body.innerText.slice(0, 3000)
  }));
  console.log(JSON.stringify({ ...info, files, errs: [...new Set(errs)].slice(0, 8) }));
  if (opt.reuse) await p.close(); else await ctx.close();
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1); });
