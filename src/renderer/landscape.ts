import * as z from 'zod';
import { dockIcon } from './dock-icon.ts';
import { landscapeArt, thumbnail } from './landscape-art.ts';
import { paintingBackground } from './painting/background.ts';

const scenes = { lake: 'Lake', meadow: 'Meadow', coast: 'Coast', photo: 'My photo' };
const sceneSchema = z.enum(['lake', 'meadow', 'coast', 'photo']);
const styleSchema = z.enum(['normal', 'painting']);
const preferenceSchema = z.object({
  scene: sceneSchema,
  style: styleSchema.catch('normal'),
  motion: z.boolean().catch(true),
  strength: z.number().int().min(0).max(100),
  large: z.boolean(),
});
type Preferences = z.infer<typeof preferenceSchema>;
const defaults: Preferences = {
  scene: 'lake',
  style: 'normal',
  motion: true,
  strength: 70,
  large: false,
};
const settingsKey = 'stillwater.appearance';
const photoKey = 'stillwater.photo';
// Only accept the local canvas export. Never store a user's path or original file.
const photoPrefix = 'data:image/webp;base64,';
const photoSchema = z
  .string()
  .max(3500000)
  .startsWith(photoPrefix)
  .refine(value => {
    const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
    const data = value.slice(photoPrefix.length, value.length - padding);
    return data.length > 0 && !/[^a-zA-Z0-9+/]/u.test(data);
  });

export function landscapeControls(icon: (name: string) => string): string {
  return `<fieldset class="scene-options">
    <legend>Background</legend>
    <div class="appearance-options landscape-style" role="radiogroup" aria-label="Landscape style">
      <label><input type="radio" name="landscape-style" value="normal">${icon('picture')}Normal</label>
      <label><input type="radio" name="landscape-style" value="painting">${icon('brush')}Painting</label>
    </div>
    <div class="landscapes">${Object.entries(scenes)
      .map(
        ([scene, label]) =>
          `<button type="button" data-scene="${scene}"><span></span>${label}</button>`,
      )
      .join('')}
      <button type="button" class="photo-upload">Choose photo</button>
    </div>
    <input type="file" id="photo-file" aria-label="Choose a background photo" accept="image/jpeg,image/png,image/webp" hidden>
    <div class="photo-tools"><button class="text-button photo-replace">Replace photo</button>
      <button class="text-button photo-remove">Remove photo</button></div>
    <label class="text-size painting-motion"><input type="checkbox" id="painting-motion">Animate paintings
      <span>Reduce Motion is on</span></label>
    <div class="strength">
      <label for="chat-strength">Background in chats</label>
      <output for="chat-strength"></output>
      <input id="chat-strength" type="range" min="0" max="100" step="5">
    </div>
    <label class="text-size"><input type="checkbox" id="large-text">Larger chat text</label>
  </fieldset>`;
}

async function encodePhoto(file: File): Promise<string> {
  if (
    !['image/jpeg', 'image/webp', 'image/png'].includes(file.type) ||
    file.size > 25 * 1024 * 1024
  )
    throw new Error('Choose a JPG, PNG or WebP under 25 MB.');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Unable to resize photo.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // Let Chromium encode the image asynchronously so the picker can repaint.
    const data = await new Promise<unknown>((resolve, reject) => {
      canvas.toBlob(
        blob => {
          if (!blob) {
            reject(new Error('Unable to encode photo.'));
            return;
          }
          const reader = new FileReader();
          reader.onloadend = () => {
            resolve(reader.result);
          };
          reader.readAsDataURL(blob);
        },
        'image/webp',
        0.84,
      );
    });
    return photoSchema.parse(data);
  } finally {
    bitmap.close();
  }
}

// These preferences live in the local shell's storage, separate from provider sessions.
export function setupLandscape(workspace: HTMLElement, report: (text: string) => void) {
  const body = document.body;
  const showArt = landscapeArt(body);
  const paint = paintingBackground();
  const updateDock = dockIcon();
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  type View = 'open' | 'reading' | 'covered';
  let view: View = 'covered';
  let preferences = defaults;
  let photo: HTMLImageElement | undefined;
  let photoRequest = 0;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(settingsKey) ?? 'null');
    preferences = preferenceSchema.safeParse(saved).data ?? defaults;
  } catch {
    // Invalid settings or unavailable storage must not block startup.
  }
  function updatePainting(): void {
    const scene = preferences.scene === 'photo' && !photo ? 'lake' : preferences.scene;
    const animate = preferences.motion && !reduced.matches && preferences.style === 'painting';
    const still = view === 'covered' || (view === 'reading' && !preferences.strength);
    paint(
      animate && scene !== 'photo' ? scene : undefined,
      still ? 0 : view === 'reading' ? 20 : 30,
    );
  }
  function applyStrength(): void {
    body.classList.toggle('large-chat', preferences.large);
    body.style.setProperty('--strength', String(preferences.strength) + '%');
    const output = workspace.querySelector('.strength output');
    if (output) output.textContent = String(preferences.strength) + '%';
    updatePainting();
  }
  function setPhoto(value: string | undefined): void {
    photo?.remove();
    workspace.querySelector('button[data-scene=photo] span')?.replaceChildren();
    body.classList.toggle('has-photo', Boolean(value));
    photo = undefined;
    if (!value) return;
    // Keep multi-megabyte data URLs out of inherited CSS properties.
    photo = new Image();
    photo.alt = '';
    photo.className = 'local-photo';
    photo.decoding = 'async';
    photo.draggable = false;
    photo.src = value;
  }
  // An unselected photo is only needed in the background picker.
  let photoLoaded = false;
  function loadPhoto(): void {
    if (photoLoaded) return;
    try {
      setPhoto(photoSchema.safeParse(localStorage.getItem(photoKey)).data);
      photoLoaded = true;
    } catch {
      // The built-in scenes still work with storage unavailable.
    }
  }
  function sync() {
    const scene = preferences.scene === 'photo' && !photo ? 'lake' : preferences.scene;
    void showArt(scene, preferences.style);
    updateDock(
      scene,
      preferences.style,
      dark.matches,
      preferences.motion && !reduced.matches,
      photo,
    );
    if (photo) {
      if (scene !== 'photo') photo.remove();
      else if (!photo.isConnected) body.prepend(photo);
      const tile = workspace.querySelector('button[data-scene=photo] span');
      if (tile && !tile.firstChild) tile.append(photo.cloneNode());
    }
    applyStrength();
    for (const radio of workspace.querySelectorAll<HTMLInputElement>(
      'input[name="landscape-style"]',
    ))
      radio.checked = radio.value === preferences.style;
    const motion = workspace.querySelector('#painting-motion');
    if (motion instanceof HTMLInputElement) {
      motion.checked = preferences.motion && !reduced.matches;
      motion.disabled = reduced.matches;
    }
    for (const button of workspace.querySelectorAll<HTMLButtonElement>('button[data-scene]')) {
      const id = sceneSchema.safeParse(button.dataset['scene']).data;
      if (id && id !== 'photo') thumbnail(button, id, preferences.style);
      button.setAttribute('aria-pressed', String(id === scene));
    }
    const range = workspace.querySelector('#chat-strength');
    const size = workspace.querySelector('#large-text');
    if (range instanceof HTMLInputElement) range.valueAsNumber = preferences.strength;
    if (size instanceof HTMLInputElement) size.checked = preferences.large;
  }
  function save(changes: Partial<Preferences>): void {
    preferences = { ...preferences, ...changes };
    sync();
    try {
      localStorage.setItem(settingsKey, JSON.stringify(preferences));
    } catch {
      report('Couldn’t save your appearance settings.');
    }
  }

  if (preferences.scene === 'photo') loadPhoto();
  sync();
  reduced.addEventListener('change', sync);
  dark.addEventListener('change', sync);
  workspace.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('button');
    if (!button) return;
    const scene = sceneSchema.safeParse(button.dataset['scene']);
    if (scene.success) {
      photoRequest++;
      save({ scene: scene.data });
    }
    if (button.matches('.photo-upload,.photo-replace')) {
      const input = workspace.querySelector('#photo-file');
      if (input instanceof HTMLInputElement) input.click();
    }
    if (button.matches('.photo-remove')) {
      photoRequest++;
      try {
        localStorage.removeItem(photoKey);
      } catch {
        report('Couldn’t remove the photo.');
        return;
      }
      setPhoto(undefined);
      save({ scene: preferences.scene === 'photo' ? 'lake' : preferences.scene });
      workspace.querySelector<HTMLButtonElement>('button.photo-upload')?.focus();
    }
  });
  workspace.addEventListener('input', event => {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.id === 'chat-strength') {
      preferences = { ...preferences, strength: input.valueAsNumber };
      applyStrength();
    }
  });
  workspace.addEventListener('change', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.name === 'landscape-style') {
      const style = styleSchema.safeParse(input.value);
      if (style.success) save({ style: style.data });
    }
    if (input.id === 'painting-motion') save({ motion: input.checked });
    if (input.id === 'chat-strength') save({ strength: input.valueAsNumber });
    if (input.id === 'large-text') save({ large: input.checked });
    if (input.id !== 'photo-file') return;
    const file = input.files?.[0];
    if (!file) return;
    input.value = '';
    const request = ++photoRequest;
    void encodePhoto(file)
      .then(data => {
        if (request !== photoRequest || !input.isConnected) return;
        localStorage.setItem(photoKey, data);
        setPhoto(data);
        save({ scene: 'photo' });
        workspace.querySelector<HTMLButtonElement>('button[data-scene=photo]')?.focus();
      })
      .catch(() => {
        if (request !== photoRequest || !input.isConnected) return;
        report('Couldn’t load that photo. Choose a JPG, PNG or WebP under 25 MB.');
      });
  });
  return {
    sync() {
      loadPhoto();
      sync();
    },
    present(next: View) {
      if (view === next) return;
      view = next;
      updatePainting();
    },
  };
}
