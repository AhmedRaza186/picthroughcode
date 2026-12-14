// Instagram comment -> DM automation for PicThroughCode. Rule-based, no AI.
//
// Flow: someone comments a keyword on a configured reel -> private DM with a "Get me the link" button ->
// on tap we ask Instagram whether they follow the account -> yes: send the link + a GitHub star message,
// no: "follow first" with [Let me follow] [I followed]; "I followed" re-checks, so it can't be faked.
//
// Env (Vercel project settings): IG_ACCESS_TOKEN, IG_USER_ID, APP_SECRET, VERIFY_TOKEN,
// optional GRAPH_HOST (picked from the token type when unset), GRAPH_VERSION (default v27.0).
// Reels, keywords and message texts live in automation.json ("*" = any reel).
const crypto = require('crypto');
const CFG = require('../automation.json');

const env = () => ({
  token: process.env.IG_ACCESS_TOKEN,
  igId: process.env.IG_USER_ID,
  secret: process.env.APP_SECRET,
  verify: process.env.VERIFY_TOKEN,
  // Instagram-login tokens ("IG…") live on graph.instagram.com, Facebook/system-user tokens on graph.facebook.com
  host: process.env.GRAPH_HOST || (/^IG/.test(process.env.IG_ACCESS_TOKEN || '') ? 'graph.instagram.com' : 'graph.facebook.com'),
  ver: process.env.GRAPH_VERSION || 'v27.0',
});

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Meta signs every webhook POST with the app secret; reject anything else
function validSignature(raw, header, secret) {
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(raw).digest();
  const got = Buffer.from(header.slice(7), 'hex');
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

async function graph(method, path, body) {
  const e = env();
  const res = await fetch(`https://${e.host}/${e.ver}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${e.token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) console.error('graph error', method, path.split('?')[0], res.status, JSON.stringify(data.error || data));
  return { ok: res.ok, data };
}

const fill = (s, vars) => String(s || '').replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? vars[k] : ''));
const postback = (title, payload) => ({ type: 'postback', title, payload });
const webUrl = (title, url) => ({ type: 'web_url', title, url });
const buttons = (text, btns) => ({ attachment: { type: 'template', payload: { template_type: 'button', text, buttons: btns } } });
const send = (recipient, message) => graph('POST', `${env().igId}/messages`, { recipient, message });

function reelFor(mediaId) {
  const reels = CFG.reels || {};
  return reels[mediaId] || reels['*'] || null;
}
function messagesFor(reel) {
  return { ...CFG.messages, ...((reel && reel.messages) || {}) };
}
// whole-word match; repeated letters are collapsed first so "linkkk", "codeee", "plzzz" still count
const norm = (s) => String(s || '').toLowerCase().replace(/(.)\1+/gu, '$1');
function matches(text, keywords) {
  const t = norm(text);
  return (keywords || []).some((k) => new RegExp(`(^|[^a-z0-9])${norm(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'u').test(t));
}

async function onComment(v) {
  const e = env();
  const mediaId = v.media && v.media.id;
  const reel = reelFor(mediaId);
  if (!reel || !v.id) return;
  if (v.from && v.from.id === e.igId) return; // our own replies
  if (!matches(v.text, reel.keywords || CFG.keywords)) return;
  const M = messagesFor(reel);
  const vars = { profile: CFG.profile };
  const dm = await send({ comment_id: v.id }, buttons(fill(M.first, vars), [postback(M.firstButton, `LINK|${mediaId || '*'}`)]));
  // DM refused (usually: their message requests are closed) -> ask them to message us; a chat they start always works
  const reply = dm.ok ? M.publicReply : M.dmFailedReply;
  if (reply) await graph('POST', `${v.id}/replies`, { message: fill(reply, vars) });
}

async function onPostback(senderId, payload) {
  const [kind, mediaId] = String(payload || '').split('|');
  if (kind !== 'LINK' && kind !== 'CHECK') return;
  const reel = reelFor(mediaId);
  if (!reel) return;
  const M = messagesFor(reel);
  const profile = await graph('GET', `${senderId}?fields=username,is_user_follow_business`);
  const vars = { profile: CFG.profile, username: (profile.data && profile.data.username) || 'there' };
  if (!profile.ok) {
    // usually "user consent required": a typed reply gives consent, then the check works
    await send({ id: senderId }, { text: fill(M.lookupFailed, vars) });
    return;
  }
  if (profile.data.is_user_follow_business === true) {
    const linkBtns = [webUrl(M.linkButton, reel.link)];
    if (CFG.support && M.supportButton) linkBtns.push(webUrl(M.supportButton, CFG.support));
    await send({ id: senderId }, buttons(fill(M.link, vars), linkBtns));
    if (M.star && CFG.github) await send({ id: senderId }, buttons(fill(M.star, vars), [webUrl(M.starButton, CFG.github)]));
    return;
  }
  const text = kind === 'CHECK' ? M.stillNotFollowing : M.followFirst;
  await send({ id: senderId }, buttons(fill(text, vars), [
    webUrl(M.followButton, `https://www.instagram.com/${CFG.profile}/`),
    postback(M.followedButton, `CHECK|${mediaId || '*'}`),
  ]));
}

// Backfill: keyword comments that arrived before the bot (or a keyword) existed never got a DM.
// GET /api/webhook?backfill=1&key=<ADMIN_KEY>[&user=<username>][&all=1][&send=1]  (dry run unless send=1;
// all=1 also lists non-keyword comments for debugging, but only keyword comments are ever sent)
// Only comments with no reply from our account yet; Instagram allows private replies for 7 days.
function adminOk(key) {
  const want = process.env.ADMIN_KEY;
  if (!want || !key) return false;
  const a = Buffer.from(String(key)), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function backfill(q) {
  const e = env();
  const user = (q.get('user') || '').toLowerCase().replace(/^@/, '');
  const media = await graph('GET', `${e.igId}/media?fields=id,timestamp&limit=10`);
  if (!media.ok) return { error: 'media lookup failed' };
  const out = [];
  for (const m of media.data.data || []) {
    const c = await graph('GET', `${m.id}/comments?fields=id,text,username,timestamp,from,replies{from}&limit=100`);
    for (const x of (c.data && c.data.data) || []) {
      const who = x.username || (x.from && x.from.username) || '';
      if ((x.from && x.from.id) === e.igId) continue;
      if (user && who.toLowerCase() !== user) continue;
      const reel = reelFor(m.id);
      const hit = !!reel && matches(x.text, reel.keywords || CFG.keywords);
      if (!hit && q.get('all') !== '1') continue;
      const replied = ((x.replies && x.replies.data) || []).some((r) => r.from && r.from.id === e.igId);
      const row = { media: m.id, comment: x.id, user: who, at: x.timestamp, replied, match: hit };
      if (q.get('all') === '1') row.text = String(x.text || '').slice(0, 60);
      if (hit && !replied && q.get('send') === '1') {
        await onComment({ id: x.id, text: x.text, media: { id: m.id }, from: x.from });
        row.sent = true;
      }
      out.push(row);
    }
  }
  return { comments: out };
}

module.exports = async (req, res) => {
  const e = env();
  if (req.method === 'GET') {
    const bq = new URL(req.url, 'http://localhost').searchParams;
    if (bq.get('backfill') === '1') {
      if (!adminOk(bq.get('key'))) return res.status(403).send('forbidden');
      return res.status(200).json(await backfill(bq));
    }
    // one-time webhook verification from the Meta dashboard
    const q = new URL(req.url, 'http://localhost').searchParams;
    if (q.get('hub.mode') === 'subscribe' && e.verify && q.get('hub.verify_token') === e.verify) {
      return res.status(200).send(q.get('hub.challenge'));
    }
    return res.status(403).send('forbidden');
  }
  if (req.method !== 'POST') return res.status(405).send('method not allowed');

  const raw = await readRaw(req);
  if (!validSignature(raw, req.headers['x-hub-signature-256'], e.secret)) return res.status(401).send('bad signature');
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch (err) { return res.status(400).send('bad json'); }

  const jobs = [];
  // event kinds only (no text, no tokens) so the Vercel logs show what Meta delivered
  console.log('webhook', body.object, (body.entry || []).map((en) => [
    ...(en.changes || []).map((c) => c.field),
    ...(en.messaging || []).map((m) => (m.postback ? 'postback' : m.message && m.message.is_echo ? 'echo' : 'message')),
  ].join(',')).join(' | '));
  for (const entry of body.entry || []) {
    for (const ch of entry.changes || []) {
      if (ch.field === 'comments' && ch.value) jobs.push(onComment(ch.value));
    }
    for (const m of entry.messaging || []) {
      const sid = m.sender && m.sender.id;
      if (!sid || sid === e.igId || (m.message && m.message.is_echo)) continue;
      if (m.postback && m.postback.payload) jobs.push(onPostback(sid, m.postback.payload));
      else if (m.message && m.message.quick_reply) jobs.push(onPostback(sid, m.message.quick_reply.payload));
      else if (m.message && matches(m.message.text, CFG.dmKeywords || CFG.keywords)) jobs.push(onPostback(sid, `LINK|${CFG.dmDefaultReel || '*'}`));
    }
  }
  const results = await Promise.allSettled(jobs);
  results.filter((r) => r.status === 'rejected').forEach((r) => console.error('job failed', r.reason));
  return res.status(200).send('EVENT_RECEIVED');
};

module.exports._internal = { matches, validSignature, reelFor };
