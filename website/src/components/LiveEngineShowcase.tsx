import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Highlight, HighlightItem } from './animate-ui/Highlight';

export interface ShowcaseSlide {
  id: string;
  label: string;
  url: string;
  badge: string;
  headline: string;
  caption: string;
  src: string;
  alt: string;
}

export function LiveEngineShowcase({ slides }: { slides: ShowcaseSlide[] }): React.ReactElement {
  const [activeId, setActiveId] = useState(slides[0]?.id ?? 'manager');
  const current = slides.find((s) => s.id === activeId) ?? slides[0]!;

  return (
    <div className="showcase-wrap">
      <div className="showcase-tabs-center">
        <Highlight
          value={activeId}
          onValueChange={(v) => {
            if (v) setActiveId(v);
          }}
          controlledItems
          mode="parent"
          className="showcase-hl-pill"
          containerClassName="showcase-tabs-bar"
          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
        >
          {slides.map((slide) => {
            const active = slide.id === activeId;
            return (
              <HighlightItem key={slide.id} value={slide.id}>
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => setActiveId(slide.id)}
                  className={`showcase-tab-btn ${active ? 'is-active' : ''}`}
                >
                  {slide.label}
                </button>
              </HighlightItem>
            );
          })}
        </Highlight>
      </div>

      <div className="showcase-stage-frame">
        <div className="showcase-stage-bar">
          <span className="showcase-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="showcase-url-pill">{current.url}</span>
          <span className="showcase-badge">{current.badge}</span>
        </div>

        <div className="showcase-img-box">
          <AnimatePresence mode="wait" initial={false}>
            <motion.img
              key={current.id}
              src={current.src}
              alt={current.alt}
              width={1280}
              height={800}
              decoding="async"
              fetchPriority="high"
              initial={{ opacity: 0.4, scale: 0.996 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0.4, scale: 0.996 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="showcase-img"
            />
          </AnimatePresence>
        </div>

        <div className="showcase-caption-bar">
          <span>
            <strong>{current.headline}</strong> — {current.caption}
          </span>
          <span className="mono" style={{ fontSize: '12px', color: 'var(--teal)', fontWeight: 600 }}>
            Real Chromium MV3 capture
          </span>
        </div>
      </div>
    </div>
  );
}
