/** 生产快照本地验收：CPAMP_SNAPSHOT_DIR、CPAMP_UI_BASE、PLAYWRIGHT_MODULE、OUT_DIR。 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

process.umask(0o077);
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = process.env.CPAMP_UI_BASE || 'http://127.0.0.1:19537';
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname), 'Local snapshot only');
const dir = process.env.CPAMP_SNAPSHOT_DIR;
assert(dir, 'CPAMP_SNAPSHOT_DIR is required');
const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
const events = (await fs.readFile(path.join(dir, 'events.jsonl'), 'utf8'))
  .trim()
  .split('\n')
  .map(JSON.parse);
const out = path.resolve(process.env.OUT_DIR || 'build/conversation-smoke');
await fs.mkdir(out, { recursive: true });
const report = { checks: [], console: [], network: [], snapshots: [], passed: false };
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1600, height: 1100 },
  locale: 'zh-CN',
});
await context.addInitScript(() => {
  localStorage.setItem('cli-proxy-language', 'zh-CN');
  localStorage.setItem(
    'monitoring.centerUiState',
    JSON.stringify({ activeDataTab: 'realtime', autoRefreshMs: '0', realtimePageSize: 150 })
  );
});
await context.tracing.start({ screenshots: true, snapshots: true });
const page = await context.newPage();
page.on('pageerror', (error) => report.console.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error') report.console.push(message.text());
});
page.on('requestfailed', (r) => {
  if (r.failure()?.errorText !== 'net::ERR_ABORTED')
    report.network.push({ path: new URL(r.url()).pathname, error: r.failure()?.errorText });
});
page.on('response', (r) => {
  if (r.status() >= 400)
    report.network.push({ path: new URL(r.url()).pathname, status: r.status() });
});
const url = `${origin}/management.html?snapshot_at=${manifest.to_ms}#/monitoring`;
const table = () =>
  page
    .locator('table')
    .filter({ has: page.getByRole('columnheader', { name: '来源 / API Key / 对话', exact: true }) });
try {
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.getByTestId('realtime-conversation-title').first().waitFor();
  assert.equal(await table().locator('thead th').count(), 13);
  assert.equal(await table().locator('tbody tr').count(), events.length);
  const data = await context.request.post(origin + '/v0/management/monitoring/analytics', {
    headers: { Authorization: 'Bearer local-snapshot-preview' },
    data: {
      from_ms: manifest.from_ms,
      to_ms: manifest.to_ms,
      include: { events_page: { limit: 5000 } },
    },
  });
  assert.equal(data.status(), 200);
  const items = (await data.json()).events.items;
  const expected = items.filter((x) => x.conversation_title);
  assert.equal(expected.length, manifest.matched_title_rows);
  const visible = await page.getByTestId('realtime-conversation-title').allTextContents();
  const expectedNames = expected.map((x) => x.conversation_title).sort();
  assert.deepEqual(visible.map((x) => x.trim().replace(/^对话:\s*/, '')).sort(), expectedNames);
  assert.equal(await table().locator('tbody td:first-child [data-testid="realtime-conversation-title"]').count(), 0);
  assert.equal(await table().locator('tbody td:nth-child(2) [data-testid="realtime-conversation-title"]').count(), visible.length);
  report.checks.push(
    `${events.length}-real-events-${expected.length}-exact-title-matches-13-columns`
  );
  assert.equal(items.filter((x) => x.failed && x.conversation_title).length, 2);
  for (const width of [1600, 1024, 390]) {
    await page.setViewportSize({ width, height: 1100 });
    const geometry = await page.getByTestId('realtime-conversation-title').evaluateAll((nodes) =>
      nodes.map((el) => {
        const r = el.getBoundingClientRect(),
          cell = el.closest('td').getBoundingClientRect(),
          style = getComputedStyle(el);
        return {
          withinCell: r.left >= cell.left - 1 && r.right <= cell.right + 1,
          nowrap: style.whiteSpace === 'nowrap',
          ellipsis: style.textOverflow === 'ellipsis',
        };
      })
    );
    assert(geometry.every((x) => x.withinCell && x.nowrap && x.ellipsis));
    const file = `production-${width}.png`;
    await page.screenshot({ path: path.join(out, file) });
    report.snapshots.push(file);
  }
  report.checks.push('source-cell-bounds-and-title-ellipsis-at-1600-1024-390');
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.getByTitle('仅失败', { exact: true }).click();
  await page.waitForFunction(() => {
    const title = document.querySelector('[data-testid="realtime-conversation-title"]');
    return title && title.closest('tbody').querySelectorAll('tr').length === 2;
  });
  assert.equal(await table().locator('tbody tr').count(), 2);
  assert.equal(await page.getByTestId('realtime-conversation-title').count(), 2);
  assert.match(await table().innerText(), /失败/);
  assert.match(await table().innerText(), /输入 /);
  await page.screenshot({ path: path.join(out, 'production-failures.png') });
  report.checks.push('failure-filter-retains-both-real-titles-status-and-input-tokens');
  // 补充长标题展示场景：只改本地浏览器响应中的标题，生产基线不改。
  await page.route('**/v0/management/monitoring/analytics', async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    if (payload.events?.items?.length)
      payload.events.items[0].conversation_title =
        '【长标题边界测试】' + '并发对话上下文与错误定位'.repeat(20);
    await route.fulfill({ response, json: payload });
  });
  await page.reload({ waitUntil: 'networkidle' });
  const long = page
    .getByTestId('realtime-conversation-title')
    .filter({ hasText: '【长标题边界测试】' })
    .first();
  await long.waitFor();
  assert(await long.evaluate((el) => el.scrollWidth > el.clientWidth));
  await long.focus();
  assert.match(await long.getAttribute('aria-label'), /并发对话/);
  const tooltipId = await long.getAttribute('aria-describedby');
  assert(tooltipId);
  assert((await page.locator(`[id="${tooltipId}"]`).innerText()).length > 100);
  assert(!await long.getAttribute('title'));
  await page.screenshot({ path: path.join(out, 'synthetic-long-title.png') });
  report.checks.push('supplementary-long-title-ellipsis-full-accessible-name');
  await page.unroute('**/v0/management/monitoring/analytics');
  assert.equal(report.console.length, 0, JSON.stringify(report.console));
  assert.equal(report.network.length, 0, JSON.stringify(report.network));
  report.passed = true;
} finally {
  await context.tracing.stop({ path: path.join(out, 'trace.zip') });
  await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
console.log(JSON.stringify(report));
