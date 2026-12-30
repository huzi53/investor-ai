// CHECKS 6: no secret values anywhere in the project except .dev.vars. Prints counts only, never the values.
// Run: npm run secrets
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const vars = Object.fromEntries(fs.readFileSync(path.join(root, '.dev.vars'), 'utf8').split(/\r?\n/).filter((l) => l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]));
const needles = Object.entries(vars).filter(([, v]) => v.length >= 6).map(([k, v]) => [k, v]);
const SKIP = new Set(['node_modules', '.git', '.wrangler', '.dev.vars']);

let files = 0, hits = 0;
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    files++;
    const text = fs.readFileSync(p, 'utf8');
    for (const [k, v] of needles) if (text.includes(v)) { hits++; console.log(`FOUND value of ${k} in ${path.relative(root, p)}`); }
    if (/sk-ant-[a-z0-9]{2,}-[A-Za-z0-9_-]{20,}/.test(text)) { hits++; console.log(`FOUND an Anthropic-style key in ${path.relative(root, p)}`); }
  }
};
walk(root);
const tracked = execSync('git ls-files', { cwd: root }).toString().split('\n');
const devVarsTracked = tracked.some((f) => /(^|\/)\.dev\.vars$|(^|\/)\.env$/.test(f));
console.log(`${files} files scanned for ${needles.length} secret value(s) + key pattern: ${hits} found. .dev.vars/.env tracked by git: ${devVarsTracked ? 'YES' : 'no'}`);
process.exit(hits || devVarsTracked ? 1 : 0);
