#!/usr/bin/env node
// 独立、离线的标题导出器。只使用 Node 内置模块，既不请求网关，也不需要管理凭据。
import { createReadStream } from 'node:fs';
import { readdir, stat, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import path from 'node:path';

const help =
  'node export-conversation-titles.mjs [--source codex|claude|both] [--days 30] [--out titles.json] [--codex-home DIR] [--claude-home DIR]';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const options = {};
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log(help);
  process.exit(0);
}
for (let i = 0; i < args.length; i += 2) {
  if (
    !['--source', '--days', '--out', '--codex-home', '--claude-home'].includes(args[i]) ||
    !args[i + 1] ||
    args[i + 1].startsWith('--')
  ) {
    console.error(help);
    process.exit(2);
  }
  options[args[i].slice(2)] = args[i + 1];
}
const source = options.source || 'codex';
const days = Number(options.days ?? 30);
if (
  !['codex', 'claude', 'both'].includes(source) ||
  !Number.isSafeInteger(days) ||
  days < 1 ||
  days > 3650
) {
  console.error(help);
  process.exit(2);
}
const since = Date.now() - days * 86400000;
const found = new Map();
const skipped = [];
function add(client, id, title, ts) {
  if (
    !uuid.test(id) ||
    typeof title !== 'string' ||
    !title.trim() ||
    Buffer.byteLength(title) > 2048 ||
    !Number.isSafeInteger(ts) ||
    ts < since
  )
    return;
  const sid = client + ':' + id;
  if ((found.get(sid)?.updated_at_ms || 0) <= ts)
    found.set(sid, {
      session_id: sid,
      title: title.trim().replace(/[\r\n]+/g, ' '),
      updated_at_ms: ts,
    });
}
async function* records(file, metadataOnly = false) {
  const lines = createInterface({
    input: createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (metadataOnly && !/^\s*\{\s*"type"\s*:\s*"(custom-title|ai-title)"/.test(line)) continue;
    try {
      yield JSON.parse(line);
    } catch {
      /* 正在写入的尾行 */
    }
  }
}
async function codex() {
  const home = options['codex-home'] || process.env.CODEX_HOME || path.join(homedir(), '.codex');
  for await (const row of records(path.join(home, 'session_index.jsonl'))) {
    if (row) add('codex', row.id, row.thread_name, Date.parse(row.updated_at));
  }
}
async function claude() {
  const root = path.join(
    options['claude-home'] || process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'),
    'projects'
  );
  for (const project of await readdir(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const dir = path.join(root, project.name);
    for (const file of await readdir(dir, { withFileTypes: true })) {
      const id = path.basename(file.name, '.jsonl');
      if (!file.isFile() || !file.name.endsWith('.jsonl') || !uuid.test(id)) continue;
      const name = path.join(dir, file.name);
      const updated = Math.floor((await stat(name)).mtimeMs);
      if (updated < since) continue;
      let custom, auto;
      for await (const row of records(name, true)) {
        if (row.sessionId !== id) continue;
        if (row.type === 'custom-title') custom = row.customTitle;
        if (row.type === 'ai-title') auto = row.aiTitle;
      }
      add('claude', id, custom || auto, updated);
    }
  }
}
try {
  for (const [key, run] of Object.entries({ codex, claude })) {
    if (source !== 'both' && source !== key) continue;
    try {
      await run();
    } catch (err) {
      if (source !== 'both' || err.code !== 'ENOENT') throw err;
      skipped.push(key);
    }
  }
  const items = [...found.values()];
  if (!items.length) {
    console.error('未发现有效标题，请检查目录、客户端和时间范围。');
    process.exitCode = 1;
  } else {
    const payload = JSON.stringify({ items }, null, 2);
    if (Buffer.byteLength(payload) > 2 * 1024 * 1024) throw Error('size');
    await writeFile(options.out || 'titles.json', payload, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    console.log(JSON.stringify({ exported: items.length, skipped }));
  }
} catch (e) {
  console.error(
    e.code === 'EEXIST'
      ? '文件已存在，请使用 --out 指定新文件名。'
      : e.message === 'size'
        ? '文件超过 2 MB，请用 --days 缩小范围。'
        : '导出失败，请检查索引、目录和读写权限。'
  );
  process.exitCode = 1;
}
