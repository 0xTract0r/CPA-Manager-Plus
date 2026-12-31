import nacl from 'tweetnacl';
import { apiClient } from '@/services/api/client';

export const compactionModes = ['standard', 'structured', 'structured_recent'] as const;
export type CompactionMode = (typeof compactionModes)[number];
export const visionModes = ['auto', 'quick', 'detail'] as const;
export type VisionSource = {
  id: string;
  label: string;
  models: string[];
  manual_model?: boolean;
  unverified_models?: string[];
  egress_missing?: boolean;
  direct_available?: boolean;
};

const visionErrors = new Set([
  'vision_destination',
  'vision_dns',
  'vision_connection',
  'vision_timeout',
  'vision_auth',
  'vision_not_found',
  'vision_rate_limit',
  'vision_upstream',
  'vision_rejected',
  'vision_response',
  'vision_proxy',
  'vision_channel_unavailable',
]);

export function visionTestError(error: unknown): string {
  const e = error as { status?: number; code?: string; data?: { error?: unknown } } | undefined;
  if (e?.status === 409) return 'stale';
  if (e?.status === 400) return 'vision_invalid';
  if (e?.code === 'ECONNABORTED' || e?.code === 'ETIMEDOUT') return 'vision_timeout';
  const reason = e?.data?.error;
  return typeof reason === 'string' && visionErrors.has(reason) ? reason : 'vision_failed';
}
export type VisionResult = { model: string; elapsed_ms: number; text: string };
export type RouteTiming = {
  route_id: string;
  request_id: string;
  started_at_ms: number;
  total_ms: number;
  vision_ms?: number;
  ready_ms?: number;
  connect_ms?: number;
  tls_ms?: number;
  write_ms?: number;
  headers_ms?: number;
  content_ms?: number;
  text_ms?: number;
  gap_ms?: number;
  flush_ms?: number;
  attempts?: number;
  reused?: boolean;
  failed?: boolean;
};

export const imageModes = ['auto', 'native', 'separate', 'off'] as const;
export type RouteSettings = {
  image_mode?: (typeof imageModes)[number];
  provider_name: string;
  base_url: string;
  alias: string;
  display_name: string;
  description: string;
  upstream_model: string;
  vision_model: string;
  vision_source?: string;
  vision_direct?: boolean;
  vision_base_url?: string;
  vision_mode?: (typeof visionModes)[number];
  backup_route_id?: string;
  use_backup?: boolean;
  disabled: boolean;
  compaction_mode?: CompactionMode;
};

export type PrivateRoute = RouteSettings & { id: string; vision_key_set?: boolean };
export type RouteCatalog = {
  text_probe?: boolean;
  native_targets?: Array<{ base_url: string; upstream_model: string }>;
  configured: boolean;
  revision: string;
  key_public: string;
  routes: PrivateRoute[];
  vision_models?: string[];
  vision_sources?: VisionSource[];
  timings?: RouteTiming[];
  legacyOnly?: boolean;
};
export type RouteChange =
  | { action: 'delete'; id: string }
  | { action: 'update' | 'create'; id: string; settings: RouteSettings };

const endpoint = '/config/private-routes';

export function routeSettings(
  route?: PrivateRoute,
  clone = false,
  extended = route?.vision_source !== undefined || route?.backup_route_id !== undefined
): RouteSettings {
  // Only an explicit capability from this gateway enables the editor.
  const mode = route?.compaction_mode;
  return {
    ...(!clone && route?.image_mode ? { image_mode: route.image_mode } : {}),
    provider_name: route?.provider_name ?? '',
    base_url: route?.base_url ?? '',
    alias: clone ? '' : (route?.alias ?? ''),
    display_name: route?.display_name ?? '',
    description: route?.description ?? '',
    upstream_model: route?.upstream_model ?? '',
    vision_model: route?.vision_model ?? 'off',
    ...(extended
      ? {
          vision_source: route?.vision_source || 'codex',
          ...(!clone && route?.vision_source?.startsWith('channel:') && route.vision_direct
            ? { vision_direct: true }
            : {}),
          vision_base_url: route?.vision_base_url ?? '',
          vision_mode: route?.vision_mode ?? 'auto',
          backup_route_id: clone ? '' : (route?.backup_route_id ?? ''),
          use_backup: !clone && !!route?.use_backup,
        }
      : {}),
    disabled: clone || (route?.disabled ?? false),
    ...(!clone && mode && compactionModes.includes(mode) ? { compaction_mode: mode } : {}),
  };
}

export const normalizeBase = (value: string) => value.trim().replace(/\/+$/, '');
export const customVision = (source?: string) =>
  source === 'custom-openai' || source === 'custom-anthropic';

export function canKeepVisionKey(route: PrivateRoute | undefined, fields: RouteSettings) {
  return (
    !!route &&
    route.vision_key_set !== false &&
    customVision(route.vision_source) &&
    route.vision_source === fields.vision_source &&
    !!route.vision_base_url &&
    normalizeBase(route.vision_base_url) === normalizeBase(fields.vision_base_url ?? '')
  );
}

// The gateway independently validates the URL and the resolved destination.
export function isPublicBase(value: string) {
  const match = /^https:\/\/([a-zA-Z0-9.-]+)(?::443)?((?:\/[a-zA-Z0-9._~-]+)*)\/?$/.exec(value);
  if (!match || match[2].split('/').some((part) => part === '.' || part === '..')) return false;
  try {
    const { hostname } = new URL(value);
    return (
      hostname.includes('.') &&
      hostname.length <= 253 &&
      !/^(?:\d+\.){3}\d+$/.test(hostname) &&
      !/\.(localhost|local|internal|lan|home|onion|arpa)$/.test(hostname) &&
      hostname.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
    );
  } catch {
    return false;
  }
}

// Older gateways did not advertise a catalog. An explicit empty list must stay empty.
export function visionChoices(advertised?: string[]) {
  if (advertised === undefined) return ['gpt-6.2-sol', 'gpt-6.1-sol'];
  if (!Array.isArray(advertised)) return [];
  return [
    ...new Set(
      advertised.filter(
        (id) =>
          typeof id === 'string' &&
          /^gpt-[a-z0-9.-]{1,64}$/.test(id) &&
          !id.startsWith('gpt-image-')
      )
    ),
  ];
}

function verifyCatalog(data: RouteCatalog) {
  if (data.configured === false) return { ...data, routes: [] };
  if (!data.configured || !Array.isArray(data.routes) || !data.revision || !data.key_public) {
    throw new Error('Invalid private route catalog');
  }
  return data;
}

export async function loadPrivateRoutes(): Promise<RouteCatalog> {
  try {
    return verifyCatalog(await apiClient.get<RouteCatalog>(endpoint));
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
    // An older gateway can still serve the original route. Keep it read-only.
    const legacy = await apiClient.get<{
      configured: boolean;
      settings?: RouteSettings;
      base_url: string;
    }>('/config/cc-bridge');
    return {
      legacyOnly: true,
      revision: '',
      key_public: '',
      configured: legacy.configured,
      routes:
        legacy.configured && legacy.settings
          ? [
              {
                ...legacy.settings,
                provider_name: 'Compute Cheap',
                base_url: legacy.base_url,
                id: 'legacy',
              },
            ]
          : [],
    };
  }
}

// The gateway verifies the envelope against this exact revision, operation,
// route ID and destination. No cleartext key enters the panel HTTP client.
function wrapKey(info: RouteCatalog, binding: string[], key: string) {
  const recipient = Uint8Array.from(atob(info.key_public), (c) => c.charCodeAt(0));
  const sender = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const plain = new TextEncoder().encode([info.revision, ...binding, key].join('\n'));
  try {
    const sealed = nacl.box(plain, nonce, recipient, sender.secretKey);
    return btoa(String.fromCharCode(...sender.publicKey, ...nonce, ...sealed));
  } finally {
    sender.secretKey.fill(0);
    plain.fill(0);
  }
}

function visionEnvelope(
  info: RouteCatalog,
  action: 'create' | 'update' | 'test_vision',
  id: string,
  fields: RouteSettings,
  key: string
) {
  if (!key) return {};
  const { vision_source, vision_base_url } = fields;
  if (!vision_source || !customVision(vision_source) || !vision_base_url) {
    throw new Error('Missing custom vision destination');
  }
  return {
    vision_key_box: wrapKey(info, [action, id, 'vision', vision_source, vision_base_url], key),
  };
}

export async function testVision(info: RouteCatalog, id: string, fields: RouteSettings, key = '') {
  if (!info.configured || info.legacyOnly || !Array.isArray(info.vision_sources)) {
    throw new Error('Vision tests are unavailable');
  }
  const { vision_source, vision_model, vision_mode, vision_base_url, vision_direct } = fields;
  const result = await apiClient.patch<VisionResult>(
    endpoint,
    {
      revision: info.revision,
      action: 'test_vision',
      id,
      settings: {
        vision_source,
        vision_model,
        vision_mode,
        vision_base_url,
        ...(vision_source?.startsWith('channel:') && vision_direct ? { vision_direct: true } : {}),
      },
      ...visionEnvelope(info, 'test_vision', id, fields, key),
    },
    { timeout: 60000 }
  );
  if (!result?.model || typeof result.text !== 'string' || !Number.isFinite(result.elapsed_ms)) {
    throw new Error('Invalid vision result');
  }
  return result;
}

export async function savePrivateRoute(
  info: RouteCatalog,
  change: RouteChange,
  key = '',
  visionKey = ''
) {
  if (!info.configured || info.legacyOnly) throw new Error('Read-only route catalog');
  const body = {
    revision: info.revision,
    ...change,
    ...(key && change.action !== 'delete'
      ? { key_box: wrapKey(info, [change.action, change.id, change.settings.base_url], key) }
      : {}),
    ...(change.action !== 'delete'
      ? visionEnvelope(info, change.action, change.id, change.settings, visionKey)
      : {}),
  };
  const result = verifyCatalog(await apiClient.patch<RouteCatalog>(endpoint, body));
  if (!result.configured) throw new Error('Route binding missing');
  return result;
}

export function nativeTarget(info: RouteCatalog, fields: RouteSettings) {
  return (
    !fields.use_backup &&
    info.native_targets?.some(
      (t) =>
        t.base_url === normalizeBase(fields.base_url) &&
        t.upstream_model === fields.upstream_model.trim()
    ) === true
  );
}

export function usesNative(info: RouteCatalog, fields: RouteSettings) {
  return (
    (fields.image_mode === 'native' || fields.image_mode === 'auto') && nativeTarget(info, fields)
  );
}

export async function testText(info: RouteCatalog, id: string, fields: RouteSettings, key = '') {
  if (!info.configured || info.legacyOnly || !info.text_probe)
    throw new Error('Text tests are unavailable');
  const { base_url, upstream_model } = fields;
  const res = await apiClient.patch<{ ok: boolean; elapsed_ms: number }>(
    endpoint,
    {
      revision: info.revision,
      action: 'test_text',
      id,
      settings: { base_url, upstream_model },
      ...(key ? { key_box: wrapKey(info, ['test_text', id, base_url], key) } : {}),
    },
    { timeout: 60000 }
  );
  if (res?.ok !== true || !Number.isFinite(res.elapsed_ms)) throw new Error('Invalid text result');
  return res.elapsed_ms;
}

export function textTestError(err: unknown) {
  const e = err as { status?: number; code?: string; data?: { error?: unknown } };
  if (e?.status === 409) return 'stale';
  if (e?.status === 400) return 'text_invalid';
  if (e?.code === 'ECONNABORTED' || e?.code === 'ETIMEDOUT') return 'text_timeout';
  const label = e?.data?.error;
  if (
    typeof label === 'string' &&
    [
      'text_response',
      'text_auth',
      'text_not_found',
      'text_dns',
      'text_destination',
      'text_rate_limit',
      'text_rejected',
      'text_timeout',
    ].includes(label)
  )
    return label;
  return 'text_failed';
}

// A hidden draft may be incomplete or contain an unconfirmed replacement key.
export function retainedVision(saved?: RouteSettings) {
  return {
    vision_model: saved?.vision_model ?? 'off',
    vision_source: saved?.vision_source ?? 'codex',
    vision_mode: saved?.vision_mode ?? 'auto',
    vision_base_url: saved?.vision_base_url ?? '',
    vision_direct: saved?.vision_direct,
  };
}
