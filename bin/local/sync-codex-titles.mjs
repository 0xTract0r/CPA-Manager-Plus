#!/usr/bin/env node
// 本机索引只提取标题元数据，绝不读取 rollout、正文或账户文件。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export function readTitles(content) {
  const titles = new Map();
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    } // 追加中的最后一行留待下次读取。
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row?.id || ''))
      continue;
    const title = typeof row.thread_name === 'string' ? row.thread_name.trim() : '';
    const time = Date.parse(row.updated_at);
    if (!title || Buffer.byteLength(title) > 2048 || !Number.isSafeInteger(time) || time <= 0)
      continue;
    const item = { session_id: `codex:${row.id}`, title, updated_at_ms: time };
    const previous = titles.get(item.session_id);
    if (!previous || previous.updated_at_ms <= time) titles.set(item.session_id, item);
  }
  return [...titles.values()];
}

export async function syncTitles({ url, key, index, sent = new Map(), signal }) {
  const target = new URL(url);
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  )
    throw new Error('Invalid cpamp URL');
  if (!key) throw new Error('CPA_MANAGER_ADMIN_KEY is required');
  const stat = await fs.stat(index);
  if (stat.size > 64 * 1024 * 1024) throw new Error('Index exceeds 64 MiB');
  const titles = readTitles(await fs.readFile(index, 'utf8'));
  const changed = titles.filter((item) => sent.get(item.session_id) !== JSON.stringify(item));
  for (let start = 0; start < changed.length; start += 500) {
    const items = changed.slice(start, start + 500);
    const response = await fetch(new URL('/usage-service/conversation-titles', target), {
      method: 'PUT',
      redirect: 'error',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Title sync HTTP ${response.status}`);
    const result = await response.json();
    if (result.accepted !== items.length) throw new Error('Title sync count mismatch');
    for (const item of items) sent.set(item.session_id, JSON.stringify(item));
  }
  return { indexed: titles.length, synced: changed.length };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log(
      'Usage: CPA_MANAGER_ADMIN_KEY=... node bin/local/sync-codex-titles.mjs --url <cpamp-origin> [--index <session_index.jsonl>] [--interval <seconds>] [--once]\nDefault: watch ~/.codex/session_index.jsonl every 10 seconds. Only ID/title/update time are sent.'
    );
    return;
  }
  const values = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--once') {
      values.once = true;
      continue;
    }
    if (!['--url', '--index', '--interval'].includes(args[i]) || !args[i + 1])
      throw new Error('Invalid arguments; use --help');
    values[args[i].slice(2)] = args[++i];
  }
  if (!values.url) throw new Error('--url is required');
  const interval = Number(values.interval || 10);
  if (!Number.isFinite(interval) || interval < 2 || interval > 3600)
    throw new Error('--interval must be 2..3600 seconds');
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  const options = {
    url: values.url,
    key: process.env.CPA_MANAGER_ADMIN_KEY,
    index: values.index || path.join(os.homedir(), '.codex', 'session_index.jsonl'),
    sent: new Map(),
    signal: controller.signal,
  };
  if (!options.key) throw new Error('CPA_MANAGER_ADMIN_KEY is required');
  do {
    try {
      const result = await syncTitles(options);
      if (result.synced || values.once) console.log(JSON.stringify(result));
    } catch (error) {
      if (controller.signal.aborted) break;
      // 不打印响应正文、请求头、索引标题或凭据。
      console.error(
        error.message.startsWith('Title sync HTTP')
          ? error.message
          : 'Title sync failed; check URL, credential and local index'
      );
      if (values.once) {
        process.exitCode = 1;
        break;
      }
    }
    if (values.once) break;
    try {
      await delay(interval * 1000, undefined, { signal: controller.signal });
    } catch {
      break;
    }
  } while (!controller.signal.aborted);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error('Title sync configuration error; use --help');
    process.exitCode = 1;
  });
}
