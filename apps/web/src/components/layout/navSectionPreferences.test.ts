import { describe, expect, it } from 'vitest';
import {
  NAV_SECTIONS_STORAGE_KEY_PREFIX,
  buildNavSectionsScope,
  getNavSectionsStorageKey,
  parseOpenNavSections,
  readOpenNavSections,
  writeOpenNavSections,
} from './navSectionPreferences';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    store,
  };
}

describe('navSectionPreferences', () => {
  it('scopes the storage key by routeBase', () => {
    expect(getNavSectionsStorageKey('')).toBe(`${NAV_SECTIONS_STORAGE_KEY_PREFIX}/`);
    expect(getNavSectionsStorageKey('/')).toBe(`${NAV_SECTIONS_STORAGE_KEY_PREFIX}/`);
    expect(buildNavSectionsScope('/demo/')).toBe('/demo');
    expect(getNavSectionsStorageKey('demo')).toBe(`${NAV_SECTIONS_STORAGE_KEY_PREFIX}/demo`);
  });

  it('keeps only boolean entries when parsing persisted sections', () => {
    expect(parseOpenNavSections(null)).toEqual({});
    expect(parseOpenNavSections('not json')).toEqual({});
    expect(parseOpenNavSections('[true]')).toEqual({});
    expect(
      parseOpenNavSections(
        JSON.stringify({ overview: true, gateway: false, bogus: 'yes', nested: { a: 1 } })
      )
    ).toEqual({ overview: true, gateway: false });
  });

  it('round-trips open sections through a storage adapter', () => {
    const storage = createMemoryStorage();
    const key = getNavSectionsStorageKey('');
    expect(readOpenNavSections(key, storage)).toEqual({});

    const written = writeOpenNavSections(key, { operations: true, system: false }, storage);
    expect(written).toBe(true);
    expect(readOpenNavSections(key, storage)).toEqual({ operations: true, system: false });
  });

  it('degrades safely when storage is unavailable', () => {
    expect(readOpenNavSections(getNavSectionsStorageKey(''), null)).toEqual({});
    expect(writeOpenNavSections(getNavSectionsStorageKey(''), { overview: true }, null)).toBe(false);
  });
});
