// Routing for the design file. Do not edit per project.
//   design.html                 every board, both devices
//   ?board=A                    one area
//   ?only=A1&device=phone       one frame at native size, no chrome (for shots and dev agents)
//   ?sheet=A1,A2&device=phone&z=.3   thumbnails of the listed frames (one image per review)
//   &theme=dark|light
window.DESIGN = { version: VERSION, frames: () => FRAMES.map(f => ({ label: f.label, area: f.area, title: f.title, state: f.state, web: !!f.web, phone: !!f.phone, na: f.na || {} })) };
addEventListener('DOMContentLoaded', () => {
  const Q = new URLSearchParams(location.search), el = document.getElementById('root');
  document.documentElement.dataset.theme = Q.get('theme') || document.documentElement.dataset.theme;
  const devs = Q.get('device') ? [Q.get('device')] : ['web', 'phone'];
  const one = (f, d) => f[d] ? `<div><p class="cap">${f.label} · ${d} <small>${f.title}</small></p><div class="frame ${d}" data-label="${f.label}" data-device="${d}">${f[d]()}</div></div>` : '';
  if (Q.get('only')) {
    const f = FRAMES.find(x => x.label === Q.get('only')), d = devs[0];
    document.documentElement.classList.add('only');
    el.innerHTML = f && f[d] ? `<div class="frame ${d}" data-label="${f.label}" data-device="${d}">${f[d]()}</div>` : `missing ${Q.get('only')} ${d}`;
    return;
  }
  let list = FRAMES;
  if (Q.get('sheet')) { const want = Q.get('sheet').split(','); list = FRAMES.filter(f => want.includes(f.label)); document.documentElement.classList.add('sheet'); document.documentElement.style.setProperty('--z', Q.get('z') || .3); }
  if (Q.get('board')) list = list.filter(f => f.label.startsWith(Q.get('board')));
  list = list.filter(f => devs.some(d => f[d]));
  const head = `<h1 style="font:700 24px system-ui">${document.title} · v${VERSION}</h1>`;
  if (Q.get('sheet')) { el.innerHTML = `<div class="board">${head}<div class="row">${list.map(f => devs.map(d => one(f, d)).join('')).join('')}</div></div>`; return; }
  const areas = [...new Set(list.map(f => f.area))];
  el.innerHTML = `<div class="board">${head}` +
    areas.map(a => `<h2>${a}</h2>` + list.filter(f => f.area === a).map(f => `<div class="row">${devs.map(d => one(f, d)).join('')}</div>`).join('')).join('') + '</div>';
});
