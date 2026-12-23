import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { startServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { sampleDigest, samplePlan, tempDir } from './helpers.js';

async function start(t, loadDigest = async () => sampleDigest(), extra = {}) {
  const store = createStore(tempDir());
  const server = await startServer({ plan: samplePlan(), name: 'p.md', loadDigest, store, ...extra });
  t.after(() => server.close());
  return { server, store };
}

/** Raw request, so Host and Origin can be forged. */
function call(server, path, { method = 'GET', headers = {}, body, token = server.token } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: server.port,
        path,
        method,
        headers: { ...(token && { 'x-claryfyr-token': token }), ...headers },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

test('the API requires the token and a local Host and Origin', async (t) => {
  const { server } = await start(t);
  assert.equal((await call(server, '/api/session')).status, 200);
  assert.equal((await call(server, '/api/session', { token: null })).status, 401);
  assert.equal((await call(server, '/api/session', { token: 'x'.repeat(32) })).status, 401);
  assert.equal((await call(server, `/api/session?t=${server.token}`, { token: null })).status, 401);
  assert.equal((await call(server, '/api/session', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call(server, '/', { headers: { host: `evil.example:${server.port}` } })).status, 403);
  assert.equal((await call(server, '/api/decide', { method: 'POST', headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call(server, '/api/decide', { method: 'POST', headers: { origin: 'null' } })).status, 403);
});

test('pages carry a strict CSP and only listed files are served', async (t) => {
  const { server } = await start(t);
  const page = await call(server, '/', { token: null });
  assert.match(page.headers['content-security-policy'], /default-src 'none'; script-src 'self';/);
  for (const asset of ['/app.js', '/styles.css', '/layout.js', '/natural.js', '/logo.svg', '/speech.js', '/inline.js', '/repeats.js', '/viewed.js', '/canon.js', '/labels.js', '/notes.js', '/annotate.js', '/changes.js', '/dom.js', '/follow.js', '/margin.js']) {
    assert.equal((await call(server, asset)).status, 200, asset);
  }
  for (const path of ['/../cli.js', '/cli.js', '/%2e%2e/server.js', '/constructor']) {
    assert.equal((await call(server, path)).status, 404, path);
  }
});

test('large and malformed requests are refused', async (t) => {
  const { server } = await start(t);
  const big = await call(server, '/api/state', { method: 'POST', body: JSON.stringify({ x: 'a'.repeat(100_000) }) });
  assert.equal(big.status, 413);
  assert.equal((await call(server, '/api/state', { method: 'POST', body: '{' })).status, 400);
});

test('state is validated and returned on the next run', async (t) => {
  const { server, store } = await start(t);
  await call(server, '/api/state', {
    method: 'POST',
    body: JSON.stringify({ screen: 'card', cardId: 'queue', viewed: ['s-risks.1', 's-risks', 'bogus'], extra: 1 }),
  });
  const again = await startServer({ plan: samplePlan(), name: 'p.md', loadDigest: async () => sampleDigest(), store });
  t.after(() => again.close());
  const session = JSON.parse((await call(again, '/api/session')).body);
  assert.deepEqual(session.state, { screen: 'card', cardId: 'queue', viewed: ['s-risks.1'] });
});

test('the original is served while the digest is pending or failed, and Retry works', async (t) => {
  const attempts = [];
  const { server } = await start(t, () => new Promise((resolve, reject) => attempts.push({ resolve, reject })));
  const session = async () => JSON.parse((await call(server, '/api/session')).body);

  const first = await session();
  assert.equal(first.digest.status, 'pending');
  assert.ok(first.sections.length > 10);

  attempts[0].reject(new Error('model is down'));
  await server.digestSettled;
  assert.deepEqual((await session()).digest, { status: 'error', error: 'model is down' });

  await call(server, '/api/retry', { method: 'POST' });
  attempts[1].resolve(sampleDigest());
  await new Promise(setImmediate);
  assert.equal((await session()).digest.status, 'ready');
});

const post = async (server, path, body) => {
  const reply = await call(server, path, { method: 'POST', body: JSON.stringify(body) });
  return { status: reply.status, ...JSON.parse(reply.body) };
};
const general = (comment) => ({ type: 'general', comment });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('one decision is accepted, however often it is sent', async (t) => {
  const results = [];
  const { server } = await start(t, undefined, { onDecision: (r) => results.push(r) });
  const send = () => post(server, '/api/decide', { decision: 'approve', seen: 0 });
  const replies = await Promise.all([send(), send(), send()]);
  await settle();
  assert.deepEqual(replies.map((r) => r.ok).sort(), [false, false, true]);
  assert.equal(replies.find((r) => !r.ok).decision, 'approve');
  assert.deepEqual(results, [{ decision: 'approve', annotations: [], changed: false }]);
  assert.equal((await post(server, '/api/notes/add', general('late'))).reason, 'decided');
});

test('a decision cannot silently drop or ignore notes', async (t) => {
  const results = [];
  let changed = false;
  const { server } = await start(t, undefined, { onDecision: (r) => results.push(r), isChanged: () => changed });
  const decide = (body) => post(server, '/api/decide', body);

  assert.match((await decide({ decision: 'changes', seen: 0 })).error, /add a note/);
  assert.match((await decide({ decision: 'notes', seen: 0 })).error, /add a note/);
  assert.match((await decide({ decision: 'maybe', seen: 0 })).error, /unknown/);

  const { version } = await post(server, '/api/notes/add', general('fix this'));
  // Another tab that hasn't seen the note cannot decide.
  assert.equal((await decide({ decision: 'approve', seen: 0 })).reason, 'stale');
  const first = await decide({ decision: 'approve', seen: version });
  assert.deepEqual([first.reason, first.count], ['unsent', 1]);

  const typing = (comment, seq) => post(server, '/api/notes/editing', { key: 'k', editing: { type: 'general', comment, seq } });
  await typing('half', 1);
  // The confirmation was for one note; there are now two things to lose.
  const second = await decide({ decision: 'approve', seen: version, confirm: first.token });
  assert.deepEqual([second.reason, second.count], ['unsent', 2]);
  await typing('half a thought', 2);
  assert.equal((await decide({ decision: 'approve', seen: version, confirm: second.token })).reason, 'unsent');

  const { token } = await decide({ decision: 'changes', seen: version });
  changed = true;
  assert.equal((await decide({ decision: 'changes', seen: version, confirm: token })).reason, 'changed');
  assert.equal((await decide({ decision: 'changes', seen: version, confirm: token, acknowledgeChange: true })).ok, true);
  await settle();
  assert.equal(results.length, 1);
  assert.equal(results[0].changed, true);
  assert.equal(results[0].annotations[0].comment, 'fix this');
});

test('drafts survive a restart; a plain approval ends them', async (t) => {
  const { server, store } = await start(t);
  await post(server, '/api/notes/add', general('kept'));
  const again = async () => {
    const next = await startServer({ plan: samplePlan(), name: 'p.md', loadDigest: async () => sampleDigest(), store });
    t.after(() => next.close());
    return next;
  };
  const second = await again();
  const session = JSON.parse((await call(second, '/api/session')).body);
  assert.equal(session.notes.annotations[0].comment, 'kept');
  const approve = { decision: 'approve', seen: session.notes.version };
  const { token } = await post(second, '/api/decide', approve);
  await post(second, '/api/decide', { ...approve, confirm: token });
  const third = await again();
  assert.deepEqual(JSON.parse((await call(third, '/api/notes')).body).annotations, []);
});

test('decisions and notes work without a summary', async (t) => {
  const results = [];
  const { server } = await start(t, async () => Promise.reject(new Error('down')), { onDecision: (r) => results.push(r) });
  await server.digestSettled;
  const added = await post(server, '/api/notes/add', general('x'));
  assert.equal((await post(server, '/api/decide', { decision: 'changes', seen: added.version })).ok, true);
  await settle();
  assert.equal(results[0].decision, 'changes');
});

test('large selections are accepted for notes only', async (t) => {
  const { server } = await start(t);
  const big = { type: 'general', comment: 'a'.repeat(100_000) };
  assert.equal((await post(server, '/api/notes/add', big)).status, 200);
  assert.equal((await call(server, '/api/decide', { method: 'POST', body: JSON.stringify(big) })).status, 413);
});

const restart = async (t, store, extra) => {
  const server = await startServer({ plan: samplePlan(), name: 'p.md', loadDigest: async () => sampleDigest(), store, ...extra });
  t.after(() => server.close());
  return server;
};
const notesOf = async (server) => JSON.parse((await call(server, '/api/notes')).body).annotations;

test('plans with the same text keep separate notes per file or id', async (t) => {
  const store = createStore(tempDir());
  const first = await restart(t, store, { reviewKey: 'file:/a.md' });
  await post(first, '/api/notes/add', general('for a'));
  assert.equal((await notesOf(await restart(t, store, { reviewKey: 'file:/b.md' }))).length, 0);
  assert.equal((await notesOf(await restart(t, store, { reviewKey: 'id:a' }))).length, 0);
  assert.equal((await notesOf(await restart(t, store))).length, 0);
  assert.equal((await notesOf(await restart(t, store, { reviewKey: 'file:/a.md' }))).length, 1);
});

test('notes already sent are kept, and must be kept or cleared before a decision', async (t) => {
  const store = createStore(tempDir());
  const key = { reviewKey: 'id:x' };
  const first = await restart(t, store, key);
  const { version } = await post(first, '/api/notes/add', general('one'));
  await post(first, '/api/decide', { decision: 'changes', seen: version });

  const second = await restart(t, store, key);
  const [sent] = await notesOf(second);
  assert.equal(sent.sent, true);
  const added = await post(second, '/api/notes/add', general('two'));
  for (const decision of ['approve', 'notes', 'changes']) {
    const reply = await post(second, '/api/decide', { decision, seen: added.version });
    assert.deepEqual([reply.reason, reply.count], ['sent', 1], decision);
  }
  assert.equal((await notesOf(second)).length, 2);

  const kept = await post(second, '/api/notes/sent', { keep: true });
  assert.deepEqual(kept.annotations.map((a) => [a.comment, Boolean(a.sent)]), [['one', false], ['two', false]]);
  await post(second, '/api/decide', { decision: 'notes', seen: kept.version });

  const third = await restart(t, store, key);
  assert.equal((await post(third, '/api/notes/sent', { keep: false })).annotations.length, 0);
});

test('the natural voice is offered, downloaded only on request, and speaks over the API', async (t) => {
  const asked = [];
  let ready = false;
  const voice = {
    state: () => ({ installed: ready, total: 10, done: 0, downloading: false, error: null, voices: ['F1'] }),
    download: () => (ready = true),
    warm: () => {},
    speak: async (request) => (asked.push(request), Buffer.from('RIFFdata')),
  };
  const { server } = await start(t, undefined, { voice });
  const speak = () => call(server, '/api/tts', { method: 'POST', body: JSON.stringify({ text: 'Hi.', lang: 'en', voice: 'F1' }) });
  assert.equal(JSON.parse((await call(server, '/api/voice')).body).installed, false);
  assert.equal((await speak()).status, 400);
  assert.equal((await call(server, '/api/voice/download', { method: 'POST', token: null })).status, 401);
  await call(server, '/api/voice/download', { method: 'POST' });
  const audio = await speak();
  assert.deepEqual([audio.status, audio.headers['content-type'], audio.body], [200, 'audio/wav', 'RIFFdata']);
  assert.deepEqual(asked, [{ text: 'Hi.', lang: 'en', voice: 'F1' }]);

  const off = await start(t);
  assert.equal(JSON.parse((await call(off.server, '/api/voice')).body).supported, false);
});
