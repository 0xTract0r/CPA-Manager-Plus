import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';

type Props = {
  fileName: string | null;
  disabled: boolean;
  visible: boolean;
  onLocate: () => void;
  onReturn: () => void;
};

/** 只定位现有受控按钮，不自动打开编辑器或读取原件。 */
export function CompatibilityFileNotice({ fileName, disabled, visible, onLocate, onReturn }: Props) {
  const { t } = useTranslation();
  return (
    <div role="note">
      <p>{fileName
        ? t('accounts.compatibility_file_context', { name: fileName })
        : t('accounts.compatibility_file_unavailable')}</p>
      {fileName && !visible ? <p role="status">{t('accounts.compatibility_file_not_visible')}</p> : null}
      <p>{t('accounts.compatibility_delete_scope')}</p>
      <Button variant="secondary" disabled={disabled || !fileName || !visible}
        onClick={() => { if (!disabled && fileName && visible) onLocate(); }}>
        {t('accounts.locate_compatibility_editor')}
      </Button>
      <Button variant="secondary" onClick={onReturn}>
        {t('accounts.return_to_credential')}
      </Button>
    </div>
  );
}
