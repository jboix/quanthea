import type { Principal } from '@quanthea/shared';
import { Link, useMatch } from 'react-router';
import { AccountMenu } from '../features/account/index.ts';
import { BrandIcon } from '../ui/brand.tsx';
import { UserIcon } from '../ui/icons.tsx';
import { Tooltip } from '../ui/tooltip.tsx';
import styles from './layout.module.css';
import { badgeText, type NavItem, navLabel, useNavGroups } from './nav-items.tsx';

/**
 * One icon link, marked as the current page while the location is inside its section, with its
 * name beside it on hover.
 *
 * @param props - The item to render.
 * @returns The link.
 */
function RailLink({ item }: { readonly item: NavItem }) {
  const isCurrent = useMatch(`${item.section}/*`) !== null;
  const { badge, dot } = item;
  const label = navLabel(item);
  return (
    <Tooltip text={label} side="right" namesControl>
      {() => (
        <Link
          to={item.to}
          aria-label={label}
          aria-current={isCurrent ? 'page' : undefined}
          className={styles.railLink}
        >
          {item.icon}
          {badge ? (
            <span className={styles.badge} aria-hidden="true">
              {badgeText(badge)}
            </span>
          ) : null}
          {dot && !badge ? <span className={styles.dot} aria-hidden="true" /> : null}
        </Link>
      )}
    </Tooltip>
  );
}

/**
 * The 56 px navigation rail of a wide screen. It shows only the destinations the role can open.
 *
 * @param props - Who is signed in.
 * @param props.principal - Who is signed in: their role sets the items, and the account menu
 *   names them.
 * @returns The rail.
 */
export function NavRail({ principal }: { readonly principal: Principal }) {
  const { top, bottom } = useNavGroups(principal);
  return (
    <nav aria-label="Primary" className={styles.rail}>
      <Link to="/" aria-label="quanthea home" className={styles.logo}>
        <BrandIcon size={32} />
      </Link>
      {top.map((item) => (
        <RailLink key={item.to} item={item} />
      ))}
      <div className={styles.spacer} />
      {bottom.map((item) => (
        <RailLink key={item.to} item={item} />
      ))}
      <AccountMenu
        principal={principal}
        trigger={<UserIcon />}
        triggerClassName={styles.railLink ?? ''}
      />
    </nav>
  );
}
