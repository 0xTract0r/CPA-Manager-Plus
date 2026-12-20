import type { PropsWithChildren } from 'react';
import { SegmentedTabs, type SegmentedTabItem } from '@/components/ui/SegmentedTabs';
import styles from '@/features/aiProviders/AiProvidersPage.module.scss';

/**
 * 供应商编辑抽屉的分页外壳。
 *
 * 这里只负责把「现有表单内容」装进「配置 / 连通性 / 模型」等分页里，复刻上游 v2
 * ProviderWorkspaceDrawer 的分页抽屉 UX。它不改变任何字段、校验、proxy 预检或反关联逻辑——
 * 分页面板始终挂载（非激活页用 display:none 隐藏），因此所有受控输入、连通性测试状态、
 * 模型发现弹窗的生命周期与改造前完全一致。
 */

/** 抽屉分页标识：配置 / 连通性 / 模型。具体抽屉按自身是否具备该内容来决定展示哪些分页。 */
export type ProviderDrawerTabId = 'config' | 'connectivity' | 'models';

interface ProviderDrawerTabBarProps<Id extends string> {
  items: ReadonlyArray<SegmentedTabItem<Id>>;
  activeTab: Id;
  onChange: (id: Id) => void;
  ariaLabel: string;
  /** 用于区分不同抽屉实例的 DOM id 前缀，避免多个抽屉共用相同 tab id。 */
  idBase: string;
  disabled?: boolean;
}

/** 抽屉顶部吸顶的分页条；仅在存在 2 个及以上分页时渲染。 */
export function ProviderDrawerTabBar<Id extends string>({
  items,
  activeTab,
  onChange,
  ariaLabel,
  idBase,
  disabled,
}: ProviderDrawerTabBarProps<Id>) {
  if (items.length < 2) return null;
  return (
    <div className={styles.drawerTabBar}>
      <SegmentedTabs
        items={items}
        activeTab={activeTab}
        onChange={onChange}
        ariaLabel={ariaLabel}
        idBase={idBase}
        disabled={disabled}
      />
    </div>
  );
}

interface ProviderDrawerTabPanelProps {
  active: boolean;
  /** 对应分页按钮的 DOM id，建立 tabpanel 与 tab 的 aria 关联。 */
  labelledBy?: string;
}

/**
 * 单个分页面板。始终挂载，未激活时用内联 display:none 隐藏——
 * 保证组件生命周期、表单状态与原单页滚动表单完全一致，不触发任何卸载/重挂载副作用。
 */
export function ProviderDrawerTabPanel({
  active,
  labelledBy,
  children,
}: PropsWithChildren<ProviderDrawerTabPanelProps>) {
  return (
    <div
      role="tabpanel"
      aria-labelledby={labelledBy}
      hidden={!active}
      className={styles.drawerTabPanel}
      style={active ? undefined : { display: 'none' }}
    >
      {children}
    </div>
  );
}
