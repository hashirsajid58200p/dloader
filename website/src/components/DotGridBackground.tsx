import React, { useEffect, useRef } from 'react';

/**
 * Interactive DotGrid canvas background tuned to Dloader's Pearl / Navy / Teal palette:
 * subtle slate-navy dots on Pearl that ripple into vibrant Teal (#0FA3B1) near the cursor.
 */
export function DotGridBackground(): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const spacing = 26;
    const baseRadius = 1.35;
    const maxRadius = 3.2;
    const proximity = 130;

    let width = 0;
    let height = 0;
    let rafId = 0;
    const pointer = { x: -9999, y: -9999, active: false };

    const resize = () => {
      const host = canvas.closest('.hero-canvas-layer') ?? canvas.parentElement;
      if (!host) return;
      const rect = host.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width || window.innerWidth;
      height = rect.height || 560;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    };

    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      const cols = Math.ceil(width / spacing) + 1;
      const rows = Math.ceil(height / spacing) + 1;

      for (let r = 0; r < rows; r += 1) {
        const y = r * spacing + 12;
        for (let c = 0; c < cols; c += 1) {
          const x = c * spacing + 12;
          let t = 0;
          if (!reducedMotion && pointer.active) {
            const dx = x - pointer.x;
            const dy = y - pointer.y;
            const dist = Math.hypot(dx, dy);
            if (dist < proximity) {
              t = 1 - dist / proximity;
              t = t * t;
            }
          }

          const radius = baseRadius + (maxRadius - baseRadius) * t;
          // Lerp cool slate-navy (158, 179, 202) -> Teal (#0FA3B1 -> 15, 163, 177)
          const red = Math.round(158 + (15 - 158) * t);
          const green = Math.round(179 + (163 - 179) * t);
          const blue = Math.round(202 + (177 - 202) * t);
          const alpha = 0.45 + 0.5 * t;

          ctx.fillStyle = `rgba(${red}, ${green}, ${blue}, ${alpha})`;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.active =
        pointer.x >= -proximity &&
        pointer.x <= width + proximity &&
        pointer.y >= -proximity &&
        pointer.y <= height + proximity;
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          draw();
        });
      }
    };

    const onPointerLeave = () => {
      pointer.active = false;
      draw();
    };

    resize();
    window.addEventListener('resize', resize);
    if (!reducedMotion) {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerleave', onPointerLeave);
    }

    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerleave', onPointerLeave);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      <canvas ref={canvasRef} aria-hidden="true" style={{ display: 'block', width: '100%', height: '100%' }} />
    </div>
  );
}
