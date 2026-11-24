import { act, create } from 'react-test-renderer';
import { describe, it, expect, vi } from 'vitest';
import { CompatibilityFileNotice } from './CompatibilityFileNotice';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ui/Button', () => ({ Button: ({ children, variant: _variant, ...props }: any) => <button {...props}>{children}</button> }));
const render = (fileName: string | null, disabled = false, visible = true) => {
 const onLocate = vi.fn(), onReturn = vi.fn(); let tree: ReturnType<typeof create>;
 act(() => { tree = create(<CompatibilityFileNotice fileName={fileName} visible={visible} disabled={disabled} onLocate={onLocate} onReturn={onReturn} />); });
 return { tree: tree!, onLocate, onReturn };
};
describe('compatibility notice', () => {
 it('does not locate a verified file not shown by current filters/page and explains why', () => {
  const r=render('ordinary.json',false,false);const locate=r.tree.root.findAllByType('button')[0];
  expect(locate.props.disabled).toBe(true);act(() => locate.props.onClick());expect(r.onLocate).not.toHaveBeenCalled();
  expect(r.tree.root.findAllByProps({role:'status'})[0].children).toContain('accounts.compatibility_file_not_visible');
 });

 it('offers an explicit locate action only for a verified ordinary file, without invoking it at mount', () => {
  const r=render('ordinary.json'); expect(r.onLocate).not.toHaveBeenCalled();
  const [locate, back]=r.tree.root.findAllByType('button'); expect(locate.props.disabled).toBe(false);
  act(() => locate.props.onClick()); expect(r.onLocate).toHaveBeenCalledOnce();
  act(() => back.props.onClick()); expect(r.onReturn).toHaveBeenCalledOnce();
  expect(r.tree.root.findAllByType('input')).toHaveLength(0); expect(r.tree.root.findAllByType('textarea')).toHaveLength(0);
 });
 it('cannot invoke locating after mismatch or duplicate rejection and still offers return', () => {
  const r=render(null); const [locate,back]=r.tree.root.findAllByType('button');
  expect(locate.props.disabled).toBe(true); act(() => locate.props.onClick()); expect(r.onLocate).not.toHaveBeenCalled();
  act(() => back.props.onClick()); expect(r.onReturn).toHaveBeenCalledOnce();
 });
 it('respects original disabled controls even if a programmatic callback is attempted', () => {
  const r=render('ordinary.json',true);const locate=r.tree.root.findAllByType('button')[0];
  expect(locate.props.disabled).toBe(true);act(() => locate.props.onClick());expect(r.onLocate).not.toHaveBeenCalled();
 });
});
