import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderSections } from './render.js';
import { planHash } from './parse.js';
import { buildView } from './view.js';
import { BadRequest, createAnchorer, createNotes } from './annotations.js';
import { DECISIONS } from './feedback.js';
import { compareWithHistory, createHistory } from './revisions.js';

const MAX_BODY = 64 * 1024;
const MAX_NOTE_BODY = 1024 * 1024; // a selection can be the whole plan
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src blob:", // sentences from the local voice
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const client = (name) => fileURLToPath(new URL(`./client/${name}`, import.meta.url));
const JS = 'text/javascript; charset=utf-8';

function assets() {
  const files = {
    '/': [client('index.html'), 'text/html; charset=utf-8'],
    '/styles.css': [client('styles.css'), 'text/css; charset=utf-8'],
    '/logo.svg': [fileURLToPath(new URL('../assets/logo.svg', import.meta.url)), 'image/svg+xml'],
  };
  const scripts = ['app.js', 'sentences.js', 'speech.js', 'bionic.js', 'diagram.js', 'inline.js', 'repeats.js', 'viewed.js', 'canon.js', 'labels.js', 'notes.js', 'annotate.js', 'changes.js', 'dom.js', 'follow.js', 'margin.js', 'layout.js', 'natural.js'];
  for (const name of scripts) {
    files[`/${name}`] = [client(name), JS];
  }
  return files;
}

const SCREENS = new Set(['original', 'warmup', 'map', 'card', 'decide', 'changes']);
const clip = (value, max) => (typeof value === 'string' ? value.slice(0, max) : undefined);

/**
 * Serve one review on 127.0.0.1. `loadDigest(signal)` resolves to a valid
 * digest; `onDecision` is called once, with the reader's decision. `reviewKey`
 * names the review across versions; `isChanged()` says whether the file has
 * changed on disk since it was read.
 */
export async function startServer({ plan, name, loadDigest, store, voice = null, port = 0, reviewKey = null, isChanged = () => false, onDecision, log = () => {} }) {
  const token = randomBytes(24).toString('base64url');
  const sections = renderSections(plan);
  const blockIds = new Set(sections.flatMap((s) => s.blocks.map((b) => b.id)));
  const stateName = `state/${plan.hash}.json`;
  const files = assets();
  const abort = new AbortController();
  let digest = { status: 'pending' };
  const history = createHistory({ store, key: reviewKey, plan });
  const revisions = compareWithHistory(plan, history.read());
  const anchor = createAnchorer(plan, sections, () => digest.view);
  // Two plans with the same text are still two reviews, each with its own notes.
  const notesHash = reviewKey ? planHash(JSON.stringify([reviewKey, plan.hash])) : plan.hash;
  const notes = createNotes({ store, hash: notesHash, anchor, onChange: (annotations) => history.unsent(annotations) });
  let decided = null;

  async function runDigest() {
    digest = { status: 'pending' };
    try {
      const result = await loadDigest(abort.signal);
      digest = { status: 'ready', view: buildView(plan, result, log) };
      log('The guided view is ready.');
    } catch (error) {
      if (abort.signal.aborted) return;
      digest = { status: 'error', error: error.message };
      log(`Could not build the guided view: ${error.message}`);
    }
  }

  function sanitizeState(body) {
    return {
      screen: SCREENS.has(body.screen) ? body.screen : 'original',
      cardId: clip(body.cardId, 40),
      viewed: Array.isArray(body.viewed) ? [...new Set(body.viewed.filter((id) => blockIds.has(id)))] : [],
    };
  }

  function sanitizeSettings(body) {
    return {
      bionic: body.bionic === true,
      focus: body.focus === true,
      autoAdvance: body.autoAdvance === true,
      noNatural: body.noNatural === true,
      theme: ['light', 'dark'].includes(body.theme) ? body.theme : 'auto',
      rate: Number.isFinite(body.rate) ? Math.min(2, Math.max(0.5, body.rate)) : 1,
      voice: clip(body.voice, 200),
    };
  }

  // An expected refusal, not an HTTP error: browsers log those to the console.
  const conflict = (reason, extra) => ({ status: 200, body: { ok: false, error: reason, reason, ...extra } });

  /** The first acceptable decision wins; nothing the reader hasn't seen is dropped silently. */
  function decide({ decision, seen, confirm, acknowledgeChange }) {
    if (decided) return conflict('decided', { decision: decided });
    if (!Object.hasOwn(DECISIONS, decision)) throw new BadRequest('unknown decision');
    const { version, draftVersion, annotations } = notes.get();
    if (seen !== version) return conflict('stale', {});
    if (decision !== 'approve' && !annotations.length) throw new BadRequest('add a note or a general comment first');
    const resent = notes.alreadySent().length;
    if (resent) return conflict('sent', { count: resent });
    const unfinished = notes.unfinished().length;
    const dropped = (decision === 'approve' ? annotations.length : 0) + unfinished;
    // A confirmation covers exactly the notes and typing that were counted.
    const token = `${version}:${draftVersion}`;
    if (dropped && confirm !== token) return conflict('unsent', { count: dropped, unfinished, version, token });
    const changed = isChanged();
    if (changed && acknowledgeChange !== true) return conflict('changed', { version });

    const sent = decision === 'approve' ? [] : annotations;
    history.decided(DECISIONS[decision], sent);
    // Sent notes stay for a rerun of the same text, in case the output was lost;
    // a plain approval ends them.
    if (decision === 'approve') notes.clear();
    else notes.markSent();
    decided = decision;
    return { status: 200, body: { ok: true, decision }, result: { decision, annotations: sent, changed } };
  }

  const notesOp = (op) => (body) => {
    if (decided) return conflict('decided', { decision: decided });
    notes[op](body);
    return { status: 200, body: notes.get() };
  };

  const ok = (body) => ({ status: 200, body });

  const api = {
    'GET /api/session': () => ok({
      name,
      notes: notes.get(),
      revisions,
      changed: isChanged(),
      sections: sections.map(({ id, heading, level, startLine, endLine, html, blocks, headingAnchor }) => ({
        id,
        heading,
        level,
        startLine,
        endLine,
        html,
        blocks: blocks.map(({ source, ...block }) => block),
        headingId: headingAnchor?.id,
      })),
      digest,
      state: store.read(stateName),
      settings: store.read('settings.json'),
    }),
    'GET /api/digest': () => ok(digest),
    'GET /api/voice': async () => {
      await voice?.ready?.();
      return ok({ supported: Boolean(voice), ...voice?.state() });
    },
    // Only ever called after the reader agreed to the download in the page.
    'POST /api/voice/download': () => {
      if (!voice) throw new BadRequest('the natural voice is turned off');
      voice.download();
      return ok({ supported: true, ...voice.state() });
    },
    'POST /api/tts': async (body, signal) => {
      await voice?.ready?.();
      if (!voice?.state().installed) throw new BadRequest('the natural voice is not installed');
      const wav = await voice.speak({ text: body.text, lang: body.lang, voice: body.voice }, signal);
      return { status: 200, body: wav, type: 'audio/wav' };
    },
    'GET /api/status': () => ok({ changed: isChanged(), version: notes.get().version, decided }),
    'GET /api/notes': () => ok(notes.get()),
    'POST /api/retry': () => {
      if (digest.status === 'error') runDigest();
      return ok(digest);
    },
    'POST /api/state': (body) => {
      store.write(stateName, sanitizeState(body));
      return ok({ ok: true });
    },
    'POST /api/settings': (body) => {
      store.write('settings.json', sanitizeSettings(body));
      return ok({ ok: true });
    },
    'POST /api/notes/add': notesOp('add'),
    'POST /api/notes/update': notesOp('update'),
    'POST /api/notes/remove': notesOp('remove'),
    'POST /api/notes/editing': notesOp('editing'),
    'POST /api/notes/sent': notesOp('resolveSent'),
    'POST /api/decide': decide,
  };

  let hosts = [];

  function send(res, status, body, type = 'application/json; charset=utf-8') {
    res.writeHead(status, {
      'Content-Type': type,
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store',
    });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  }

  const validToken = (given) => {
    const a = Buffer.from(String(given ?? ''));
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let tooLarge = Number(req.headers['content-length']) > limit;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) tooLarge = true;
        if (!tooLarge) chunks.push(chunk);
      });
      req.on('end', () => {
        if (tooLarge) return reject(Object.assign(new Error('request too large'), { status: 413 }));
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          resolve(value && typeof value === 'object' ? value : {});
        } catch {
          reject(Object.assign(new Error('invalid JSON'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  async function handle(req, res) {
    const { host, origin } = req.headers;
    if (!hosts.includes(host)) return send(res, 403, { error: 'forbidden host' });
    if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`)) {
      return send(res, 403, { error: 'forbidden origin' });
    }
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname.startsWith('/api/')) {
      if (!validToken(req.headers['x-claryfyr-token'])) return send(res, 401, { error: 'missing or wrong token' });
      const route = `${req.method} ${pathname}`;
      if (!Object.hasOwn(api, route)) return send(res, 404, { error: 'not found' });
      const limit = pathname.startsWith('/api/notes/') ? MAX_NOTE_BODY : MAX_BODY;
      const body = req.method === 'POST' ? await readBody(req, limit) : undefined;
      // A request the page gave up on withdraws its work.
      const gone = new AbortController();
      res.once('close', () => gone.abort());
      const reply = await api[route](body, gone.signal);
      if (gone.signal.aborted && !reply.result) return;
      // Report the decision once the page has its answer (or has gone away).
      if (reply.result) res.once('close', () => onDecision?.(reply.result));
      send(res, reply.status, reply.body, reply.type);
      return;
    }

    if (req.method !== 'GET' || !Object.hasOwn(files, pathname)) return send(res, 404, { error: 'not found' });
    const [path, type] = files[pathname];
    send(res, 200, readFileSync(path), type);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.destroyed) return;
      log(`Request failed: ${error.message}`);
      if (!res.headersSent) send(res, error.status || 500, { error: error.message });
      else res.end();
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actual = server.address().port;
  hosts = [`127.0.0.1:${actual}`, `localhost:${actual}`];
  voice?.warm();
  const done = runDigest();

  return {
    port: actual,
    token,
    url: `http://127.0.0.1:${actual}/?t=${token}`,
    digestSettled: done,
    close() {
      abort.abort();
      return new Promise((resolve) => {
        // Let requests already on their way be answered, so the page sees no errors.
        setTimeout(() => {
          server.close(() => resolve());
          server.closeAllConnections();
        }, decided ? 250 : 0);
      });
    },
  };
}
