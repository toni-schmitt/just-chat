import type { Scene } from './painting/art.ts';

type Style = 'normal' | 'painting';
type Theme = 'sunrise' | 'dusk';

const root = '../../assets/stillwater/';

function card(scene: Scene, style: Style, theme: Theme) {
  const folder = style === 'painting' ? 'painting/' : '';
  return `url("${root}cards/${folder}${scene}-${theme}.webp")`;
}

export function thumbnail(element: HTMLElement, scene: Scene, style: Style) {
  element.style.setProperty('--sunrise', card(scene, style, 'sunrise'));
  element.style.setProperty('--dusk', card(scene, style, 'dusk'));
}

export function paintingURL(scene: Scene, theme: Theme) {
  return `${root}painting/${scene}-${theme}.png`;
}

function sources(scene: Scene, style: Style, theme: Theme) {
  // The transparent layer is the lossless difference between the original
  // painting and frame zero. It keeps details like the boats with motion off.
  return style === 'painting'
    ? [`${root}painting/rest/${scene}-${theme}.webp`, paintingURL(scene, theme)]
    : [`${root}${scene}-${theme}.webp`];
}

export function landscapeArt(body: HTMLElement) {
  const dark = matchMedia('(prefers-color-scheme: dark)');
  let choice = '';
  let decoding: HTMLImageElement[] = [];

  return (scene: Scene | 'photo', style: Style) => {
    const key = `${style}/${scene}`;
    if (choice === key) return;
    for (const image of decoding) image.removeAttribute('src');
    decoding = [];
    const first = !choice || choice.endsWith('/photo');
    choice = key;
    body.dataset['scene'] = scene;
    body.dataset['style'] = style;
    if (scene === 'photo') return;

    // Keep the last full-size scene in place during a change. Only a fresh
    // window needs the small preview while its first image decodes.
    if (first) thumbnail(body, scene, style);
    const paths = {
      sunrise: sources(scene, style, 'sunrise'),
      dusk: sources(scene, style, 'dusk'),
    };
    const images = paths[dark.matches ? 'dusk' : 'sunrise'].map(src => {
      const image = new Image();
      image.decoding = 'async';
      image.src = src;
      return image;
    });
    decoding = images;
    return Promise.allSettled(images.map(image => image.decode())).then(results => {
      if (decoding !== images) return;
      decoding = [];
      if (results.some(result => result.status === 'rejected')) {
        thumbnail(body, scene, style);
        return;
      }
      for (const theme of ['sunrise', 'dusk'] as const) {
        body.style.setProperty(`--${theme}`, paths[theme].map(src => `url("${src}")`).join(','));
      }
    });
  };
}
