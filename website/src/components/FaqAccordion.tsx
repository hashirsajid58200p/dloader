import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AppIcon } from './AppIcon';

const FAQ_ITEMS = [
  {
    q: 'What happens if Chrome or Firefox crashes midway through a 2 GB download?',
    a: 'Every finished chunk is flushed to OPFS, CRC32-verified, and committed to IndexedDB with strict durability before it is marked done. When you reopen your browser, Dloader runs a fast tail verification pass and lets you resume from the exact last committed chunk — zero silent corruption and zero wasted bandwidth.',
  },
  {
    q: 'Do I need to install an external desktop binary or companion app?',
    a: 'No. Dloader’s entire crash-only download engine, parallel range fetcher, HLS/DASH segment downloader, and constant-RAM MediaBunny MP4/WebM/MP3 muxer run natively inside the browser with zero external binary required. An optional Python companion daemon exists behind an off-by-default setting for advanced yt-dlp workflows.',
  },
  {
    q: 'Does Dloader inject annoying floating buttons on every video I watch?',
    a: 'No. Inline video overlays are disabled by default so every website stays 100% clean while you browse. Click the Dloader toolbar icon (or press Ctrl+Shift+D) whenever you want to inspect qualities or download. You can still enable the inline button in Settings if you prefer it.',
  },
  {
    q: 'How does Dloader handle DRM-protected or live streams?',
    a: 'Dloader respects DRM and explicitly detects and refuses Widevine, PlayReady, FairPlay, SAMPLE-AES, and CENC streams. Live HLS playlists without an ENDLIST tag are handled honestly as best-effort live capture rather than deterministic VOD resume.',
  },
  {
    q: 'Does Dloader collect analytics or send my URLs to any server?',
    a: 'Never. Dloader runs 100% locally inside your browser with zero telemetry, zero remote servers, and cookie-free source descriptors. All settings, journals, and OPFS staging files stay strictly on your machine.',
  },
];

export function FaqAccordion(): React.ReactElement {
  const [openIdx, setOpenIdx] = useState<number | null>(0);

  return (
    <div className="faq-list">
      {FAQ_ITEMS.map((item, idx) => {
        const isOpen = openIdx === idx;
        return (
          <div key={item.q} className={`faq-item ${isOpen ? 'is-open' : ''}`}>
            <button
              type="button"
              className="faq-trigger"
              aria-expanded={isOpen}
              onClick={() => setOpenIdx(isOpen ? null : idx)}
            >
              <span>{item.q}</span>
              <span className="faq-caret" aria-hidden="true">
                <AppIcon name="ph:caret-down-bold" size={16} />
              </span>
            </button>
            <AnimatePresence initial={false}>
              {isOpen ? (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                  style={{ overflow: 'hidden' }}
                >
                  <div className="faq-body">{item.a}</div>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
}
