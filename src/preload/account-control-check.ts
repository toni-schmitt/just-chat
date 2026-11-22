import { getElementInnerText, hasCheckVisibility } from './dom-guards.ts';

// Runs on the provider's own top-level page on an explicit confirmation click.
// Read only visible account controls. Never inspect form values, cookies or tokens.
export function hasAccountControl(): boolean {
  const visible = (element: Element): boolean =>
    hasCheckVisibility(element)
      ? element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      : true;
  const controls = [
    ...document.querySelectorAll(
      'button, a, [role="button"], [role="menuitem"], [aria-haspopup="menu"]',
    ),
  ].filter(visible);
  const labels = controls.flatMap(element =>
    [
      element.getAttribute('aria-label'),
      element.getAttribute('title'),
      getElementInnerText(element),
    ]
      .filter((label): label is string => Boolean(label))
      .map(label => label.trim()),
  );
  if (
    labels.some(label =>
      /^(log in|sign in|anmelden|einloggen|se connecter|iniciar sesión)(?: or sign up)?$/i.test(
        label,
      ),
    )
  ) {
    return false;
  }
  const profile = document.querySelectorAll(
    '[data-testid="accounts-profile-button"], [data-testid="profile-button"], [data-testid="user-menu-button"], [data-testid="user-menu"], [data-testid="account-menu-button"]',
  );
  if ([...profile].some(visible)) return true;
  return labels.some(label =>
    /^(?:(?:open |show |toggle )?(?:account menu|user menu|profile menu|my profile)|log out|sign out|abmelden|ausloggen|kontomenü|profilmenü|se déconnecter|déconnexion|cerrar sesión)$/i.test(
      label,
    ),
  );
}
