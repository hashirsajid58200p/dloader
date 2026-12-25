import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AppIcon } from './AppIcon';

export interface ProofShot {
  id: string;
  tag: string;
  title: string;
  caption: string;
  src: string;
  alt: string;
}

export function ProofGallery({ shots }: { shots: ProofShot[] }): React.ReactElement {
  const [zoomed, setZoomed] = useState<ProofShot | null>(null);

  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomed(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomed]);

  return (
    <>
      <div className="proof-grid">
        {shots.map((shot) => (
          <button
            key={shot.id}
            type="button"
            className="proof-card"
            onClick={() => setZoomed(shot)}
            aria-label={`Inspect ${shot.title} full size`}
          >
            <div className="proof-img-wrap">
              <img src={shot.src} alt={shot.alt} width={1280} height={800} loading="lazy" />
              <span className="proof-zoom-pill" aria-hidden="true">
                <AppIcon name="ph:magnifying-glass-plus-bold" size={14} />
              </span>
            </div>
            <div className="proof-copy">
              <span className="proof-tag mono">{shot.tag}</span>
              <h3>{shot.title}</h3>
              <p>{shot.caption}</p>
            </div>
          </button>
        ))}
      </div>

      <AnimatePresence>
        {zoomed ? (
          <motion.div
            className="lightbox-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={zoomed.title}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setZoomed(null)}
          >
            <motion.div
              className="lightbox-panel"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="lightbox-head">
                <div>
                  <span className="proof-tag mono">{zoomed.tag}</span>
                  <strong>{zoomed.title}</strong>
                </div>
                <button
                  type="button"
                  className="lightbox-close"
                  aria-label="Close preview"
                  onClick={() => setZoomed(null)}
                >
                  <AppIcon name="ph:x-bold" size={16} />
                </button>
              </div>
              <div className="lightbox-img-box">
                <img src={zoomed.src} alt={zoomed.alt} />
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
