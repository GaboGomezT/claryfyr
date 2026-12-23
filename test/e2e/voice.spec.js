import { toWav } from '../../src/voice/wav.js';
import { arrowTo, expect, test } from './harness.js';

// The page talks to a stand-in for the local model: nothing is downloaded.
const wav = toWav(Float32Array.from({ length: 24000 }, (_, i) => Math.sin(i / 8) * 0.2), 24000);

async function standIn(page, { installed }) {
  const state = { supported: true, installed, total: 401e6, done: 0, downloading: false, error: null, voices: ['F1', 'M1'] };
  const asked = [];
  let downloads = 0;
  await page.route('**/api/voice', (route) => {
    if (state.downloading) {
      state.done += 250e6;
      if (state.done >= state.total) Object.assign(state, { downloading: false, installed: true });
    }
    route.fulfill({ json: state });
  });
  await page.route('**/api/voice/download', (route) => {
    downloads++;
    state.downloading = true;
    route.fulfill({ json: state });
  });
  await page.route('**/api/tts', (route) => {
    asked.push(route.request().postDataJSON());
    route.fulfill({ contentType: 'audio/wav', body: wav });
  });
  return { asked, downloads: () => downloads };
}

test('the download is asked for first, shows progress, then the natural voice reads', async ({ page, review }) => {
  const voice = await standIn(page, { installed: false });
  await review({ env: { CLARYFYR_VOICE: '' } });
  await page.locator('#play').click();
  await expect(page.locator('#voice-ask')).toContainText('401 MB');
  await expect(page.locator('#voice-ask')).toContainText('not sent anywhere');
  await expect(page.locator('#voice-ask')).not.toContainText('null');
  expect(voice.downloads()).toBe(0);
  await page.getByRole('button', { name: 'Download (401 MB)' }).click();
  await expect(page.locator('#voice-ask progress')).toBeVisible();
  await expect(page.locator('#voice-ask')).toContainText('ready');
  expect(voice.downloads()).toBe(1);
  await expect.poll(() => voice.asked.length).toBeGreaterThan(0); // prepared before Listen
});

test('without the download the system voice reads', async ({ page, review }) => {
  await standIn(page, { installed: false });
  await review({ env: { CLARYFYR_VOICE: '' } });
  await page.locator('#play').click();
  await page.getByRole('button', { name: 'Use the system voice' }).click();
  await expect(page.locator('#play')).toHaveText('❚❚ Pause');
  expect(await page.evaluate(() => window.__spoken.length)).toBe(1);
});

test('the natural voice prepares ahead, plays, pauses in place and changes speed without remaking audio', async ({ page, review }) => {
  const voice = await standIn(page, { installed: true });
  await review({ env: { CLARYFYR_VOICE: '' } });
  await arrowTo(page, 'The goal');
  await expect.poll(() => voice.asked.map((a) => a.text)).toContain('The goal');
  const prepared = voice.asked.length;
  await page.keyboard.press(' ');
  await expect(page.locator('#play')).toHaveText('❚❚ Pause');
  await expect(page.locator('.s.current')).toContainText('Each invoice becomes', { timeout: 10_000 });
  await page.keyboard.press(' ');
  await expect(page.locator('#play')).toHaveText('▶ Resume');
  const before = voice.asked.length;
  await page.locator('#rate').selectOption('1.5');
  await page.locator('#play').click();
  await expect(page.locator('#play')).toHaveText('❚❚ Pause');
  expect(voice.asked.length).toBe(before);
  expect(prepared).toBeGreaterThan(0);
  expect(voice.asked.every((a) => a.voice === 'F1' && a.lang === 'en')).toBe(true);
  expect(await page.evaluate(() => window.__spoken.length)).toBe(0); // not the system voice
  await page.locator('#display summary').click();
  await expect(page.locator('#voice optgroup').first()).toHaveAttribute('label', 'Natural (on this computer)');
});

test('deciding while audio is still being made leaves no errors behind', async ({ page, review }) => {
  await standIn(page, { installed: true });
  await page.unroute('**/api/tts');
  const asked = [];
  await page.route('**/api/tts', () => asked.push(1)); // never answered
  const run = await review({ env: { CLARYFYR_VOICE: '' } });
  await page.locator('#play').click();
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  const cancelled = [];
  page.on('requestfailed', (r) => r.url().endsWith('/api/tts') && cancelled.push(r.failure().errorText));
  await page.locator('#notes-open').click();
  await page.locator('#notes-decide').click();
  await page.locator('#decide-body').getByRole('button', { name: 'Approve', exact: true }).click();
  expect(await run.exit).toBe(0);
  expect(cancelled.every((reason) => reason === 'net::ERR_ABORTED')).toBe(true);
});

test('a slow voice is waited for, never asked twice for the same sentence', async ({ page, review }) => {
  await standIn(page, { installed: true });
  await page.unroute('**/api/tts');
  const asked = [];
  const dropped = [];
  await page.route('**/api/tts', async (route) => {
    asked.push(route.request().postDataJSON().text);
    await new Promise((resolve) => setTimeout(resolve, 1500)); // longer than the audio lasts
    await route.fulfill({ contentType: 'audio/wav', body: wav }).catch(() => {});
  });
  page.on('requestfailed', (r) => r.url().endsWith('/api/tts') && dropped.push(r.postDataJSON().text));
  await review({ env: { CLARYFYR_VOICE: '' } });
  await arrowTo(page, 'The goal');
  await page.keyboard.press(' '); // while the first sentence is still being made
  await expect(page.locator('.s.current')).toContainText('The run finishes', { timeout: 20_000 });
  // The first sentence, pending at the press, and the ones after it: each asked
  // for once and never given up. (Screens passed on the way may be dropped.)
  const reading = ['The goal', 'Each invoice becomes an independent job.'];
  for (const text of reading) {
    expect(asked.filter((t) => t === text), text).toHaveLength(1);
    expect(dropped).not.toContain(text);
  }
});
