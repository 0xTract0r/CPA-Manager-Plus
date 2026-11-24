/** 仅传递兼容页的只读定位信息，不选择编辑/删除目标，不传递凭证内容。 */
export type CompatibilityFileContext = {
  kind: 'credential-file-context-v1';
  fileName: string;
  selectionKey: string;
  returnSearch: string;
};

const validFileName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 1024 &&
  value !== '.' && value !== '..' && !/[\\/\u0000-\u001f]/.test(value);

export const buildCompatibilityFileContext = (
  fileName: string,
  selectionKey: string,
  returnSearch: string
): CompatibilityFileContext | null => {
  if (!validFileName(fileName) || !selectionKey || selectionKey.length > 4096 ||
      returnSearch.length > 8192 || (returnSearch !== '' && !returnSearch.startsWith('?')) ||
      /[\r\n\u0000]/.test(returnSearch)) return null;
  return { kind: 'credential-file-context-v1', fileName, selectionKey, returnSearch };
};

export const readCompatibilityFileContext = (value: unknown): CompatibilityFileContext | null => {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  if (input.kind !== 'credential-file-context-v1' || typeof input.selectionKey !== 'string' ||
      typeof input.returnSearch !== 'string' || typeof input.fileName !== 'string') return null;
  // 返回地址始终由页面固定为 /accounts；不接受任意 pathname/URL。
  return buildCompatibilityFileContext(input.fileName, input.selectionKey, input.returnSearch);
};

export const resolveCompatibilityFileContext = <T extends { name: string }>(
  context: CompatibilityFileContext | null,
  files: readonly T[],
  keyOf: (file: T) => string,
  isRuntimeOnly: (file: T) => boolean
): T | null => {
  if (!context) return null;
  const matches = files.filter((file) => keyOf(file) === context.selectionKey);
  if (matches.length !== 1 || matches[0].name !== context.fileName ||
      files.filter((file) => file.name === context.fileName).length !== 1 || isRuntimeOnly(matches[0])) return null;
  return matches[0];
};

/** 聚焦仅限当前已显示的唯一按钮；绝不修改列表/筛选/分页/选择或触发 click。 */
export const focusCompatibilityFileEditor = <T extends { name: string }>(
  context: CompatibilityFileContext | null,
  files: readonly T[],
  visibleFiles: readonly T[],
  keyOf: (file: T) => string,
  isRuntimeOnly: (file: T) => boolean,
  root: ParentNode | null
): boolean => {
  const file = resolveCompatibilityFileContext(context, files, keyOf, isRuntimeOnly);
  if (!file || !root || !visibleFiles.some((item) => item.name === file.name && keyOf(item) === keyOf(file))) return false;
  const targets = Array.from(root.querySelectorAll<HTMLButtonElement>('button[data-testid]'))
    .filter((button) => button.dataset.testid === `auth-file-account-settings-${file.name}`);
  if (targets.length !== 1 || targets[0].disabled || targets[0].getClientRects().length === 0) return false;
  targets[0].scrollIntoView({ block: 'center' });
  targets[0].focus({ preventScroll: true });
  return true;
};
