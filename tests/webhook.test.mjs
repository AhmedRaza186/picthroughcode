// Offline test of api/webhook.js: fake Meta webhooks in, recorded Graph API calls out. No network, no Instagram.
//   node tests/webhook.test.mjs
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
Object.assign(process.env, { IG_ACCESS_TOKEN: 'test-token', IG_USER_ID: '1789', APP_SECRET: 'test-secret', VERIFY_TOKEN: 'verify-me' });
const handler = require('../api/webhook.js');

let calls = [];
let follows = false;
let profileFails = false;
globalThis.fetch = async (url, opts) => {
  const u = new URL(url);
  const call = { method: opts.method, path: u.pathname.replace(/^\/v[\d.]+\//, ''), search: u.search, body: opts.body ? JSON.parse(opts.body) : null, auth: opts.headers.Authorization };
  calls.push(call);
  if (call.method === 'GET' && profileFails) return new Response(JSON.stringify({ error: { message: 'User consent is required' } }), { status: 400 });
  if (call.method === 'GET') return new Response(JSON.stringify({ username: 'sara', is_user_follow_business: follows }), { status: 200 });
  return new Response(JSON.stringify({ recipient_id: 'x', message_id: 'm' }), { status: 200 });
};

function call(method, { url = '/api/webhook', body, sign = true } = {}) {
  const raw = Buffer.from(body ? JSON.stringify(body) : '');
  const req = Readable.from(raw.length ? [raw] : []);
  req.method = method; req.url = url;
  req.headers = sign ? { 'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', 'test-secret').update(raw).digest('hex') } : {};
  return new Promise((resolve) => {
    const res = { code: 0, status(c) { this.code = c; return this; }, send(b) { resolve({ code: this.code, body: b }); return this; } };
    handler(req, res);
  });
}
const comment = (text, from = '555') => ({ object: 'instagram', entry: [{ id: '1789', changes: [{ field: 'comments', value: { id: 'c1', text, from: { id: from, username: 'sara' }, media: { id: 'reel1' } } }] }] });
const postback = (payload) => ({ object: 'instagram', entry: [{ id: '1789', messaging: [{ sender: { id: '555' }, recipient: { id: '1789' }, postback: { payload, title: 'x' } }] }] });
const dm = (text) => ({ object: 'instagram', entry: [{ id: '1789', messaging: [{ sender: { id: '555' }, recipient: { id: '1789' }, message: { mid: 'm', text } }] }] });
const sent = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/messages'));
const btns = (c) => c.body.message.attachment.payload.buttons;
let pass = 0;
const test = async (name, fn) => { calls = []; await fn(); pass++; console.log('  ✓', name); };

console.log('webhook.js');
await test('verification GET returns the challenge', async () => {
  const r = await call('GET', { url: '/api/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42', sign: false });
  assert.equal(r.code, 200); assert.equal(r.body, '42');
});
await test('verification with wrong token is refused', async () => {
  const r = await call('GET', { url: '/api/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42', sign: false });
  assert.equal(r.code, 403);
});
await test('unsigned POST is rejected and nothing is sent', async () => {
  const r = await call('POST', { body: comment('LINK'), sign: false });
  assert.equal(r.code, 401); assert.equal(calls.length, 0);
});
await test('comment "LINK pls" -> private reply with a Get-the-link button + public reply', async () => {
  const r = await call('POST', { body: comment('LINK pls 🔥') });
  assert.equal(r.code, 200);
  const m = sent()[0];
  assert.deepEqual(m.body.recipient, { comment_id: 'c1' });
  assert.equal(btns(m)[0].payload, 'LINK|reel1');
  assert.equal(m.path, '1789/messages'); assert.equal(m.auth, 'Bearer test-token');
  assert.ok(calls.some((c) => c.path === 'c1/replies'));
});
await test('DM refused (message requests off) -> public reply asks them to DM "link"', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => (new URL(url).pathname.endsWith('/messages')
    ? (calls.push({ method: 'POST', path: 'x/messages' }), new Response(JSON.stringify({ error: { message: 'not allowed' } }), { status: 400 }))
    : real(url, opts));
  try { await call('POST', { body: comment('code') }); } finally { globalThis.fetch = real; }
  const r = calls.find((c) => c.path === 'c1/replies');
  assert.match(r.body.message, /message requests are off/);
});
await test('DMs only react to "link"/"code", not the broad comment words', async () => {
  await call('POST', { body: dm('please send me your number') });
  assert.equal(calls.length, 0);
});
await test('comment without the keyword is ignored ("linked" does not count)', async () => {
  await call('POST', { body: comment('nice work, linked it to my friend') });
  assert.equal(calls.length, 0);
});
await test('our own comment is ignored', async () => {
  await call('POST', { body: comment('link', '1789') });
  assert.equal(calls.length, 0);
});
await test('tap "Get me the link" while NOT following -> follow-first with 2 buttons', async () => {
  follows = false;
  await call('POST', { body: postback('LINK|reel1') });
  assert.ok(calls[0].search.includes('is_user_follow_business'));
  const b = btns(sent()[0]);
  assert.equal(b[0].type, 'web_url'); assert.ok(b[0].url.includes('the_ahmed__raza'));
  assert.equal(b[1].payload, 'CHECK|reel1');
});
await test('tap "I followed" but still not following -> re-checked, asked again', async () => {
  follows = false;
  await call('POST', { body: postback('CHECK|reel1') });
  assert.match(sent()[0].body.message.attachment.payload.text, /can't see the follow/);
});
await test('tap "I followed" when following -> link + GitHub star message', async () => {
  follows = true;
  await call('POST', { body: postback('CHECK|reel1') });
  const s = sent();
  assert.equal(s.length, 2);
  assert.equal(btns(s[0])[0].url, 'https://picthroughcode.vercel.app');
  assert.equal(btns(s[0])[1].url, 'https://razamun.gumroad.com/l/support');
  assert.match(s[0].body.message.attachment.payload.text, /@sara/);
  assert.equal(btns(s[1])[0].url, 'https://github.com/AhmedRaza186/picthroughcode');
});
await test('profile lookup fails (no consent yet) -> asks for a typed reply', async () => {
  profileFails = true;
  await call('POST', { body: postback('LINK|reel1') });
  profileFails = false;
  assert.match(sent()[0].body.message.text, /Reply "link"/);
});
await test('typed DM "link" runs the same check', async () => {
  follows = true;
  await call('POST', { body: dm('Link') });
  assert.equal(sent().length, 2);
});
await test('unknown postback payload is ignored', async () => {
  await call('POST', { body: postback('SOMETHING_ELSE') });
  assert.equal(calls.length, 0);
});
console.log(`\n${pass} passed`);
