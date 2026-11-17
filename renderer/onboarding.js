// This preference belongs to the local shell. Provider views use separate sessions.
const preference = 'just-chat.onboarding.complete';

function rememberCompletion() {
  try { window.localStorage.setItem(preference, '1'); }
  catch { /* Dismissal still applies for the rest of this renderer session. */ }
}

export function createOnboarding() {
  let initialized = false;
  let dialog;

  function show() {
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'onboarding';
      dialog.setAttribute('aria-labelledby', 'onboarding-title');
      dialog.innerHTML = `
        <h2 id="onboarding-title" tabindex="-1" autofocus>Welcome to Just Chat</h2>
        <section>
          <h3>Sign in with your provider</h3>
          <p>Choose a provider and sign in on its official website with your existing account.</p>
        </section>
        <section>
          <h3>Look for the private indicator</h3>
          <p>Use the provider’s Incognito or Temporary mode. Wait for “Private indicator detected” in the toolbar before sending. The provider’s retention rules still apply.</p>
        </section>
        <section>
          <h3>Your local archive</h3>
          <p>Just Chat saves conversation text as unencrypted JSON files on this computer. Anyone with access to those files can read them.</p>
        </section>
        <form method="dialog">
          <button type="submit">Skip</button>
          <button type="submit" class="onboarding-primary">Choose a provider</button>
        </form>`;
      document.body.append(dialog);
      function finish() {
        rememberCompletion();
        dialog.close();
        document.querySelector('#workspace [data-action="new"][data-provider]')?.focus();
      }
      for (const eventName of ['submit', 'cancel']) {
        dialog.addEventListener(eventName, event => { event.preventDefault(); finish(); });
      }
    }
    if (!dialog.open) dialog.showModal();
  }

  function sync(state) {
    if (state.screen !== 'home' && dialog?.open) dialog.close();
    if (initialized) return;
    initialized = true;
    if (state.records.length || state.current) {
      rememberCompletion();
      return;
    }
    if (state.screen !== 'home') return;
    try { if (window.localStorage.getItem(preference) === '1') return; }
    catch { return; }
    show();
  }

  return { sync, show };
}
