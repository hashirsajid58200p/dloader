import React from 'react';
import { Highlight, HighlightItem } from './animate-ui/Highlight';
import { AppIcon } from './AppIcon';

const BROWSER_ITEMS = [
  { id: 'chrome', label: 'Chrome', icon: 'logos:chrome', href: '/download?browser=chrome' },
  { id: 'edge', label: 'Edge', icon: 'logos:microsoft-edge', href: '/download?browser=edge' },
  { id: 'firefox', label: 'Firefox 128+', icon: 'logos:firefox', href: '/download?browser=firefox' },
  { id: 'brave', label: 'Brave', icon: 'logos:brave', href: '/download?browser=brave' },
];

export function BrowserStrip(): React.ReactElement {
  return (
    <Highlight
      hover
      controlledItems
      mode="parent"
      className="browser-hl-pill"
      containerClassName="browsers-row"
      transition={{ type: 'spring', stiffness: 380, damping: 32 }}
    >
      {BROWSER_ITEMS.map((item) => (
        <HighlightItem key={item.id} value={item.id}>
          <a href={item.href} className="browser-tile">
            <AppIcon name={item.icon} size={22} />
            <span>{item.label}</span>
          </a>
        </HighlightItem>
      ))}
    </Highlight>
  );
}
