// Shared components. Every screen imports these; never draw a second version.
const C = {
  button: (label, kind = 'primary') =>
    `<button style="font:600 15px var(--font);padding:12px 18px;border-radius:var(--r);border:0;${kind === 'primary' ? 'background:var(--accent);color:#fff' : 'background:transparent;color:var(--fg);border:1px solid var(--line)'}">${label}</button>`,
  tbc: v => `<span class="tbc">${v}</span>`,
};
