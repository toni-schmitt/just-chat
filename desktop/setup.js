import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PROVIDERS } from './providers.js';

const steps = ['welcome', 'choose', 'connect', 'complete'];
const ids = Object.keys(PROVIDERS);

export function selectedProviders(value) {
  if (!Array.isArray(value) || !value.length || value.some(id => !ids.includes(id))) {
    throw new Error('Select at least one available provider.');
  }
  return ids.filter(id => value.includes(id));
}

export async function readSetup(directory) {
  try {
    const data = JSON.parse(await readFile(path.join(directory, 'provider-setup.json'), 'utf8'));
    const selected = selectedProviders(data.selected);
    const confirmed = selected.filter(id => Array.isArray(data.confirmed) && data.confirmed.includes(id));
    let step = steps.includes(data.step) ? data.step : 'choose';
    if (step === 'complete' && confirmed.length !== selected.length) step = 'connect';
    return { step, selected, confirmed };
  } catch (error) {
    if (error.code && error.code !== 'ENOENT') throw error;
    return { step: 'welcome', selected: [...ids], confirmed: [] };
  }
}

export async function saveSetup(directory, setup) {
  const file = path.join(directory, 'provider-setup.json');
  const temp = file + '.' + process.pid + '.tmp';
  await writeFile(temp, JSON.stringify(setup) + '\n', { mode: 0o600 });
  await rename(temp, file);
}

// Runs on the provider's own top-level page on an explicit confirmation click.
// Read only visible account controls. Never inspect form values, cookies or tokens.
export function hasAccountControl() {
  const visible = element => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const controls = [...document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [aria-haspopup="menu"]')].filter(visible);
  const labels = controls.flatMap(element => [element.getAttribute('aria-label'), element.getAttribute('title'), element.innerText]
    .filter(Boolean).map(label => label.trim()));
  if (labels.some(label => /^(log in|sign in|anmelden|einloggen|se connecter|iniciar sesión)(?: or sign up)?$/i.test(label))) return false;
  const profile = document.querySelectorAll('[data-testid="accounts-profile-button"], [data-testid="profile-button"], [data-testid="user-menu-button"], [data-testid="user-menu"], [data-testid="account-menu-button"]');
  if ([...profile].some(visible)) return true;
  return labels.some(label => /^(?:(?:open |show |toggle )?(?:account menu|user menu|profile menu|my profile)|log out|sign out|abmelden|ausloggen|kontomenü|profilmenü|se déconnecter|déconnexion|cerrar sesión)$/i.test(label));
}
