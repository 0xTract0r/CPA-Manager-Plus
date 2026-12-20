import { useCallback, useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import styles from './UsageTimeRangeControl.module.scss';
import {
  CUSTOM_QUICK_TIME_RANGES,
  VISIBLE_TIME_RANGES,
  formatDateTimeLocalInput,
  getCustomQuickRangeBounds,
  getLocalDayStartMs,
  parseDateTimeLocalInput,
  validateCustomRangeInputs,
  type CustomQuickTimeRange,
  type UsageQuickRollingRange,
  type UsageTimeRangeBounds,
  type UsageTimeRangeValue,
  type UsageVisibleTimeRange,
} from './timeRangePresets';

// 顶部一键滚动快捷档：调用方按页面需要提供要暴露的滚动档及其已本地化的标签
// （监控页用 monitoring.range_*，用量分析页用 usage_time_range.quick_*）。
export type UsageTimeRangeQuickPreset = {
  value: UsageQuickRollingRange;
  label: string;
};

export type UsageTimeRangeControlProps = {
  value: UsageTimeRangeValue;
  customRange: UsageTimeRangeBounds | null;
  t: TFunction;
  ariaLabel: string;
  // 顶部一行一键快捷档（滚动语义）。为空/未提供时只渲染日历预设 + 自定义，与上游行为一致。
  quickPresets?: ReadonlyArray<UsageTimeRangeQuickPreset>;
  onPresetChange: (range: Exclude<UsageTimeRangeValue, 'custom'>) => void;
  onCustomRangeApply: (range: UsageTimeRangeBounds) => void;
};

const LABEL_KEYS: Record<UsageVisibleTimeRange, string> = {
  today: 'usage_time_range.today',
  yesterday: 'usage_time_range.yesterday',
  this_week: 'usage_time_range.this_week',
  this_month: 'usage_time_range.this_month',
  custom: 'usage_time_range.custom',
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
  quickPresets,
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

  const handleShortcutClick = useCallback(
    (preset: UsageQuickRollingRange) => {
      setModalOpen(false);
      onPresetChange(preset);
    },
    [onPresetChange]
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
        {quickPresets && quickPresets.length > 0 ? (
          <div className={styles.shortcutRow} role="group" aria-label={ariaLabel}>
            {quickPresets.map((preset) => {
              const active = value === preset.value;
              return (
                <Button
                  key={preset.value}
                  type="button"
                  variant={active ? 'primary' : 'secondary'}
                  size="sm"
                  aria-pressed={active}
                  onClick={() => handleShortcutClick(preset.value)}
                >
                  {preset.label}
                </Button>
              );
            })}
          </div>
        ) : null}
        <SegmentedTabs<UsageTimeRangeValue>
          responsiveFullWidth={false}
          ariaLabel={ariaLabel}
          activeTab={value}
          onChange={handleRangeChange}
          items={VISIBLE_TIME_RANGES.map((range) => ({
            id: range,
            label: t(LABEL_KEYS[range]),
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
