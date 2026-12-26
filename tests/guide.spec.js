const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const ADDER = fs.readFileSync(path.join(__dirname, '..', 'adder_top.v'), 'utf8');

// The nth (1-based) step of a phase, 'setup' or 'lab', and its "Mark as done" box.
const step = (page, phase, n) => page.locator(`.steps[data-phase="${phase}"] > .step:nth-child(${n})`);
const box = (page, phase, n) => step(page, phase, n).locator('.done-toggle input');

// Press and hold, for the control that asks for it.
async function hold(page, locator, ms) {
  await locator.scrollIntoViewIfNeeded();
  await locator.hover();
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

let errors;

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/ERR_FAILED|ERR_ABORTED/.test(m.text())) errors.push(m.text());
  });
  // Test runs are not visitors: keep them out of the visit log and Web Analytics.
  await page.route(/workers\.dev|cloudflareinsights/, (route) => route.abort());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test.afterEach(() => expect(errors).toEqual([]));

test('every interaction starts, with motion on and off', async ({ page }) => {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/ui-ready/);
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(200);
  }
});

test('without ui.js and ui.css the guide still works', async ({ page }) => {
  await page.route(/\/ui\.(js|css)$/, (route) => route.abort());
  await page.reload();
  await expect(page.locator('html')).not.toHaveClass(/ui-ready/);
  await box(page, 'setup', 1).check();
  await expect(page.locator('#tally')).toHaveText('1 / 9');
  const copy = step(page, 'setup', 2).locator('.copy');
  await copy.click();
  await expect(copy).toHaveText('Copied');
  await page.locator('#resetall').click();
  await expect(box(page, 'setup', 1)).not.toBeChecked();
});

test('the simulated adder matches adder_top.v for all 512 inputs', async ({ page }) => {
  // The digit shapes come straight from the Verilog's case table, not from the page.
  const table = [];
  for (const [, digit, bits] of ADDER.matchAll(/4'h([0-9A-F]): seg = 7'b([01]{7});/g)) {
    table[parseInt(digit, 16)] = parseInt(bits, 2);
  }
  expect(table.length).toBe(16);

  const wrong = await page.evaluate((table) => {
    const BLANK = 0x7f;
    const switches = [...document.querySelectorAll('.slide')]; // SW9 first, as on the board
    const set = (i, on) => {
      const b = switches[9 - i];
      if ((b.getAttribute('aria-checked') === 'true') !== on) b.click();
    };
    const lamps = () => parseInt([...document.querySelectorAll('.sim-leds i')]
      .map((n) => Number(n.classList.contains('on'))).join(''), 2);
    // A lit segment is a 0 bit: the displays are active low.
    const digit = (h) => [...document.querySelectorAll(`[data-hex="${h}"] polygon`)]
      .reduce((v, p, bit) => v | (Number(!p.classList.contains('on')) << bit), 0);

    const wrong = [];
    for (let n = 0; n < 512; n++) {
      for (let i = 0; i < 9; i++) set(i, Boolean((n >> i) & 1));
      const a = n & 15, b = (n >> 4) & 15, cin = n >> 8, total = a + b + cin;
      const want = [table[total & 15], table[total >> 4], BLANK, BLANK, table[b], table[a]]; // HEX0 to HEX5
      if (lamps() !== (total | (cin << 9)) || want.some((w, h) => digit(h) !== w)) wrong.push(n);
    }
    return wrong;
  }, table);

  expect(wrong).toEqual([]);
  await expect(page.locator('.sim-sum')).toHaveText('15 + 15 + 1 carried in = 31, shown in hex as 1F');
});

test('adder_top.v is on the page exactly, copies whole, and still downloads', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const code = page.locator('.codeblock code');
  await expect(code).toBeVisible();
  expect(await code.textContent()).toBe(ADDER);
  await page.locator('.codeblock .copy').click();
  await expect(page.locator('.codeblock .copy')).toHaveText('Copied');
  // Windows hands the clipboard back with its own line endings.
  const unix = (s) => s.replace(/\r\n/g, '\n');
  expect(unix(await page.evaluate(() => navigator.clipboard.readText()))).toBe(unix(ADDER));
  await expect(page.locator('#lab a[href="adder_top.v"]')).toHaveAttribute('download', '');
});

test('renaming the project updates the port block and the paths', async ({ page }) => {
  await page.locator('#pname').fill('my_adder');
  await expect(page.locator('#signals pre.code')).toContainText('module my_adder (');
  await expect(step(page, 'lab', 3).locator('.path code').nth(1)).toHaveText(
    'C:\\fpga\\adder_top\\output_files\\my_adder.sof');
});

test('progress survives a reload, and the bar and tally follow', async ({ page }) => {
  await box(page, 'setup', 3).check();
  await page.reload();
  await expect(box(page, 'setup', 3)).toBeChecked();
  await expect(page.locator('#tally')).toHaveText('1 / 9');
  await step(page, 'lab', 2).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(page.locator('#sbtitle')).toHaveText('Add the design');
});

test('clearing a phase can be undone, and resetting everything takes a hold', async ({ page }) => {
  await box(page, 'lab', 1).check();
  await box(page, 'lab', 3).check();
  await page.locator('[data-reset="lab"]').click();
  await expect(page.locator('#tally')).toHaveText('0 / 9');
  await page.keyboard.press('Control+z');
  await expect(page.locator('#tally')).toHaveText('2 / 9');

  await page.locator('#resetall').click(); // a plain click does nothing
  await expect(page.locator('#tally')).toHaveText('2 / 9');
  await hold(page, page.locator('#resetall'), 1350);
  await expect(page.locator('#tally')).toHaveText('0 / 9');
  await page.locator('.toast button').click();
  await expect(box(page, 'lab', 3)).toBeChecked();
});

test('search reaches pins and help, and shortcuts stay out of text fields', async ({ page }) => {
  await page.keyboard.press('Control+k');
  await page.keyboard.type('PIN_N14');
  await expect(page.locator('.palette [aria-selected="true"]')).toContainText('MAX10_CLK2_50');
  await page.locator('.palette input').fill('not 68');
  await page.keyboard.press('Enter');
  await expect(page.locator('#help details').nth(2)).toHaveAttribute('open', '');

  await page.locator('#pname').fill('');
  await page.locator('#pname').pressSequentially('tmn?');
  await expect(page.locator('#pname')).toHaveValue('tmn?');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('board dots, part links, comparison, enlarged screenshots and checklist work', async ({ page }) => {
  await page.getByRole('button', { name: 'CONF_DONE, D2' }).click();
  await expect(page.locator('.spot-card')).toContainText('design is loaded');
  await step(page, 'setup', 4).locator('.part', { hasText: 'D4' }).click();
  await expect(page.locator('.spot-card')).toContainText('Power Good, D4');

  const grip = page.getByRole('slider');
  await grip.press('Home');
  await expect(grip).toHaveAttribute('aria-valuenow', '0');

  await step(page, 'lab', 4).locator('figure.shot a').first().click();
  await expect(page.locator('.lightbox img')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.lightbox')).toBeHidden();

  await page.locator('.sb-list').click();
  await expect(page.locator('.checklist a')).toHaveCount(9);
});

test('the theme toggle is remembered', async ({ page }) => {
  await page.locator('#theme-toggle').click();
  await page.reload();
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(10, 17, 32)');
  expect(await page.evaluate(() => localStorage.getItem('de10lite-theme'))).toBe('dark');
});

test('nothing overflows on a phone, and every link target and image is there', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });

  const dots = () => page.locator('.spot').evaluateAll((spots) => {
    const photo = document.querySelector('.board img').getBoundingClientRect();
    return spots.map((s) => Math.round(s.getBoundingClientRect().top - photo.top));
  });
  const before = await dots();
  await page.locator('.spot').first().click();
  expect(await dots()).toEqual(before);

  const right = (selector) => page.evaluate((s) => Math.round(document.querySelector(s).getBoundingClientRect().right), selector);
  expect(await right('.tally.has-odo')).toBe(await right('.subnav-inner')); // no nav link shows past the counter

  await page.locator('#pname').fill('lab3_traffic_light_controller_fsm_v2');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  const missing = await page.locator('a[href^="#"]').evaluateAll((links) =>
    links.map((a) => a.getAttribute('href')).filter((href) => !document.querySelector(href)));
  expect(missing).toEqual([]);

  const broken = await page.evaluate(async () => {
    const images = [...document.images];
    images.forEach((i) => { i.loading = 'eager'; });
    await Promise.all(images.map((i) => i.decode().catch(() => {})));
    return images.filter((i) => !i.naturalWidth).map((i) => i.getAttribute('src'));
  });
  expect(broken).toEqual([]);
});
