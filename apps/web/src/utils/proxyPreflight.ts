/**
 * 代理输入统一预检 helper。
 *
 * 目标：凡是填代理的地方，保存 / 下一步前先做「格式校验 + 后端连通性探针」，双过才放行。
 * 流程 = 先跑格式校验（各入口复用自己已有的 validateProxyUrl 语义）→ 格式过再调
 * probeProxyConnectivity → 返回归一结果 { ok, exitIp, reason, message }。
 *
 * message 是给用户看的中文错误 / 提示；有 i18n 就走传入的 translate，没有就回退中文字面
 * （与周边入口文案一致）。
 */
import {
  probeProxyConnectivity,
  type ProxyProbeReason,
  type ProxyProbeResult,
} from '@/services/api/proxyProbe';
import type { ApiClientRequestScope } from '@/services/api/client';

/** 允许的代理 scheme（与各入口现有 validateProxyUrl 保持一致）。 */
const PROXY_URL_ALLOWED_SCHEMES = new Set(['http', 'https', 'socks5', 'socks5h']);

/** 格式校验结果：valid=false 时 reason 区分「未填」与「格式非法」。 */
export interface ProxyFormatCheck {
  valid: boolean;
  reason?: 'empty' | 'invalid';
}

/**
 * 通用代理格式校验（http/https/socks5/socks5h）。
 * 空串按 `empty` 处理，交由调用方决定语义（必填入口拦截 / 可选入口跳过）。
 */
export const validateProxyUrlFormat = (proxyUrl: string): ProxyFormatCheck => {
  const trimmed = (proxyUrl || '').trim();
  if (!trimmed) {
    return { valid: false, reason: 'empty' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'invalid' };
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (!PROXY_URL_ALLOWED_SCHEMES.has(scheme) || !parsed.hostname) {
    return { valid: false, reason: 'invalid' };
  }
  return { valid: true };
};

/** reason → 中文回退文案（无 i18n / i18n 缺 key 时使用）。 */
export const PROXY_PREFLIGHT_FALLBACK_MESSAGES: Record<ProxyProbeReason, string> = {
  ok: '连通正常',
  empty_proxy_url: '请填写代理',
  invalid_proxy_url: '代理格式非法',
  dial_failed: '无法经该代理连通',
  timeout: '连通超时',
  probe_failed: '探测失败，请重试',
};

/** 预检归一结果。message 恒为可直接展示的字符串。 */
export interface ProxyPreflightResult {
  ok: boolean;
  exitIp: string;
  reason: ProxyProbeReason;
  message: string;
}

export interface RunProxyPreflightOptions {
  /** 格式校验器：复用各入口已有的 validateProxyUrl 语义。默认走通用 validateProxyUrlFormat。 */
  formatValidator?: (proxyUrl: string) => ProxyFormatCheck;
  /** i18n 文案解析：传 reason 返回本地化字符串；返回空则回退中文字面。 */
  translate?: (reason: ProxyProbeReason) => string | undefined;
  /** 探针实现（默认真实 probeProxyConnectivity）；便于测试注入。第二参透传 requestScope。 */
  probe?: (proxyUrl: string, requestScope?: ApiClientRequestScope) => Promise<ProxyProbeResult>;
  /**
   * 连通性探针的请求 scope（apiBase + managementKey）。透传给 probe，使探针打到当前连接对应的
   * 后端实例（而非全局默认实例）；缺省时走 probeProxyConnectivity 的无 scope 分支（全局 apiClient）。
   */
  requestScope?: ApiClientRequestScope;
  /**
   * 代理输入的「变更前原值」。当传入、且当前非空 proxyUrl 与其（去除首尾空白后）逐字符相同，
   * 视为「未变更」：该值此前已校验 / 已落库，直接放行——跳过格式与连通性探针，避免用户仅改无关
   * 字段（模型列表 / 日志级别 / 农场设置）时被临时不通的旧代理阻断保存并空等探针。
   * 仅当代理为新填（无原值）或已变更时才走完整校验；后端写入侧 400 + 运行时 fail-closed 仍兜底。
   */
  previousProxyUrl?: string;
}

const resolveMessage = (
  reason: ProxyProbeReason,
  translate?: (reason: ProxyProbeReason) => string | undefined
): string => {
  const localized = translate?.(reason);
  if (localized) return localized;
  return PROXY_PREFLIGHT_FALLBACK_MESSAGES[reason];
};

/**
 * 单个代理地址的完整预检：格式校验 → 连通性探针。
 * 格式不过：直接返回 empty/invalid，不触网。
 * 格式过：调探针，把 ok / exitIp / reason 一并归一返回。
 */
export async function runProxyPreflight(
  proxyUrl: string,
  options: RunProxyPreflightOptions = {}
): Promise<ProxyPreflightResult> {
  const trimmedProxyUrl = (proxyUrl || '').trim();
  // 未变更放行：当前非空且与「变更前原值」逐字符相同 → 跳过格式与连通性校验，直接放行。
  // exitIp 留空表示「未新做探针」，让调用方不展示「已连通(出口 IP)」提示。
  const previousProxyUrl = (options.previousProxyUrl ?? '').trim();
  if (trimmedProxyUrl !== '' && trimmedProxyUrl === previousProxyUrl) {
    return {
      ok: true,
      exitIp: '',
      reason: 'ok',
      message: resolveMessage('ok', options.translate),
    };
  }

  const formatValidator = options.formatValidator ?? validateProxyUrlFormat;
  const format = formatValidator(proxyUrl);
  if (!format.valid) {
    const reason: ProxyProbeReason =
      format.reason === 'empty' ? 'empty_proxy_url' : 'invalid_proxy_url';
    return { ok: false, exitIp: '', reason, message: resolveMessage(reason, options.translate) };
  }

  const probeFn = options.probe ?? probeProxyConnectivity;
  // 仅当传入 requestScope 时才带第二参，保持无 scope 调用方（及其既有单参调用约定）不变；
  // 有 scope 时透传给探针，使其打到当前连接对应的后端实例。
  const probe =
    options.requestScope !== undefined
      ? await probeFn(proxyUrl.trim(), options.requestScope)
      : await probeFn(proxyUrl.trim());
  return {
    ok: probe.ok,
    exitIp: probe.exitIp,
    reason: probe.reason,
    message: resolveMessage(probe.reason, options.translate),
  };
}

/**
 * 保存/认证前的单代理预检门禁（可选代理入口用）。
 * - 空串 → 直接放行（passed:true），由调用方语义决定是否需要代理。
 * - 非空 → 先触发 onProbeStart（用于置探测中 loading 态、禁用保存按钮），跑预检，
 *   不过则回调 onFail(message) 并返回 passed:false，过则返回 passed:true。
 */
export async function ensureProxyReachableForSave(params: {
  proxyUrl: string;
  translate?: (reason: ProxyProbeReason) => string | undefined;
  onProbeStart?: () => void;
  onFail: (message: string, result: ProxyPreflightResult) => void;
  probe?: (proxyUrl: string) => Promise<ProxyProbeResult>;
  /** 该入口代理输入的变更前原值；与当前值相同则跳过探针（见 RunProxyPreflightOptions.previousProxyUrl）。 */
  previousProxyUrl?: string;
}): Promise<{ passed: boolean; result?: ProxyPreflightResult }> {
  const trimmed = (params.proxyUrl || '').trim();
  if (!trimmed) return { passed: true };

  params.onProbeStart?.();
  const result = await runProxyPreflight(trimmed, {
    translate: params.translate,
    probe: params.probe,
    previousProxyUrl: params.previousProxyUrl,
  });
  if (!result.ok) {
    params.onFail(result.message, result);
    return { passed: false, result };
  }
  return { passed: true, result };
}

/**
 * 批量代理预检（OpenAI 多 key entry 每个可带独立代理）。
 * 只探非空项，遇到第一个不过即回调 onFail(message, index) 并短路返回 false。
 *
 * `previousProxyUrls` 传入这批 entry 的「变更前已落库代理值集合」（顺序无关，按值匹配）：
 * 当某个待保存代理值已存在于该集合，视为「未变更 / 此前已校验」，跳过其探针；只对新增或改动
 * 出来的新代理值做完整校验，避免用户改无关字段时逐个空等旧代理探针。
 */
// ===== 代理查重（二级校验 / L2）=====
//
// 反关联提醒：同认证类型的两个账号共用同一出口代理 → 出口 IP 聚类 → 可被上游关联。故凡是填代理的入口
// （新增账号 OAuth / 编辑已有账号代理）都会做本地秒级查重（L2）。查重命中只做「软提醒」：
// 就地展示警告（含占用账号数 + 账号名），提交时弹确认框，用户确认后照常继续；不再强制阻断。
// 查重是纯前端比较，不新增后端。

/** 参与查重的账号最小视图（各入口从自己的账号列表映射得到）。 */
export interface ProxyOwnerAccount {
  /** 账号唯一标识（auth 文件名）；用于 excludeName 排除自身。 */
  name: string;
  /** 账号展示名（备注优先，回退文件名）；用于冲突提示文案。缺省时回退 name。 */
  label?: string;
  /** 该账号当前的 proxy_url（可空）。 */
  proxyUrl: string;
  /** 认证类型；未知类型不参与反关联查重。 */
  provider?: string;
}

/** 认证类型归一化，Claude Code/Anthropic 属于同一 Claude 认证族。 */
export const normalizeProxyProvider = (value: string): string => {
  const key = value.trim().toLowerCase().replace(/[ _]+/g, '-');
  if (key === 'unknown') return '';
  if (['claude-code', 'anthropic'].includes(key)) return 'claude';
  if (['x-ai', 'grok'].includes(key)) return 'xai';
  return key;
};

/**
 * 归一化 proxy_url 用于查重比较：
 * - 去首尾空白；
 * - scheme 与 host 转小写；
 * - 端口保留；
 * - 账号密码（userinfo）原样保留、大小写敏感——同 host:port 但不同凭据视为不同出口会话，
 *   不算重复；
 * - path/query 保留（代理 URL 通常无 path，防御性保留以免误判）。
 * 非法 URL（历史脏值）退化为「去空白 + 整串小写」比较，避免抛错。
 */
export const normalizeProxyForCompare = (proxyUrl: string): string => {
  const trimmed = (proxyUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
    const host = parsed.hostname.toLowerCase();
    const port = parsed.port ? `:${parsed.port}` : '';
    const cred =
      parsed.username || parsed.password
        ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
        : '';
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    return `${scheme}://${cred}${host}${port}${path}${parsed.search}`;
  } catch {
    return trimmed.toLowerCase();
  }
};

/** 查重比较选项：只比较同认证类型；编辑自身账号时用 excludeName 排除自己。 */
export interface ProxyDuplicateOptions {
  provider: string;
  excludeName?: string;
}

/** 代理占用情况：实际占用该代理的同类型账号数 + 用于展示的账号名列表。 */
export interface ProxyDuplicateUsage {
  /** 实际占用该代理的账号数（按账号唯一 name 计数；同展示名的多个账号分别计数）。 */
  count: number;
  /**
   * 展示名列表（去重、保持首次出现顺序）。同一展示名对应多个账号时追加「×N」，
   * 保证展示出来的名字与 count 对得上（例如 count=3 → ['AC-14 ×2', 'AC-15']）。
   */
  labels: string[];
}

/** 无占用（常量，避免重复分配）。 */
export const EMPTY_PROXY_DUPLICATE_USAGE: ProxyDuplicateUsage = { count: 0, labels: [] };

/**
 * 找出「已经在使用同一 proxy_url」的现有账号条目（每个账号一条，按 name 去重）。
 * - proxyUrl 为空 → 返回 []（是否必填由各入口的格式校验负责，这里不越权拦空）。
 * - options.provider：只比较同认证类型的账号，未知类型不参与。
 * - options.excludeName：排除该 name 的账号（编辑自身账号代理时排除自己）。
 */
const collectAccountsUsingProxy = (
  proxyUrl: string,
  accounts: ProxyOwnerAccount[],
  options: ProxyDuplicateOptions
): Array<{ name: string; label: string }> => {
  const target = normalizeProxyForCompare(proxyUrl);
  if (!target) return [];
  const { excludeName } = options;
  const provider = normalizeProxyProvider(options.provider);
  if (!provider) return [];
  const matched: Array<{ name: string; label: string }> = [];
  const seenNames = new Set<string>();
  for (const account of accounts) {
    if (normalizeProxyProvider(account.provider ?? '') !== provider) continue;
    if (excludeName !== undefined && account.name === excludeName) continue;
    if (normalizeProxyForCompare(account.proxyUrl) !== target) continue;
    // 同一账号（同 name）在列表里重复出现时只计一次，避免虚高占用数。
    if (seenNames.has(account.name)) continue;
    seenNames.add(account.name);
    matched.push({ name: account.name, label: (account.label || '').trim() || account.name });
  }
  return matched;
};

/**
 * 找出「已经在使用同一 proxy_url」的现有账号，返回它们的展示名（label ?? name）。
 * 空结果表示无占用。展示名去重，保持首次出现顺序。
 * 需要占用账号数时请用 `findProxyDuplicateUsage`（本函数按展示名去重，不反映实际账号数）。
 */
export function findAccountsUsingProxy(
  proxyUrl: string,
  accounts: ProxyOwnerAccount[],
  options: ProxyDuplicateOptions
): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const { label } of collectAccountsUsingProxy(proxyUrl, accounts, options)) {
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

/**
 * 统计「已经在使用同一 proxy_url」的现有账号：返回实际占用账号数 + 展示名列表。
 * 规则与 `findAccountsUsingProxy` 一致（同类型、排除自身、归一化比较），
 * 区别是 count 按实际账号计数——同展示名的多个账号也分别计入，并在展示名后追加「×N」。
 */
export function findProxyDuplicateUsage(
  proxyUrl: string,
  accounts: ProxyOwnerAccount[],
  options: ProxyDuplicateOptions
): ProxyDuplicateUsage {
  const matched = collectAccountsUsingProxy(proxyUrl, accounts, options);
  if (matched.length === 0) return EMPTY_PROXY_DUPLICATE_USAGE;
  const order: string[] = [];
  const perLabel = new Map<string, number>();
  for (const { label } of matched) {
    if (!perLabel.has(label)) order.push(label);
    perLabel.set(label, (perLabel.get(label) ?? 0) + 1);
  }
  return {
    count: matched.length,
    labels: order.map((label) => {
      const times = perLabel.get(label) ?? 1;
      return times > 1 ? `${label} ×${times}` : label;
    }),
  };
}

export async function ensureProxiesReachableForSave(params: {
  proxyUrls: string[];
  translate?: (reason: ProxyProbeReason) => string | undefined;
  onProbeStart?: () => void;
  onFail: (message: string, index: number, result: ProxyPreflightResult) => void;
  probe?: (proxyUrl: string) => Promise<ProxyProbeResult>;
  previousProxyUrls?: string[];
}): Promise<boolean> {
  const targets = params.proxyUrls
    .map((url, index) => ({ url: (url || '').trim(), index }))
    .filter((target) => target.url);
  if (targets.length === 0) return true;

  // 变更前已落库的代理值集合（去空白、去空值）；命中即视为未变更 → 跳过该项探针。
  const previousProxyUrls = new Set(
    (params.previousProxyUrls ?? []).map((url) => (url || '').trim()).filter((url) => url !== '')
  );

  params.onProbeStart?.();
  for (const target of targets) {
    const result = await runProxyPreflight(target.url, {
      translate: params.translate,
      probe: params.probe,
      // 命中已落库集合 → 把当前值当作「原值」传入，触发 runProxyPreflight 的未变更放行。
      previousProxyUrl: previousProxyUrls.has(target.url) ? target.url : undefined,
    });
    if (!result.ok) {
      params.onFail(result.message, target.index, result);
      return false;
    }
  }
  return true;
}
