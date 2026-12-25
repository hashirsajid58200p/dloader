import React from 'react';
import { ICON_REGISTRY } from './iconRegistry';

/**
 * Pure SSR + Client Iconify renderer backed directly by @iconify-json/ph and @iconify-json/simple-icons.
 * Renders crisp inline <svg> on both static Astro pages and interactive React islands with zero flash.
 */
export function AppIcon({
  name,
  size = 18,
  className,
  style,
}: {
  name: string;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}): React.ReactElement | null {
  const entry = ICON_REGISTRY[name];
  if (!entry) return null;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox={`0 0 ${entry.width} ${entry.height}`}
      fill="currentColor"
      className={className}
      style={{ display: 'inline-block', flexShrink: 0, ...style }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: entry.body }}
    />
  );
}
