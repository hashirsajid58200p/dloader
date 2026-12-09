// @ts-check
// Canvas speed graph (no chart library). Samples are { t, bps }.

/**
 * @typedef {{ t: number, bps: number }} SpeedSample
 */

/**
 * @param {{
 *   width?: number,
 *   height?: number,
 *   className?: string,
 *   ariaLabel?: string,
 *   canvas?: HTMLCanvasElement | null
 * }} [opts]
 * @returns {{ canvas: HTMLCanvasElement, draw: (samples: SpeedSample[]) => void }}
 */
export function createSpeedGraph(opts = {}) {
  const canvas = opts.canvas || document.createElement('canvas');
  if (!opts.canvas) {
    canvas.className = opts.className || 'dl-speed-graph';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', opts.ariaLabel || 'Download speed graph');
  }
  let cssW = opts.width || canvas.clientWidth || 280;
  let cssH = opts.height || 48;
  canvas.style.width = '100%';
  canvas.style.height = `${cssH}px`;

  /**
   * @param {SpeedSample[]} samples
   */
  function draw(samples) {
    cssW = opts.width || canvas.clientWidth || cssW || 280;
    const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    const w = Math.max(1, Math.floor(cssW * dpr));
    const h = Math.max(1, Math.floor(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);

    // Track background
    ctx.fillStyle = getCssVar('--bg', '#141416');
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = getCssVar('--border', '#2a2a2e');
    ctx.lineWidth = 1 * dpr;
    ctx.strokeRect(0.5 * dpr, 0.5 * dpr, w - dpr, h - dpr);

    const pts = Array.isArray(samples) ? samples.filter((s) => s && Number.isFinite(s.bps)) : [];
    if (pts.length < 2) {
      // Flat zero line
      ctx.strokeStyle = getCssVar('--text-muted', '#6b6b73');
      ctx.beginPath();
      ctx.moveTo(dpr * 4, h - dpr * 6);
      ctx.lineTo(w - dpr * 4, h - dpr * 6);
      ctx.stroke();
      return;
    }

    let maxBps = 1;
    for (const p of pts) maxBps = Math.max(maxBps, p.bps);
    maxBps *= 1.1;

    const padX = 4 * dpr;
    const padY = 4 * dpr;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;
    const t0 = pts[0].t;
    const t1 = pts[pts.length - 1].t;
    const dt = Math.max(1, t1 - t0);

    // Fill under curve
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const x = padX + ((pts[i].t - t0) / dt) * plotW;
      const y = padY + plotH - (pts[i].bps / maxBps) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.lineTo(padX + plotW, padY + plotH);
    ctx.lineTo(padX, padY + plotH);
    ctx.closePath();
    ctx.fillStyle = withAlpha(getCssVar('--accent', '#F05818'), 0.18);
    ctx.fill();

    // Stroke
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const x = padX + ((pts[i].t - t0) / dt) * plotW;
      const y = padY + plotH - (pts[i].bps / maxBps) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = getCssVar('--accent', '#F05818');
    ctx.lineWidth = 1.5 * dpr;
    ctx.stroke();
  }

  return { canvas, draw };
}

/**
 * @param {string} name
 * @param {string} fallback
 */
function getCssVar(name, fallback) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch {
    return fallback;
  }
}

/**
 * @param {string} color
 * @param {number} alpha
 */
function withAlpha(color, alpha) {
  if (color.startsWith('#') && (color.length === 7 || color.length === 4)) {
    const hex = color.length === 4
      ? `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`
      : color;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
  return color;
}
