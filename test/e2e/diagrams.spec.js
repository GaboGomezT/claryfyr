import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arrowTo, expect, fixtures, test } from './harness.js';

const block = 's-split-rendering-from-sending.1';
const step = (caption, parts, links = []) => ({ caption, parts, links, sourceIds: [block] });
const parts = (...labels) => labels.map((label, i) => ({ id: `p${i}`, label }));
const link = (from, to, label) => ({ from: `p${from}`, to: `p${to}`, ...(label && { label }) });

const DIAGRAMS = {
  flow: {
    parts: parts('Scheduler', 'Job queue', 'Four worker processes', 'Object storage', 'Email provider', 'Morning alert'),
    links: [link(0, 1, 'one per account'), link(1, 2, 'claim'), link(2, 3, 'store PDF'), link(3, 4, 'send'), link(4, 1, 'retry after 1, 5, 25 min'), link(2, 5, 'mark failed')],
    steps: [step('The scheduler queues one job per account.', [], [0]), step('A worker claims a job and stores the PDF.', [], [1, 2]), step('The email is sent.', [], [3]), step('A failed send goes back to the queue, or to the alert.', [], [4, 5])],
  },
  sequence: {
    parts: parts('Worker', 'Database', 'Storage', 'Provider'),
    links: [link(0, 1, 'claim a job'), link(0, 2, 'save the PDF'), link(0, 3, 'send with the job id'), link(3, 0, 'message id'), link(0, 1, 'record the message id'), link(0, 0, 'wait')],
    steps: [step('The worker takes a job.', [], [0]), step('It saves the PDF, then sends.', [], [1, 2]), step('The provider answers with an id.', [], [3, 4])],
  },
  states: {
    parts: parts('Queued', 'Claimed', 'Rendered', 'Sent', 'Failed'),
    links: [link(0, 1, 'claim'), link(1, 2, 'render'), link(2, 3, 'send'), link(1, 0, 'retry'), link(2, 4, 'third failure')],
    steps: [step('A job starts queued.', ['p0']), step('It is claimed and rendered.', [], [0, 1]), step('Then sent, or retried, or failed.', [], [2, 3, 4])],
  },
  before_after: {
    parts: [...parts('One cron process', 'Render and send everything', 'Nothing records progress').map((p) => ({ ...p, side: 'before' })), ...parts('x', 'y', 'z', 'Enqueue jobs', 'Workers take one each', 'Each job records its state').slice(3).map((p) => ({ ...p, side: 'after' }))],
    links: [link(0, 1), link(1, 2), link(3, 4), link(4, 5)],
    steps: [step('Today one process does it all.', ['p0', 'p1', 'p2']), step('Afterwards each account is its own job.', ['p3', 'p4', 'p5'])],
  },
  timeline: {
    parts: parts('6 January: work starts', 'Three weeks of work', 'One cycle in shadow mode', 'Switch sending to the workers', 'Two weeks later: remove the old task'),
    links: [],
    steps: [step('Work starts in January.', ['p0', 'p1']), step('Then a cycle without sending.', ['p2']), step('Finally the switch.', ['p3', 'p4'])],
  },
};

function diagramDigest(dir, kind) {
  const digest = JSON.parse(readFileSync(fixtures.digest, 'utf8'));
  digest.cards.find((c) => c.id === 'stages').diagram = { kind, title: `A ${kind} diagram`, reason: 'test', ...DIAGRAMS[kind] };
  const path = join(dir, `${kind}.json`);
  writeFileSync(path, JSON.stringify(digest));
  return path;
}

/** Pairs of boxes or labels that overlap on screen. */
const overlaps = (page) =>
  page.evaluate(() => {
    const rects = [...document.querySelectorAll('.figure .part rect, .figure .link-label')].map((e) => e.getBoundingClientRect());
    return rects.flatMap((a, i) => rects.slice(i + 1).filter((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)).length;
  });

for (const kind of Object.keys(DIAGRAMS)) {
  test(`a ${kind} diagram is drawn without overlaps, wide and narrow, and steps through`, async ({ page, review, home }) => {
    await review({ digest: diagramDigest(home, kind) });
    await arrowTo(page, 'Render, then send');
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator('.figure .part').first()).toBeVisible();
      await page.waitForTimeout(200);
      expect(await overlaps(page), `${width}px`).toBe(0);
      // Every link label of this kind is on screen.
      const wanted = DIAGRAMS[kind].links.filter((l) => l.label).length;
      await expect(page.locator('.figure .link-label')).toHaveCount(wanted);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    const caption = page.locator('.captions p.on');
    const { steps } = DIAGRAMS[kind];
    await page.getByRole('button', { name: '‹ Step back' }).click();
    for (let i = 0; i < steps.length; i++) await page.getByRole('button', { name: '‹ Step back' }).click();
    await expect(caption).toHaveText(steps[0].caption);
    await expect(page.locator('.step-count')).toHaveText(`1 of ${steps.length}`);
    await page.getByRole('button', { name: 'Next step ›' }).click();
    await expect(caption).toHaveText(steps[1].caption);
    await expect(page.locator('.figure .part.on').first()).toBeVisible();
  });
}

test('steps play once on first sight, then in time with the captions being read', async ({ page, review, home }) => {
  await review({ digest: diagramDigest(home, 'flow') });
  await arrowTo(page, 'Render, then send');
  await page.locator('.figure .canvas').scrollIntoViewIfNeeded();
  await expect(page.locator('.figure .dot').first()).toBeAttached();
  await expect(page.locator('.step-count')).toHaveText('4 of 4', { timeout: 15_000 });

  await page.keyboard.press(' ');
  for (let i = 0; i < 12; i++) {
    const said = await page.evaluate(() => window.__spoken.at(-1).text);
    const at = DIAGRAMS.flow.steps.findIndex((s) => s.caption === said);
    if (at >= 0) await expect(page.locator('.step-count')).toHaveText(`${at + 1} of 4`);
    if ((await page.locator('#play').textContent()) === '▶ Listen') break;
    await page.evaluate(() => window.__finish());
  }
  const spoken = await page.evaluate(() => window.__spoken.map((u) => u.text));
  for (const { caption } of DIAGRAMS.flow.steps) expect(spoken).toContain(caption);
});

test('with reduced motion steps change without movement or autoplay', async ({ page, review, home }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await review({ digest: diagramDigest(home, 'flow') });
  await arrowTo(page, 'Render, then send');
  await page.locator('.figure .canvas').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2800);
  await expect(page.locator('.step-count')).toHaveText('1 of 4');
  await page.getByRole('button', { name: 'Next step ›' }).click();
  await expect(page.locator('.figure .wire.on')).not.toHaveCount(0);
  await expect(page.locator('.figure .dot')).toHaveCount(0);
});

test('parts and captions of a card diagram can be annotated', async ({ page, review, home }) => {
  const run = await review({ digest: diagramDigest(home, 'states') });
  await arrowTo(page, 'Render, then send');
  await page.locator('.figure').getByRole('button', { name: 'Failed' }).click();
  await expect(page.locator('.part-menu button')).toHaveText(['Add a note']);
  await page.locator('.part-menu button').click();
  await page.keyboard.type('Who is told?');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.margin-note[data-note]')).toContainText('Who is told?');
  await expect(page.locator('.figure .part.noted')).toHaveCount(1);
  await arrowTo(page, 'Decide');
  await page.getByRole('button', { name: 'Request changes' }).click();
  expect(await run.exit).toBe(0);
  expect(run.stdout).toContain('Made on generated content: the part "Failed" of the diagram on the card "Render, then send"');
});

test('a bad diagram is dropped and everything else stays', async ({ page, review, home }) => {
  const digest = JSON.parse(readFileSync(fixtures.digest, 'utf8'));
  digest.cards.find((c) => c.id === 'stages').diagram = { kind: 'flow', parts: 'flowchart TD; A-->B' };
  const path = join(home, 'bad.json');
  writeFileSync(path, JSON.stringify(digest));
  const run = await review({ digest: path });
  await arrowTo(page, 'Render, then send');
  await expect(page.locator('.figure')).toHaveCount(0);
  expect(run.stderr).toContain('Left out the diagram on card "stages"');
});

test('at 390px a diagram note is written below the diagram, by keyboard', async ({ page, review, home }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const run = await review({ digest: diagramDigest(home, 'states') });
  await arrowTo(page, 'Render, then send');
  await page.locator('.figure .part', { hasText: 'Failed' }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter'); // "Add a note"
  const editor = page.locator('#editor textarea');
  await expect(editor).toBeFocused();
  const outside = () => page.evaluate(() => !document.querySelector('.figure svg').contains(document.querySelector('.margin-note:not([hidden])')));
  expect(await outside()).toBe(true);
  const figure = await page.locator('.figure').boundingBox();
  expect((await editor.boundingBox()).y).toBeGreaterThan(figure.y + figure.height - 1);
  await page.keyboard.type('Who is told?');
  await page.keyboard.press('Control+Enter');
  const note = page.locator('.margin-note[data-note]');
  await expect(note).toBeVisible();
  expect(await outside()).toBe(true);
  await note.getByRole('button', { name: 'Edit' }).focus();
  await page.keyboard.press('Enter');
  await expect(editor).toBeFocused();
  await page.keyboard.type(' And when?');
  await page.keyboard.press('Control+Enter');
  await expect(note).toContainText('Who is told? And when?');
  await arrowTo(page, 'Decide');
  await page.getByRole('button', { name: 'Request changes' }).focus();
  await page.keyboard.press('Enter');
  expect(await run.exit).toBe(0);
  expect(run.stdout).toContain('Who is told? And when?');
});

test('link labels and side headings can be noted, and a saved note jumps back to its diagram', async ({ page, review, home }) => {
  const first = await review({ digest: diagramDigest(home, 'states') });
  await arrowTo(page, 'Render, then send');
  await page.locator('.figure .link-label', { hasText: 'claim' }).click(); // mouse
  await page.locator('#pick-comment').click();
  await page.keyboard.type('Claimed how?');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.figure .link-label.noted')).toHaveText('claim');
  await page.keyboard.press('ArrowLeft');
  first.child.kill('SIGINT');
  await first.exit;

  // Reopened: the note is found on its diagram, not in the Markdown.
  await review({ digest: diagramDigest(home, 'states') });
  await page.locator('#notes-open').click();
  await page.getByRole('button', { name: 'Jump to text' }).click();
  await expect(page.locator('h2.screen-title')).toHaveText('Render, then send');
  await expect(page.locator('.figure .link-label.noted')).toBeInViewport();
  await expect(page.locator('.margin-note[data-note]')).toContainText('Claimed how?');
});

test('before and after headings can be picked by keyboard', async ({ page, review, home }) => {
  const run = await review({ digest: diagramDigest(home, 'before_after') });
  await arrowTo(page, 'Render, then send');
  await expect(page.locator('.figure .side')).toHaveText(['Before', 'After']);
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('j');
    if ((await page.evaluate(() => getSelection().toString())) === 'After') break;
  }
  await page.keyboard.press('c');
  await page.keyboard.type('Really?');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.figure .side.noted')).toHaveText('After');
  await arrowTo(page, 'Decide');
  await page.getByRole('button', { name: 'Request changes' }).click();
  expect(await run.exit).toBe(0);
  expect(run.stdout).toContain('the "after" side of the diagram on the card "Render, then send"');
});
