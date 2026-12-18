import { useTranslation } from 'react-i18next';
import type { ComponentType } from 'react';
import {
  IconBan,
  IconCircleHelp,
  IconFilterAll,
  IconPercentCircle,
  IconShieldCheck,
  IconTriangleAlert,
  type IconProps,
} from '@/components/ui/icons';
import type { AccountStatusFilter } from '@/features/accounts/model/accountRows';
import styles from './AccountStatusQuickFilters.module.scss';

interface AccountStatusQuickFiltersProps {
  value: AccountStatusFilter;
  onChange: (value: AccountStatusFilter) => void;
}

type QuickFilterItem = {
  value: AccountStatusFilter;
  labelKey: string;
  Icon: ComponentType<IconProps>;
};

// 一键快捷筛选：每一项都对应「状态筛选」下拉里已有的取值，共享同一个 statusFilter
// state，因此点 chip 与改下拉完全等价、互相同步，不新增任何筛选业务逻辑。
const QUICK_FILTERS: readonly QuickFilterItem[] = [
  { value: 'all', labelKey: 'accounts.filter_all', Icon: IconFilterAll },
  { value: 'available', labelKey: 'accounts.status_available', Icon: IconShieldCheck },
  { value: 'problem', labelKey: 'accounts.status_problem', Icon: IconTriangleAlert },
  { value: 'low', labelKey: 'accounts.status_low', Icon: IconPercentCircle },
  { value: 'exhausted', labelKey: 'accounts.status_exhausted', Icon: IconPercentCircle },
  { value: 'disabled', labelKey: 'accounts.status_disabled', Icon: IconBan },
  { value: 'unconfirmed', labelKey: 'accounts.metric_unconfirmed', Icon: IconCircleHelp },
];

export function AccountStatusQuickFilters({ value, onChange }: AccountStatusQuickFiltersProps) {
  const { t } = useTranslation();

  return (
    <div
      className={styles.root}
      role="group"
      aria-label={t('accounts.quick_filter_label', { defaultValue: '快捷状态筛选' })}
    >
      {QUICK_FILTERS.map(({ value: filterValue, labelKey, Icon }) => {
        const isActive = value === filterValue;
        const label = t(labelKey);
        return (
          <button
            key={filterValue}
            type="button"
            className={[styles.chip, isActive ? styles.chipActive : ''].filter(Boolean).join(' ')}
            aria-pressed={isActive}
            title={label}
            onClick={() => onChange(filterValue)}
          >
            <span className={styles.chipIcon} aria-hidden="true">
              <Icon size={15} />
            </span>
            <span className={styles.chipLabel}>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
