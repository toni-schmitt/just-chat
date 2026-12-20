import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { WebContents } from 'electron';
import { z } from 'zod';
import { errorMessage, evalBool, evalSchema, type EvalTarget } from './eval-helpers.ts';
import { readInlineResult, type UntilFn } from './inline-result.ts';

const SAMPLE_GUIDE_SCRIPT = `(side => {
  const root = side === 'local' ? document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot :
    side === 'embedded' ? (document.documentElement.hasAttribute('data-jc-frame') && document.body) :
    document.querySelector('[data-just-chat-result=inline]');
  if (!root) return [];
  const regions = [root], images = [];
  for (const region of regions) {
    for (const frame of region.querySelectorAll('iframe')) if (frame.contentDocument?.body) regions.push(frame.contentDocument.body);
    for (const img of region.querySelectorAll('img')) {
      const rect = img.getBoundingClientRect();
      if (!img.complete || !img.naturalWidth || rect.width < 100 || rect.height < 100) continue;
      const width = Math.round(rect.width * devicePixelRatio), height = Math.round(rect.height * devicePixelRatio);
      if (width * height > 6000000) continue;
      function paint(source, w, h) {
        const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(source, 0, 0, w, h); return canvas;
      }
      const scale = Math.min(1, 960 / Math.max(img.naturalWidth, img.naturalHeight));
      const old = side === 'local' ? null : paint(img, Math.max(1, Math.round(img.naturalWidth * scale)), Math.max(1, Math.round(img.naturalHeight * scale)));
      images.push({
        width, height, dpr: devicePixelRatio, cssWidth: rect.width, cssHeight: rect.height,
        natural: [img.naturalWidth, img.naturalHeight], alt: img.alt, mime: img.currentSrc.match(/^data:([^;,]+)/)?.[1] ?? null,
        png: paint(img, width, height).toDataURL(), old: old && paint(old, width, height).toDataURL()
      });
    }
  }
  return images;
})`;

const LOCATE_GRAPHIC_SCRIPT = `(async side => {
  const host = document.querySelector(side === 'source' ? '[data-just-chat-result=inline]' : '.inline-result[data-live]');
  if (!host) return { graphics: [] };
  const root = host.querySelector('.widget-content')?.shadowRoot || host;
  const graphics = [...root.querySelectorAll('img,svg,[role=img],canvas,iframe,[data-embedded-widget]')].filter(el => {
    const rect = el.getBoundingClientRect();
    return rect.width >= 90 && rect.height >= 90;
  });
  const node = graphics[0] || root.firstElementChild;
  if (!node) return { graphics: [] };
  if (side === 'local') {
    node.scrollIntoView({ block: 'start' });
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  const rect = node.getBoundingClientRect();
  const x = Math.max(0, Math.ceil(rect.x)), y = Math.max(0, Math.ceil(rect.y));
  const scroller = side === 'local' && host.closest('.chat-scroll')?.getBoundingClientRect();
  const width = Math.min(1100, Math.floor(Math.min(innerWidth, rect.right)) - x);
  const height = Math.min(850, Math.floor(Math.min(scroller?.bottom || innerHeight, rect.bottom)) - y);
  return {
    dpr: devicePixelRatio,
    viewport: [innerWidth, innerHeight],
    position: [rect.x, rect.y],
    rect: width > 0 && height > 0 ? { x, y, width, height } : null,
    graphics: graphics.map(el => {
      const box = el.getBoundingClientRect();
      return {
        tag: el.localName, display: [box.width, box.height], natural: [el.naturalWidth || 0, el.naturalHeight || 0],
        alt: el.getAttribute('alt'), mediaType: el.currentSrc?.match(/^data:([^;,]+)/)?.[1] ?? null, viewBox: el.getAttribute('viewBox')
      };
    })
  };
})`;

const sampledImageSchema = z.object({
  width: z.number(),
  height: z.number(),
  dpr: z.number(),
  cssWidth: z.number(),
  cssHeight: z.number(),
  natural: z.tuple([z.number(), z.number()]),
  alt: z.string(),
  mime: z.string().nullable(),
  png: z.string(),
  old: z.string().nullable(),
});

const sampleResultSchema = z.union([
  z.object({ error: z.string() }),
  z.object({ images: z.array(sampledImageSchema) }),
]);

const graphicInfoSchema = z.object({
  dpr: z.number().optional(),
  viewport: z.tuple([z.number(), z.number()]).optional(),
  position: z.tuple([z.number(), z.number()]).optional(),
  rect: z
    .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
    .nullable()
    .optional(),
  graphics: z.array(z.unknown()),
});

export interface SideGuideCapture {
  captured: boolean;
  images?: Omit<z.infer<typeof sampledImageSchema>, 'png' | 'old'>[];
  samplingError?: string;
  error?: string;
  dpr?: number | undefined;
  viewport?: [number, number] | undefined;
  position?: [number, number] | undefined;
  rect?: { x: number; y: number; width: number; height: number } | null | undefined;
  graphics?: unknown[];
}

export interface GuideImagesReport {
  source: SideGuideCapture;
  local: SideGuideCapture;
}

// With `until`, each read of the provider's inline result waits out a panel move, in the same call
// as the read. Without it, a reply that has no inline result is recorded as it is: the live image
// check observes whatever the provider returned.
export async function captureGuideImages(
  guest: WebContents,
  shell: WebContents,
  output: string,
  until?: UntilFn,
): Promise<GuideImagesReport> {
  await mkdir(output, { recursive: true });
  const read = <T>(
    target: EvalTarget,
    region: string,
    script: string,
    schema: z.ZodType<T>,
    label: string,
  ): Promise<T> =>
    until && region === 'source'
      ? readInlineResult(target, until, label, script, schema)
      : evalSchema(target, script, schema);
  const result: GuideImagesReport = {
    source: { captured: false },
    local: { captured: false },
  };
  const sides: readonly (readonly [WebContents, 'source' | 'local'])[] = [
    [guest, 'source'],
    [shell, 'local'],
  ];

  // Save the presented pixels first. Reading an image through a canvas is
  // optional: Chromium can display images that disallow canvas readback.
  for (const [wc, side] of sides) {
    let info: SideGuideCapture;
    try {
      const locate = (): Promise<z.infer<typeof graphicInfoSchema>> =>
        read(
          wc,
          side,
          `${LOCATE_GRAPHIC_SCRIPT}(${JSON.stringify(side)})`,
          graphicInfoSchema,
          'guide graphic is located in the inline result',
        );
      let parsed = await locate();
      if (until && side === 'source' && !parsed.rect) {
        // The provider page has no size for a moment while the app moves its result.
        await until(async () => {
          parsed = await locate();
          return Boolean(parsed.rect);
        }, 'guide graphic is inside the provider page');
      }
      info = { ...parsed, captured: false };
    } catch (error: unknown) {
      info = { error: errorMessage(error), captured: false };
    }
    const shot = await wc
      .capturePage(info.rect ?? { x: 0, y: 0, width: 640, height: 640 })
      .catch(() => null);
    if (shot && !shot.isEmpty()) {
      await writeFile(path.join(output, `${side}-paint.png`), shot.toPNG());
    }
    info.captured = Boolean(shot && !shot.isEmpty());
    result[side] = info;
    await writeFile(path.join(output, 'sizes.json'), JSON.stringify(result, null, 2));
  }

  for (const [wc, side] of sides) {
    const sample = (doc: EvalTarget, region: string) =>
      read(
        doc,
        region,
        `(() => { try { return { images: ${SAMPLE_GUIDE_SCRIPT}(${JSON.stringify(region)}) }; } catch (e) { return { error: String(e) }; } })()`,
        sampleResultSchema,
        'guide images are sampled from the inline result',
      );
    try {
      const items = await sample(wc, side);
      if ('error' in items) throw new Error(items.error);
      const collected = [...items.images];
      if (side === 'source') {
        for (const frame of wc.mainFrame.framesInSubtree) {
          if (
            frame === wc.mainFrame ||
            !(await evalBool(
              frame,
              "document.documentElement?.hasAttribute('data-jc-frame')",
            ).catch(() => false))
          ) {
            continue;
          }
          const sub = await sample(frame, 'embedded');
          if ('images' in sub) collected.push(...sub.images);
        }
      }
      const metaList: Omit<z.infer<typeof sampledImageSchema>, 'png' | 'old'>[] = [];
      for (const [i, { png, old, ...meta }] of collected.entries()) {
        metaList.push(meta);
        const save = (name: string, data: string): Promise<void> => {
          const base64 = data.split(',')[1] ?? '';
          return writeFile(
            path.join(output, `${name}-${String(i)}.png`),
            Buffer.from(base64, 'base64'),
          );
        };
        await save(side, png);
        if (old) await save('previous', old);
      }
      result[side].images = metaList;
    } catch (error: unknown) {
      result[side].samplingError = errorMessage(error);
    }
  }

  await writeFile(path.join(output, 'sizes.json'), JSON.stringify(result, null, 2));
  console.log('Guide image evidence:', JSON.stringify(result));
  if (!result.source.captured || !result.local.captured) {
    throw new Error('Missing painted comparison.');
  }
  return result;
}
