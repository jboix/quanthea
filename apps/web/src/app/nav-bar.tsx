import type { Principal } from '@quanthea/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useMatch } from 'react-router';
import { AccountMenu } from '../features/account/index.ts';
import { useBackdropClose } from '../ui/backdrop-close.ts';
import { BrandIcon } from '../ui/brand.tsx';
import { MenuIcon, UserIcon } from '../ui/icons.tsx';
import styles from './nav-bar.module.css';
import { badgeText, type NavGroups, type NavItem, navLabel, useNavGroups } from './nav-items.tsx';

/**
 * One link of the drawer: icon, name, and the count or dot of its item.
 *
 * @param props - The item, and what a click on it does besides following it.
 * @param props.item - The item.
 * @param props.onFollow - Called when the link is followed: closes the drawer.
 * @returns The link.
 */
function DrawerLink({ item, onFollow }: { readonly item: NavItem; readonly onFollow: () => void }) {
  const isCurrent = useMatch(`${item.section}/*`) !== null;
  const { badge, dot } = item;
  return (
    <Link
      to={item.to}
      aria-label={navLabel(item)}
      aria-current={isCurrent ? 'page' : undefined}
      className={styles.link}
      onClick={onFollow}
    >
      <span className={styles.linkIcon}>{item.icon}</span>
      <span className={styles.linkLabel}>{item.label}</span>
      {badge ? (
        <span className={styles.badge} aria-hidden="true">
          {badgeText(badge)}
        </span>
      ) : null}
      {dot && !badge ? <span className={styles.dot} aria-hidden="true" /> : null}
    </Link>
  );
}

/** Props of {@link NavDrawer}. */
interface NavDrawerProps {
  /** Whether it shows. */
  readonly open: boolean;
  /** Called when it closes: a link followed, the × button, Escape, or a press outside. */
  readonly onClose: () => void;
  /** The destinations. */
  readonly groups: NavGroups;
}

/**
 * The primary navigation of a narrow screen: a modal panel that slides in from the left, each
 * destination named beside its icon.
 *
 * @param props - Whether it shows, the close callback and the destinations.
 * @returns The dialog.
 */
function NavDrawer({ open, onClose, groups }: NavDrawerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  useBackdropClose(dialog, onClose);
  return (
    <dialog ref={dialog} id="primary-navigation" className={styles.drawer} onClose={onClose}>
      <nav aria-label="Primary" className={styles.panel}>
        <div className={styles.drawerHead}>
          <BrandIcon size={28} />
          <button type="button" className={styles.close} aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        {groups.top.map((item) => (
          <DrawerLink key={item.to} item={item} onFollow={onClose} />
        ))}
        <div className={styles.spacer} />
        {groups.bottom.map((item) => (
          <DrawerLink key={item.to} item={item} onFollow={onClose} />
        ))}
      </nav>
    </dialog>
  );
}

/**
 * The name of the section on screen, for the bar.
 *
 * @param groups - The destinations.
 * @returns Such as `Alerts`, or nothing outside every section.
 */
function useSectionName(groups: NavGroups): string | undefined {
  const { pathname } = useLocation();
  const inside = (item: NavItem) =>
    pathname === item.section || pathname.startsWith(`${item.section}/`);
  return [...groups.top, ...groups.bottom].find(inside)?.label;
}

/**
 * The bar of a narrow screen, in place of the rail: a button that opens the navigation in a
 * drawer, the home link, the section's name and the account menu. The button carries a dot while
 * an alert fires or a report's run waits unopened.
 *
 * @param props - Who is signed in.
 * @param props.principal - Who is signed in: their role sets the destinations, and the account
 *   menu names them.
 * @returns The bar and its drawer.
 */
export function NavBar({ principal }: { readonly principal: Principal }) {
  const groups = useNavGroups(principal);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const attention = groups.top.some((item) => item.badge || item.dot);
  const section = useSectionName(groups);
  return (
    <header className={styles.bar}>
      <button
        type="button"
        className={styles.barButton}
        aria-label={attention ? 'Navigation, something new' : 'Navigation'}
        aria-expanded={open}
        aria-controls="primary-navigation"
        onClick={() => setOpen(true)}
      >
        <MenuIcon />
        {attention && <span className={styles.dot} aria-hidden="true" />}
      </button>
      <Link to="/" aria-label="quanthea home" className={styles.home}>
        <BrandIcon size={26} />
      </Link>
      <span className={styles.section}>{section}</span>
      <AccountMenu
        principal={principal}
        trigger={<UserIcon />}
        triggerClassName={styles.barButton ?? ''}
        placement="below"
      />
      <NavDrawer open={open} onClose={close} groups={groups} />
    </header>
  );
}
