// Visual rotate tool: preview every page, select pages, rotate them.
import { PDFDocument, degrees } from 'pdf-lib';
import { loadPdfLib, loadPdfJs, renderPage, pdfBlob, baseName, parseRanges } from './pdf.js';

const mod = (a) => ((a % 360) + 360) % 360;

export async function mountRotate(container, file) {
  const src = await loadPdfJs(file);
  const total = src.numPages;

  // Per page: rot = extra rotation to apply (0/90/180/270), vis = cumulative
  // angle used for the on-screen animation, w/h = displayed size at rotation 0.
  const pages = [];
  for (let n = 1; n <= total; n++) {
    const vp = (await src.getPage(n)).getViewport({ scale: 1 });
    pages.push({ rot: 0, vis: 0, w: vp.width, h: vp.height, thumb: null });
  }

  const selected = new Set();
  let anchor = null;
  const undoStack = [];
  const redoStack = [];

  container.innerHTML = `
    <div class="rot-panel">
      <div class="rot-row">
        <span class="rot-label">Select</span>
        <button class="btn-ghost" data-sel="all">All</button>
        <button class="btn-ghost" data-sel="none">None</button>
        <button class="btn-ghost" data-sel="invert">Invert</button>
        <button class="btn-ghost" data-sel="odd">Odd pages</button>
        <button class="btn-ghost" data-sel="even">Even pages</button>
        <button class="btn-ghost" data-sel="portrait">Portrait pages</button>
        <button class="btn-ghost" data-sel="landscape">Landscape pages</button>
        <span class="rot-range">
          <input type="text" placeholder="e.g. 1-3, 7, 10-">
          <button class="btn-ghost" data-sel="range">Select range</button>
        </span>
      </div>
      <div class="rot-row">
        <span class="rot-label">Rotate <b class="rot-target"></b></span>
        <button class="rot-btn" data-rot="-90"><span>↺</span> 90° left</button>
        <button class="rot-btn" data-rot="90"><span>↻</span> 90° right</button>
        <button class="rot-btn" data-rot="180"><span>⇅</span> 180°</button>
        <button class="btn-ghost" data-rot="portrait">Make portrait</button>
        <button class="btn-ghost" data-rot="landscape">Make landscape</button>
        <button class="btn-ghost" data-rot="reset">Reset</button>
      </div>
      <div class="rot-row">
        <button class="btn-ghost" data-h="undo" title="Ctrl+Z">Undo</button>
        <button class="btn-ghost" data-h="redo" title="Ctrl+Y">Redo</button>
        <button class="btn-ghost" data-h="resetall">Reset all pages</button>
        <span class="rot-spacer"></span>
        <label class="rot-zoom">Thumbnail size <input type="range" min="100" max="320" value="160"></label>
      </div>
    </div>
    <p class="hint">Click a page to select it. Shift+click selects a range, Ctrl+click adds or removes one page.
      Double-click (or ⤢) for a large preview. Keys: <kbd>R</kbd> right, <kbd>L</kbd> left, <kbd>Ctrl+A</kbd> all, <kbd>Esc</kbd> clear.</p>
    <div class="rot-grid"></div>
    <div class="rot-output">
      <span class="rot-label">Output</span>
      <label><input type="radio" name="rot-out" value="all" checked> All pages</label>
      <label><input type="radio" name="rot-out" value="selected"> Only the selected pages</label>
      <span class="rot-summary"></span>
    </div>`;

  const $ = (s) => container.querySelector(s);
  const grid = $('.rot-grid');
  const rangeInput = $('.rot-range input');

  // ---------- cards ----------
  const cards = pages.map((p, i) => {
    const card = document.createElement('div');
    card.className = 'rot-card';
    card.dataset.i = i;
    card.innerHTML = `
      <div class="rot-thumb"><div class="rot-ph"></div></div>
      <span class="rot-check">✓</span>
      <span class="rot-badge" hidden></span>
      <div class="rot-tools">
        <button data-pr="-90" title="Rotate left">↺</button>
        <button data-pr="90" title="Rotate right">↻</button>
        <button data-pr="view" title="Preview">⤢</button>
      </div>
      <div class="rot-num">${i + 1}</div>`;
    grid.appendChild(card);
    return card;
  });

  function paintCard(i) {
    const p = pages[i], card = cards[i];
    const el = card.querySelector('img, .rot-ph');
    el.style.transform = `rotate(${p.vis}deg)`;
    if (!p.thumb) el.style.aspectRatio = `${p.w} / ${p.h}`;
    const badge = card.querySelector('.rot-badge');
    badge.hidden = p.rot === 0;
    badge.textContent = p.rot === 270 ? '90° ↺' : p.rot === 90 ? '90° ↻' : '180°';
    card.classList.toggle('selected', selected.has(i));
    card.classList.toggle('changed', p.rot !== 0);
  }

  function paintAll() {
    pages.forEach((_, i) => paintCard(i));
    const t = targets();
    $('.rot-target').textContent = selected.size
      ? `${selected.size} selected page${selected.size > 1 ? 's' : ''}`
      : `all ${total} pages`;
    const changed = pages.filter((p) => p.rot).length;
    $('.rot-summary').textContent = changed ? `${changed} of ${total} pages rotated` : 'No pages rotated yet';
    $('[data-h="undo"]').disabled = !undoStack.length;
    $('[data-h="redo"]').disabled = !redoStack.length;
    const selRadio = $('input[value="selected"]');
    selRadio.disabled = !selected.size;
    if (!selected.size && selRadio.checked) $('input[value="all"]').checked = true;
    return t;
  }

  // Progressive thumbnail rendering so big PDFs appear immediately.
  (async () => {
    for (let i = 0; i < total; i++) {
      if (!grid.isConnected) return;
      const p = pages[i];
      const scale = 300 / Math.max(p.w, p.h);
      try {
        const { canvas } = await renderPage(src, i + 1, scale);
        p.thumb = canvas.toDataURL('image/jpeg', 0.75);
        canvas.width = canvas.height = 0;
      } catch { continue; }
      const img = new Image();
      img.src = p.thumb;
      img.draggable = false;
      cards[i].querySelector('.rot-ph').replaceWith(img);
      paintCard(i);
    }
  })();

  // ---------- rotation state ----------
  const isLandscape = (i) => {
    const { w, h, rot } = pages[i];
    return rot % 180 === 0 ? w > h : h > w;
  };

  function setRot(i, newRot) {
    const p = pages[i];
    newRot = mod(newRot);
    let diff = mod(newRot - p.rot);
    if (diff > 180) diff -= 360; // animate the short way round
    p.vis += diff;
    p.rot = newRot;
  }

  function snapshot() {
    undoStack.push(pages.map((p) => p.rot));
    if (undoStack.length > 100) undoStack.shift();
    redoStack.length = 0;
  }

  function restore(from, to) {
    if (!from.length) return;
    to.push(pages.map((p) => p.rot));
    from.pop().forEach((r, i) => setRot(i, r));
    paintAll();
  }

  function targets() {
    return selected.size ? [...selected].sort((a, b) => a - b) : pages.map((_, i) => i);
  }

  function rotate(action, list = targets()) {
    snapshot();
    for (const i of list) {
      const p = pages[i];
      if (action === 'reset') setRot(i, 0);
      else if (action === 'portrait') { if (isLandscape(i)) setRot(i, p.rot + 90); }
      else if (action === 'landscape') { if (!isLandscape(i)) setRot(i, p.rot + 90); }
      else setRot(i, p.rot + Number(action));
    }
    paintAll();
    if (modal) modal.refresh();
  }

  // ---------- selection ----------
  function select(kind) {
    const all = pages.map((_, i) => i);
    let pick;
    if (kind === 'all') pick = all;
    else if (kind === 'none') pick = [];
    else if (kind === 'invert') pick = all.filter((i) => !selected.has(i));
    else if (kind === 'odd') pick = all.filter((i) => i % 2 === 0);
    else if (kind === 'even') pick = all.filter((i) => i % 2 === 1);
    else if (kind === 'portrait') pick = all.filter((i) => !isLandscape(i));
    else if (kind === 'landscape') pick = all.filter(isLandscape);
    else if (kind === 'range') {
      try {
        pick = parseRanges(rangeInput.value, total).flat();
        rangeInput.classList.remove('bad');
      } catch (e) {
        rangeInput.classList.add('bad');
        rangeInput.title = e.message;
        return;
      }
    }
    selected.clear();
    pick.forEach((i) => selected.add(i));
    anchor = null;
    paintAll();
  }

  function clickCard(i, e) {
    if (e.shiftKey && anchor !== null) {
      const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
      if (!(e.ctrlKey || e.metaKey)) selected.clear();
      for (let k = a; k <= b; k++) selected.add(k);
    } else {
      // Plain click and Ctrl+click both toggle: easier on touch screens.
      selected.has(i) ? selected.delete(i) : selected.add(i);
      anchor = i;
    }
    paintAll();
  }

  // ---------- events ----------
  container.querySelector('.rot-panel').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.sel) select(b.dataset.sel);
    else if (b.dataset.rot) rotate(b.dataset.rot);
    else if (b.dataset.h === 'undo') restore(undoStack, redoStack);
    else if (b.dataset.h === 'redo') restore(redoStack, undoStack);
    else if (b.dataset.h === 'resetall') rotate('reset', pages.map((_, i) => i));
  });
  rangeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); select('range'); } });
  rangeInput.addEventListener('input', () => rangeInput.classList.remove('bad'));
  $('.rot-zoom input').addEventListener('input', (e) => grid.style.setProperty('--thumb', `${e.target.value}px`));
  container.querySelectorAll('input[name="rot-out"]').forEach((r) => r.addEventListener('change', paintAll));

  grid.addEventListener('click', (e) => {
    const card = e.target.closest('.rot-card');
    if (!card) return;
    const i = Number(card.dataset.i);
    const pr = e.target.closest('button')?.dataset.pr;
    if (pr === 'view') openPreview(i);
    else if (pr) rotate(pr, [i]);
    else clickCard(i, e);
  });
  grid.addEventListener('dblclick', (e) => {
    const card = e.target.closest('.rot-card');
    if (card && !e.target.closest('button')) openPreview(Number(card.dataset.i));
  });

  function onKey(e) {
    if (!grid.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (e.target.matches('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    const ctrl = e.ctrlKey || e.metaKey;
    if (modal) {
      if (k === 'escape') modal.close();
      else if (k === 'arrowleft') modal.go(-1);
      else if (k === 'arrowright') modal.go(1);
      else if (k === 'r' && !ctrl) rotate(e.shiftKey ? '-90' : '90', [modal.index]);
      else if (k === 'l' && !ctrl) rotate('-90', [modal.index]);
      else return;
    } else if (ctrl && k === 'a') select('all');
    else if (ctrl && k === 'z') restore(undoStack, redoStack);
    else if (ctrl && k === 'y') restore(redoStack, undoStack);
    else if (ctrl) return;
    else if (k === 'escape') select('none');
    else if (k === 'r') rotate(e.shiftKey ? '-90' : '90');
    else if (k === 'l') rotate('-90');
    else return;
    e.preventDefault();
  }
  document.addEventListener('keydown', onKey);

  // ---------- large preview ----------
  let modal = null;
  const bigCache = new Map();

  function openPreview(start) {
    const ov = document.createElement('div');
    ov.className = 'rot-modal';
    ov.innerHTML = `
      <div class="rot-modal-top">
        <span class="rot-modal-title"></span>
        <button class="rot-x" data-m="close" title="Close (Esc)">✕</button>
      </div>
      <div class="rot-modal-stage">
        <button class="rot-nav" data-m="prev" title="Previous (←)">‹</button>
        <div class="rot-modal-box"></div>
        <button class="rot-nav" data-m="next" title="Next (→)">›</button>
      </div>
      <div class="rot-modal-bar">
        <button class="rot-btn" data-m="-90"><span>↺</span> 90° left</button>
        <button class="rot-btn" data-m="90"><span>↻</span> 90° right</button>
        <button class="rot-btn" data-m="180"><span>⇅</span> 180°</button>
        <button class="btn-ghost" data-m="reset">Reset</button>
        <button class="btn-ghost" data-m="sel"></button>
      </div>`;
    document.body.appendChild(ov);
    const box = ov.querySelector('.rot-modal-box');
    let shown = null;

    async function bigCanvas(i) {
      if (!bigCache.has(i)) {
        const p = pages[i];
        const scale = (1400 / Math.max(p.w, p.h));
        bigCache.set(i, renderPage(src, i + 1, scale).then((r) => r.canvas));
      }
      return bigCache.get(i);
    }

    const m = {
      index: start,
      async refresh() {
        const i = m.index, p = pages[i];
        ov.querySelector('.rot-modal-title').textContent =
          `Page ${i + 1} of ${total}${p.rot ? ` · rotated ${p.rot === 270 ? '90° left' : p.rot === 90 ? '90° right' : '180°'}` : ''}`;
        ov.querySelector('[data-m="sel"]').textContent = selected.has(i) ? '✓ Selected' : 'Select page';
        ov.querySelector('[data-m="sel"]').classList.toggle('on', selected.has(i));
        ov.querySelector('[data-m="prev"]').disabled = i === 0;
        ov.querySelector('[data-m="next"]').disabled = i === total - 1;

        // Fit the rotated page inside the stage.
        const availW = Math.min(innerWidth - 140, 1100), availH = innerHeight - 190;
        const [dw, dh] = p.rot % 180 ? [p.h, p.w] : [p.w, p.h];
        const s = Math.min(availW / dw, availH / dh);
        box.style.width = `${dw * s}px`;
        box.style.height = `${dh * s}px`;

        const fit = () => {
          const el = box.firstElementChild;
          if (!el) return;
          el.style.width = `${p.w * s}px`;
          el.style.height = `${p.h * s}px`;
          el.style.transform = `translate(-50%, -50%) rotate(${p.vis}deg)`;
        };
        if (shown !== i) {
          shown = i;
          box.innerHTML = p.thumb ? `<img src="${p.thumb}">` : '';
          fit();
          const c = await bigCanvas(i);
          if (m.index !== i || !ov.isConnected) return;
          c.style.transition = 'none';
          box.innerHTML = '';
          box.appendChild(c);
          fit();
          c.offsetWidth; // apply without animating, then re-enable transitions
          c.style.transition = '';
          return;
        }
        fit();
      },
      go(d) {
        const j = m.index + d;
        if (j < 0 || j >= total) return;
        m.index = j;
        m.refresh();
      },
      close() {
        ov.remove();
        removeEventListener('resize', m.refresh);
        modal = null;
      },
    };

    ov.addEventListener('click', (e) => {
      if (e.target === ov || e.target.classList.contains('rot-modal-stage')) return m.close();
      const a = e.target.closest('button')?.dataset.m;
      if (!a) return;
      if (a === 'close') m.close();
      else if (a === 'prev') m.go(-1);
      else if (a === 'next') m.go(1);
      else if (a === 'sel') {
        selected.has(m.index) ? selected.delete(m.index) : selected.add(m.index);
        paintAll(); m.refresh();
      } else rotate(a, [m.index]);
    });
    addEventListener('resize', m.refresh);
    modal = m;
    m.refresh();
  }

  paintAll();

  return {
    async run() {
      const changed = pages.filter((p) => p.rot).length;
      const onlySelected = $('input[value="selected"]').checked && selected.size;
      if (!changed && !onlySelected) throw new Error('No pages are rotated yet. Select pages and choose a rotation.');

      const doc = await loadPdfLib(file);
      doc.getPages().forEach((pg, i) => {
        if (pages[i].rot) pg.setRotation(degrees(mod(pg.getRotation().angle + pages[i].rot)));
      });

      let out = doc;
      if (onlySelected) {
        out = await PDFDocument.create();
        const idx = [...selected].sort((a, b) => a - b);
        (await out.copyPages(doc, idx)).forEach((pg) => out.addPage(pg));
      }
      const note = `Rotated ${changed} of ${total} page${total > 1 ? 's' : ''}` +
        (onlySelected ? `, saved ${selected.size} selected page${selected.size > 1 ? 's' : ''}.` : '.');
      return { outputs: [{ name: `${baseName(file.name)}_rotated.pdf`, blob: pdfBlob(await out.save()) }], note };
    },
  };
}
