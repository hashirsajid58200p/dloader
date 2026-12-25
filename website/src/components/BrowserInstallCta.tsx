import React, { useEffect, useState } from 'react';
import { AppIcon } from './AppIcon';

type BrowserId = 'chrome' | 'edge' | 'firefox' | 'brave';

const META: Record<BrowserId, { label: string; icon: string }> = {
  chrome: { label: 'Get Dloader for Chrome', icon: 'simple-icons:googlechrome' },
  edge: { label: 'Get Dloader for Edge', icon: 'simple-icons:microsoftedge' },
  firefox: { label: 'Get Dloader for Firefox', icon: 'simple-icons:firefox' },
  brave: { label: 'Get Dloader for Brave', icon: 'simple-icons:brave' },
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

export function BrowserInstallCta({
  size = 'lg',
  variant = 'coral',
}: {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'coral' | 'navy';
}): React.ReactElement {
  const [browser, setBrowser] = useState<BrowserId>('chrome');

  useEffect(() => {
    setBrowser(detectBrowserSync());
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

  const current = META[browser];
  const sizeCls = size === 'sm' ? 'btn-sm' : size === 'md' ? 'btn-md' : 'btn-lg';
  const varCls = variant === 'navy' ? 'btn-navy' : 'btn-coral';

  return (
    <a href={`/download?browser=${browser}`} className={`btn-cta ${varCls} ${sizeCls}`}>
      <AppIcon name={current.icon} size={size === 'sm' ? 15 : 17} />
      <span>{current.label}</span>
    </a>
  );
}
