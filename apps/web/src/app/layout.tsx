import { Outlet, useLoaderData } from 'react-router';
import { AccountNotice } from '../features/account/index.ts';
import { BrandMark } from '../ui/brand.tsx';
import { useMediaQuery } from '../ui/use-media-query.ts';
import styles from './layout.module.css';
import { NavBar } from './nav-bar.tsx';
import { NavRail } from './nav-rail.tsx';
import type { Session } from './session.ts';

/** Below this width the rail gives way to a bar, its destinations in a drawer. */
const narrowScreen = '(max-width: 720px)';

/**
 * The app frame: what an account change reported, the navigation, and the screen. The navigation
 * is a rail beside the screen, or on a narrow screen a bar above it.
 *
 * @returns The layout around the current screen.
 */
export function AppLayout() {
  const session = useLoaderData<Session>();
  const narrow = useMediaQuery(narrowScreen);
  return (
    <div className={styles.app}>
      <AccountNotice />
      <div className={styles.shell}>
        {narrow ? (
          <NavBar principal={session.principal} />
        ) : (
          <NavRail principal={session.principal} />
        )}
        <main className={styles.main}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/**
 * Shown while the first session request is in flight: the quanthea mark, pulsing unless the user
 * asked for reduced motion.
 *
 * @returns The loading page.
 */
export function LoadingScreen() {
  return (
    <div className={styles.fullPage} aria-busy="true">
      <span className={styles.pulse}>
        <BrandMark size={40} label="Loading quanthea" />
      </span>
    </div>
  );
}
