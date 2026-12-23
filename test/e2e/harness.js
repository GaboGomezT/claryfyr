import { test as base, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../helpers.js';

const cli = fileURLToPath(new URL('../../src/cli.js', import.meta.url));
const planFile = fileURLToPath(new URL('../fixtures/sample-plan.md', import.meta.url));
const digestFile = fileURLToPath(new URL('../fixtures/sample-digest.json', import.meta.url));

/** A speechSynthesis stand-in: utterances finish only when the test says so. */
function fakeSpeech() {
  const spoken = [];
  window.__spoken = spoken;
  window.__finish = () => spoken.at(-1).onend();
  window.__cancels = 0;
  const voices = [{ name: 'Test voice', lang: 'en-US', localService: true, default: true }];
  Object.defineProperty(window, 'speechSynthesis', {
    value: {
      getVoices: () => voices,
      speak: (u) => spoken.push(u),
      cancel: () => window.__cancels++,
      addEventListener: () => {},
    },
  });
  window.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
    }
  };
}

/**
 * `review()` starts the CLI and opens its page. Every test also checks for
 * console errors and requests to other hosts.
 */
const test = base.extend({
  home: async ({}, use) => use(tempDir()),
  review: async ({ page, home }, use) => {
    const children = [];
    const problems = [];
    // A test may stop the CLI while its page is still asking for news.
    page.on('console', (m) => m.type() === 'error' && !m.text().includes('ERR_CONNECTION_REFUSED') && problems.push(m.text()));
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('dialog', (d) => problems.push(`dialog: ${d.message()}`));
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (url.protocol !== 'data:' && url.hostname !== '127.0.0.1') problems.push(`request to ${r.url()}`);
    });
    await page.addInitScript(fakeSpeech);

    await use(async ({ plan = planFile, digest = digestFile, env = {}, args = [] } = {}) => {
      const extra = digest ? ['--digest', digest] : [];
      const child = spawn(process.execPath, [cli, plan, '--no-open', ...extra, ...args], {
        env: { ...process.env, CLARYFYR_HOME: home, CLARYFYR_AGENT: 'pi', CLARYFYR_VOICE: 'system', ...env },
      });
      children.push(child);
      const run = { child, stdout: '', stderr: '' };
      run.exit = new Promise((resolve) => child.on('close', resolve));
      child.stdout.on('data', (d) => (run.stdout += d));
      run.url = await new Promise((resolve, reject) => {
        child.stderr.on('data', (d) => {
          run.stderr += d;
          const match = /(http:\/\/\S+)/.exec(run.stderr);
          if (match) resolve(match[1]);
        });
        child.on('close', () => reject(new Error(run.stderr)));
      });
      await page.goto(run.url);
      await expect(page.locator('#screen')).not.toHaveText('Loading…');
      return run;
    });

    for (const child of children) child.kill('SIGKILL');
    expect(problems).toEqual([]);
  },
});

const title = (page) => page.locator('h2.screen-title');
/** Press → until the card with this title is shown. */
async function arrowTo(page, name) {
  for (let i = 0; i < 30; i++) {
    if ((await title(page).textContent()) === name) return;
    await page.keyboard.press('ArrowRight');
  }
  throw new Error(`never reached "${name}"`);
}

export const fixtures = { plan: planFile, digest: digestFile };
export { arrowTo, expect, test, title };
