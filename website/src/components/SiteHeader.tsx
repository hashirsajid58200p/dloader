import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AppIcon } from './AppIcon';
import { Highlight, HighlightItem } from './animate-ui/Highlight';

type BrowserId = 'chrome' | 'edge' | 'firefox' | 'brave';

interface NavItem {
  href: string;
  label: string;
}

const BROWSER_META: Record<BrowserId, { cta: string; icon: string }> = {
  chrome: { cta: 'Get for Chrome', icon: 'simple-icons:googlechrome' },
  edge: { cta: 'Get for Edge', icon: 'simple-icons:microsoftedge' },
  firefox: { cta: 'Get for Firefox', icon: 'simple-icons:firefox' },
  brave: { cta: 'Get for Brave', icon: 'simple-icons:brave' },
};

function detectBrowserSync(): BrowserId {
  if (typeof navigator === 'undefined') return 'chrome';
  const ua = navigator.userAgent;
  if (/Edg\//i.test(ua)) return 'edge';
  if (/Firefox\//i.test(ua)) return 'firefox';
  const nav = navigator as Navigator & { brave?: { isBrave?: () => Promise<boolean> } };
  if (nav.brave) return 'brave';
  return 'chrome';
}

export function SiteHeader({
  navItems,
  currentPath,
  githubHref,
}: {
  navItems: NavItem[];
  currentPath: string;
  githubHref: string;
}): React.ReactElement {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [browser, setBrowser] = useState<BrowserId>('chrome');

  useEffect(() => {
    const initial = detectBrowserSync();
    setBrowser(initial);
    const nav = navigator as Navigator & { brave?: { isBrave?: () => Promise<boolean> } };
    if (nav.brave?.isBrave) {
      nav.brave
        .isBrave()
        .then((yes) => {
          if (yes) setBrowser('brave');
        })
        .catch(() => {});
    }
  }, []);

  const meta = BROWSER_META[browser];

  return (
    <header className="site-header">
      <div className="container header-inner">
        <a href="/" className="brand-lockup" translate="no">
          <img src="/images/icon-128.png" alt="Dloader" width={30} height={30} />
          <span>Dloader</span>
        </a>

        <nav className="nav-links" aria-label="Primary">
          <Highlight
            hover
            controlledItems
            mode="parent"
            className="nav-hl-pill"
            containerClassName="nav-hl-wrap"
            transition={{ type: 'spring', stiffness: 400, damping: 32 }}
          >
            {navItems.map((item) => {
              const isActive = currentPath === item.href;
              return (
                <HighlightItem key={item.href} value={item.href}>
                  <a
                    href={item.href}
                    aria-current={isActive ? 'page' : undefined}
                    className={`nav-link ${isActive ? 'is-active' : ''}`}
                  >
                    {item.label}
                  </a>
                </HighlightItem>
              );
            })}
          </Highlight>
        </nav>

        <div className="header-actions">
          <a
            href={githubHref}
            target="_blank"
            rel="noopener noreferrer"
            className="header-github-btn"
            aria-label="Dloader on GitHub"
            title="View source on GitHub"
          >
            <AppIcon name="simple-icons:github" size={17} />
          </a>
          <a href={`/download?browser=${browser}`} className="btn-cta btn-coral btn-sm">
            <AppIcon name={meta.icon} size={15} />
            <span>{meta.cta}</span>
          </a>
        </div>

        <button
          type="button"
          className="mobile-menu-btn"
          aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={mobileOpen}
          onClick={() => setMobileOpen((prev) => !prev)}
        >
          <AppIcon name={mobileOpen ? 'ph:x-bold' : 'ph:list-bold'} size={19} />
        </button>
      </div>

      <AnimatePresence initial={false}>
        {mobileOpen ? (
          <motion.nav
            aria-label="Mobile"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="mobile-drawer"
          >
            <div className="container mobile-drawer-inner">
              <a href="/" onClick={() => setMobileOpen(false)}>Home</a>
              {navItems.map((item) => (
                <a key={item.href} href={item.href} onClick={() => setMobileOpen(false)}>
                  {item.label}
                </a>
              ))}
              <a
                href={githubHref}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setMobileOpen(false)}
                className="mobile-github-link"
              >
                <AppIcon name="simple-icons:github" size={16} />
                <span>GitHub</span>
              </a>
              <div className="mobile-drawer-actions">
                <a
                  href={`/download?browser=${browser}`}
                  className="btn-cta btn-coral btn-md"
                  onClick={() => setMobileOpen(false)}
                >
                  <AppIcon name={meta.icon} size={16} />
                  <span>{meta.cta}</span>
                </a>
              </div>
            </div>
          </motion.nav>
        ) : null}
      </AnimatePresence>
    </header>
  );
}
