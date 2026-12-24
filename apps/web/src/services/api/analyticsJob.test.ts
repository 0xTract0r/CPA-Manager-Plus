import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { runAnalyticsJob, type AnalyticsProgress } from './analyticsJob';

afterEach(() => {
  vi.restoreAllMocks();
});

it('starts a distinct job while the previous cancellation is still pending', async () => {
  const signal = new AbortController();
  const result = { generated_at_ms: 1, granularity: 'day' };
  const view: AnalyticsProgress = {
    id: 'old',
    stage: 'queued',
    status: 'queued',
    completed: 0,
    total: 0,
    elapsed_ms: 0,
  };
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const remove = vi.spyOn(axios, 'delete').mockImplementation(async () => {
    await pending;
    return { status: 200, data: {} };
  });
  const post = vi
    .spyOn(axios, 'post')
    .mockResolvedValueOnce({ status: 202, data: view })
    .mockResolvedValueOnce({ status: 202, data: { ...view, id: 'new', status: 'done', result } });
  const request = { from_ms: 1234, to_ms: 123456789 };
  const first = runAnalyticsJob(
    '/jobs',
    undefined,
    request,
    signal.signal,
    { background: false, onProgress: () => signal.abort() },
    30000
  );
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(remove).toHaveBeenCalledOnce();
  try {
    await expect(
      runAnalyticsJob(
        '/jobs',
        undefined,
        request,
        new AbortController().signal,
        { background: false, onProgress: vi.fn() },
        30000
      )
    ).resolves.toEqual(result);
    const callParams = (config: unknown) =>
      (config as { params?: { client?: string } } | undefined)?.params?.client;
    expect(callParams(post.mock.calls[0][2])).not.toEqual(callParams(post.mock.calls[1][2]));
    expect(callParams(remove.mock.calls[0][1])).toBe(callParams(post.mock.calls[0][2]));
  } finally {
    release();
  }
});

it('does not poll a cancelled id or retain its partial result on retry', async () => {
  const result = { generated_at_ms: 10, granularity: 'day' };
  const post = vi
    .spyOn(axios, 'post')
    .mockResolvedValue({ status: 202, data: { status: 'done', id: 'new', result } });
  const get = vi.spyOn(axios, 'get').mockRejectedValue(new Error('polled cancelled id'));
  const retry: AnalyticsProgress = {
    status: 'cancelled',
    id: 'old',
    partial: result,
    stage: 'comparison',
    completed: 0,
    total: 0,
    elapsed_ms: 50,
  };
  await expect(
    runAnalyticsJob(
      '/jobs',
      undefined,
      { from_ms: 2, to_ms: 123456789 },
      new AbortController().signal,
      { background: false, retry, onProgress: vi.fn() },
      30000
    )
  ).resolves.toEqual(result);
  expect(get).not.toHaveBeenCalled();
  expect(post.mock.calls[0][0]).toBe('/jobs');
});
