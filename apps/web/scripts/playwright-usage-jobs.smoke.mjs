// 用真实单文件构建，拦截面板请求以确定性模拟计算、返回、取消和失败，不连接外部服务。
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const html = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
const out = path.resolve(process.env.OUT_DIR || 'build/usage-jobs');
await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE,
});
const context = await browser.newContext({
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
  viewport: { width: 1366, height: 900 },
});
await context.addInitScript(() => localStorage.setItem('cli-proxy-language', 'zh-CN'));
const report = { console: [], network: [], jobs: [], cancelled: [], passed: false };
const page = await context.newPage();
page.setDefaultTimeout(12000);
await context.tracing.start({ screenshots: true, snapshots: true });
page.on('pageerror', (e) => report.console.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') report.console.push(m.text());
});
page.on('response', (r) => {
  if (r.status() >= 400) report.network.push([new URL(r.url()).pathname, r.status()]);
});
page.on('requestfailed', (r) => {
  if (r.failure()?.errorText !== 'net::ERR_ABORTED')
    report.network.push([new URL(r.url()).pathname, r.failure()?.errorText]);
});
const root = 'http://127.0.0.1:49781';
const url = root + '/management.html#';
const result = {
  generated_at_ms: Date.now(),
  granularity: 'day',
  summary: {
    total_calls: 4321,
    success_calls: 4321,
    failure_calls: 0,
    rpm_30m: 0,
    tpm_30m: 0,
    avg_daily_requests: 144,
    input_tokens: 10000,
    output_tokens: 7000,
    cached_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    reasoning_tokens: 0,
    zero_token_calls: 0,
    success_rate: 1,
    total_tokens: 17000,
    total_cost: 9.5,
  },
  timeline: [],
  model_stats: [],
  api_key_stats: [],
  channel_share: [],
};
const selectors = {
  generated_at_ms: Date.now(),
  granularity: 'day',
  filter_options: { models: ['model-a'], providers: ['test'], api_key_hashes: [], auth_files: [] },
};
let stage = 'current';
const jobs = new Map();
await context.route('**/*', async (route) => {
  const req = route.request(),
    u = new URL(req.url()),
    p = u.pathname;
  const send = (json, status = 200) => route.fulfill({ json, status });
  if (u.origin !== root) return send({});
  if (req.resourceType() === 'document')
    return route.fulfill({ contentType: 'text/html', body: html });
  if (p === '/usage-service/info')
    return send({
      service: 'cpa-manager-plus',
      configured: true,
      adminReady: true,
      projectInitialized: true,
      dataKeyReady: true,
      hasHistoricalData: true,
    });
  if (p === '/usage-service/config')
    return send({
      config: {
        cpaConnection: { cpaBaseUrl: root, managementKey: 'fixture' },
        collector: { enabled: true },
        externalUsageService: { enabled: false },
      },
    });
  if (p.endsWith('/dashboard/summary'))
    return send({
      window: { now_ms: Date.now() },
      today: result.summary,
      rolling_30m: {},
      top_models_today: [],
      recent_failures: [],
    });
  if (p.endsWith('/monitoring/analytics') && req.postDataJSON().include?.events_page)
    return send({ events: { total_count: 4321, items: [], has_more: false } });
  if (p.endsWith('/monitoring/analytics'))
    return send(req.postDataJSON().include?.filter_selectors ? selectors : result);
  if (p.endsWith('/analytics/jobs')) {
    const id = String(jobs.size + 1),
      body = req.postDataJSON();
    jobs.set(id, body);
    if (!body.include?.filter_selectors) report.jobs.push(id);
    return send({ id, status: 'queued', stage: 'queued', completed: 0, total: 0 }, 202);
  }
  if (p.includes('/analytics/jobs/')) {
    const id = p.split('/').pop();
    if (req.method() === 'DELETE') {
      report.cancelled.push(id);
      return send({ id, status: 'cancelled' });
    }
    if (jobs.get(id)?.include?.filter_selectors)
      return send({ id, status: 'done', result: selectors });
    if (jobs.get(id)?.include?.monitoring_filters) {
      if (stage === 'failed') return send({ id, status: 'failed', error: 'analytics_failed' });
      if (stage === 'done') return send({ id, status: 'done', result });
      return send({
        id,
        status: 'running',
        stage,
        completed: stage === 'finishing' ? 30 : 12,
        total: 30,
        elapsed_ms: 4200,
      });
    }
    if (stage === 'failed')
      return send({
        id,
        status: 'failed',
        stage: 'comparison',
        error: 'fixture failure',
        partial: result,
      });
    if (stage === 'done') return send({ id, status: 'done', result });
    return send({
      id,
      status: 'running',
      stage,
      completed: 60,
      total: 120,
      elapsed_ms: 4000,
      processed_calls: 321,
      processed_tokens: 654,
      partial: stage === 'comparison' ? result : undefined,
    });
  }
  if (p.endsWith('/auth-files')) return send({ files: [] });
  if (p.endsWith('/config'))
    return send({ 'usage-statistics-enabled': true, 'logging-to-file': true });
  return send({});
});
const shot = (name) => page.screenshot({ path: path.join(out, name + '.png') });
const current = page.locator('.page-transition__layer[aria-hidden="false"]');
const status = current.getByTestId('usage-job');
try {
  await page.goto(url + '/');
  await page.locator('input[type=password]').first().fill('fixture');
  await page.locator('input[type=password]').first().press('Enter');
  await page.getByTestId('timezone-menu-toggle').first().waitFor();
  if (process.argv.includes('--monitoring')) {
    await checkMonitoring();
  } else {
    await checkUsage();
  }
  assert.deepEqual(report.network, []);
  assert.deepEqual(report.console, []);
  report.passed = true;
} finally {
  await shot('last');
  await context.tracing.stop({ path: path.join(out, 'trace.zip') });
  await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser.close();
}

async function checkMonitoring() {
  // 请求监控复现路径：已有一份成功快照，切到长窗口，失败后必须退出更新态。
  await page.goto(url + '/monitoring');
  const range = current.getByRole('group', { name: '时间范围' });
  const panel = current.getByTestId('monitoring-overview-status');
  const old = current.getByText(/概览暂时显示上次结果/);
  await current
    .locator('[class*="summaryGrid"]')
    .first()
    .getByText(/4[.,]3/)
    .first()
    .waitFor();
  stage = 'current';
  await range.getByRole('button', { name: '最近 30 天' }).click();
  await panel.getByText(/12 \/ 30 天/).waitFor();
  await old.waitFor();
  const request = jobs.get(report.jobs.at(-1));
  assert.equal(request.to_ms - request.from_ms, 30 * 86400000);
  assert.deepEqual(Object.keys(request.include).sort(), [
    'account_stats',
    'api_key_stats',
    'filter_options',
    'granularity',
    'monitoring_filters',
    'summary',
  ]);
  await shot('monitoring-progress');
  stage = 'finishing';
  await panel.getByText(/正在汇总监控数据/).waitFor();
  assert.equal(await panel.getByRole('progressbar').getAttribute('value'), null);
  stage = 'failed';
  await panel.getByRole('button', { name: '重试' }).waitFor();
  assert.equal(await current.getByText('更新中', { exact: true }).count(), 0);
  assert.equal(await panel.getByRole('progressbar').count(), 0);
  await old.waitFor();
  await shot('monitoring-retry');
  stage = 'current';
  await panel.getByRole('button', { name: '重试' }).click();
  await panel.getByText(/12 \/ 30 天/).waitFor();
  await page.setViewportSize({ width: 360, height: 800 });
  await panel.screenshot({ path: path.join(out, 'monitoring-mobile.png') });
  assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const cancelled = report.jobs.at(-1);
  await Promise.all([
    page.waitForRequest((r) => r.method() === 'DELETE' && r.url().includes('/jobs/' + cancelled)),
    panel.getByRole('button', { name: '取消分析' }).click(),
  ]);
  await panel.getByText('分析已取消').waitFor();
  assert.equal(await current.getByText('更新中', { exact: true }).count(), 0);
  stage = 'done';
  await panel.getByRole('button', { name: '重试' }).click();
  await panel.waitFor({ state: 'hidden' });
  await old.waitFor({ state: 'hidden' });
  assert.notEqual(report.jobs.at(-1), cancelled);
}

async function checkUsage() {
  await page.goto(
    url + '/usage-analytics?time_range=custom&from_ms=1751328000000&to_ms=1761696000000'
  );
  await status
    .getByText(/60\s*\/\s*120/)
    .first()
    .waitFor();
  await status.getByText(/已处理 321/).waitFor();
  await shot('loading');
  await status.getByRole('button', { name: '后台继续' }).click();
  const initial = report.jobs.at(-1);
  await page.getByRole('link', { name: '配置面板', exact: true }).click();
  await status.waitFor({ state: 'hidden' });
  await page.goBack();
  await status.waitFor();
  assert.equal(report.jobs.at(-1), initial);
  assert(!report.cancelled.includes(initial));
  stage = 'comparison';
  await current
    .getByText(/4[.,]3K/i)
    .first()
    .waitFor();
  await shot('partial');
  stage = 'failed';
  await status.getByRole('button', { name: /重试/ }).waitFor();
  await shot('retry');
  stage = 'done';
  await status.getByRole('button', { name: /重试/ }).click();
  await status.waitFor({ state: 'hidden' });
  stage = 'current';
  await current.getByRole('button', { name: '刷新', exact: true }).last().click();
  await status
    .getByText(/60\s*\/\s*120/)
    .first()
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await status.scrollIntoViewIfNeeded();
  await status.screenshot({ path: path.join(out, 'mobile.png') });
  assert(await status.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const stopped = report.jobs.at(-1);
  await Promise.all([
    page.waitForRequest((r) => r.method() === 'DELETE' && r.url().includes('/jobs/' + stopped)),
    status.getByRole('button', { name: '取消分析' }).click(),
  ]);
  await status
    .getByText(/已取消/)
    .first()
    .waitFor();
  assert(report.cancelled.includes(stopped), JSON.stringify(report));
  await status.getByRole('button', { name: /重试/ }).click();
  await status
    .getByText(/60\s*\/\s*120/)
    .first()
    .waitFor();
  const replaced = report.jobs.at(-1);
  await current.getByRole('button', { name: '最近 30 天', exact: true }).last().click();
  await page.waitForRequest((r) => r.method() === 'GET' && r.url().includes('/analytics/jobs/'));
  assert(report.cancelled.includes(replaced));
  stage = 'done';
  await status.waitFor({ state: 'hidden' });
}
