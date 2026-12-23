import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arrowTo, expect, fixtures, test } from './harness.js';

/** How far the middle of the highlighted sentence is from the window's, as a share of its height. */
const offCentre = (page) =>
  page.evaluate(() => {
    const rects = [...document.querySelectorAll('.s.current')].flatMap((s) => [...s.getClientRects()]);
    const middle = (Math.min(...rects.map((r) => r.top)) + Math.max(...rects.map((r) => r.bottom))) / 2;
    return { off: (middle - innerHeight / 2) / innerHeight, atTop: scrollY < 1 };
  });

test('the current sentence stays in the middle while reading on, until the reader scrolls', async ({ page, review }) => {
  await review();
  await arrowTo(page, 'What could go wrong');
  await page.keyboard.press(' ');
  let centred = 0;
  for (let i = 0; i < 12 && (await page.locator('#play').textContent()) !== '▶ Listen'; i++) {
    await expect.poll(async () => {
      const at = await offCentre(page);
      return Math.abs(at.off) <= 0.15 || (at.atTop && at.off < 0);
    }).toBe(true);
    if (Math.abs((await offCentre(page)).off) <= 0.15) centred++;
    await expect(page.locator('.sentence-shape path')).toHaveCount(1);
    await page.evaluate(() => window.__finish());
  }
  expect(centred).toBeGreaterThan(3);

  await page.keyboard.press(' ');
  await page.mouse.wheel(0, -2000);
  await expect(page.locator('#follow')).toBeVisible();
  await page.waitForTimeout(400);
  const before = await page.evaluate(() => scrollY);
  await page.evaluate(() => window.__finish());
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => scrollY)).toBe(before);
  await page.locator('#follow').click();
  await expect(page.locator('#follow')).toBeHidden();
  await expect.poll(async () => {
    const at = await offCentre(page);
    return Math.abs(at.off) <= 0.15 || (at.atTop && at.off < 0);
  }).toBe(true);
});

test('hard-wrapped source is read in whole sentences', async ({ page, review, home }) => {
  const plan = join(home, 'wrapped.md');
  writeFileSync(plan, '# A\n\nThe first sentence is wrapped\nover two lines, e.g. Like this\none with **bold\ntext** and `a. b` code. The second one\nends here.\n');
  writeFileSync(join(home, 'pi'), '#!/bin/sh\ncat >/dev/null\nexit 3\n', { mode: 0o755 });
  await review({ plan, digest: null, env: { PATH: `${home}:${process.env.PATH}` } });
  await expect(page.locator('#banner')).toContainText('exit 3');
  await page.keyboard.press(' ');
  await page.evaluate(() => window.__finish());
  await page.evaluate(() => window.__finish());
  expect(await page.evaluate(() => window.__spoken.map((u) => u.text))).toEqual([
    'A',
    'The first sentence is wrapped over two lines, e.g. Like this one with bold text and a. b code.',
    'The second one ends here.',
  ]);
});

const card = (page) => page.locator('.margin-note[data-note]');

/** Comment on whatever `selector` shows, by clicking into it as a mouse user selects. */
async function comment(page, selector, text) {
  const target = page.locator(selector).first();
  await target.evaluate((element) => {
    element.scrollIntoView({ block: 'center' });
    getSelection().selectAllChildren(element);
  });
  await page.locator('#pick-comment').click();
  await page.keyboard.type(text);
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.margin-note[data-note]', { hasText: text }).first()).toBeAttached();
}

/** Distance between a note's top and the top of what it marks. */
const offset = (page, text, selector) =>
  page.evaluate(([wanted, target]) => {
    const note = [...document.querySelectorAll('.margin-note[data-note]')].find((n) => n.textContent.includes(wanted));
    return note.getBoundingClientRect().top - document.querySelector(target).getBoundingClientRect().top;
  }, [text, selector]);

test('notes can be made on every kind of content and sit level with it', async ({ page, review }) => {
  const run = await review();
  await comment(page, '[data-gen="warmup.why"]:is(p)', 'On the warm-up');
  await expect(card(page)).toContainText('On the warm-up');
  expect(Math.abs(await offset(page, 'On the warm-up', 'p[data-gen="warmup.why"]'))).toBeLessThan(24);
  const column = await page.locator('#screen .enter').boundingBox();
  expect((await card(page).first().boundingBox()).x).toBeGreaterThan(column.x + column.width); // in the margin

  await page.keyboard.press('ArrowRight');
  await page.locator('.figure').getByRole('button', { name: 'Send email' }).click();
  await page.locator('.part-menu').getByRole('button', { name: 'Add a note' }).click();
  await page.keyboard.type('On a diagram part');
  await page.keyboard.press('Control+Enter');
  await expect(card(page)).toContainText('On a diagram part');

  await arrowTo(page, 'The goal');
  await comment(page, 'h2.screen-title', 'On a card');
  await comment(page, 'p[data-gen="card.goal"]', 'Also on the card');
  const boxes = await card(page).evaluateAll((all) => all.map((n) => n.getBoundingClientRect()).sort((a, b) => a.top - b.top));
  expect(boxes).toHaveLength(2);
  expect(boxes[1].top).toBeGreaterThanOrEqual(boxes[0].bottom); // stacked, not overlapping

  await card(page).filter({ hasText: 'On a card' }).hover();
  await expect(page.locator('.connector')).toHaveCount(1);
  await card(page).filter({ hasText: 'On a card' }).getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('#margin #editor textarea')).toBeFocused();
  await page.keyboard.type(', edited');
  await page.keyboard.press('Escape');
  await expect(card(page)).toContainText(['On a card, edited', 'Also on the card']);

  await arrowTo(page, 'Decide');
  // By keyboard: pick the first thing on the screen and comment on it.
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  await page.keyboard.press('c');
  await page.keyboard.type('On the decide screen');
  await page.keyboard.press('Control+Enter');
  await expect(card(page)).toContainText('On the decide screen');

  await page.getByRole('button', { name: 'Request changes' }).click();
  expect(await run.exit).toBe(0);
  for (const made of ['the warm-up, "Why it exists"', 'the diagram part "Send email"', 'the summary of the card "The goal"', 'the decide screen']) {
    expect(run.stdout).toContain(`Made on generated content: ${made}`);
  }
  expect(run.stdout).toContain('Original text behind it:');
});

test('on a narrow window notes open below the text', async ({ page, review }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await review();
  await comment(page, 'p[data-gen="warmup.about"]', 'Below');
  await expect(card(page)).toContainText('Below');
  const text = await page.locator('p[data-gen="warmup.about"]').boundingBox();
  const note = await card(page).boundingBox();
  expect(note.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
  expect(note.y - (text.y + text.height)).toBeLessThan(24);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const width of [1280, 390]) {
  test(`every control is at least 44x44 at ${width}px, and bionic text is one click`, async ({ page, review }) => {
    await page.setViewportSize({ width, height: 800 });
    await review();
    const small = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('button, select, summary, #auto-row')]
          .filter((e) => e.checkVisibility())
          .map((e) => ({ name: e.id || e.textContent.trim().slice(0, 30), ...e.getBoundingClientRect().toJSON() }))
          .filter((r) => r.width < 43.9 || r.height < 43.9)
          .map((r) => `${r.name} ${Math.round(r.width)}x${Math.round(r.height)}`),
      );
    await page.locator('#bionic').click();
    await expect(page.locator('#screen b.bi').first()).toBeVisible();
    for (const name of ['warm-up', 'map', 'card']) {
      expect(await small(), name).toEqual([]);
      await page.keyboard.press('ArrowRight');
    }
    await comment(page, 'h2.screen-title', 'x');
    await page.locator('h2.screen-title').evaluate((e) => getSelection().selectAllChildren(e));
    await page.locator('#pick-label').click();
    expect(await small(), 'note and picker').toEqual([]);
    await page.keyboard.press('Escape');
    await arrowTo(page, 'Decide');
    expect(await small(), 'decide').toEqual([]);
    await page.locator('#display summary').click();
    expect(await small(), 'display menu').toEqual([]);
    await page.locator('#notes-open').click();
    expect(await small(), 'notes panel').toEqual([]);
  });
}

test('every dock control works while audio plays, wherever the page is scrolled', async ({ page, review }) => {
  await review();
  await arrowTo(page, 'What could go wrong');
  await page.locator('#play').click();
  await page.mouse.wheel(0, 2000);
  await page.locator('#bionic').click();
  await page.locator('#focus').click();
  await page.locator('#rate').selectOption('1.5');
  expect(await page.evaluate(() => window.__spoken.at(-1).rate)).toBe(1.5);
  await page.locator('#play').click();
  await expect(page.locator('#play')).toHaveText('▶ Resume');
  await page.locator('#next').click();
  await expect(page.locator('h2.screen-title')).toHaveText('How to roll back');
  await page.locator('#back').click();
  await page.keyboard.press('a');
  await expect(page.locator('#guided-link')).toBeVisible();
  await expect(page.locator('#full-link')).toBeHidden();
});

/** WCAG contrast between two CSS colours. */
const contrast = (page, foreground, background) =>
  page.evaluate(([a, b]) => {
    const light = (name) => {
      const hex = getComputedStyle(document.documentElement).getPropertyValue(name).trim().slice(1);
      const [r, g, bl] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    };
    const [x, y] = [light(a), light(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }, [foreground, background]);

test('both desks keep AA contrast, also for dimmed text, and the theme can be chosen', async ({ page, review }) => {
  await review();
  for (const theme of ['dark', 'light']) {
    await page.locator('#display summary').click();
    await page.locator('#theme').selectOption(theme);
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const [front, back] of [['--text', '--bg'], ['--dim', '--bg'], ['--muted', '--bg'], ['--muted', '--surface'], ['--accent', '--surface'], ['--on-primary', '--primary'], ['--text', '--highlight'], ['--delete', '--bg']]) {
      expect(await contrast(page, front, back), `${theme} ${front} on ${back}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('each card type has its own accent in the badge and the progress bar', async ({ page, review }) => {
  await review();
  const look = (selector, property) => page.locator(selector).first().evaluate((e, p) => getComputedStyle(e)[p], property);
  const clear = await page.locator('#meter i').evaluateAll((all) => all.filter((i) => getComputedStyle(i).backgroundColor === 'rgba(0, 0, 0, 0)').length);
  expect(clear).toBe(0); // every screen has its segment
  await arrowTo(page, 'The goal');
  const context = await look('.badge', 'color');
  expect(await look('#meter i.now', 'backgroundColor')).toBe(context);
  await arrowTo(page, 'What could go wrong');
  await arrowTo(page, 'What is not included');
  expect(await look('.badge', 'color')).not.toBe(context);
});

test('the text is centred, with or without notes, and notes fit beside it', async ({ page, review }) => {
  await review();
  await arrowTo(page, 'What could go wrong');
  const offset = () => page.evaluate(() => {
    const box = document.querySelector('#screen').getBoundingClientRect();
    return Math.abs((box.left + box.right) / 2 - document.documentElement.clientWidth / 2);
  });
  expect(await offset()).toBeLessThan(1);
  await page.keyboard.press('j');
  await page.keyboard.press('c');
  await page.keyboard.type('Sure?');
  await page.keyboard.press('Control+Enter');
  await expect(card(page)).toHaveCount(1);
  for (const width of [1170, 1280, 1600, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(300);
    expect(await offset()).toBeLessThan(1);
    const note = await card(page).boundingBox();
    expect(note.width).toBeGreaterThan(195);
    expect(note.x + note.width).toBeLessThanOrEqual(width - 8);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('the highlight is visible on panels that have their own background', async ({ page, review }) => {
  await review();
  await page.keyboard.press('d');
  /** Whether the highlight's colour is really painted around the current sentence. */
  const painted = async () => {
    await page.waitForTimeout(500);
    const spot = await page.evaluate(() => {
      const r = document.querySelector('.s.current').getClientRects()[0];
      return { x: Math.round(r.left - 3), y: Math.round((r.top + r.bottom) / 2) };
    });
    const inside = await page.screenshot({ clip: { ...spot, width: 1, height: 1 } });
    await page.evaluate(() => { document.querySelector('.sentence-shape').style.display = 'none'; });
    const without = await page.screenshot({ clip: { ...spot, width: 1, height: 1 } });
    await page.evaluate(() => { document.querySelector('.sentence-shape').style.display = ''; });
    return !inside.equals(without);
  };
  const down = async (selector) => {
    for (let i = 0; i < 25 && !(await page.locator(`${selector} .s.current`).count()); i++) await page.keyboard.press('ArrowDown');
    await expect(page.locator(`${selector} .s.current`).first()).toBeVisible();
  };
  expect(await painted()).toBe(true);
  await down('.ask');
  expect(await painted()).toBe(true);
  await arrowTo(page, 'Render, then send');
  await down('.figure');
  expect(await painted()).toBe(true);
});
