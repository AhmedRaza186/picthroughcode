// Vercel build step: copies the static site into public/ and points the
// Web Analytics script at this project's unique path (only known at build time).
const fs = require('fs');
const path = require('path');

const FALLBACK = '/_vercel/insights/script.js';
let src = FALLBACK;
try {
  const cfg = JSON.parse(process.env.VERCEL_OBSERVABILITY_CLIENT_CONFIG || '{}');
  console.log('observability config keys:', Object.keys(cfg).join(', ') || '(none)');
  if (cfg.analytics && cfg.analytics.scriptSrc) src = cfg.analytics.scriptSrc;
} catch (e) {
  console.log('could not parse VERCEL_OBSERVABILITY_CLIENT_CONFIG:', e.message);
}
console.log('analytics scriptSrc:', src);

fs.rmSync('public', { recursive: true, force: true });
fs.mkdirSync(path.join('public', 'assets'), { recursive: true });
const html = fs.readFileSync('index.html', 'utf8').replace(FALLBACK, src);
fs.writeFileSync(path.join('public', 'index.html'), html);
fs.copyFileSync('privacy.html', path.join('public', 'privacy.html'));
for (const f of fs.readdirSync('assets')) fs.copyFileSync(path.join('assets', f), path.join('public', 'assets', f));
