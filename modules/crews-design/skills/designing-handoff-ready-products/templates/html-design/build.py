#!/usr/bin/env python3
"""Build design.html from src/ (files load in name order: tokens, components, screens, app).
Run: python3 build.py   Version comes from the first line 'Version: vN' in README.md."""
import pathlib, re
root = pathlib.Path(__file__).parent
src = sorted((root / 'src').iterdir())
ver = re.search(r'Version:\s*v?(\S+)', (root / 'README.md').read_text()).group(1)
app = re.search(r'^# (.+?) design', (root / 'README.md').read_text(), re.M).group(1)
out = ((root / 'shell.html').read_text()
       .replace('/*__STYLES__*/', '\n'.join(p.read_text() for p in src if p.suffix == '.css'))
       .replace('/*__SCRIPTS__*/', '\n'.join(p.read_text() for p in src if p.suffix == '.js'))
       .replace('__VERSION__', ver).replace('__APP__', app))
(root / 'design.html').write_text(out)
print(f'design.html v{ver}: {len(out):,} bytes (~{len(out)//3500}k tokens: do not Read it; use states.json and shots/)')
