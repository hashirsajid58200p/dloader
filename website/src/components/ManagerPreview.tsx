import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Highlight, HighlightItem } from './animate-ui/Highlight';

export interface ManagerSlide {
  id: string;
  label: string;
  caption: string;
  src: string;
  alt: string;
  wide?: boolean;
}

export function ManagerPreview({ slides }: { slides: ManagerSlide[] }): React.ReactElement {
  const [activeId, setActiveId] = useState(slides[0]?.id ?? 'manager');
  const current = slides.find((s) => s.id === activeId) ?? slides[0]!;

  return (
    <div className="manager-preview">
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

      <div className={`manager-frame ${current.wide ? 'is-wide' : ''}`}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.img
            key={current.id}
            src={current.src}
            alt={current.alt}
            loading="lazy"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="manager-img"
            style={current.wide ? undefined : { maxWidth: '390px', borderRadius: '14px', boxShadow: '0 20px 50px rgba(0,0,0,0.45)' }}
          />
        </AnimatePresence>
      </div>

      <p className="manager-caption">{current.caption}</p>
    </div>
  );
}
