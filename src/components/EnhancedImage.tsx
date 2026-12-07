import { useEffect, useRef } from 'react';
import { enhanceDrawable } from '../lib/enhance';

/** Draws an image URL to a canvas, optionally through the clarity enhancement. */
export function EnhancedImage({ url, enhance, className }: { url: string; enhance: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const blob = await (await fetch(url)).blob();
        const bmp = await createImageBitmap(blob);
        if (!alive || !ref.current) return;
        const canvas = ref.current;
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext('2d')!;
        if (enhance) {
          ctx.drawImage(enhanceDrawable(bmp), 0, 0);
        } else {
          ctx.drawImage(bmp, 0, 0);
        }
      } catch {
        /* leave the canvas blank; caller shows chrome regardless */
      }
    })();
    return () => {
      alive = false;
    };
  }, [url, enhance]);

  return <canvas ref={ref} className={className} />;
}
