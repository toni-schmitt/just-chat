// Tag neutral UI surfaces in the live answer. Never recolor artwork or the
// foreground of a colored surface. The user stylesheet supplies the shell palette.
export function themeAnswer(root, frameStyles, choiceStyles, omitSelector) {
  const marked = new Set();
  const pending = new Set();
  const frames = new Map();
  const colored = new WeakSet();
  const frameWindow = root.ownerDocument.defaultView;
  function watchFrame(frame) {
    if (frames.has(frame)) return;
    let restore;
    const load = () => {
      restore?.(); restore = null;
      const doc = frame.contentDocument;
      if (!doc?.body || !doc.defaultView) return;
      const sheet = new doc.defaultView.CSSStyleSheet();
      sheet.replaceSync(frameStyles);
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
      doc.documentElement.dataset.jcFrame = '';
      const untheme = themeAnswer(doc.body, frameStyles, choiceStyles);
      // Let a long embedded document use the transcript's scrollbar. A
      // viewport-dependent widget may still need its own internal controls.
      const originalHeight = frame.style.getPropertyValue('min-height');
      const originalPriority = frame.style.getPropertyPriority('min-height');
      let previousViewport = 0, previousOverflow = 0;
      function fitContent() {
        const viewport = doc.defaultView?.innerHeight;
        const overflow = (doc.scrollingElement || doc.documentElement).scrollHeight - viewport;
        if (!viewport || overflow <= 1) return;
        // Growing the frame cannot resolve a layout such as calc(100vh + 20px).
        if (viewport > previousViewport && previousViewport && overflow >= previousOverflow) return;
        previousViewport = viewport; previousOverflow = overflow;
        frame.style.setProperty('min-height', Math.min(2000000, frame.offsetHeight + overflow) + 'px', 'important');
      }
      const size = new ResizeObserver(fitContent);
      size.observe(doc.body); size.observe(doc.documentElement);
      fitContent();
      restore = () => {
        size.disconnect();
        if (originalHeight) frame.style.setProperty('min-height', originalHeight, originalPriority);
        else frame.style.removeProperty('min-height');
        untheme(); doc.documentElement.removeAttribute('data-jc-frame');
        doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(item => item !== sheet);
      };
    };
    frame.addEventListener('load', load);
    frames.set(frame, () => { frame.removeEventListener('load', load); restore?.(); });
    load();
  }
  const colors = new Map();
  let sampler;
  function color(value) {
    if (colors.has(value)) return colors.get(value);
    // Chromium can serialize a computed color as oklch(), color(srgb …)
    // or color-mix() as well as rgb(). Sample each distinct value only once.
    let rgb = value.match(/^rgba?\(([^)]+)\)$/)?.[1].split(',').map(Number);
    if (!rgb) {
      sampler ||= root.ownerDocument.createElement('canvas').getContext('2d', { willReadFrequently:true });
      sampler.clearRect(0, 0, 1, 1);
      sampler.fillStyle = value; sampler.fillRect(0, 0, 1, 1);
      rgb = sampler.getImageData(0, 0, 1, 1).data;
    }
    const [r,g,b,alpha] = rgb;
    const result = alpha === 0 ? null : {
      neutral: Math.max(r,g,b) - Math.min(r,g,b) < 24,
      light: r * .213 + g * .715 + b * .072,
    };
    if (colors.size >= 512) colors.clear();
    colors.set(value, result);
    return result;
  }
  const buttons = 'button,[role=button],[role=tab],[role=radio],[role=switch],[role=checkbox],[role=menuitemradio],[role=menuitemcheckbox],[aria-pressed],input:is([type=button],[type=submit],[type=reset])';
  const stateAttrs = ['aria-selected','aria-pressed','aria-checked','data-selected','data-active','data-pressed','data-checked'];
  function choiceTokens(el) {
    const tokens = new Set(el.classList);
    for (const name of el.style) {
      if (el.style.getPropertyValue(name)) tokens.add(name + ':' + el.style.getPropertyValue(name));
    }
    return tokens;
  }
  // Some generated choices only swap a CSS class or inline color. Remember
  // the style that actually moved between peers after activation.
  let intent;
  function captureChoice(event) {
    if (event.type === 'keydown' && !['Enter',' '].includes(event.key)) return;
    const button = event.target.closest?.(buttons);
    intent = null;
    if (!button || !root.contains(button)) return;
    const group = button.parentElement;
    const peers = [...group.children].filter(el => el.matches(buttons));
    if (peers.length > 1) intent = { group, destination:button, peers:new Map(peers.map(el => [el,choiceTokens(el)])), time:Date.now() };
  }
  function observeChoice() {
    if (!intent || Date.now() - intent.time > 1500) { intent = null; return; }
    const { group, peers } = intent;
    const previous=[...peers.keys()], current=[...group.children].filter(el=>el.matches(buttons));
    if (!root.contains(group) || current.length!==previous.length ||
        current.some((el,i)=>el!==previous[i] && (el.getAttribute('aria-label') || el.textContent)!==(previous[i].getAttribute('aria-label') || previous[i].textContent))) return;
    const now=current.map(choiceTokens);
    // The activated control gains the selected treatment as another loses it.
    // Pointer and keyboard events also identify the destination when the two
    // controls exchange both their selected and unselected treatments.
    const destination = previous.indexOf(intent.destination);
    for (const token of now[destination]) {
      if (peers.get(intent.destination).has(token)) continue;
      if (now.some((tokens,i)=>i!==destination && peers.get(previous[i]).has(token) && !tokens.has(token))) {
        choiceStyles.set(group, token);
        for (const el of current) pending.add(el);
        intent = null; return;
      }
    }
  }
  function controlState(el) {
    const field = el.localName === 'label' && el.control?.matches('input:is([type=radio],[type=checkbox])') ? el.control : el;
    if (field === el && !el.matches(buttons)) return;
    if (field === el && el.matches('button,[role=button]') && !el.innerText?.trim() && el.querySelector('img')) return;
    if (field.matches(':disabled,[data-disabled]:not([data-disabled=false])') || field.closest('[aria-disabled=true]')) return 'disabled';
    if (field.matches('input:is([type=radio],[type=checkbox])')) return field.checked ? 'selected' : 'control';
    const attr = stateAttrs.find(name => field.hasAttribute(name));
    if (attr) return ['true','on','active','selected','checked',''].includes(field.getAttribute(attr)) ? 'selected' : 'control';
    const state = field.getAttribute('data-state');
    if (state) return ['active','selected','on','checked'].includes(state) ? 'selected' : 'control';
    if (field.matches('[aria-current]:not([aria-current=false])') ||
        [...field.classList].some(name => /^(?:is-)?(?:active|selected|checked)$|--(?:active|selected|checked)$/.test(name))) return 'selected';
    const token = choiceStyles.get(el.parentElement);
    return token && choiceTokens(el).has(token) ? 'selected' : 'control';
  }
  function updateFields(event) {
    if (!event.target.matches?.('input:is([type=radio],[type=checkbox])')) return;
    for (const label of root.querySelectorAll('label')) {
      const state = controlState(label);
      if (state) { label.dataset.jcPaper = state; marked.add(label); }
    }
  }
  root.addEventListener('click', captureChoice, true);
  root.addEventListener('keydown', captureChoice, true);
  root.addEventListener('change', updateFields, true);
  function clean(el) {
    for (const name of ['data-jc-paper', 'data-jc-text', 'data-jc-border', 'data-jc-layers', 'data-jc-eager', 'data-jc-control-default']) el.removeAttribute(name);
  }
  function paint(nodes) {
    for (const el of nodes) if (marked.has(el)) clean(el);
    const tokens = [];
    for (const el of nodes) {
      if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || el === root || !root.contains(el) || omitSelector && el.closest(omitSelector)) continue;
      if (el.localName === 'iframe') { watchFrame(el); continue; }
      colored.delete(el);
      const style = frameWindow.getComputedStyle(el), bg = color(style.backgroundColor), fg = color(style.color);
      const control = controlState(el);
      if (!control && (colored.has(el.parentElement) || bg && !bg.neutral || style.backgroundImage !== 'none')) {
        colored.add(el); continue;
      }
      const panel = el.matches('pre,code,th,fieldset,details') || style.borderTopStyle !== 'none' || parseFloat(style.borderRadius) > 1;
      // Some segmented controls paint their pill on a pseudo-element.
      const layers = [];
      if (control) {
        for (const side of ['before', 'after']) {
          const pseudo = frameWindow.getComputedStyle(el, '::' + side);
          if (pseudo.content !== 'none' && color(pseudo.backgroundColor)?.neutral) layers.push(side);
        }
      }
      const defaultControl = Boolean(control && el.matches('button,[role=button],[role=tab]') &&
        parseFloat(style.borderRadius) < 2 && !el.closest('th,td,table') && style.position !== 'absolute');
      const paper = control || (bg?.neutral && (panel ? 'card' : 'page'));
      const ink = fg?.neutral && (fg.light > 80 && fg.light < 190 ? 'muted' : 'ink');
      const border = style.borderTopStyle !== 'none' && color(style.borderTopColor)?.neutral;
      const eager = style.contentVisibility === 'auto';
      if (paper || ink || border || eager || defaultControl) tokens.push([el, paper, ink, border, layers, eager, defaultControl]);
    }
    for (const [el, paper, ink, border, layers, eager, defaultControl] of tokens) {
      if (eager) el.dataset.jcEager = '';
      if (paper) el.dataset.jcPaper = paper;
      if (ink) el.dataset.jcText = ink;
      if (border) el.dataset.jcBorder = '';
      if (layers.length) el.dataset.jcLayers = layers.join(' ');
      if (defaultControl) el.dataset.jcControlDefault = '';
      marked.add(el);
    }
  }
  paint(root.querySelectorAll('*'));
  const changes = new MutationObserver(records => {
    for (const record of records) {
      if (omitSelector && record.target.closest(omitSelector)) continue;
      if (record.type === 'attributes') pending.add(record.target);
      for (const node of record.addedNodes) if (node.nodeType === 1) pending.add(node);
      for (const node of record.removedNodes) if (node.nodeType === 1) {
        for (const [frame, restore] of frames) if (!root.contains(frame)) { restore(); frames.delete(frame); }
        marked.delete(node);
        for (const el of node.querySelectorAll('[data-jc-paper],[data-jc-text],[data-jc-border]')) marked.delete(el);
      }
    }
    observeChoice();
    if (!pending.size) return;
    const nodes = new Set();
    for (const el of pending) {
      nodes.add(el);
      for (const child of el.querySelectorAll('*')) nodes.add(child);
      if (el.matches('input:is([type=radio],[type=checkbox])')) for (const label of el.labels) nodes.add(label);
    }
    pending.clear(); paint(nodes);
  });
  changes.observe(root, { subtree:true, childList:true, attributes:true, attributeFilter:['class','style','disabled','aria-disabled','data-disabled','aria-current','checked','open','src','value','data-state',...stateAttrs] });
  return () => {
    changes.disconnect();
    root.removeEventListener('click', captureChoice, true);
    root.removeEventListener('keydown', captureChoice, true);
    root.removeEventListener('change', updateFields, true);
    for (const restore of frames.values()) restore();
    for (const el of marked) clean(el);
  };
}
