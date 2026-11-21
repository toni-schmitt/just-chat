import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PROVIDERS } from './providers.js';

export async function readSetup(directory) {
  try {
    const data = JSON.parse(await readFile(path.join(directory, 'provider-setup.json'), 'utf8'));
    const confirmed = Object.keys(PROVIDERS).filter(id => Array.isArray(data?.confirmed) && data.confirmed.includes(id));
    // Earlier builds had a separate provider selection step.
    const step = data?.step === 'choose' ? 'connect' : data?.step;
    return { step: ['welcome', 'connect', 'complete'].includes(step) ? step : 'welcome', confirmed };
  } catch (error) {
    if (error.code && error.code !== 'ENOENT') throw error;
    return { step: 'welcome', confirmed: [] };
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
  const visible = element => element.checkVisibility
    ? element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    : !element.closest('[hidden], [aria-hidden="true"]');
  const controls = [...document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [aria-haspopup="menu"]')].filter(visible);
  const labels = controls.flatMap(element => [element.getAttribute('aria-label'), element.getAttribute('title'), element.innerText ?? element.textContent]
    .filter(Boolean).map(label => label.trim()));
  if (labels.some(label => /^(log in|sign in|anmelden|einloggen|se connecter|iniciar sesión)(?: or sign up)?$/i.test(label))) return false;
  const profile = document.querySelectorAll('[data-testid="accounts-profile-button"], [data-testid="profile-button"], [data-testid="user-menu-button"], [data-testid="user-menu"], [data-testid="account-menu-button"], a[href^="https://accounts.google.com/SignOutOptions"]');
  if ([...profile].some(visible)) return true;
  return labels.some(label => /^(?:(?:open |show |toggle )?(?:account menu|user menu|profile menu|my profile)|(?:google[- ]account|google-konto|compte google|cuenta de google)(?:\s*[:：].*)?|log out|sign out(?: of all accounts)?|abmelden|ausloggen|kontomenü|profilmenü|se déconnecter|déconnexion|cerrar sesión)$/i.test(label));
}
