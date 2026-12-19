import * as z from 'zod/mini';
import { context } from './art.ts';
import { meadow } from './meadow.ts';
import { waterfront } from './waterfront.ts';

// The shell transfers one canvas and two local paintings. Everything else stays
// here, including the wind grid, the water simulation and the WebGL context.
const start = z.object({
  scene: z.enum(['lake', 'meadow', 'coast']),
  output: z.instanceof(OffscreenCanvas),
  dayImg: z.instanceof(ImageBitmap),
  nightImg: z.instanceof(ImageBitmap),
});
const point = z.object({ x: z.number(), y: z.number() });
const frame = z.object({
  seconds: z.number().check(z.minimum(0), z.maximum(0.1)),
  dark: z.boolean(),
  brush: z.nullable(z.extend(point, { vx: z.number() })),
  tap: z.nullable(point),
});

self.onmessage = (event: MessageEvent<unknown>) => {
  const { scene, output, dayImg, nightImg } = start.parse(event.data);
  const ctx = context(output);
  const art = { scene, ctx, dayImg, nightImg };
  const painting = scene === 'meadow' ? meadow(art) : waterfront(art);
  self.onmessage = (next: MessageEvent<unknown>) => {
    const { seconds, dark, brush, tap } = frame.parse(next.data);
    painting.move(brush);
    if (tap) painting.tap(tap.x, tap.y);
    ctx.save();
    ctx.drawImage(dark ? nightImg : dayImg, 0, 0);
    painting.draw(seconds, dark ? 1 : 0);
    ctx.restore();
    // Acknowledge the frame so the shell never queues work behind a slow GPU.
    self.postMessage(dark ? 'dusk' : 'sunrise');
  };
  self.postMessage('ready');
};

export type Start = z.infer<typeof start>;
export type Frame = z.infer<typeof frame>;
