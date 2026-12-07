import { NavLink, useLocation } from 'react-router-dom';
import { SyncBadge } from './SyncBadge';

const TABS = [
  {
    to: '/',
    label: 'Home',
    icon: (
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3 10.5 12 3l9 7.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M5.5 9.5V21h13V9.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M10 21v-6h4v6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    to: '/search',
    label: 'Search',
    icon: (
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.8-3.8" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    to: '/account',
    label: 'Account',
    icon: (
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="10" r="3.2" />
        <path d="M6.2 18.5c1.2-2.2 3.3-3.5 5.8-3.5s4.6 1.3 5.8 3.5" strokeLinecap="round" />
      </svg>
    ),
  },
];

export function TabBar() {
  const { pathname } = useLocation();
  // Hide the tab bar inside a spot page — it's a focused full-screen view.
  if (pathname.startsWith('/spot/')) return null;
  return (
    <nav className="tabbar">
      <SyncBadge />
      {TABS.map((t) => (
        <NavLink key={t.to} to={t.to} className={({ isActive }) => `tabbar__item${isActive ? ' is-active' : ''}`} end={t.to === '/'}>
          {t.icon}
          <span>{t.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
