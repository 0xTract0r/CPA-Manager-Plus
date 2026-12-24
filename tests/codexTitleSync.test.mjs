import assert from 'node:assert/strict';
import { test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { readTitles, syncTitles } from '../bin/local/sync-codex-titles.mjs';
const id = '00000000-0000-0000-0000-000000000001';
const row = (name, date = '2026-11-07T10:00:00Z') => ({ id, thread_name: name, updated_at: date });
test('newest name wins; partial and invalid index lines are skipped', () => {
  const data =
    [row('new'), row('old', '2026-11-06T10:00:00Z'), { ...row('bad'), id: 'invalid' }]
      .map(JSON.stringify)
      .join('\n') + '\n{"id":';
  assert.equal(readTitles(data).length, 1);
  assert.equal(readTitles(data)[0].title, 'new');
});
test('retry is idempotent; rename syncs without restart; only metadata is sent', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cpamp-title-test-'));
  const index = path.join(dir, 'index.jsonl');
  const received = [];
  let fail = true;
  const server = http.createServer(async (req, res) => {
    assert.equal(req.method, 'PUT');
    assert.equal(req.url, '/usage-service/conversation-titles');
    assert.equal(req.headers.authorization, 'Bearer test-only');
    let body = '';
    for await (const chunk of req) body += chunk;
    const { items } = JSON.parse(body);
    received.push(items);
    res.writeHead(fail ? 503 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ accepted: items.length }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await fs.writeFile(index, JSON.stringify({ ...row('first'), prompt: 'never upload' }));
    const options = {
      url: `http://127.0.0.1:${server.address().port}`,
      key: 'test-only',
      index,
      sent: new Map(),
    };
    await assert.rejects(syncTitles(options), /HTTP 503/);
    assert.equal(options.sent.size, 0);
    fail = false;
    assert.equal((await syncTitles(options)).synced, 1);
    assert.equal((await syncTitles(options)).synced, 0);
    await fs.appendFile(index, '\n' + JSON.stringify(row('renamed', '2026-11-07T11:00:00Z')));
    assert.equal((await syncTitles(options)).synced, 1);
    assert.equal(received.at(-1)[0].title, 'renamed');
    assert.deepEqual(Object.keys(received[0][0]).sort(), ['session_id', 'title', 'updated_at_ms']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true });
  }
});
