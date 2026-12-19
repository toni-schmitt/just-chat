import { listenForWidget } from './widget-messages.ts';
import { themeWidgetDocument } from './provider-theme.ts';

// Style the running document in place. The transcript only needs to
// know when to make more or less room for it.
export function observeWidgetSize(token: string, maximum: number, canRelay: boolean): boolean {
  if (!document.body.isConnected) return false;
  const size = new ResizeObserver(reportSize);
  let restoreTheme: (() => void) | undefined;
  let published = 0;
  let publishedAt = 0;
  let previousContent = 0;
  let previousViewport = 0;
  let previousHeight = 0;
  let pendingGrowth = 0;
  // A script can add content after the viewport changes but before its
  // resize event. Ignore unrelated animation while waiting for that change.
  const edits = new MutationObserver(() => {
    if (!published) reportSize();
    else if (innerHeight === published) cancelGrowthCheck();
  });
  function cancelGrowthCheck(): void {
    pendingGrowth = 0;
    edits.disconnect();
  }

  function reportSize(): void {
    const body = document.querySelector('body');
    if (!body) return;
    const box = body.getBoundingClientRect();
    if (!published && !box.height && !body.querySelector(':scope > :not(script,style,link)')) {
      // Wait for a script-only placeholder, including artwork that will
      // be fixed-position and won't cause a resize when inserted.
      edits.observe(body, { childList: true });
      return;
    }
    const margin = parseFloat(getComputedStyle(body).marginBottom) || 0;
    const root = document.documentElement;
    const scrollHeight = root.scrollHeight;
    // The final child's margin can collapse through the body. The root
    // includes it even after scrollHeight becomes equal to the viewport.
    // Fixed artwork has no in-flow height. Keep the provider's viewport
    // for it, and keep our place when a script briefly empties the body.
    const content = Math.ceil(
      Math.max(
        // In quirks mode the root always fills the old viewport. Using
        // that as the minimum would leave a hole after a panel closes.
        document.compatMode === 'BackCompat' ? 0 : root.getBoundingClientRect().bottom + scrollY,
        box.height ? box.bottom + scrollY + margin : published || innerHeight,
      ),
    );
    // Overflow (for example absolute artwork) stops being detectable once
    // it fits. Don't shrink the frame again unless the content changed.
    const measured =
      scrollHeight > innerHeight + 1
        ? Math.max(content, scrollHeight)
        : content === previousContent && innerHeight === published
          ? Math.max(content, published)
          : content;
    previousContent = content;
    const height = Math.min(maximum, Math.max(40, measured));
    if (previousViewport === innerHeight && previousHeight === height) return;
    // A 100vh widget with margins still overflows by the same amount
    // after growing. Giving it more space would start a resize loop.
    const feedback =
      pendingGrowth > 0 &&
      innerHeight === published &&
      height - innerHeight >= pendingGrowth &&
      !edits.takeRecords().length;
    cancelGrowthCheck();
    previousViewport = innerHeight;
    previousHeight = height;
    if (feedback || published === height) return;
    if (height > innerHeight) {
      pendingGrowth = height - innerHeight;
      edits.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    }
    published = height;
    publishedAt = performance.now();
    parent.postMessage({ jcWidget: token, liveFrameHeight: height }, '*');
  }

  // The last step of an expanding panel can look exactly like a 100vh
  // feedback loop. Check the final size once if we resized during the
  // effect. An unrelated animation on a settled page needs no measurement.
  function motionEnded(event: TransitionEvent | AnimationEvent): void {
    if (publishedAt < event.timeStamp - event.elapsedTime * 1000) return;
    if (!pendingGrowth && previousHeight === published) return;
    cancelGrowthCheck();
    previousHeight = 0;
    reportSize();
  }

  // A loading message can turn into a wrapper without the outer iframe
  // navigating. Have the main process verify the new document as usual.
  function checkChild(event?: Event): void {
    if (
      (!event || event.target instanceof HTMLIFrameElement) &&
      document.querySelectorAll('iframe').length === 1 &&
      !document.body.innerText.trim()
    ) {
      parent.postMessage({ jcWidget: token, rebind: true }, '*');
    }
  }

  // Chromium remembers the last clicked control. Reset the starting point
  // on entry, before a fast Tab can overtake a message from the wrapper.
  function startTabOrder(): void {
    if (!document.hasFocus() || document.activeElement !== document.body) return;
    const root = document.documentElement;
    const temporary = !root.hasAttribute('tabindex');
    if (temporary) root.tabIndex = -1;
    root.focus({ preventScroll: true });
    if (temporary) root.removeAttribute('tabindex');
  }

  listenForWidget(token, {
    start() {
      restoreTheme = themeWidgetDocument(true);
      size.observe(document.body);
      size.observe(document.documentElement);
      window.addEventListener('focus', startTabOrder);
      window.addEventListener('resize', reportSize, true);
      document.addEventListener('transitionend', motionEnded, true);
      document.addEventListener('animationend', motionEnded, true);
      // Only the verified sandbox can become a relay. It may itself be
      // inside a blank container, so parent === top cannot identify it.
      if (canRelay) {
        document.addEventListener('load', checkChild, true);
        checkChild();
      }
      reportSize();
    },
    stop() {
      size.disconnect();
      cancelGrowthCheck();
      window.removeEventListener('focus', startTabOrder);
      window.removeEventListener('resize', reportSize, true);
      document.removeEventListener('transitionend', motionEnded, true);
      document.removeEventListener('animationend', motionEnded, true);
      document.removeEventListener('load', checkChild, true);
      restoreTheme?.();
    },
  });
  return true;
}
