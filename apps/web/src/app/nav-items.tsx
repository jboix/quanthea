import { hasRole, type Principal, type Role } from '@quanthea/shared';
import type { ReactNode } from 'react';
import { useFiringAlerts } from '../features/alerts/index.ts';
import { useUnseenReports } from '../features/reports/index.ts';
import {
  BellIcon,
  BinIcon,
  BookIcon,
  ConnectorsIcon,
  LibraryIcon,
  ReportIcon,
  SettingsIcon,
  ThreadsIcon,
} from '../ui/icons.tsx';

/** One destination of the primary navigation. */
export interface NavItem {
  /** The accessible name, also shown beside the icon. */
  readonly label: string;
  /** Where the link goes. */
  readonly to: string;
  /** Every path under this prefix marks the item as current. */
  readonly section: string;
  /** The weakest role that sees the item. */
  readonly minimum: Role;
  /** The icon. */
  readonly icon: ReactNode;
  /** A count shown on the icon, such as the alerts firing. */
  readonly badge?: number | undefined;
  /** Whether something new waits there, such as a report's run not opened yet: a dot. */
  readonly dot?: boolean | undefined;
}

/** The destinations at the top of the navigation. */
const topItems: readonly NavItem[] = [
  {
    label: 'Threads',
    to: '/threads/new',
    section: '/threads',
    minimum: 'editor',
    icon: <ThreadsIcon />,
  },
  {
    label: 'Library',
    to: '/library',
    section: '/library',
    minimum: 'viewer',
    icon: <LibraryIcon />,
  },
  {
    label: 'Alerts',
    to: '/alerts',
    section: '/alerts',
    minimum: 'viewer',
    icon: <BellIcon />,
  },
  {
    label: 'Reports',
    to: '/reports',
    section: '/reports',
    minimum: 'viewer',
    icon: <ReportIcon />,
  },
  {
    label: 'Connectors',
    to: '/connectors',
    section: '/connectors',
    minimum: 'admin',
    icon: <ConnectorsIcon />,
  },
  {
    label: 'Definitions',
    to: '/definitions',
    section: '/definitions',
    minimum: 'viewer',
    icon: <BookIcon />,
  },
];

/** The destinations at the bottom of the navigation. */
const bottomItems: readonly NavItem[] = [
  { label: 'Bin', to: '/bin', section: '/bin', minimum: 'analyst', icon: <BinIcon /> },
  {
    label: 'Settings',
    to: '/settings/model',
    section: '/settings',
    minimum: 'admin',
    icon: <SettingsIcon />,
  },
];

/** The destinations a person sees, in two groups. */
export interface NavGroups {
  /** The top group, with the alerts firing and whether new report runs wait. */
  readonly top: readonly NavItem[];
  /** The bottom group: the bin and the settings. */
  readonly bottom: readonly NavItem[];
}

/**
 * The destinations the role can open, the alerts with their firing count and the reports with a
 * dot while a run waits unopened.
 *
 * @param principal - Who is signed in.
 * @returns The two groups.
 */
export function useNavGroups(principal: Principal): NavGroups {
  const visible = (item: NavItem): boolean => hasRole(principal.role, item.minimum);
  const firing = useFiringAlerts();
  const unseen = useUnseenReports();
  const withCount = (item: NavItem): NavItem => {
    if (item.to === '/alerts') return { ...item, badge: firing };
    return item.to === '/reports' ? { ...item, dot: (unseen ?? 0) > 0 } : item;
  };
  return {
    top: topItems.filter(visible).map(withCount),
    bottom: bottomItems.filter(visible),
  };
}

/**
 * What a navigation link is named, with its count or its dot.
 *
 * @param item - The item.
 * @returns Such as `Alerts, 2 firing` or `Reports, new runs`.
 */
export function navLabel(item: NavItem): string {
  if (item.badge) return `${item.label}, ${item.badge} firing`;
  return item.dot ? `${item.label}, new runs` : item.label;
}

/**
 * The count shown on an icon, capped so it fits.
 *
 * @param badge - The count.
 * @returns Such as `3` or `99+`.
 */
export function badgeText(badge: number): string {
  return badge > 99 ? '99+' : String(badge);
}
