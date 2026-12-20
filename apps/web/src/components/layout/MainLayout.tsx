import { isFileLogsAvailable } from '@/features/logs/logFeatureAvailability';
import {
  ReactNode,
  SVGProps,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { PageTransition } from '@/components/common/PageTransition';
import { TimezoneMenu } from '@/components/layout/TimezoneMenu';
import { DatabaseMaintenanceBanner } from '@/components/common/DatabaseMaintenanceBanner';
import { DatabaseMaintenanceProvider } from '@/components/common/DatabaseMaintenanceContext';
import { MainRoutes } from '@/router/MainRoutes';
import {
  IconBot,
  IconChartLine,
  IconChevronRight,
  IconGithub,
  IconEye,
  IconEyeOff,
  IconHardDrive,
  IconKey,
  IconModelCluster,
  IconSidebarAuthFiles,
  IconSidebarConfig,
  IconSidebarDashboard,
  IconSidebarQuota,
  IconSidebarInspection,
  IconSidebarLogs,
  IconSidebarMonitor,
  IconSidebarOauth,
  IconSidebarPlugins,
  IconSidebarProviders,
  IconSidebarSystem,
  IconSidebarUsage,
  IconSlidersHorizontal,
  IconTrendingUp,
} from '@/components/ui/icons';
import {
  CPAMP_SYMBOL_COLOR_PNG_URL,
  CPAMP_WORDMARK_COLOR_PNG_URL,
  CPAMP_WORDMARK_ON_DARK_PNG_URL,
} from '@/assets/brand';
import {
  useAuthStore,
  useConfigStore,
  useLanguageStore,
  useNotificationStore,
  useThemeStore,
  useVisualEffectsStore,
} from '@/stores';
import { useAccountPrivacyStore } from '@/stores/useAccountPrivacyStore';
import { pluginsApi } from '@/services/api';
import {
  collectPluginResourceEntries,
  isPluginManagementNavVisible,
  isPluginResourceNavVisible,
  PLUGIN_RESOURCES_REFRESH_EVENT,
  resolvePluginAssetURL,
  type PluginResourceEntry,
} from '@/features/plugins/pluginResources';
import { triggerHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { canReadRequestMonitoringHistory, usePanelFeatureAvailability } from '@/hooks/usePanelFeatureAvailability';
import { getDemoLogoutPath, prefixRouteBase, stripRouteBase } from '@/features/demo/demoMode';
import {
  getNavSectionsStorageKey,
  readOpenNavSections,
  writeOpenNavSections,
} from '@/components/layout/navSectionPreferences';
import { LANGUAGE_LABEL_KEYS, LANGUAGE_ORDER, STORAGE_KEY_SIDEBAR } from '@/utils/constants';
import { isSupportedLanguage } from '@/utils/language';
import type { Theme, VisualEffectsMode } from '@/types';

const SIDEBAR_ICON_SIZE = 20;
const GITHUB_REPOSITORY_URL = 'https://github.com/seakee/CPA-Manager-Plus';

const sidebarIcons: Record<string, ReactNode> = {
  dashboard: <IconSidebarDashboard size={SIDEBAR_ICON_SIZE} />,
  aiProviders: <IconSidebarProviders size={SIDEBAR_ICON_SIZE} />,
  authFiles: <IconSidebarAuthFiles size={SIDEBAR_ICON_SIZE} />,
  quota: <IconSidebarQuota size={SIDEBAR_ICON_SIZE} />,
  codexInspection: <IconSidebarInspection size={SIDEBAR_ICON_SIZE} />,
  oauth: <IconSidebarOauth size={SIDEBAR_ICON_SIZE} />,
  usageAnalytics: <IconSidebarUsage size={SIDEBAR_ICON_SIZE} />,
  monitoring: <IconSidebarMonitor size={SIDEBAR_ICON_SIZE} />,
  // 农场（Device Farm）迁移第一刀：暂复用监控图标，专属图标留后续精修切片。
  farm: <IconSidebarMonitor size={SIDEBAR_ICON_SIZE} />,
  // 农场持久子导航项图标沿用农场页操作卡的图标风格（账号/容器/资源/用量）。
  farmAccounts: <IconBot size={SIDEBAR_ICON_SIZE} />,
  farmContainers: <IconModelCluster size={SIDEBAR_ICON_SIZE} />,
  farmResources: <IconChartLine size={SIDEBAR_ICON_SIZE} />,
  farmUsage: <IconTrendingUp size={SIDEBAR_ICON_SIZE} />,
  plugins: <IconSidebarPlugins size={SIDEBAR_ICON_SIZE} />,
  config: <IconSidebarConfig size={SIDEBAR_ICON_SIZE} />,
  logs: <IconSidebarLogs size={SIDEBAR_ICON_SIZE} />,
  system: <IconSidebarSystem size={SIDEBAR_ICON_SIZE} />,
};

// 可折叠分组头的图标（对齐上游 v2：分组头 = icon + 文字 + chevron）。
// 我们原来的分组只有文字标签，这里按语义给每个分组补一个已有图标。
const navGroupIcons: Record<string, ReactNode> = {
  overview: <IconChartLine size={SIDEBAR_ICON_SIZE} />,
  gateway: <IconSlidersHorizontal size={SIDEBAR_ICON_SIZE} />,
  credentials: <IconKey size={SIDEBAR_ICON_SIZE} />,
  operations: <IconHardDrive size={SIDEBAR_ICON_SIZE} />,
  plugins: <IconSidebarPlugins size={SIDEBAR_ICON_SIZE} />,
  system: <IconSidebarSystem size={SIDEBAR_ICON_SIZE} />,
};

// Header action icons - smaller size for header buttons
const headerIconProps: SVGProps<SVGSVGElement> = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
  focusable: 'false',
};

const headerIcons = {
  refresh: (
    <svg {...headerIconProps}>
      <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  ),
  menu: (
    <svg {...headerIconProps}>
      <path d="M4 7h16" />
      <path d="M4 12h16" />
      <path d="M4 17h16" />
    </svg>
  ),
  close: (
    <svg {...headerIconProps}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  ),
  sidebarCollapse: (
    <svg {...headerIconProps}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
      <path d="m16 9-3 3 3 3" />
    </svg>
  ),
  sidebarExpand: (
    <svg {...headerIconProps}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
      <path d="m13 9 3 3-3 3" />
    </svg>
  ),
  language: (
    <svg {...headerIconProps}>
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  ),
  sun: (
    <svg {...headerIconProps}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  ),
  moon: (
    <svg {...headerIconProps}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z" />
    </svg>
  ),
  wool: (
    <svg {...headerIconProps}>
      <path d="M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
      <path d="M8 8h8" />
      <path d="M8 12h8" />
      <path d="M8 16h5" />
    </svg>
  ),
  autoTheme: (
    <svg {...headerIconProps}>
      <rect x="4" y="5" width="16" height="11" rx="2" />
      <path d="M8 21h8" />
      <path d="M12 16v5" />
      <path d="M9 11a3 3 0 0 1 5.2-2" />
      <path d="M14.5 7v2h-2" />
      <path d="M15 11a3 3 0 0 1-5.2 2" />
      <path d="M9.5 15v-2h2" />
    </svg>
  ),
  visualEffectsFull: (
    <svg {...headerIconProps}>
      <path d="m12 3 1.85 5.15L19 10l-5.15 1.85L12 17l-1.85-5.15L5 10l5.15-1.85L12 3z" />
      <path d="M5 3v4" />
      <path d="M3 5h4" />
      <path d="M19 17v4" />
      <path d="M17 19h4" />
    </svg>
  ),
  visualEffectsReduced: (
    <svg {...headerIconProps}>
      <path d="M4 14a8 8 0 0 1 16 0" />
      <path d="M12 14l4-5" />
      <path d="M8 14h8" />
      <path d="M5 19h14" />
    </svg>
  ),
  logout: (
    <svg {...headerIconProps}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5" />
      <path d="M21 12H9" />
    </svg>
  ),
};

const THEME_OPTIONS: Array<{
  key: Theme;
  labelKey: string;
  icon: ReactNode;
}> = [
  { key: 'auto', labelKey: 'theme.auto', icon: headerIcons.autoTheme },
  { key: 'white', labelKey: 'theme.white', icon: headerIcons.sun },
  { key: 'wool', labelKey: 'theme.wool', icon: headerIcons.wool },
  { key: 'dark', labelKey: 'theme.dark', icon: headerIcons.moon },
];

const VISUAL_EFFECTS_OPTIONS: Array<{
  key: VisualEffectsMode;
  labelKey: string;
  icon: ReactNode;
}> = [
  { key: 'full', labelKey: 'visual_effects.full', icon: headerIcons.visualEffectsFull },
  {
    key: 'reduced',
    labelKey: 'visual_effects.reduced',
    icon: headerIcons.visualEffectsReduced,
  },
];

function PluginSidebarIcon({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(src) && !failed;

  return showImage ? (
    <img src={src} alt="" onError={() => setFailed(true)} />
  ) : (
    <IconSidebarPlugins size={SIDEBAR_ICON_SIZE} />
  );
}

type NavItem = {
  path: string;
  label: string;
  shortLabel?: string;
  icon: ReactNode;
  exact?: boolean;
  // 持久子导航项（农场分组下的账号状态/容器池/资源/用量）加缩进样式，
  // 视觉上归属到上方的「农场」父项。
  isSub?: boolean;
};

interface MainLayoutProps {
  routeBase?: string;
  demoMode?: boolean;
}

function MainLayoutContent({ routeBase = '', demoMode = false }: MainLayoutProps = {}) {
  const { t } = useTranslation();
  const { showNotification } = useNotificationStore();
  const location = useLocation();
  const navigate = useNavigate();
  const routePathname = stripRouteBase(location.pathname, routeBase);

  const logout = useAuthStore((state) => state.logout);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const apiBase = useAuthStore((state) => state.apiBase);
  const supportsPlugin = useAuthStore((state) => state.supportsPlugin);
  const maskAccountEmails = useAccountPrivacyStore((state) => state.maskEmails);
  const toggleMaskAccountEmails = useAccountPrivacyStore((state) => state.toggleMaskEmails);

  const config = useConfigStore((state) => state.config);
  const fetchConfig = useConfigStore((state) => state.fetchConfig);
  const clearCache = useConfigStore((state) => state.clearCache);
  const featureAvailability = usePanelFeatureAvailability();

  const theme = useThemeStore((state) => state.theme);
  const setTheme = useThemeStore((state) => state.setTheme);
  const visualEffectsMode = useVisualEffectsStore((state) => state.mode);
  const setVisualEffectsMode = useVisualEffectsStore((state) => state.setMode);
  const language = useLanguageStore((state) => state.language);
  const setLanguage = useLanguageStore((state) => state.setLanguage);

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_SIDEBAR) === 'true';
    } catch {
      return false;
    }
  });
  // 可折叠分组展开态：{ [sectionId]: 是否展开 }，按 routeBase 作用域持久化到 localStorage。
  // 默认全部折叠（空对象），再由下方 effect 自动展开当前激活项所在分组。
  const navSectionsStorageKey = getNavSectionsStorageKey(routeBase);
  const [openNavSections, setOpenNavSections] = useState<Record<string, boolean>>(() =>
    readOpenNavSections(navSectionsStorageKey)
  );
  // 记录上一次已自动展开的激活分组 id，用于在渲染期按需自动展开当前激活分组，
  // 同时避免在同一分组内重复覆盖用户的手动折叠（见下方 activeSectionId 处理）。
  const [lastAutoExpandedSectionId, setLastAutoExpandedSectionId] = useState<string | null>(null);
  const [languageMenuOpen, setLanguageMenuOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [visualEffectsMenuOpen, setVisualEffectsMenuOpen] = useState(false);
  const [pluginResources, setPluginResources] = useState<PluginResourceEntry[]>([]);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const languageMenuRef = useRef<HTMLDivElement | null>(null);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
  const visualEffectsMenuRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);

  const fullBrandName = 'CPA Manager Plus';
  const isLogsPage = routePathname.startsWith('/logs');
  const isPluginResourcePage = routePathname.startsWith('/plugin-pages');
  const showSidebarLabels = !sidebarCollapsed || sidebarOpen;
  const configPluginsEnabled = config?.pluginsEnabled;
  const pluginControlMenuVisible = isPluginManagementNavVisible({
    supportsPlugin,
    pluginsEnabled: configPluginsEnabled,
  });

  // 将顶部悬浮控制区高度写入 CSS 变量，供移动端粘性元素和浮层避让。
  useLayoutEffect(() => {
    const updateHeaderHeight = () => {
      const height = headerRef.current?.offsetHeight;
      if (height) {
        document.documentElement.style.setProperty('--header-height', `${height}px`);
      }
    };

    updateHeaderHeight();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && headerRef.current
        ? new ResizeObserver(updateHeaderHeight)
        : null;
    if (resizeObserver && headerRef.current) {
      resizeObserver.observe(headerRef.current);
    }

    window.addEventListener('resize', updateHeaderHeight);

    return () => {
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      window.removeEventListener('resize', updateHeaderHeight);
    };
  }, []);

  // 将主内容区的中心点写入 CSS 变量，供底部浮层（配置面板操作栏、提供商导航）对齐到内容区
  useLayoutEffect(() => {
    const updateContentCenter = () => {
      const el = contentRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      document.documentElement.style.setProperty('--content-center-x', `${centerX}px`);
    };

    updateContentCenter();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && contentRef.current
        ? new ResizeObserver(updateContentCenter)
        : null;

    if (resizeObserver && contentRef.current) {
      resizeObserver.observe(contentRef.current);
    }

    window.addEventListener('resize', updateContentCenter);

    return () => {
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      window.removeEventListener('resize', updateContentCenter);
      document.documentElement.style.removeProperty('--content-center-x');
    };
  }, []);

  useEffect(() => {
    if (!languageMenuOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (!languageMenuRef.current?.contains(event.target as Node)) {
        setLanguageMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setLanguageMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [languageMenuOpen]);

  useEffect(() => {
    if (!themeMenuOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (!themeMenuRef.current?.contains(event.target as Node)) {
        setThemeMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setThemeMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [themeMenuOpen]);

  useEffect(() => {
    if (!visualEffectsMenuOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (!visualEffectsMenuRef.current?.contains(event.target as Node)) {
        setVisualEffectsMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setVisualEffectsMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [visualEffectsMenuOpen]);

  const toggleLanguageMenu = useCallback(() => {
    setLanguageMenuOpen((prev) => !prev);
    setThemeMenuOpen(false);
    setVisualEffectsMenuOpen(false);
  }, []);

  const toggleThemeMenu = useCallback(() => {
    setThemeMenuOpen((prev) => !prev);
    setLanguageMenuOpen(false);
    setVisualEffectsMenuOpen(false);
  }, []);

  const toggleVisualEffectsMenu = useCallback(() => {
    setVisualEffectsMenuOpen((prev) => !prev);
    setLanguageMenuOpen(false);
    setThemeMenuOpen(false);
  }, []);

  const handleThemeSelect = useCallback(
    (nextTheme: Theme) => {
      setTheme(nextTheme);
      setThemeMenuOpen(false);
    },
    [setTheme]
  );

  const handleVisualEffectsSelect = useCallback(
    (nextMode: VisualEffectsMode) => {
      setVisualEffectsMode(nextMode);
      setVisualEffectsMenuOpen(false);
    },
    [setVisualEffectsMode]
  );

  const handleLanguageSelect = useCallback(
    (nextLanguage: string) => {
      if (!isSupportedLanguage(nextLanguage)) {
        return;
      }
      setLanguage(nextLanguage);
      setLanguageMenuOpen(false);
    },
    [setLanguage]
  );

  useEffect(() => {
    fetchConfig().catch(() => {
      // ignore initial failure; login flow会提示
    });
  }, [fetchConfig]);

  const loadPluginResources = useCallback(async () => {
    if (connectionStatus !== 'connected' || !supportsPlugin) {
      setPluginResources([]);
      return;
    }

    try {
      const plugins = await pluginsApi.list();
      setPluginResources(
        isPluginResourceNavVisible({
          supportsPlugin,
          pluginsEnabled: plugins.pluginsEnabled,
        })
          ? collectPluginResourceEntries(plugins.plugins)
          : []
      );
    } catch {
      setPluginResources([]);
    }
  }, [connectionStatus, supportsPlugin]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadPluginResources();
    }, 0);

    window.addEventListener(PLUGIN_RESOURCES_REFRESH_EVENT, loadPluginResources);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(PLUGIN_RESOURCES_REFRESH_EVENT, loadPluginResources);
    };
  }, [apiBase, configPluginsEnabled, loadPluginResources]);

  const fileLogsAvailable = isFileLogsAvailable(config);
  const navShortLabel = (key: string, fallback: string) => {
    const shortKey = `${key}_short`;
    const label = t(shortKey, { defaultValue: fallback });
    return label === shortKey ? fallback : label;
  };
  const dashboardNavItem: NavItem = {
    path: '/',
    label: t('nav.dashboard'),
    shortLabel: navShortLabel('nav.dashboard', t('nav.dashboard')),
    icon: sidebarIcons.dashboard,
  };
  const usageAnalyticsNavItem = featureAvailability.requestMonitoringAvailable
    ? {
        path: '/usage-analytics',
        label: t('nav.usage_analytics'),
        shortLabel: navShortLabel('nav.usage_analytics', t('nav.usage_analytics')),
        icon: sidebarIcons.usageAnalytics,
      }
    : null;
  const monitoringNavItem = canReadRequestMonitoringHistory(featureAvailability)
    ? {
        path: '/monitoring',
        label: t('nav.monitoring_center'),
        shortLabel: navShortLabel('nav.monitoring_center', t('nav.monitoring_center')),
        icon: sidebarIcons.monitoring,
      }
    : null;
  const usageMaintenanceNavItem: NavItem | null =
    featureAvailability.panelHostMode === 'manager_embedded' &&
    featureAvailability.managerServiceAvailable
      ? {
          path: '/usage-maintenance',
          label: t('nav.usage_maintenance', { defaultValue: 'Usage Maintenance' }),
          shortLabel: navShortLabel(
            'nav.usage_maintenance',
            t('nav.usage_maintenance', { defaultValue: 'Maintenance' })
          ),
          icon: sidebarIcons.system,
        }
      : null;
  const operationNavItems: NavItem[] = [
    {
      path: '/farm',
      label: t('nav.farm', { defaultValue: '农场' }),
      shortLabel: navShortLabel('nav.farm', t('nav.farm', { defaultValue: '农场' })),
      icon: sidebarIcons.farm,
      // 精确匹配：/farm/<section> 子页下父项「农场」不再高亮，交给对应子项。
      exact: true,
    },
    // 农场子导航项：NavLink 真正导航到各自的独立路由整页（账号状态 / 容器池 /
    // 资源占用 / 用量明细），不再是打开右侧抽屉。容器详情 /farm/containers/:id
    // 归属「容器池」子项高亮（matchesNavPath 的 startsWith 前缀匹配）。
    {
      path: '/farm/accounts',
      label: t('farm.accounts.title'),
      shortLabel: t('farm.accounts.title'),
      icon: sidebarIcons.farmAccounts,
      isSub: true,
    },
    {
      path: '/farm/containers',
      label: t('farm.containers.title'),
      shortLabel: t('farm.containers.title'),
      icon: sidebarIcons.farmContainers,
      isSub: true,
    },
    {
      path: '/farm/resources',
      label: t('farm.resources.title'),
      shortLabel: t('farm.resources.title'),
      icon: sidebarIcons.farmResources,
      isSub: true,
    },
    {
      path: '/farm/usage',
      label: t('farm.usage.detailTitle'),
      shortLabel: t('farm.usage.detailTitle'),
      icon: sidebarIcons.farmUsage,
      isSub: true,
    },
    ...(fileLogsAvailable
      ? [
          {
            path: '/logs',
            label: t('nav.logs'),
            shortLabel: navShortLabel('nav.logs', t('nav.logs')),
            icon: sidebarIcons.logs,
          },
        ]
      : []),
  ];
  const pluginControlNavItems: NavItem[] = pluginControlMenuVisible
    ? [
        {
          path: '/plugins',
          label: t('nav.plugins'),
          shortLabel: navShortLabel('nav.plugins', t('nav.plugins')),
          icon: sidebarIcons.plugins,
        },
      ]
    : [];
  const pluginResourceNavItems: NavItem[] = pluginControlMenuVisible
    ? pluginResources.map((resource) => ({
        path: resource.route,
        label: resource.label,
        shortLabel: resource.label,
        icon: <PluginSidebarIcon src={resolvePluginAssetURL(resource.pluginLogo, apiBase)} />,
      }))
    : [];
  const navSections: { id: string; titleKey: string; icon: ReactNode; items: NavItem[] }[] = [
    {
      id: 'overview',
      titleKey: 'nav_groups.overview',
      icon: navGroupIcons.overview,
      // Dashboard 对齐上游 v2 拆成常显独立置顶项（不进可折叠分组），故这里不含它。
      items: [
        ...(usageAnalyticsNavItem ? [usageAnalyticsNavItem] : []),
        ...(monitoringNavItem ? [monitoringNavItem] : []),
        ...(usageMaintenanceNavItem ? [usageMaintenanceNavItem] : []),
      ],
    },
    {
      id: 'gateway',
      titleKey: 'nav_groups.gateway',
      icon: navGroupIcons.gateway,
      items: [
        {
          path: '/config',
          label: t('nav.config_management'),
          shortLabel: navShortLabel('nav.config_management', t('nav.config_management')),
          icon: sidebarIcons.config,
        },
        {
          path: '/ai-providers',
          label: t('nav.ai_providers'),
          shortLabel: navShortLabel('nav.ai_providers', t('nav.ai_providers')),
          icon: sidebarIcons.aiProviders,
        },
        ...pluginControlNavItems,
      ],
    },
    {
      id: 'credentials',
      titleKey: 'nav_groups.credentials',
      icon: navGroupIcons.credentials,
      items: [
        {path: '/accounts', label: t('nav.accounts', {defaultValue: t('accounts.title')}), shortLabel: navShortLabel('nav.accounts', t('accounts.title')), icon: sidebarIcons.authFiles},
        {
          path: '/oauth',
          label: t('nav.oauth', { defaultValue: 'OAuth' }),
          shortLabel: navShortLabel('nav.oauth', t('nav.oauth', { defaultValue: 'OAuth' })),
          icon: sidebarIcons.oauth,
        },
        {
          path: '/quota',
          label: t('nav.quota_management'),
          shortLabel: navShortLabel('nav.quota_management', t('nav.quota_management')),
          icon: sidebarIcons.quota,
        },
        {
          path: '/codex-inspection',
          label: t('nav.codex_inspection'),
          shortLabel: navShortLabel('nav.codex_inspection', t('nav.codex_inspection')),
          icon: sidebarIcons.codexInspection,
        },
      ],
    },
    {
      id: 'operations',
      titleKey: 'nav_groups.operations',
      icon: navGroupIcons.operations,
      items: operationNavItems,
    },
    {
      id: 'plugins',
      titleKey: 'nav_groups.plugins',
      icon: navGroupIcons.plugins,
      items: pluginResourceNavItems,
    },
    {
      id: 'system',
      titleKey: 'nav_groups.system',
      icon: navGroupIcons.system,
      items: [
        {
          path: '/system',
          label: t('nav.system_info'),
          shortLabel: navShortLabel('nav.system_info', t('nav.system_info')),
          icon: sidebarIcons.system,
        },
        {path: '/system/updates', label: t('manager_updates.title', {defaultValue: '更新'}), shortLabel: t('manager_updates.title', {defaultValue: '更新'}), icon: sidebarIcons.system, isSub: true},
      ],
    },
  ].filter((section) => section.items.length > 0);
  // Dashboard 置顶常显，但仍要进入 navItems 以参与激活项判定与路由排序/过渡。
  const navItems = [dashboardNavItem, ...navSections.flatMap((section) => section.items)];
  const navOrder = navItems.map((item) => item.path);
  const primaryNavPath = (path: string) => {
    if (path === '/dashboard') return '/';
    if (path === '/auth-files' || path.startsWith('/auth-files/')) return '/accounts';
    return path;
  };
  const getRouteOrder = (pathname: string) => {
    const trimmedPath =
      pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const normalizedPath = primaryNavPath(trimmedPath);

    const aiProvidersIndex = navOrder.indexOf('/ai-providers');
    if (aiProvidersIndex !== -1) {
      if (normalizedPath === '/ai-providers') return aiProvidersIndex;
      if (normalizedPath.startsWith('/ai-providers/')) {
        if (normalizedPath.startsWith('/ai-providers/gemini')) return aiProvidersIndex + 0.1;
        if (normalizedPath.startsWith('/ai-providers/codex')) return aiProvidersIndex + 0.2;
        if (normalizedPath.startsWith('/ai-providers/claude')) return aiProvidersIndex + 0.3;
        if (normalizedPath.startsWith('/ai-providers/vertex')) return aiProvidersIndex + 0.4;
        if (normalizedPath.startsWith('/ai-providers/openai')) return aiProvidersIndex + 0.6;
        return aiProvidersIndex + 0.05;
      }
    }

    const exactIndex = navOrder.indexOf(normalizedPath);
    if (exactIndex !== -1) return exactIndex;
    const nestedIndex = navOrder.findIndex(
      (path) => path !== '/' && normalizedPath.startsWith(`${path}/`)
    );
    return nestedIndex === -1 ? null : nestedIndex;
  };

  const getTransitionVariant = useCallback((fromPathname: string, toPathname: string) => {
    const normalize = (pathname: string) => {
      const trimmed =
        pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
      return trimmed === '/dashboard' ? '/' : trimmed;
    };

    const from = normalize(fromPathname);
    const to = normalize(toPathname);
    const isAccounts = (pathname: string) => pathname === '/accounts' || pathname === '/auth-files' || pathname.startsWith('/auth-files/');
    const isAiProviders = (pathname: string) =>
      pathname === '/ai-providers' || pathname.startsWith('/ai-providers/');
    if (isAccounts(from) && isAccounts(to)) return 'ios';
    if (isAiProviders(from) && isAiProviders(to)) return 'ios';
    return 'none';
  }, []);

  const handleRefreshAll = async () => {
    clearCache();
    const results = await Promise.allSettled([
      fetchConfig(undefined, true),
      loadPluginResources(),
      triggerHeaderRefresh(),
    ]);
    const rejected = results.find((result) => result.status === 'rejected');
    if (rejected && rejected.status === 'rejected') {
      const reason = rejected.reason;
      const message =
        typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : '';
      showNotification(
        `${t('notification.refresh_failed')}${message ? `: ${message}` : ''}`,
        'error'
      );
      return;
    }
    showNotification(t('notification.data_refreshed'), 'success');
  };
  const handleLogout = () => {
    if (demoMode) {
      navigate(getDemoLogoutPath(routeBase), { replace: true });
      return;
    }
    logout();
  };
  const mobileSidebarToggleLabel = sidebarOpen
    ? t('sidebar.toggle_collapse', { defaultValue: 'Close navigation' })
    : t('sidebar.toggle_expand', { defaultValue: 'Open navigation' });
  const normalizedLocationPath =
    routePathname.length > 1 && routePathname.endsWith('/')
      ? routePathname.slice(0, -1)
      : routePathname;
  const currentPath = primaryNavPath(normalizedLocationPath);
  const matchesNavPath = (item: NavItem, pathname: string) =>
    item.path === '/' || item.exact
      ? pathname === item.path
      : pathname === item.path || pathname.startsWith(`${item.path}/`);
  const activeNavItem =
    [...navItems]
      .sort((a, b) => b.path.length - a.path.length)
      .find((item) => matchesNavPath(item, currentPath)) ?? null;
  const standaloneRouteLabel =
    currentPath === '/accounts' ? t('nav.accounts', { defaultValue: t('accounts.title') }) : null;
  const currentRouteLabel = activeNavItem?.label ?? standaloneRouteLabel ?? fullBrandName;

  // 当前激活项所在的可折叠分组 id（Dashboard 为独立置顶项，不归任何分组）。
  const activeSectionId =
    activeNavItem && activeNavItem.path !== '/'
      ? (navSections.find((section) =>
          section.items.some((item) => item.path === activeNavItem.path)
        )?.id ?? null)
      : null;

  // 持久化分组展开态（effect 只向外部系统 localStorage 同步最新 state，不在 effect 内 setState）。
  useEffect(() => {
    writeOpenNavSections(navSectionsStorageKey, openNavSections);
  }, [navSectionsStorageKey, openNavSections]);

  // 渲染期自动展开当前激活项所在分组（React 官方「渲染期按变化调整 state」模式，带变化守卫，
  // 不放进 effect 以免级联渲染）。仅当 activeSectionId 相对上次变化时才展开，因此同一分组内
  // 手动折叠会被尊重，直到导航切到别的分组（或从无分组的 Dashboard 再回到该分组）才自动展开。
  if (activeSectionId !== lastAutoExpandedSectionId) {
    setLastAutoExpandedSectionId(activeSectionId);
    if (activeSectionId) {
      setOpenNavSections((current) =>
        current[activeSectionId] ? current : { ...current, [activeSectionId]: true }
      );
    }
  }

  // 统一的导航项渲染：图标栏折叠态（无标签）与展开分组态共用，保持激活判定一致。
  const renderNavLink = (item: NavItem) => (
    <NavLink
      key={item.path}
      to={prefixRouteBase(item.path, routeBase)}
      end={item.path === '/' || item.exact}
      className={({ isActive }) =>
        `nav-item ${item.isSub ? 'nav-item-sub' : ''} ${
          isActive || matchesNavPath(item, currentPath) ? 'active' : ''
        }`
      }
      onClick={() => setSidebarOpen(false)}
      title={item.label}
    >
      <span className="nav-icon">{item.icon}</span>
      {showSidebarLabels && <span className="nav-label">{item.label}</span>}
    </NavLink>
  );

  return (
    <div
      className={[
        'app-shell',
        sidebarCollapsed ? 'sidebar-is-collapsed' : '',
        isPluginResourcePage ? 'plugin-resource-shell' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <header className="main-header" ref={headerRef}>
        <div className="navbar">
          <div className="navbar-left">
            <button
              type="button"
              className="hamburger-container"
              onClick={() => {
                if (window.matchMedia('(max-width: 768px)').matches) {
                  setSidebarOpen((prev) => !prev);
                  return;
                }
                setSidebarCollapsed((prev) => {
                  const next = !prev;
                  try {
                    localStorage.setItem(STORAGE_KEY_SIDEBAR, String(next));
                  } catch {
                    /* ignore storage failures */
                  }
                  return next;
                });
              }}
              title={mobileSidebarToggleLabel}
              aria-label={mobileSidebarToggleLabel}
            >
              {sidebarOpen
                ? headerIcons.close
                : sidebarCollapsed
                  ? headerIcons.sidebarExpand
                  : headerIcons.sidebarCollapse}
            </button>

            <nav
              className="app-breadcrumb"
              aria-label={t('common.navigation', { defaultValue: 'Navigation' })}
            >
              <span className="breadcrumb-item">{currentRouteLabel}</span>
            </nav>
          </div>

          <div className="navbar-right">
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleMaskAccountEmails}
              title={t(
                maskAccountEmails ? 'header.show_account_emails' : 'header.mask_account_emails'
              )}
              aria-label={t(
                maskAccountEmails ? 'header.show_account_emails' : 'header.mask_account_emails'
              )}
              aria-pressed={maskAccountEmails}
              data-testid="account-email-privacy-toggle"
            >
              {maskAccountEmails ? <IconEye size={16} /> : <IconEyeOff size={16} />}
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={handleRefreshAll}
              title={t('header.refresh_all')}
              aria-label={t('header.refresh_all')}
            >
              {headerIcons.refresh}
            </Button>

            <a
              className="btn btn-ghost btn-sm"
              href={GITHUB_REPOSITORY_URL}
              target="_blank"
              rel="noreferrer"
              title={t('header.open_github')}
              aria-label={t('header.open_github')}
            >
              <span>
                <IconGithub size={16} />
              </span>
            </a>

            <div
              className={`language-menu ${languageMenuOpen ? 'open' : ''}`}
              ref={languageMenuRef}
            >
              <Button
                variant="ghost"
                size="sm"
                onClick={toggleLanguageMenu}
                title={t('language.switch')}
                aria-label={t('language.switch')}
                aria-haspopup="menu"
                aria-expanded={languageMenuOpen}
              >
                {headerIcons.language}
              </Button>
              {languageMenuOpen && (
                <div
                  className="notification entering language-menu-popover"
                  role="menu"
                  aria-label={t('language.switch')}
                >
                  {LANGUAGE_ORDER.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      className={`language-menu-option ${language === lang ? 'active' : ''}`}
                      onClick={() => handleLanguageSelect(lang)}
                      role="menuitemradio"
                      aria-checked={language === lang}
                    >
                      <span>{t(LANGUAGE_LABEL_KEYS[lang])}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 全局显示时区开关（TZ2/#49）：与语言/主题并列的全局偏好，非 per-account。 */}
            <TimezoneMenu />

            <div className={`theme-menu ${themeMenuOpen ? 'open' : ''}`} ref={themeMenuRef}>
              <Button
                variant="ghost"
                size="sm"
                onClick={toggleThemeMenu}
                title={t('theme.switch')}
                aria-label={t('theme.switch')}
                aria-haspopup="menu"
                aria-expanded={themeMenuOpen}
              >
                {theme === 'auto'
                  ? headerIcons.autoTheme
                  : theme === 'dark'
                    ? headerIcons.moon
                    : theme === 'wool'
                      ? headerIcons.wool
                      : headerIcons.sun}
              </Button>
              {themeMenuOpen && (
                <div
                  className="notification entering theme-menu-popover"
                  role="menu"
                  aria-label={t('theme.switch')}
                >
                  {THEME_OPTIONS.map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      className={`theme-option ${theme === option.key ? 'active' : ''}`}
                      onClick={() => handleThemeSelect(option.key)}
                      role="menuitemradio"
                      aria-checked={theme === option.key}
                      title={t(option.labelKey)}
                      aria-label={t(option.labelKey)}
                    >
                      <span className="theme-option-icon">{option.icon}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div
              className={`visual-effects-menu ${visualEffectsMenuOpen ? 'open' : ''}`}
              ref={visualEffectsMenuRef}
            >
              <Button
                variant="ghost"
                size="sm"
                onClick={toggleVisualEffectsMenu}
                title={t('visual_effects.switch')}
                aria-label={t('visual_effects.switch')}
                aria-haspopup="menu"
                aria-expanded={visualEffectsMenuOpen}
              >
                {visualEffectsMode === 'full'
                  ? headerIcons.visualEffectsFull
                  : headerIcons.visualEffectsReduced}
              </Button>
              {visualEffectsMenuOpen && (
                <div
                  className="notification entering visual-effects-menu-popover"
                  role="menu"
                  aria-label={t('visual_effects.switch')}
                >
                  {VISUAL_EFFECTS_OPTIONS.map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      className={`visual-effects-option ${
                        visualEffectsMode === option.key ? 'active' : ''
                      }`}
                      onClick={() => handleVisualEffectsSelect(option.key)}
                      role="menuitemradio"
                      aria-checked={visualEffectsMode === option.key}
                      title={t(option.labelKey)}
                      aria-label={t(option.labelKey)}
                    >
                      <span className="visual-effects-option-icon">{option.icon}</span>
                      <span className="visual-effects-option-label">{t(option.labelKey)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <Button
              variant="ghost"
              size="sm"
              onClick={handleLogout}
              title={t('header.logout')}
              aria-label={t('header.logout')}
            >
              {headerIcons.logout}
            </Button>
          </div>
        </div>
      </header>

      <div className="main-body">
        <button
          type="button"
          className={`sidebar-backdrop ${sidebarOpen ? 'visible' : ''}`}
          onClick={() => setSidebarOpen(false)}
          aria-label={t('common.close')}
          aria-hidden={!sidebarOpen}
          tabIndex={sidebarOpen ? 0 : -1}
        />

        <aside
          className={`sidebar ${sidebarOpen ? 'open' : ''} ${sidebarCollapsed ? 'collapsed' : ''}`}
        >
          <div className="sidebar-brand" title={fullBrandName}>
            <div className="sidebar-brand-main">
              <img
                src={CPAMP_SYMBOL_COLOR_PNG_URL}
                alt={showSidebarLabels ? '' : 'CPA Manager Plus'}
                className="sidebar-brand-symbol"
              />
              {showSidebarLabels && (
                <>
                  <img
                    src={CPAMP_WORDMARK_COLOR_PNG_URL}
                    alt="CPA Manager Plus"
                    className="sidebar-brand-wordmark sidebar-brand-wordmark-light"
                  />
                  <img
                    src={CPAMP_WORDMARK_ON_DARK_PNG_URL}
                    alt="CPA Manager Plus"
                    className="sidebar-brand-wordmark sidebar-brand-wordmark-dark"
                  />
                </>
              )}
            </div>
          </div>

          <div className="nav-section">
            {/* Dashboard 置顶常显，对齐上游 v2：不带 chevron、不归任何可折叠分组。 */}
            {renderNavLink(dashboardNavItem)}
            {showSidebarLabels
              ? // 展开态：对齐上游 v2 的可折叠分组。分组头为按钮（icon + 文字 + chevron），
                // 点击展开/折叠，子项条件渲染；折叠态持久化并自动展开激活分组。
                navSections.map((section) => {
                  const isSectionOpen = !!openNavSections[section.id];
                  const sectionLabel = t(section.titleKey);
                  const sectionDomId = `nav-section-${section.id}`;
                  return (
                    <div className="nav-menu-section" key={section.id}>
                      <button
                        type="button"
                        className={[
                          'nav-item',
                          'nav-section-toggle',
                          activeSectionId === section.id && !isSectionOpen
                            ? 'section-has-active'
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        aria-expanded={isSectionOpen}
                        aria-controls={sectionDomId}
                        onClick={() =>
                          setOpenNavSections((current) => ({
                            ...current,
                            [section.id]: !current[section.id],
                          }))
                        }
                        title={sectionLabel}
                      >
                        <span className="nav-icon">{section.icon}</span>
                        <span className="nav-label">{sectionLabel}</span>
                        <span
                          className={`nav-section-chevron ${isSectionOpen ? 'is-open' : ''}`}
                          aria-hidden="true"
                        >
                          <IconChevronRight size={14} />
                        </span>
                      </button>
                      {isSectionOpen && (
                        <div className="nav-section-children" id={sectionDomId}>
                          {section.items.map((item) => renderNavLink(item))}
                        </div>
                      )}
                    </div>
                  );
                })
              : // 图标栏折叠态（纯图标、无标签）：保留原有扁平渲染 + 分组间分隔线，
                // 不做手风琴、不引入 flyout portal。
                navSections.map((section, sectionIndex) => (
                  <div className="nav-menu-section" key={section.id}>
                    {sectionIndex > 0 && <div className="nav-menu-divider" aria-hidden="true" />}
                    {section.items.map((item) => renderNavLink(item))}
                  </div>
                ))}
          </div>
        </aside>

        <div
          className={[
            'content',
            isLogsPage ? 'content-logs' : '',
            isPluginResourcePage ? 'content-plugin-resource' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          ref={contentRef}
        >
          <main
            className={[
              'main-content',
              isLogsPage ? 'main-content-logs' : '',
              isPluginResourcePage ? 'main-content-plugin-resource' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <DatabaseMaintenanceBanner />
            <PageTransition
              key={routeBase || 'main'}
              render={(location) => <MainRoutes location={location} routeBase={routeBase} />}
              getRouteOrder={(pathname) => getRouteOrder(stripRouteBase(pathname, routeBase))}
              getTransitionVariant={(fromPathname, toPathname) =>
                getTransitionVariant(
                  stripRouteBase(fromPathname, routeBase),
                  stripRouteBase(toPathname, routeBase)
                )
              }
              scrollContainerRef={contentRef}
            />
          </main>
        </div>
      </div>
    </div>
  );
}

export function MainLayout(props: MainLayoutProps = {}) {
  return (
    <DatabaseMaintenanceProvider>
      <MainLayoutContent {...props} />
    </DatabaseMaintenanceProvider>
  );
}
