// Taste check for the bridge page: screenshots every section (and the two panels on Ask) at phone, iPad and laptop widths,
// and measures the things a person at the desk would trip over.
//   node .claude/skills/taste/check.cjs [url] [outDir] [pin]
// Defaults: http://localhost:8787, ./taste-out, PIN 1234 (the dev server's, set if none is).
// Needs Playwright (pre-installed in cloud sessions; elsewhere `npm i -g playwright`).
// Writes <outDir>/<tab>-<width>.png and <outDir>/report.json, prints a summary, exits 1 on any "fail".
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const URL_ = process.argv[2] || 'http://localhost:8787';
const OUT = path.resolve(process.argv[3] || 'taste-out');
const PIN = process.argv[4] || '1234';
const WIDTHS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'ipad', width: 820, height: 1180 },
  { name: 'laptop', width: 1280, height: 800 },
];
const MIN_TAP = 40;        // the page's own button height; below this is a miss on a phone
const GOOD_TAP = 44;       // Apple's guide; between 40 and 44 is noted, not failed
const MIN_FONT = 12;

// Runs inside the page: everything a quick look at one screen should catch.
function audit({ MIN_TAP, GOOD_TAP, MIN_FONT }) {
  const out = [];
  const vw = document.documentElement.clientWidth;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    // Content of a folded <details> keeps its boxes in Chrome but isn't drawn.
    if (el.checkVisibility && !el.checkVisibility()) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 && !el.closest('[hidden]');
  };
  const who = (el) => {
    const id = el.id ? `#${el.id}` : '';
    const cls = el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '';
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return `${el.tagName.toLowerCase()}${id}${cls}${text ? ` "${text}"` : ''}`;
  };

  // 1. Sideways scrolling
  const sw = document.scrollingElement.scrollWidth;
  if (sw > vw + 1) {
    const wide = [...document.querySelectorAll('body *')]
      .filter((el) => shown(el) && el.getBoundingClientRect().right > vw + 1 && !el.closest('.table-wrap'))
      .slice(0, 5).map(who);
    out.push({ level: 'fail', kind: 'overflow', what: `page is ${sw}px wide in a ${vw}px window`, where: wide });
  }

  // 2. Tap targets
  for (const el of document.querySelectorAll('button, select, input:not([type=hidden]), summary, a[href], [role=button]')) {
    if (!shown(el)) continue;
    if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') continue; // a link inside a sentence
    // A checkbox inside its label is tapped anywhere on the label, so measure that.
    const hit = (el.type === 'checkbox' || el.type === 'radio') && el.closest('label') ? el.closest('label') : el;
    const r = hit.getBoundingClientRect();
    const small = hit === el && (el.type === 'checkbox' || el.type === 'radio') ? Math.min(r.width, r.height) : r.height;
    if (small < MIN_TAP) out.push({ level: 'fail', kind: 'tap', what: `${Math.round(r.width)}×${Math.round(r.height)}px`, where: [who(el)] });
    else if (small < GOOD_TAP) out.push({ level: 'note', kind: 'tap', what: `${Math.round(r.width)}×${Math.round(r.height)}px (aim for ${GOOD_TAP})`, where: [who(el)] });
  }

  // 3. Labels
  for (const el of document.querySelectorAll('input:not([type=hidden]), select, textarea')) {
    if (!shown(el)) continue;
    const named = el.labels?.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.title;
    if (!named) out.push({ level: 'fail', kind: 'label', what: 'control with no label', where: [who(el)] });
  }
  for (const el of document.querySelectorAll('button')) {
    if (shown(el) && !(el.innerText.trim() || el.getAttribute('aria-label') || el.title)) {
      out.push({ level: 'fail', kind: 'label', what: 'button with no words', where: [who(el)] });
    }
  }

  // 4. Contrast and size of text
  const rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const bgOf = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const c = rgb(getComputedStyle(e).backgroundColor);
      if (c.length >= 3 && (c[3] === undefined || c[3] > 0.5)) return c;
    }
    return rgb(getComputedStyle(document.body).backgroundColor);
  };
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode());) {
    if (!n.textContent.trim()) continue;
    const el = n.parentElement;
    if (!el || seen.has(el) || !shown(el) || el.closest('script, style, option')) continue;
    seen.add(el);
    const s = getComputedStyle(el);
    const size = parseFloat(s.fontSize);
    const big = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
    const L1 = lum(rgb(s.color)), L2 = lum(bgOf(el));
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const need = big ? 3 : 4.5;
    if (ratio < need) out.push({ level: 'fail', kind: 'contrast', what: `${ratio.toFixed(2)}:1, needs ${need}:1`, where: [who(el)] });
    if (size < MIN_FONT) out.push({ level: 'note', kind: 'font', what: `${size}px text`, where: [who(el)] });
  }

  // 5. Facts for the reviewer, not pass/fail
  const tabs = document.querySelector('.tabs');
  const tr = tabs?.getBoundingClientRect();
  return {
    findings: out,
    facts: {
      pageHeight: document.scrollingElement.scrollHeight,
      tabsVisibleWithoutScroll: tr ? tr.bottom <= innerHeight && tr.right <= vw + 1 : false,
      tabsWrapOrScroll: tabs ? tabs.scrollWidth > tabs.clientWidth + 1 : null,
      primaryButtons: [...document.querySelectorAll('.btn.primary')].filter(shown).map(who),
      headings: [...document.querySelectorAll('h1,h2,h3')].filter(shown).map((h) => h.innerText.trim()).slice(0, 20),
    },
  };
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  // Make sure a PIN exists so the unlocked screens can be seen (dev data only).
  try {
    const s = await (await fetch(`${URL_}/api/setup`)).json();
    if (!s.hasTeamPin) {
      await fetch(`${URL_}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pins: { team: PIN } }) });
    }
  } catch (e) {
    console.error(`Can't reach ${URL_}. Start it first: node scripts/dev.js`);
    process.exit(2);
  }

  const browser = await chromium.launch();
  const report = [];
  for (const vp of WIDTHS) {
    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(URL_, { waitUntil: 'networkidle' });

    // On a phone the sections sit in a drawer behind the Menu button.
    const pick = async (tab) => {
      if (await page.locator('#menu-btn').isVisible()) await page.locator('#menu-btn').click();
      await page.locator(`[data-tab=${tab}]`).click();
    };
    // Locked first: what someone sees before the PIN.
    await pick('ask');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, `ask-locked-${vp.width}.png`), fullPage: true });
    report.push({ tab: 'ask (locked)', width: vp.width, ...(await page.evaluate(audit, { MIN_TAP, GOOD_TAP, MIN_FONT })) });

    const ok = await page.evaluate(async (pin) => (await fetch('/api/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) })).ok, PIN);
    if (!ok) console.warn(`PIN ${PIN} didn't unlock; unlocked screens may look locked. Pass the right PIN as the third argument.`);
    await page.reload({ waitUntil: 'networkidle' });

    const tabs = await page.$$eval('[data-tab]', (els) => els.map((e) => e.dataset.tab));
    for (const tab of tabs) {
      await pick(tab);
      await page.waitForTimeout(tab === 'status' ? 1500 : 600);
      await page.screenshot({ path: path.join(OUT, `${tab}-${vp.width}.png`), fullPage: true });
      report.push({ tab, width: vp.width, ...(await page.evaluate(audit, { MIN_TAP, GOOD_TAP, MIN_FONT })) });
    }
    // The two folding panels on Ask, one at a time.
    for (const [panel, name] of [['startup', 'ask-startup'], ['trouble', 'ask-trouble']]) {
      await pick('ask');
      await page.evaluate((id) => { for (const d of document.querySelectorAll('details.panel')) d.open = d.id === `panel-${id}`; }, panel);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(OUT, `${name}-${vp.width}.png`), fullPage: true });
      report.push({ tab: name, width: vp.width, ...(await page.evaluate(audit, { MIN_TAP, GOOD_TAP, MIN_FONT })) });
    }
    await page.evaluate(() => { for (const d of document.querySelectorAll('details.panel')) d.open = false; });
    if (errors.length) report.push({ tab: '(whole page)', width: vp.width, findings: errors.map((e) => ({ level: 'fail', kind: 'js-error', what: e, where: [] })), facts: {} });
    await page.close();
  }
  await browser.close();

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  let fails = 0, notes = 0;
  for (const r of report) {
    // Collapse repeats (the same small button on every row) so the summary stays readable.
    const groups = new Map();
    for (const f of r.findings) {
      const key = `${f.level}|${f.kind}|${f.what}|${f.where[0]?.replace(/ ".*$/, '') || ''}`;
      const g = groups.get(key) || { ...f, count: 0 };
      g.count++; groups.set(key, g);
    }
    if (!groups.size) continue;
    console.log(`\n${r.tab} @ ${r.width}px`);
    for (const g of groups.values()) {
      if (g.level === 'fail') fails++; else notes++;
      console.log(`  ${g.level.toUpperCase().padEnd(4)} ${g.kind.padEnd(8)} ${g.what}${g.count > 1 ? ` (×${g.count})` : ''}  ${g.where.slice(0, 2).join(' | ')}`);
    }
  }
  console.log(`\n${fails} fail, ${notes} note. Screenshots and report.json in ${OUT}`);
  process.exit(fails ? 1 : 0);
})();
