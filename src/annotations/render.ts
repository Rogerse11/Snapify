import type { AnnotationShape, Point } from '../db/types';

/**
 * Draw annotation shapes onto a 2D context sized w x h (the orientation-corrected
 * image). Coordinates are normalised 0..1; stroke widths and text sizes are a
 * fraction of the image's shorter side, so output is resolution independent.
 * Used by the export renderer now and by the annotation editor (Phase 3).
 */
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function drawShapes(ctx: Ctx, shapes: AnnotationShape[], w: number, h: number) {
  const s = Math.min(w, h);
  const P = (p: Point) => [p.x * w, p.y * h] as const;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const sh of shapes) {
    ctx.strokeStyle = sh.color;
    ctx.fillStyle = sh.color;
    if (sh.type === 'text') {
      const size = Math.max(10, sh.size * s);
      ctx.font = `600 ${size}px -apple-system, system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      const [x, y] = P(sh.at);
      // Dark halo for legibility on any background
      ctx.lineWidth = size * 0.18;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.strokeText(sh.text, x, y);
      ctx.fillText(sh.text, x, y);
      continue;
    }
    ctx.lineWidth = Math.max(1, sh.width * s);
    ctx.beginPath();
    if (sh.type === 'freehand') {
      sh.points.forEach((p, i) => (i ? ctx.lineTo(...P(p)) : ctx.moveTo(...P(p))));
      ctx.stroke();
    } else if (sh.type === 'line' || sh.type === 'arrow') {
      const [x1, y1] = P(sh.from);
      const [x2, y2] = P(sh.to);
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      if (sh.type === 'arrow') {
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(ctx.lineWidth * 4, s * 0.03);
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(ang - Math.PI / 7), y2 - head * Math.sin(ang - Math.PI / 7));
        ctx.lineTo(x2 - head * Math.cos(ang + Math.PI / 7), y2 - head * Math.sin(ang + Math.PI / 7));
        ctx.closePath();
        ctx.fill();
      }
    } else if (sh.type === 'rect') {
      const [x1, y1] = P(sh.from);
      const [x2, y2] = P(sh.to);
      ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    } else if (sh.type === 'ellipse') {
      const [x1, y1] = P(sh.from);
      const [x2, y2] = P(sh.to);
      ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}
