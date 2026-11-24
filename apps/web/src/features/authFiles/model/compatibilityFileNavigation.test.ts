import { describe, expect, it, vi } from 'vitest';
import { buildCompatibilityFileContext, readCompatibilityFileContext, resolveCompatibilityFileContext, focusCompatibilityFileEditor } from './compatibilityFileNavigation';
const file = { name: 'ordinary.json', key: 'ordinary.json\u0000fixture-1', runtimeOnly: false, rawCredential: 'must-not-travel' };
const keyOf = (value: typeof file) => value.key;
const runtimeOnly = (value: typeof file) => value.runtimeOnly;
const context = () => buildCompatibilityFileContext(file.name, file.key, '?view=accounts&account=fixture-1&detailTab=config')!;
describe('compatibility file navigation is read-only metadata', () => {
 it('carries only display identity and return search, never file content or arbitrary URL', () => {
  const value = readCompatibilityFileContext({ ...context(), rawCredential: file.rawCredential, rawJsonText: 'secret', returnTo: 'https://foreign.invalid' });
  expect(value).toEqual(context());
  expect(Object.keys(value!)).toEqual(['kind', 'fileName', 'selectionKey', 'returnSearch']);
  expect(JSON.stringify(value)).not.toContain('must-not-travel');
 });
 it('resolves only one exact current file and does not select or mutate it', () => {
  const files = [file]; const before = JSON.stringify(files);
  expect(resolveCompatibilityFileContext(context(), files, keyOf, runtimeOnly)).toBe(file);
  expect(JSON.stringify(files)).toBe(before);
 });
 it('rejects missing, changed name, foreign identity, duplicate, and runtime-only sources', () => {
  for (const files of [[], [{ ...file, name: 'changed.json' }], [{ ...file, key: 'foreign' }], [file, { ...file }], [file, { ...file, key: 'different-member' }], [{ ...file, runtimeOnly: true }]])
   expect(resolveCompatibilityFileContext(context(), files, keyOf, runtimeOnly)).toBeNull();
 });
 it('does not infer or fallback to an array position or a filename-only match', () => {
  expect(resolveCompatibilityFileContext(context(), [{ ...file, key: file.name }], keyOf, runtimeOnly)).toBeNull();
 });
 it('rejects malformed state and external return addresses', () => {
  for (const value of [null, 'ordinary.json', {}, { ...context(), kind: 'unknown' }, { ...context(), returnSearch: 'https://foreign.invalid' }, { ...context(), returnSearch: '//foreign.invalid' }, { ...context(), returnSearch: '?bad\nvalue' }])
   expect(readCompatibilityFileContext(value)).toBeNull();
 });
 it('rejects traversal and invalid file names; query-shaped name cannot choose a target', () => {
  for (const name of ['', '..', '../ordinary.json', 'a/b', 'a\\b', 'a\u0000b']) expect(buildCompatibilityFileContext(name, file.key, '')).toBeNull();
  const other = buildCompatibilityFileContext('ordinary.json?name=foreign', file.key, '')!;
  expect(resolveCompatibilityFileContext(other, [file], keyOf, runtimeOnly)).toBeNull();
 });
 it('preserves current detail/filter URL search without inventing or rewriting it', () => {
  const search = '?view=accounts&provider=codex&page=2&account=ordinary%00key&detailTab=config';
  expect(buildCompatibilityFileContext(file.name, file.key, search)?.returnSearch).toBe(search);
 });
 it('bounds state metadata and allows no-context legacy visits', () => {
  expect(buildCompatibilityFileContext(file.name, 'a'.repeat(4097), '')).toBeNull();
  expect(buildCompatibilityFileContext(file.name, file.key, '?'+'a'.repeat(8192))).toBeNull();
  expect(readCompatibilityFileContext(undefined)).toBeNull();
 });
});

describe('focus-only compatibility action preserves deletion scope', () => {
 const setup = () => {
  const button = { dataset: { testid: 'auth-file-account-settings-ordinary.json' }, disabled: false,
   getClientRects: () => [{}], scrollIntoView: vi.fn(), focus: vi.fn(), click: vi.fn() };
  const root = { querySelectorAll: vi.fn(() => [button]) };
  return { button, root, node: root as unknown as ParentNode };
 };
 it('focuses only a visible verified button without clicking or changing provider/status/page/search/selection', () => {
  const r=setup();const before=Object.freeze({ provider:'codex', disabledOnly:true, problemOnly:false, search:'existing', page:3, selected:Object.freeze(['sentinel']) });
  const state=JSON.stringify(before);const files=Object.freeze([Object.freeze({...file})]);
  expect(focusCompatibilityFileEditor(context(),files,files,keyOf,runtimeOnly,r.node)).toBe(true);
  expect(r.button.focus).toHaveBeenCalledOnce();expect(r.button.click).not.toHaveBeenCalled();expect(JSON.stringify(before)).toBe(state);
 });
 it('rejects a file outside the current page/filters without querying DOM or widening the visible list', () => {
  const r=setup();const visible=Object.freeze([{...file,name:'sentinel.json',key:'sentinel'}]);const before=JSON.stringify(visible);
  expect(focusCompatibilityFileEditor(context(),[file],visible,keyOf,runtimeOnly,r.node)).toBe(false);
  expect(r.root.querySelectorAll).not.toHaveBeenCalled();expect(r.button.focus).not.toHaveBeenCalled();expect(JSON.stringify(visible)).toBe(before);
 });
 it('rejects missing, duplicate, disabled, or CSS-hidden edit buttons without clicking', () => {
  for (const mode of ['missing','duplicate','disabled','hidden']) {
   const r=setup();if(mode==='missing')r.root.querySelectorAll.mockReturnValue([]);
   if(mode==='duplicate')r.root.querySelectorAll.mockReturnValue([r.button,r.button]);
   if(mode==='disabled')r.button.disabled=true;if(mode==='hidden')r.button.getClientRects=()=>[];
   expect(focusCompatibilityFileEditor(context(),[file],[file],keyOf,runtimeOnly,r.node)).toBe(false);expect(r.button.focus).not.toHaveBeenCalled();expect(r.button.click).not.toHaveBeenCalled();
  }
 });
});
