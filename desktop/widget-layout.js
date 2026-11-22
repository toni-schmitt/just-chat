// Only passive layout data crosses from the private page into the chat.
// Media, embedded documents and controls with richer input stay native.
export const widgetHTML = 'div span section article header footer main aside nav p br hr h1 h2 h3 h4 h5 h6 strong b em i small sup sub ul ol li dl dt dd code pre blockquote button label details summary table thead tbody tfoot tr th td caption figure figcaption fieldset legend kbd a img input textarea select option optgroup'.split(' ');
export const widgetSVG = 'svg g use symbol marker mask pattern foreignObject path circle ellipse rect line polyline polygon text tspan defs linearGradient radialGradient stop clipPath filter feGaussianBlur feOffset feMerge feMergeNode feColorMatrix feFlood feComposite title desc'.split(' ');
export const widgetAttributes = 'viewBox preserveAspectRatio d x y x1 x2 y1 y2 cx cy r rx ry width height points transform offset markerWidth markerHeight refX refY orient markerUnits marker-start marker-mid marker-end gradientUnits gradientTransform clipPathUnits maskUnits patternUnits stdDeviation result in in2 operator values text-anchor dominant-baseline id for placeholder title alt value label multiple selected rows cols readonly aria-hidden aria-labelledby aria-describedby clip-path mask aria-label aria-selected aria-checked aria-pressed aria-expanded aria-disabled role colspan rowspan start open disabled'.split(' ');
export const widgetStyles = ('display position top right bottom left z-index box-sizing width height min-width min-height max-width max-height ' +
  'margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left ' +
  'border-top border-right border-bottom border-left border-radius border-collapse border-spacing table-layout vertical-align ' +
  'flex-direction flex-wrap flex-grow flex-shrink flex-basis order align-items align-content align-self justify-content justify-items justify-self ' +
  'grid-template-columns grid-template-rows grid-column grid-row grid-auto-flow column-gap row-gap ' +
  'color background-color background-image box-shadow opacity overflow-x overflow-y transform transform-origin translate rotate scale object-fit object-position image-rendering ' +
  'font-family font-size font-weight font-style line-height white-space overflow-wrap word-break letter-spacing text-align text-decoration text-transform list-style-type ' +
  'fill fill-opacity stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stop-color stop-opacity').split(' ');

export function collectWidget(root, ids, embedded) {
  // Keep unsupported content on its original interactive surface.
  if(root.localName==='body' && !root.innerText.trim() && !root.querySelector('svg,img,button,input,textarea,select,canvas')) return {pending:true};
  const unsupported = 'video,audio,object,embed,[contenteditable=true]';
  const styles = [], seen = new Map(), controls = new Map();
  let count = 0, pending=false, hasVisual=false, partial=false;
  let missingFrames=0, paintedFrames=0;
  const drawableCount = [...root.querySelectorAll('img,canvas')].filter(el => {
    if (ids.omit?.has(el)) return false;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) if (ids.omit?.has(p)) return false;
    const w = el.localName === 'canvas' ? el.width : el.naturalWidth;
    const h = el.localName === 'canvas' ? el.height : el.naturalHeight;
    return !w || !h || Math.max(w, h) > 64;
  }).length;
  const imageBudget = Math.min(1100000, Math.floor(1200000 / Math.max(1, drawableCount)));
  const heightIndex=widgetStyles.indexOf('height');
  const leftIndex=widgetStyles.indexOf('left');
  const translateIndex=widgetStyles.indexOf('translate');
  const transformIndex=widgetStyles.indexOf('transform');
  const diagramControls = new WeakMap();
  const diagramBars = new WeakMap();
  const diagramCards = new WeakSet();
  const codeLanguages = new WeakMap();
  const omittedHeaders = new WeakSet();
  function buttonLabel(el) {
    return (el.getAttribute('aria-label') || el.title || el.innerText || el.textContent || '').replace(/\s+/g,' ').trim();
  }
  function classifyDiagramAction(el) {
    const label = buttonLabel(el);
    if (/^(?:expand preview|full\s?screen|enlarge)$/i.test(label)) return 'expand';
    if (/^(?:code|code view|source|source code)$/i.test(label)) return 'code';
    if (/^(?:preview|render|diagram)$/i.test(label)) return 'preview';
    if (/^copy(?:\s+(?:code|source|svg|mermaid|diagram))?$/i.test(label)) return 'copy';
    return null;
  }
  function formatDiagramTitle(raw) {
    const clean = (raw || '').replace(/\s+/g,' ').trim();
    if (!clean) return 'Diagram';
    if (/^svg$/i.test(clean)) return 'SVG';
    if (/^mermaid$/i.test(clean)) return 'Mermaid';
    if (/^html$/i.test(clean)) return 'HTML';
    return clean.slice(0, 60);
  }
  function queryDeep(scope, selector) {
    const found = [...scope.querySelectorAll(selector)];
    for (const el of scope.querySelectorAll('*')) {
      if (el.shadowRoot) found.push(...queryDeep(el.shadowRoot, selector));
    }
    return found;
  }
  function isLargeDiagram(el) {
    if (el.localName === 'pre') return true;
    if (el.localName !== 'svg' || el.closest('button,[role="button"]')) return false;
    const rect = el.getBoundingClientRect?.();
    if (rect && (rect.width > 0 || rect.height > 0)) return rect.width >= 60 || rect.height >= 60;
    const w = parseFloat(el.getAttribute('width') || '0'), h = parseFloat(el.getAttribute('height') || '0');
    return w >= 60 || h >= 60;
  }
  function scanStructure() {
    // Identify provider diagram cards (e.g., Mermaid/SVG with preview/code/expand bars)
    // and code blocks with redundant provider copy headers so Just Chat renders one native header.
    const seenBars = new Set();
    const hasDiagramBody = (container, bar) => queryDeep(container, 'pre,svg').some(el => !bar.contains(el) && isLargeDiagram(el));
    for (const button of queryDeep(root, 'button,[role="button"]')) {
      if (ids.omit?.has(button)) continue;
      const action = classifyDiagramAction(button);
      if (!action || action === 'copy') continue;
      let bar = button.parentElement;
      for (let hops = 0; bar && bar !== root && hops < 5; hops++) {
        const parent = bar.parentElement;
        if (!parent || parent === root) { bar = null; break; }
        if (hasDiagramBody(parent, bar)) break;
        bar = parent;
      }
      if (!bar || bar === root || seenBars.has(bar)) continue;
      const card = bar.parentElement;
      if (!card || card === root || !hasDiagramBody(card, bar)) continue;
      seenBars.add(bar);
      const barButtons = [...bar.querySelectorAll('button,[role="button"]')];
      let hasControl = false;
      for (const b of barButtons) {
        const kind = classifyDiagramAction(b);
        if (kind) { diagramControls.set(b, kind); hasControl = true; }
      }
      if (!hasControl) continue;
      const titleParts = [];
      for (const node of bar.childNodes) {
        if (node.nodeType === 3 && node.data.trim()) titleParts.push(node.data.trim());
        else if (node.nodeType === 1 && !node.matches('button,[role="button"]') && !node.querySelector('button,[role="button"]')) {
          const t = (node.innerText || node.textContent || '').trim();
          if (t && t.length <= 40) titleParts.push(t);
        }
      }
      diagramBars.set(bar, formatDiagramTitle(titleParts.join(' ')));
      diagramCards.add(card);
    }
    for (const pre of queryDeep(root, 'pre')) {
      if (ids.omit?.has(pre)) continue;
      let inDiagram = false;
      for (let p = pre.parentElement; p && p !== root; p = p.parentElement) {
        if (diagramCards.has(p)) { inDiagram = true; break; }
      }
      if (inDiagram) continue;
      const code = pre.querySelector('code');
      let lang = code?.className?.match?.(/(?:language|lang)-([\w+#.-]+)/i)?.[1] || '';
      const prev = pre.previousElementSibling ||
        (pre.parentElement && pre.parentElement !== root && pre.parentElement.children.length === 1 ? pre.parentElement.previousElementSibling : null);
      if (prev && !prev.matches('pre,table,svg,p,ul,ol,h1,h2,h3,h4,h5,h6,blockquote') && !prev.querySelector('pre,table')) {
        const btns = [...prev.querySelectorAll('button,[role="button"]')];
        const copyOnly = btns.length > 0 && btns.every(b => /^(?:copy|download)(?:\s+code)?$/i.test(buttonLabel(b)));
        const headerText = [...prev.childNodes].filter(n => n.nodeType === 3 || (n.nodeType === 1 && !n.matches('button,[role="button"]') && !n.querySelector('button,[role="button"]')))
          .map(n => (n.textContent || '').trim()).join(' ').trim();
        if (copyOnly && headerText.length <= 32) {
          if (!lang && headerText && !/^copy/i.test(headerText)) lang = headerText;
          omittedHeaders.add(prev);
        }
      }
      codeLanguages.set(pre, (lang || 'Code').slice(0, 40));
    }
  }
  scanStructure();
  function originalPart(label) {
    partial=true;
    return label || null;
  }
  function isVectorImage(node) {
    const src = node.currentSrc || node.getAttribute?.('src') || '';
    return /^data:image\/svg\+xml[;,]/i.test(src) || /\.svg(?:$|[?#])/i.test(src);
  }
  function drawableSize(node, natW, natH, isBitmap) {
    const rect = node.getBoundingClientRect(), dpr = node.ownerDocument.defaultView.devicePixelRatio || 1;
    const longest = Math.max(natW, natH);
    const displayScale = Math.max((rect.width || natW) / natW, (rect.height || natH) / natH) * dpr;
    const scale = isBitmap
      ? Math.min(1, 2048 / longest)
      : Math.min(3072 / longest, Math.max(Math.min(1, 960 / longest), displayScale));
    return {
      width: Math.max(1, Math.round(natW * scale)),
      height: Math.max(1, Math.round(natH * scale))
    };
  }
  function rasterizeDrawable(node, natW, natH, isBitmap) {
    const { width, height } = drawableSize(node, natW, natH, isBitmap);
    const canvas = node.ownerDocument.createElement('canvas');
    function draw(w, h) {
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(node, 0, 0, w, h);
    }
    try {
      draw(width, height);
      let data = canvas.toDataURL('image/png');
      if (data.length > imageBudget) {
        data = canvas.toDataURL('image/webp', 0.94);
        if (data.length > imageBudget) {
          data = canvas.toDataURL('image/webp', 0.88);
          while (data.length > imageBudget && Math.max(canvas.width, canvas.height) > 64) {
            const ratio = Math.min(0.75, Math.sqrt(imageBudget / data.length));
            draw(Math.max(1, Math.round(canvas.width * ratio)), Math.max(1, Math.round(canvas.height * ratio)));
            data = canvas.toDataURL('image/webp', 0.88);
          }
        }
      }
      return { width, height, data };
    } catch {
      return { width, height, data: undefined };
    }
  }
  function hasPaintedCanvas(node) {
    if (!node.width || !node.height) return false;
    try {
      const probe = node.ownerDocument.createElement('canvas');
      const w = Math.min(node.width, 48), h = Math.min(node.height, 48);
      probe.width = w; probe.height = h;
      const ctx = probe.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(node, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
      return false;
    } catch { return false; }
  }
  function glyphImage(node, css) {
    if (node.childNodes.length !== 1 || node.firstChild.nodeType !== 3 || !/^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]$/u.test(node.textContent.trim())) return;
    // These glyphs exist only in the provider's icon font. Paint the glyph in
    // the document that owns the font, keeping its button and label local.
    const text = node.textContent.trim();
    const font = [css.fontStyle, css.fontWeight, css.fontSize, css.fontFamily].join(' ');
    const key = [text, font, css.color].join('|');
    const previous = ids.images.get(node);
    if (previous?.key === key) return previous.data;
    const canvas = node.ownerDocument.createElement('canvas');
    const size = Math.ceil(parseFloat(css.fontSize) * 2);
    if (!size || size > 256) return;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.font = font;
    ctx.scale(2,2);
    ctx.fillStyle = css.color;
    ctx.textAlign = 'center';
    const metrics = ctx.measureText(text);
    ctx.fillText(text,size/4,(size/2+metrics.actualBoundingBoxAscent-metrics.actualBoundingBoxDescent)/2);
    const px = ctx.getImageData(0, 0, size, size).data;
    let inked = false;
    for (let i = 3; i < px.length; i += 4) if (px[i] > 10) { inked = true; break; }
    if (!inked) return;
    const data = canvas.toDataURL('image/png');
    ids.images.set(node,{key,data}); return data;
  }
  function visit(node, depth) {
    if (node.nodeType === 3) return node.data;
    if (node.nodeType !== 1 || ids.omit?.has(node) || omittedHeaders.has(node) || ['script','style','link','template','noscript'].includes(node.localName)) return null;
    if (++count > 2500 || depth > 60) throw new RangeError();
    const css = node.ownerDocument.defaultView.getComputedStyle(node);
    if (css.display === 'none' || css.visibility === 'hidden') return null;
    const name = node.localName;
    // Drop empty CSS-mask icon placeholders that would otherwise paint as solid blank squares.
    if (!node.childNodes.length && !node.shadowRoot && !['img','canvas','input','textarea','select','hr','br','svg'].includes(name) &&
        !node.namespaceURI.includes('/svg') &&
        ((css.maskImage && css.maskImage !== 'none') || (css.webkitMaskImage && css.webkitMaskImage !== 'none'))) {
      return null;
    }
    if (name==='iframe') {
      const frame=embedded?.(node);
      if (!frame) { missingFrames++; return originalPart(node.title); }
      if (!frame.layout) { pending=true; return null; }
      const fl = frame.layout;
      if (!fl || typeof fl !== 'object' || !Array.isArray(fl.styles) || fl.styles.length > 2000 ||
          !fl.tree || typeof fl.tree !== 'object' ||
          !fl.styles.every(row => Array.isArray(row) && row.length === widgetStyles.length && row.every(v => typeof v === 'string'))) {
        missingFrames++; return originalPart(node.title);
      }
      paintedFrames++;
      hasVisual=true;
      if (fl.partial) partial=true;
      const offset=styles.length;
      const styleCount=fl.styles.length;
      styles.push(...fl.styles);
      function adopt(item,level=0) {
        if (typeof item==='string') return item;
        if(!item || typeof item!=='object' || !Array.isArray(item.children) || !item.attrs || typeof item.attrs!=='object' ||
            !Number.isInteger(item.style) || item.style<0 || item.style>=styleCount || ++count>2500 || level+depth>60) throw new RangeError();
        let control=0;
        if(item.control) {
          if(!frame.handles.has(item.control)) frame.handles.set(item.control,ids.next++);
          control=frame.handles.get(item.control); controls.set(control,{frame,control:item.control});
        }
        return {...item,style:item.style+offset,control,children:item.children.map(child=>adopt(child,level+1))};
      }
      return {...adopt(fl.tree),embedded:true};
    }
    if (node.matches(unsupported) || node.matches('select[multiple]') || (name === 'input' && !['checkbox','radio','range','text','search','number','button'].includes(node.type))) return originalPart(node.getAttribute('aria-label') || node.title);
    let href = name === 'a' ? node.href : name === 'use' ? node.getAttribute('href') || node.getAttribute('xlink:href') : undefined;
    if (name === 'use' && href && !href.startsWith('#')) {
      const url = new URL(href,node.baseURI);
      if (url.href.split('#')[0] === node.ownerDocument.URL.split('#')[0]) href=url.hash;
    }
    if (name === 'use' && !/^#[\w:.-]+$/.test(href)) return originalPart(node.getAttribute('aria-label'));
    let raster;
    let outputTag = name;
    if (name === 'canvas') {
      if (!hasPaintedCanvas(node)) return originalPart(node.getAttribute('aria-label') || node.title);
      const painted = rasterizeDrawable(node, node.width, node.height, true);
      if (!painted.data) return originalPart(node.getAttribute('aria-label') || node.title);
      raster = painted;
      outputTag = 'img';
      hasVisual = true;
    } else if (name === 'img') {
      if (!node.complete) { ids.watchImage?.(node); return null; }
      if (!node.naturalWidth) return originalPart(node.alt);
      // An SVG image can have a small intrinsic viewport and still paint
      // sharply at any size. Sample it at the size the reader actually sees.
      const bitmap = !isVectorImage(node);
      const { width, height } = drawableSize(node, node.naturalWidth, node.naturalHeight, bitmap);
      raster = ids.images.get(node);
      if (raster?.src !== node.currentSrc || raster.width !== width || raster.height !== height || raster.budget !== imageBudget) {
        const painted = rasterizeDrawable(node, node.naturalWidth, node.naturalHeight, bitmap);
        raster = {src:node.currentSrc,width:painted.width,height:painted.height,budget:imageBudget,data:painted.data};
        ids.images.set(node,raster);
      }
      if (!raster.data) return originalPart(node.alt);
      hasVisual=true;
    }
    if (node.namespaceURI.includes('/svg') && !widgetSVG.includes(name)) return originalPart(node.getAttribute('aria-label'));
    if (name==='svg') hasVisual=true;
    if (node.shadowRoot) ids.watchShadow?.(node.shadowRoot);
    const content = name === 'canvas' ? [] : (node.shadowRoot?.childNodes || (name === 'slot' && node.assignedNodes().length ? node.assignedNodes({flatten:true}) : node.childNodes));
    const tag = widgetSVG.includes(outputTag) && node.namespaceURI.includes('/svg') ? outputTag : widgetHTML.includes(outputTag) || outputTag === 'input' ? outputTag : 'div';
    const values = widgetStyles.map(k => css.getPropertyValue(k));
    const missingBefore=missingFrames, paintedBefore=paintedFrames;
    const children=[...content].map(n => visit(n,depth+1)).filter(n => n !== null);
    if (missingFrames>missingBefore && paintedFrames===paintedBefore) {
      // A preview wrapper can have an explicit height even after its frame is omitted.
      for (const key of ['height','min-height','grid-template-rows','flex-basis']) values[widgetStyles.indexOf(key)]='';
    }
    // Keep wide scrollable table wrappers flush with the chat text margin.
    if (name !== 'table' && node.querySelector(':scope > table, :scope > [role="table"]') &&
        css.position === 'relative' && parseFloat(css.left) > 0 && (css.translate.includes('-') || css.transform.includes('-'))) {
      values[leftIndex] = '0px';
      values[translateIndex] = 'none';
      values[transformIndex] = 'none';
    }
    // Used pixel heights belong to the provider's font metrics. Let normal
    // flow grow when text wraps differently in the reader's column.
    if (node.namespaceURI==='http://www.w3.org/1999/xhtml' && !['img','canvas','input','textarea','select'].includes(name) &&
        node.computedStyleMap?.().get('height')?.value==='auto') values[heightIndex]='auto';
    if (node === root) {
      for (const key of ['position','top','right','bottom','left','height','width']) values[widgetStyles.indexOf(key)] = '';
    }
    const signature = JSON.stringify(values);
    if (!seen.has(signature)) { seen.set(signature,styles.length); styles.push(values); }
    const attrs = {};
    for (const attribute of widgetAttributes) if (node.hasAttribute(attribute)) attrs[attribute] = node.getAttribute(attribute);
    const fileInfo = ids.fileCardInfo?.(node) || (ids.fileCard?.(node) ? { title: ids.fileCard(node), subtitle: 'HTML' } : null);
    const file = fileInfo?.title || undefined;
    const fileMeta = fileInfo?.subtitle || undefined;
    const control = file || (css.cursor === 'pointer' && node.parentElement && getComputedStyle(node.parentElement).cursor !== 'pointer' && name !== 'a') || node.matches('button,summary,input,textarea,select,[onclick],[tabindex]:not([tabindex="-1"]),[role=button],[role=tab],[role=switch],[role=checkbox],[role=radio],[role=option]');
    if (control) {
      if (!ids.has(node)) ids.set(node, ids.next++);
      controls.set(ids.get(node),node);
    }
    const input = tag === 'input' ? { type:node.type, value:node.value, checked:node.checked, min:node.min, max:node.max, step:node.step }
      : tag === 'textarea' ? { type:'textarea', value:node.value } : null;
    const citation = tag === 'a' && Boolean(node.closest('[data-testid*="citation" i],[class*="citation" i],[data-d-component*="citation" i],cite,sup')) || undefined;
    const codeBlock = codeLanguages.get(node) || undefined;
    const diagramBar = diagramBars.get(node) || undefined;
    const diagramCard = diagramCards.has(node) || undefined;
    const diagramAction = diagramControls.get(node) || undefined;
    const diagramPressed = (diagramAction === 'code' || diagramAction === 'preview') && (node.getAttribute('aria-pressed') === 'true' || node.getAttribute('aria-selected') === 'true' || node.dataset.jcPaper === 'selected') || undefined;
    const jcTable = (tag === 'table' || attrs.role === 'table') && root.localName !== 'body' || undefined;
    const jcTableWrap = !jcTable && root.localName !== 'body' && ['div','section'].includes(name) && Boolean(node.querySelector(':scope > table, :scope > [role="table"]')) || undefined;
    const jcPaper = node.dataset?.jcPaper || undefined;
    const jcText = node.dataset?.jcText || undefined;
    const jcBorder = node.hasAttribute?.('data-jc-border') || undefined;
    const jcDefaultControl = node.hasAttribute?.('data-jc-control-default') || undefined;
    return { tag, attrs, href:file ? undefined : href, file, fileMeta, citation, codeBlock, diagramCard, diagramBar, diagramAction, diagramPressed, jcTable, jcTableWrap, jcPaper, jcText, jcBorder, jcDefaultControl,
      standardProse:ids.standardProse?.(node) || undefined,
      glyph:glyphImage(node, css), style:seen.get(signature), control:control ? ids.get(node) : 0, input, selected:tag === 'option' ? node.selected : undefined, raster:raster?.data,
      children };
  }
  try {
    const tree = visit(root,0);
    if (pending) return {pending:true};
    return tree && (controls.size || hasVisual || (!partial && root.localName==='body')) ? { layout:{ tree, styles, partial, width:root.getBoundingClientRect().width }, controls } : null;
  } catch (error) { if (!(error instanceof RangeError)) throw error; return null; }
}

// Imported frames have their own image budgets. If several together would
// overflow a message, preserve the rest of the guide and its control handles.
export function serializeWidgetLayout(layout) {
  if (!layout) return null;
  const limit=1600000;
  const serial=JSON.stringify(layout);
  if (serial.length<=limit) return serial;
  const images=[];
  function findImages(item) {
    if (typeof item==='string') return;
    if (item.tag==='img' && typeof item.raster==='string') images.push(item);
    item.children.forEach(findImages);
  }
  findImages(layout.tree);
  let size=serial.length;
  const omit=new Set();
  for (const img of images.sort((a,b)=>b.raster.length-a.raster.length)) {
    omit.add(img);
    size-=img.raster.length;
    if (size<=limit) break;
  }
  if (size>limit || !omit.size) return null;
  const smaller=JSON.stringify({...layout,partial:true},(_key,item)=>omit.has(item) ? item.attrs.alt || '' : item);
  return smaller.length<=limit ? smaller : null;
}

export function watchWidgetImages(schedule) {
  const waiting=new WeakSet();
  return node=>{
    if (waiting.has(node)) return;
    waiting.add(node);
    function done() {
      node.removeEventListener('load',done);
      node.removeEventListener('error',done);
      waiting.delete(node);
      schedule();
    }
    node.addEventListener('load',done);
    node.addEventListener('error',done);
  };
}

export function containsWidgetControl(root,node) {
  for (let owner=node; owner; owner=owner.getRootNode()?.host) {
    if (root?.contains(owner)) return true;
  }
  return false;
}

export function activateWidgetControl(node,value) {
  if (node.localName==='select') {
    if (![...node.options].some(option=>option.value===value && !option.disabled)) return;
    node.value=value;
  } else if (node.localName==='textarea') {
    const TextArea = node.ownerDocument.defaultView.HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(TextArea.prototype,'value').set.call(node,String(value??''));
  } else if (node.localName==='input' && ['range','text','search','number'].includes(node.type)) {
    const Input = node.ownerDocument.defaultView.HTMLInputElement;
    Object.getOwnPropertyDescriptor(Input.prototype,'value').set.call(node,String(value??''));
  } else {
    if (typeof node.click==='function') node.click();
    else node.dispatchEvent(new node.ownerDocument.defaultView.MouseEvent('click',{bubbles:true,cancelable:true,composed:true}));
    return;
  }
  const EventType=node.ownerDocument.defaultView.Event;
  for (const type of ['input','change']) node.dispatchEvent(new EventType(type,{bubbles:true}));
}
