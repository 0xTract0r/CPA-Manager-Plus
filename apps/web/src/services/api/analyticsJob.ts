import axios from 'axios';
import type { MonitoringAnalyticsRequest, MonitoringAnalyticsResponse } from './usageService';

export interface AnalyticsProgress {
  /** 本地生成的提交标识，仅用于同一任务后续的查询、取消和局部重试。 */
  client?: string;
  id: string;
  status: 'queued' | 'running' | 'failed' | 'cancelled' | 'done';
  stage: 'queued' | 'current' | 'selectors' | 'comparison' | 'done';
  completed: number;
  total: number;
  elapsed_ms: number;
  processed_calls?: number;
  processed_tokens?: number;
  partial?: MonitoringAnalyticsResponse;
  result?: MonitoringAnalyticsResponse;
  error?: string;
}

export interface AnalyticsObserver {
  background: boolean;
  onProgress: (view: AnalyticsProgress) => void;
  retry?: AnalyticsProgress;
}

const newClient = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
// 只在本标签页内恢复明确交给后台的任务。结果和凭据均不写入浏览器存储。
const saved = new Map<string, { id: string; client: string; expires: number }>();
const pause = (signal: AbortSignal, ms: number) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });

export async function runAnalyticsJob(
  url: string,
  headers: Record<string, string> | undefined,
  request: MonitoringAnalyticsRequest,
  signal: AbortSignal,
  observer: AnalyticsObserver,
  timeout: number
): Promise<MonitoringAnalyticsResponse | null> {
  const scope = JSON.stringify([url, { ...request, now_ms: undefined }]);
  for (const [key, item] of saved) if (item.expires < Date.now()) saved.delete(key);
  // 每次全新分析有自己的服务端去重范围。即使旧 DELETE 尚未送达，
  // 新 POST 也不能领到正在取消的任务；只有恢复和局部重试沿用旧标识。
  const prior = observer.retry?.status === 'cancelled' ? undefined : observer.retry;
  const resume = observer.retry ? undefined : saved.get(scope);
  if (resume) observer.background = true;
  const client = prior?.client ?? resume?.client ?? newClient();
  const config = { headers, timeout, params: { client } };
  let id = prior?.id ?? resume?.id;
  let partial = prior?.partial;
  let retry = prior?.status === 'failed';
  let canResume = Boolean(id);
  let polls = 0;
  const path = () => url + '/' + encodeURIComponent(id || '');
  const remember = () => {
    if (id) saved.set(scope, { id, client, expires: Date.now() + 15 * 60_000 });
  };
  // POST 未收到 ID 时也必须在响应到达后清理任务。不能只中断本地轮询。
  try {
    // StrictMode 会立即撤销首次挂载，等本轮 effect 结束后再提交。
    await pause(signal, 0);
    while (!signal.aborted) {
      let view: AnalyticsProgress;
      try {
        if (!id) {
          const created = await axios.post<AnalyticsProgress>(url, request, config);
          if (created.status !== 202 || !created.data?.id) throw new Error('Invalid job response');
          view = created.data;
          id = view.id;
        } else if (retry) {
          view = (await axios.post<AnalyticsProgress>(path(), null, { ...config, signal })).data;
          retry = false;
        } else {
          view = (
            await axios.get<AnalyticsProgress>(path(), {
              ...config,
              signal,
              params: { client, partial: partial ? 0 : 1 },
            })
          ).data;
        }
      } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        if (!id && (status === 404 || status === 405)) return null;
        if (canResume && status === 404) {
          saved.delete(scope);
          observer.background = false;
          canResume = false;
          id = undefined;
          retry = false;
          partial = undefined;
          continue;
        }
        throw error;
      }
      if (signal.aborted) break;
      if (
        !view ||
        id !== view.id ||
        !['queued', 'running', 'failed', 'cancelled', 'done'].includes(view.status)
      ) {
        throw new Error('Invalid job status');
      }
      if (view.status === 'done' || view.status === 'failed' || view.status === 'cancelled')
        saved.delete(scope);
      if (view.status === 'done' && view.result) return view.result;
      if (view.status === 'done') throw new Error('Missing analytics result');
      partial = view.partial ?? partial;
      observer.onProgress({
        ...view,
        client,
        partial: view.status === 'cancelled' ? undefined : partial,
      });
      if (view.status === 'failed' || view.status === 'cancelled')
        throw new Error(view.error || view.status);
      await pause(signal, polls++ < 4 ? 300 : 1000);
    }
    throw new DOMException('Cancelled', 'AbortError');
  } finally {
    if (signal.aborted && id) {
      if (observer.background) remember();
      else {
        saved.delete(scope);
        void axios.delete(path(), config).catch(() => undefined);
      }
    }
  }
}
