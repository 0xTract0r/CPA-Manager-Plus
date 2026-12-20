// 侧栏可折叠分组的展开态持久化。
//
// 复刻上游 v2 `navPreferences.ts` 里与「分组展开态」相关的几个自包含纯函数，
// 只保留 localStorage 读写，不引入 v2 的 pin/收藏（CANONICAL_NAV_IDS）、flyout
// portal 等耦合 v2 `/v8` 后端产品形态的基建。我们 core 仍是 `/v0`，fork 菜单项
// 也不在 v2 的固定枚举里，故不照搬 navRegistry。
//
// 存储结构：`{ [sectionId]: boolean }`，value 为该分组是否展开。key 前缀与 v2
// 保持一致（`cpamp-nav-sections:v1:`），并按 routeBase 作用域区分主入口与 demo。

export const NAV_SECTIONS_STORAGE_KEY_PREFIX = 'cpamp-nav-sections:v1:';

export interface StorageReader {
  getItem: (key: string) => string | null;
}

export interface StorageWriter {
  setItem: (key: string, value: string) => void;
}

function getBrowserLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
    return null;
  } catch {
    return null;
  }
}

// 归一化 routeBase 为作用域片段：空 / 根路径统一成 `/`，否则去掉首尾斜杠后补一个前导斜杠。
export function buildNavSectionsScope(routeBase = ''): string {
  const trimmed = routeBase.trim();
  if (!trimmed || trimmed === '/') {
    return '/';
  }
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
}

export function getNavSectionsStorageKey(routeBase = ''): string {
  return `${NAV_SECTIONS_STORAGE_KEY_PREFIX}${buildNavSectionsScope(routeBase)}`;
}

// 仅接受 JSON 对象里 value 为 boolean 的条目，其它一律丢弃，保证读到的结构可信。
export function parseOpenNavSections(raw: string | null | undefined): Record<string, boolean> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        ([, value]) => typeof value === 'boolean'
      )
    ) as Record<string, boolean>;
  } catch {
    return {};
  }
}

export function readOpenNavSections(
  storageKey: string,
  storage?: StorageReader | null
): Record<string, boolean> {
  const target = storage === undefined ? getBrowserLocalStorage() : storage;
  if (!target) return {};
  try {
    return parseOpenNavSections(target.getItem(storageKey));
  } catch {
    return {};
  }
}

export function writeOpenNavSections(
  storageKey: string,
  sections: Record<string, boolean>,
  storage?: StorageWriter | null
): boolean {
  const target = storage === undefined ? getBrowserLocalStorage() : storage;
  if (!target) return false;
  try {
    target.setItem(storageKey, JSON.stringify(sections));
    return true;
  } catch {
    return false;
  }
}
