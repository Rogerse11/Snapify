import { NavLink, Outlet } from 'react-router-dom';
import { APP_CONFIG } from '../config/app';
import { SaveIndicator } from './SaveIndicator';
import { RecoveryBanner, ReminderBanner, StorageBanner, Toast, UpdateBanner } from './Banners';
import { IconFolder, IconGear, IconShield } from './Icons';

const NAV = [
  { to: '/', label: 'Projects', icon: IconFolder, end: true },
  { to: '/backup', label: 'Backup', icon: IconShield, end: false },
  { to: '/settings', label: 'Settings', icon: IconGear, end: false },
];

/** Phone: bottom tab bar. iPad/desktop (md+): sidebar. */
export function Layout() {
  return (
    <div className="flex min-h-dvh">
      <aside className="safe-top hidden w-20 shrink-0 flex-col bg-navy-900 text-white md:flex xl:w-60">
        <Brand />
        <nav className="mt-4 flex flex-col gap-1 px-3">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-semibold xl:flex-row xl:justify-start xl:gap-3 xl:px-3 xl:text-base ${isActive ? 'bg-brand-600' : 'text-slate-300 hover:bg-navy-800'}`
              }
            >
              <n.icon /> {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto hidden p-4 xl:block">
          <SaveIndicator />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="safe-top sticky top-0 z-30 bg-navy-900 text-white xl:hidden">
          <div className="flex h-12 items-center justify-between px-4">
            <span className="md:hidden">
              <Brand compact />
            </span>
            <SaveIndicator />
          </div>
        </header>
        <div className="sticky top-12 z-20 xl:top-0">
          <UpdateBanner />
          <StorageBanner />
          <RecoveryBanner />
          <ReminderBanner />
        </div>
        <main className="flex-1 pb-28 md:pb-8">
          <Outlet />
        </main>
      </div>

      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-30 grid grid-cols-3 border-t border-navy-800 bg-navy-900 text-white md:hidden">
        {NAV.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.end}
            className={({ isActive }) => `flex min-h-16 flex-col items-center justify-center gap-0.5 text-xs font-semibold ${isActive ? 'text-brand-500' : 'text-slate-300'}`}
          >
            <n.icon /> {n.label}
          </NavLink>
        ))}
      </nav>
      <Toast />
    </div>
  );
}

function Brand({ compact }: { compact?: boolean }) {
  return (
    <div className={`flex items-center gap-2 ${compact ? '' : 'justify-center pt-5 xl:justify-start xl:px-5'}`}>
      <img src={`${import.meta.env.BASE_URL}icons/icon.svg`} alt="" className={compact ? 'h-7 w-7' : 'h-9 w-9'} />
      <span className={`font-bold tracking-tight ${compact ? 'text-lg' : 'hidden text-xl xl:inline'}`}>{APP_CONFIG.name}</span>
    </div>
  );
}
