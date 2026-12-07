// Template rendering for the playbook.
//   {{dotted.key}}                          value from the config ('' + a warning when unknown)
//   {{#if dotted.key}}…{{else}}…{{/if}}     keep one branch (no nesting); {{else}} is optional
import os from 'node:os';

function lookup(data, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data);
}

function truthy(v) {
  return !(v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0));
}

/** Render one template. Returns { text, warnings: [unknown keys] }. */
export function render(template, data) {
  const warnings = new Set();
  let text = template.replace(
    /\{\{#if\s+([\w.-]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g,
    (_, key, body) => {
      const [yes, no = ''] = body.split('{{else}}');
      return truthy(lookup(data, key)) ? yes : no;
    },
  );
  text = text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) => {
    const v = lookup(data, key);
    if (v === undefined || v === null || typeof v === 'object') {
      warnings.add(key);
      return '';
    }
    return String(v);
  });
  // a removed {{#if}} line leaves blank runs behind
  text = text.replace(/\n{3,}/g, '\n\n');
  return { text, warnings: [...warnings] };
}

/** Write a path with ~ when it is inside the user's home folder (keeps user names out of files). */
export function tildify(p, home = os.homedir()) {
  if (p === home) return '~';
  return p.startsWith(home + '/') ? '~/' + p.slice(home.length + 1) : p;
}

/** Config plus the computed keys templates may use. */
export function templateData(ctx) {
  return { ...ctx.config, mc: { home: tildify(ctx.paths.root) } };
}
