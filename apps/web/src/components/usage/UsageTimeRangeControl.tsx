import { useCallback, useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import styles from './UsageTimeRangeControl.module.scss';
import {
  CUSTOM_QUICK_TIME_RANGES,
  formatDateTimeLocalInput,
  getCustomQuickRangeBounds,
  getLocalDayStartMs,
  parseDateTimeLocalInput,
  validateCustomRangeInputs,
  type CustomQuickTimeRange,
  type UsageTimeRangeBounds,
  type UsageTimeRangeValue,
} from './timeRangePresets';

// 单组一行的时间范围档位（滚动与日历混合的常用档）：调用方按页面提供有序的 value+已本地化
// label 列表（含 'custom'），控件整行渲染为一个 SegmentedTabs，不再拆成「滚动一行 + 日历一行」。
export type UsageTimeRangePreset = {
  value: UsageTimeRangeValue;
  label: string;
};

export type UsageTimeRangeControlProps = {
  value: UsageTimeRangeValue;
  customRange: UsageTimeRangeBounds | null;
  t: TFunction;
  ariaLabel: string;
  // 有序的单组档位（滚动/日历混合 + 'custom'），由调用方本地化好标签。'custom' 点击打开弹层。
  presets: ReadonlyArray<UsageTimeRangePreset>;
  onPresetChange: (range: Exclude<UsageTimeRangeValue, 'custom'>) => void;
  onCustomRangeApply: (range: UsageTimeRangeBounds) => void;
};

const QUICK_LABEL_KEYS: Record<CustomQuickTimeRange, string> = {
  '24h': 'usage_time_range.quick_24h',
  '7d': 'usage_time_range.quick_7d',
  '30d': 'usage_time_range.quick_30d',
  '6m': 'usage_time_range.quick_6m',
};

const getInitialDraft = (customRange: UsageTimeRangeBounds | null) => {
  const nowMs = Date.now();
  if (customRange && Number.isFinite(customRange.startMs) && Number.isFinite(customRange.endMs)) {
    return {
      startInput: formatDateTimeLocalInput(customRange.startMs),
      endInput: formatDateTimeLocalInput(customRange.endMs),
    };
  }
  return {
    startInput: formatDateTimeLocalInput(getLocalDayStartMs(nowMs)),
    endInput: formatDateTimeLocalInput(nowMs),
  };
};

export function UsageTimeRangeControl({
  value,
  customRange,
  t,
  ariaLabel,
  presets,
  onPresetChange,
  onCustomRangeApply,
}: UsageTimeRangeControlProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [draftStartInput, setDraftStartInput] = useState('');
  const [draftEndInput, setDraftEndInput] = useState('');
  const [activeQuickPreset, setActiveQuickPreset] = useState<CustomQuickTimeRange | null>(null);

  const openCustomModal = useCallback(() => {
    const draft = getInitialDraft(customRange);
    setDraftStartInput(draft.startInput);
    setDraftEndInput(draft.endInput);
    setActiveQuickPreset(null);
    setModalOpen(true);
  }, [customRange]);

  useEffect(() => {
    if (value === 'custom' && !modalOpen && customRange) {
      const draft = getInitialDraft(customRange);
      setDraftStartInput(draft.startInput);
      setDraftEndInput(draft.endInput);
    }
  }, [customRange, modalOpen, value]);

  const handleRangeChange = useCallback(
    (range: UsageTimeRangeValue) => {
      if (range === 'custom') {
        openCustomModal();
        return;
      }
      setModalOpen(false);
      onPresetChange(range);
    },
    [onPresetChange, openCustomModal]
  );

  const handleQuickPresetClick = useCallback((preset: CustomQuickTimeRange) => {
    const bounds = getCustomQuickRangeBounds(preset, Date.now());
    setDraftStartInput(formatDateTimeLocalInput(bounds.startMs));
    setDraftEndInput(formatDateTimeLocalInput(bounds.endMs));
    setActiveQuickPreset(preset);
  }, []);

  const handleDraftStartChange = useCallback((nextValue: string) => {
    setDraftStartInput(nextValue);
    setActiveQuickPreset(null);
  }, []);

  const handleDraftEndChange = useCallback((nextValue: string) => {
    setDraftEndInput(nextValue);
    setActiveQuickPreset(null);
  }, []);

  const validationError = validateCustomRangeInputs(draftStartInput, draftEndInput);
  const validationMessage = validationError
    ? t(`usage_time_range.${validationError === 'required' ? 'error_required' : 'error_invalid'}`)
    : null;

  const handleConfirm = useCallback(() => {
    const startMs = parseDateTimeLocalInput(draftStartInput);
    const endMs = parseDateTimeLocalInput(draftEndInput);
    if (startMs === null || endMs === null || startMs >= endMs) return;
    setModalOpen(false);
    onCustomRangeApply({ startMs, endMs });
  }, [draftEndInput, draftStartInput, onCustomRangeApply]);

  return (
    <>
      <div className={styles.control}>
        <SegmentedTabs<UsageTimeRangeValue>
          responsiveFullWidth={false}
          ariaLabel={ariaLabel}
          activeTab={value}
          onChange={handleRangeChange}
          items={presets.map((preset) => ({
            id: preset.value,
            label: preset.label,
          }))}
        />
      </div>
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={t('usage_time_range.custom')}
        width={560}
        footer={
          <div className={styles.footer}>
            <Button variant="secondary" size="sm" onClick={() => setModalOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleConfirm}
              disabled={Boolean(validationError)}
            >
              {t('common.confirm')}
            </Button>
          </div>
        }
      >
        <div className={styles.body}>
          <div className={styles.quickSection}>
            <span className={styles.sectionLabel}>{t('usage_time_range.quick_section')}</span>
            <div className={styles.quickGrid}>
              {CUSTOM_QUICK_TIME_RANGES.map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  variant={activeQuickPreset === preset ? 'primary' : 'secondary'}
                  size="sm"
                  aria-pressed={activeQuickPreset === preset}
                  onClick={() => handleQuickPresetClick(preset)}
                >
                  {t(QUICK_LABEL_KEYS[preset])}
                </Button>
              ))}
            </div>
          </div>
          <div className={styles.inputGrid}>
            <Input
              type="datetime-local"
              label={t('usage_time_range.start_label')}
              value={draftStartInput}
              onChange={(event) => handleDraftStartChange(event.target.value)}
              aria-invalid={Boolean(validationError)}
            />
            <Input
              type="datetime-local"
              label={t('usage_time_range.end_label')}
              value={draftEndInput}
              onChange={(event) => handleDraftEndChange(event.target.value)}
              aria-invalid={Boolean(validationError)}
            />
          </div>
          {validationMessage ? (
            <div className={styles.error} role="alert">
              {validationMessage}
            </div>
          ) : null}
        </div>
      </Modal>
    </>
  );
}
