import nacl from 'tweetnacl';
import { apiClient } from '@/services/api/client';

export const compactionModes = ['standard', 'structured', 'structured_recent'] as const;
export type CompactionMode = (typeof compactionModes)[number];

export type RouteSettings = {
  provider_name: string;
  base_url: string;
  alias: string;
  display_name: string;
  description: string;
  upstream_model: string;
  vision_model: string;
  disabled: boolean;
  compaction_mode?: CompactionMode;
};

export type PrivateRoute = RouteSettings & { id: string };
export type RouteCatalog = {
  configured: boolean;
  revision: string;
  key_public: string;
  routes: PrivateRoute[];
  vision_models?: string[];
  legacyOnly?: boolean;
};
export type RouteChange =
  | { action: 'delete'; id: string }
  | { action: 'update' | 'create'; id: string; settings: RouteSettings };

const endpoint = '/config/private-routes';

export function routeSettings(route?: PrivateRoute, clone = false): RouteSettings {
  // Only an explicit capability from this gateway enables the editor.
  const mode = route?.compaction_mode;
  return {
    provider_name: route?.provider_name ?? '',
    base_url: route?.base_url ?? '',
    alias: clone ? '' : (route?.alias ?? ''),
    display_name: route?.display_name ?? '',
    description: route?.description ?? '',
    upstream_model: route?.upstream_model ?? '',
    vision_model: route?.vision_model ?? 'off',
    disabled: clone || (route?.disabled ?? false),
    ...(!clone && mode && compactionModes.includes(mode) ? { compaction_mode: mode } : {}),
  };
}

export const normalizeBase = (value: string) => value.trim().replace(/\/+$/, '');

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
function wrapKey(
  info: RouteCatalog,
  change: Exclude<RouteChange, { action: 'delete' }>,
  key: string
) {
  const recipient = Uint8Array.from(atob(info.key_public), (c) => c.charCodeAt(0));
  const sender = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const plain = new TextEncoder().encode(
    [info.revision, change.action, change.id, change.settings.base_url, key].join('\n')
  );
  try {
    const sealed = nacl.box(plain, nonce, recipient, sender.secretKey);
    return btoa(String.fromCharCode(...sender.publicKey, ...nonce, ...sealed));
  } finally {
    sender.secretKey.fill(0);
    plain.fill(0);
  }
}

export async function savePrivateRoute(info: RouteCatalog, change: RouteChange, key = '') {
  if (!info.configured || info.legacyOnly) throw new Error('Read-only route catalog');
  const body = {
    revision: info.revision,
    ...change,
    ...(key && change.action !== 'delete' ? { key_box: wrapKey(info, change, key) } : {}),
  };
  const result = verifyCatalog(await apiClient.patch<RouteCatalog>(endpoint, body));
  if (!result.configured) throw new Error('Route binding missing');
  return result;
}
