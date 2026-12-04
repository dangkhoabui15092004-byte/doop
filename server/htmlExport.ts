import type { Canvas, Frame } from '../shared/types.ts'
import { readingOrder } from '../shared/frameOrder.ts'
import { canvasPages, pageFrames } from '../shared/pages.ts'
import { getAsset } from './assets.ts'
import { composedHtml } from './frameCompose.ts'

/**
 * Fast standalone offline HTML export: composes every frame with the canvas's
 * design tokens and shared component stylesheets, inlines local `/a/` assets
 * as base64 data URIs, and outputs either:
 *  - a pure single-frame HTML document (`raw: true` or 1 frame with no links)
 *  - or a self-contained offline interactive prototype + canvas overview player.
 */

const ASSET_REF_RE = /(?:https?:\/\/[^"'()\s]+)?\/a\/([A-Za-z0-9_-]+)(?:\.[A-Za-z0-9]+)?(?:\?[^"'()\s]*)?/g
const LINKED_FRAME_RE = /data-doop-action="(?:navigate|overlay):([^"]+)"/g

const FRAME_BRIDGE = `<script data-cfasync="false">
(function(){
  document.addEventListener('click', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-doop-action]') : null;
    if (!el) return;
    var trigger = (el.getAttribute('data-doop-on') || 'click').toLowerCase();
    if (trigger !== 'click' && trigger !== 'press') return;
    var action = el.getAttribute('data-doop-action') || '';
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    window.parent.postMessage({ type: 'k17-proto-action', action: action }, '*');
  }, true);
})();
</script>`

function slug(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return s || 'prototype'
}

/** Safely serialize JSON for embedding inside an HTML `<script>` element so no
 *  frame comment (`<!--`), `<script>`, `</script>`, or line separator can ever
 *  break the outer document's HTML5 parser. */
function safeJsonForHtml(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export function htmlFileName(canvas: Pick<Canvas, 'name'>, frames?: readonly Frame[]): string {
  if (frames && frames.length === 1 && frames[0]?.name) {
    return `${slug(frames[0].name)}.html`
  }
  return `${slug(canvas.name || 'prototype')}.html`
}

export function selectHtmlFrames(
  canvas: Canvas,
  opts: { frameIds?: readonly string[]; pageId?: string; includeLinked?: boolean },
): { frames: Frame[]; mainFrameIds: Set<string>; startId: string } {
  const pages = canvasPages(canvas)
  const mainPage =
    (opts.pageId ? pages.find((p) => p.id === opts.pageId) : undefined) ?? pages.find((p) => p.startFrameId) ?? pages[0]

  const allFrames = canvas.frames.filter((f) => !f.hidden)
  const byId = new Map(allFrames.map((f) => [f.id, f]))

  let picked: Frame[]
  if (opts.frameIds && opts.frameIds.length > 0) {
    picked = opts.frameIds.map((id) => byId.get(id)).filter((f): f is Frame => Boolean(f))
  } else if (opts.pageId) {
    picked = readingOrder(pageFrames(canvas, opts.pageId).filter((f) => !f.hidden))
  } else {
    const mainList = mainPage ? readingOrder(pageFrames(canvas, mainPage.id).filter((f) => !f.hidden)) : []
    const mainIds = new Set(mainList.map((f) => f.id))
    const rest = readingOrder(allFrames.filter((f) => !mainIds.has(f.id)))
    picked = [...mainList, ...rest]
  }

  const mainFrameIds = new Set(
    opts.frameIds && opts.frameIds.length > 0
      ? picked.map((f) => f.id)
      : (mainPage ? pageFrames(canvas, mainPage.id) : picked).filter((f) => !f.hidden).map((f) => f.id),
  )

  // Recursively include frames targeted by navigate:/overlay: actions so links work offline
  if (opts.includeLinked !== false) {
    const included = new Set(picked.map((f) => f.id))
    const queue = [...picked]
    while (queue.length > 0) {
      const cur = queue.shift()!
      const html = cur.html || ''
      for (const m of html.matchAll(LINKED_FRAME_RE)) {
        const targetId = m[1]
        if (!targetId || included.has(targetId)) continue
        const target = byId.get(targetId)
        if (target) {
          included.add(targetId)
          picked.push(target)
          queue.push(target)
        }
      }
    }
  }

  const startId =
    (mainPage?.startFrameId && byId.has(mainPage.startFrameId) && picked.some((f) => f.id === mainPage.startFrameId)
      ? mainPage.startFrameId
      : picked[0]?.id) ?? ''

  const ordered = startId
    ? [...picked.filter((f) => f.id === startId), ...picked.filter((f) => f.id !== startId)]
    : picked

  return { frames: ordered, mainFrameIds, startId }
}

async function inlineLocalAssets(html: string, cache: Map<string, string | null>): Promise<string> {
  const matches = [...html.matchAll(ASSET_REF_RE)]
  if (!matches.length) return html
  const replacements = new Map<string, string>()
  for (const m of matches) {
    const full = m[0]
    const id = m[1]
    if (!id || replacements.has(full)) continue
    let dataUri = cache.get(id)
    if (dataUri === undefined) {
      const found = await getAsset(id)
      dataUri = found ? `data:${found.meta.mime};base64,${found.buf.toString('base64')}` : null
      cache.set(id, dataUri)
    }
    if (dataUri) replacements.set(full, dataUri)
  }
  let out = html
  for (const [raw, uri] of replacements) {
    out = out.split(raw).join(uri)
  }
  return out
}

export async function renderCanvasHtml(
  canvas: Canvas,
  opts: { frameIds?: readonly string[]; pageId?: string; raw?: boolean } = {},
): Promise<{ html: string; fileName: string; frameCount: number }> {
  const { frames, mainFrameIds, startId } = selectHtmlFrames(canvas, {
    frameIds: opts.frameIds,
    pageId: opts.pageId,
    includeLinked: !opts.raw,
  })
  const assetCache = new Map<string, string | null>()

  // Pure standalone HTML for a single frame when requested with ?raw=1
  if (opts.raw && frames.length === 1 && frames[0]) {
    const f = frames[0]
    let doc = f.html ? composedHtml(canvas.id, f.html) : '<!doctype html><html><body></body></html>'
    doc = await inlineLocalAssets(doc, assetCache)
    return { html: doc, fileName: htmlFileName(canvas, frames), frameCount: 1 }
  }

  const processed = []
  for (const f of frames) {
    let doc = f.html ? composedHtml(canvas.id, f.html) : '<!doctype html><html><body></body></html>'
    doc = await inlineLocalAssets(doc, assetCache)
    doc = doc.includes('</body>') ? doc.replace('</body>', `${FRAME_BRIDGE}</body>`) : `${doc}${FRAME_BRIDGE}`
    processed.push({
      id: f.id,
      name: f.name || f.id,
      inMainFlow: mainFrameIds.has(f.id),
      width: Math.max(1, Math.round(Number(f.width) || 390)),
      height: Math.max(1, Math.round(Number(f.height) || 812)),
      html: doc,
    })
  }

  const framesJson = safeJsonForHtml({ startId, frames: processed })
  const safeTitle = String(canvas.name || 'Interactive Prototype')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

  const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle} — Interactive Prototype</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    height: 100%; width: 100%; overflow: hidden;
    background: radial-gradient(circle at 50% 0%, #1e293b 0%, #0b0f19 65%);
    color: #f8fafc;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    display: flex; flex-direction: column;
  }
  .topbar {
    height: 54px; flex-shrink: 0;
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 0 18px;
    background: rgba(15, 23, 42, 0.88);
    backdrop-filter: blur(12px);
    border-bottom: 1px solid rgba(255,255,255,0.08);
    z-index: 20;
  }
  .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .dot {
    width: 10px; height: 10px; border-radius: 999px;
    background: linear-gradient(135deg, #38bdf8, #818cf8);
    box-shadow: 0 0 12px rgba(56,189,248,0.6); flex-shrink: 0;
  }
  .title { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .controls { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .btn, .picker {
    height: 32px; border-radius: 8px;
    border: 1px solid rgba(255,255,255,0.14);
    background: rgba(255,255,255,0.06);
    color: #f1f5f9; font-size: 12.5px; font-weight: 500;
    padding: 0 11px; cursor: pointer;
    transition: background .15s, border-color .15s;
  }
  .btn:hover:not(:disabled), .picker:hover { background: rgba(255,255,255,0.13); border-color: rgba(255,255,255,0.25); }
  .btn:disabled { opacity: 0.35; cursor: default; }
  .btn.active { background: rgba(56,189,248,0.24); border-color: rgba(56,189,248,0.65); color: #fff; }
  .picker { max-width: 260px; outline: none; }
  .picker option { background: #0f172a; color: #f8fafc; }
  .stage {
    flex: 1; position: relative;
    display: flex; align-items: center; justify-content: center;
    padding: 20px; overflow: auto;
  }
  .stage.desktop-mode { align-items: flex-start; padding: 20px 24px 48px; }
  .stage.hidden { display: none; }
  .device-slot { position: relative; flex-shrink: 0; }
  .device-wrap {
    position: relative; transform-origin: top left;
    border-radius: 36px; padding: 10px;
    background: linear-gradient(145deg, #334155, #0f172a);
    box-shadow: 0 30px 80px rgba(0,0,0,0.65), 0 0 0 1px rgba(255,255,255,0.12);
  }
  .device-wrap.desktop {
    border-radius: 12px; padding: 0;
    background: #ffffff;
    box-shadow: 0 24px 70px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.14);
  }
  .screen-box { position: relative; overflow: hidden; border-radius: 26px; background: #ffffff; }
  .device-wrap.desktop .screen-box { border-radius: 12px; }
  iframe.proto-frame { display: block; border: 0; width: 100%; height: 100%; background: #ffffff; }
  .overlay-backdrop {
    position: absolute; inset: 0; background: rgba(0,0,0,0.45);
    display: none; align-items: center; justify-content: center; z-index: 10;
  }
  .overlay-backdrop.open { display: flex; }
  .overlay-backdrop iframe { border: 0; border-radius: 20px; background: #fff; box-shadow: 0 20px 60px rgba(0,0,0,0.5); }
  .hint {
    position: fixed; bottom: 10px; right: 16px;
    font-size: 11px; color: rgba(248,250,252,0.45); pointer-events: none;
  }
  .canvas-grid {
    display: none; flex: 1; overflow: auto; padding: 28px; gap: 28px;
    grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); align-content: start;
  }
  .canvas-grid.open { display: grid; }
  .grid-card {
    display: flex; flex-direction: column; align-items: center; gap: 10px;
    background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08);
    border-radius: 16px; padding: 14px; cursor: pointer;
    transition: border-color .15s, transform .15s;
  }
  .grid-card:hover { border-color: rgba(56,189,248,0.65); transform: translateY(-2px); }
  .grid-card-title {
    font-size: 12.5px; font-weight: 600; color: #e2e8f0;
    text-align: center; width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .grid-thumb {
    position: relative; overflow: hidden; border-radius: 12px;
    background: #fff; box-shadow: 0 12px 30px rgba(0,0,0,0.45); pointer-events: none;
  }
  .grid-thumb iframe { border: 0; transform-origin: 0 0; display: block; background: #fff; }
  .err-banner {
    display: none; position: fixed; bottom: 16px; left: 16px; z-index: 40;
    max-width: 460px; padding: 10px 14px; border-radius: 10px;
    background: #7f1d1d; color: #fee2e2; font-size: 12px; border: 1px solid #f87171;
  }
  .err-banner.open { display: block; }
</style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <span class="dot"></span>
      <span class="title">${safeTitle}</span>
    </div>
    <div class="controls">
      <button id="btnGrid" class="btn" title="Xem tất cả màn hình">Tất cả màn</button>
      <button id="btnBack" class="btn" title="Quay lại">← Quay lại</button>
      <button id="btnHome" class="btn" title="Về trang chủ">Trang chủ</button>
      <select id="screenPicker" class="picker" aria-label="Chọn màn hình"></select>
    </div>
  </header>
  <main class="stage" id="stage">
    <div class="device-slot" id="deviceSlot">
      <div class="device-wrap" id="deviceWrap">
        <div class="screen-box" id="screenBox">
          <iframe id="mainFrame" class="proto-frame"></iframe>
          <div id="overlayBackdrop" class="overlay-backdrop">
            <iframe id="overlayFrame"></iframe>
          </div>
        </div>
      </div>
    </div>
    <div class="hint">Click trực tiếp lên các nút trong màn hình để tương tác · Offline Prototype</div>
  </main>
  <section class="canvas-grid" id="canvasGrid"></section>
  <div class="err-banner" id="errBanner"></div>
  <script id="k17-frames-data" type="application/json" data-cfasync="false">${framesJson}</script>
<script data-cfasync="false">
(function(){
  const errBanner = document.getElementById('errBanner');
  function showError(msg) {
    errBanner.textContent = msg;
    errBanner.classList.add('open');
  }
  try {
    const payload = JSON.parse(document.getElementById('k17-frames-data').textContent || '{}');
    const FRAMES = Array.isArray(payload.frames) ? payload.frames : [];
    const START_ID = payload.startId || (FRAMES[0] && FRAMES[0].id) || '';
    if (!FRAMES.length) { showError('Không có màn hình nào trong file HTML này.'); return; }

    const frameMap = new Map(FRAMES.map(f => [f.id, f]));
    const mainFrame = document.getElementById('mainFrame');
    const overlayBackdrop = document.getElementById('overlayBackdrop');
    const overlayFrame = document.getElementById('overlayFrame');
    const screenBox = document.getElementById('screenBox');
    const deviceWrap = document.getElementById('deviceWrap');
    const deviceSlot = document.getElementById('deviceSlot');
    const stage = document.getElementById('stage');
    const picker = document.getElementById('screenPicker');
    const btnBack = document.getElementById('btnBack');
    const btnHome = document.getElementById('btnHome');
    const btnGrid = document.getElementById('btnGrid');
    const canvasGrid = document.getElementById('canvasGrid');

    const mainFrames = FRAMES.filter(f => f.inMainFlow);
    const displayList = mainFrames.length ? mainFrames : FRAMES;
    displayList.forEach((f, idx) => {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = (idx + 1) + '. ' + f.name;
      picker.appendChild(opt);
    });
    if (displayList.length <= 1) {
      btnGrid.style.display = 'none';
      btnBack.style.display = 'none';
      btnHome.style.display = 'none';
    }

    let historyStack = [];
    let currentId = null;
    let gridBuilt = false;
    let activeBlobUrls = [];

    function writeIframe(iframe, docHtml) {
      try {
        if ('srcdoc' in iframe) {
          iframe.srcdoc = docHtml;
          return;
        }
      } catch (_) {}
      const blob = new Blob([docHtml], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      activeBlobUrls.push(url);
      iframe.src = url;
    }

    function fitDevice() {
      const f = frameMap.get(currentId) || FRAMES[0];
      if (!f) return;
      const isDesktop = f.width > 520;
      deviceWrap.classList.toggle('desktop', isDesktop);
      stage.classList.toggle('desktop-mode', isDesktop);
      const pad = isDesktop ? 0 : 20;
      const fullW = f.width + pad;
      const fullH = f.height + pad;
      screenBox.style.width = f.width + 'px';
      screenBox.style.height = f.height + 'px';
      const availW = Math.max(320, stage.clientWidth - 48);
      const availH = Math.max(320, stage.clientHeight - 48);
      const scale = isDesktop
        ? Math.min(1, availW / fullW)
        : Math.min(1, availW / fullW, availH / fullH);
      const clamped = Math.max(0.25, scale);
      deviceWrap.style.transform = 'scale(' + clamped.toFixed(4) + ')';
      deviceSlot.style.width = Math.round(fullW * clamped) + 'px';
      deviceSlot.style.height = Math.round(fullH * clamped) + 'px';
    }

    function closeOverlay() {
      overlayBackdrop.classList.remove('open');
      overlayFrame.srcdoc = '';
    }

    function openOverlay(frameId) {
      const f = frameMap.get(frameId);
      if (!f) return;
      overlayFrame.style.width = Math.min(f.width, parseInt(screenBox.style.width, 10) || f.width) + 'px';
      overlayFrame.style.height = Math.min(f.height, parseInt(screenBox.style.height, 10) || f.height) + 'px';
      writeIframe(overlayFrame, f.html);
      overlayBackdrop.classList.add('open');
    }

    function showFrame(id, pushHistory) {
      if (pushHistory === undefined) pushHistory = true;
      const f = frameMap.get(id);
      if (!f) return;
      closeOverlay();
      if (pushHistory && currentId && currentId !== id) historyStack.push(currentId);
      currentId = id;
      if ([...picker.options].some(o => o.value === id)) picker.value = id;
      btnBack.disabled = historyStack.length === 0;
      fitDevice();
      writeIframe(mainFrame, f.html);
      stage.scrollTop = 0;
    }

    function setGridOpen(open) {
      btnGrid.classList.toggle('active', open);
      canvasGrid.classList.toggle('open', open);
      stage.classList.toggle('hidden', open);
      if (open && !gridBuilt) {
        gridBuilt = true;
        const thumbW = 240;
        displayList.forEach((f, idx) => {
          const scale = thumbW / f.width;
          const thumbH = Math.min(460, Math.round(f.height * scale));
          const card = document.createElement('div');
          card.className = 'grid-card';
          card.innerHTML = '<div class="grid-card-title"></div><div class="grid-thumb"></div>';
          card.querySelector('.grid-card-title').textContent = (idx + 1) + '. ' + f.name;
          const thumb = card.querySelector('.grid-thumb');
          thumb.style.width = thumbW + 'px';
          thumb.style.height = thumbH + 'px';
          const ifr = document.createElement('iframe');
          ifr.loading = 'lazy';
          ifr.style.width = f.width + 'px';
          ifr.style.height = f.height + 'px';
          ifr.style.transform = 'scale(' + scale.toFixed(4) + ')';
          writeIframe(ifr, f.html);
          thumb.appendChild(ifr);
          card.addEventListener('click', () => { setGridOpen(false); showFrame(f.id, true); });
          canvasGrid.appendChild(card);
        });
      }
    }

    btnGrid.addEventListener('click', () => setGridOpen(!canvasGrid.classList.contains('open')));
    btnBack.addEventListener('click', () => { if (historyStack.length) { setGridOpen(false); showFrame(historyStack.pop(), false); } });
    btnHome.addEventListener('click', () => { historyStack = []; setGridOpen(false); showFrame(START_ID, false); });
    picker.addEventListener('change', () => { setGridOpen(false); showFrame(picker.value, true); });
    overlayBackdrop.addEventListener('click', (e) => { if (e.target === overlayBackdrop) closeOverlay(); });
    window.addEventListener('resize', fitDevice);
    window.addEventListener('beforeunload', () => activeBlobUrls.forEach(u => URL.revokeObjectURL(u)));
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || d.type !== 'k17-proto-action') return;
      const act = String(d.action || '');
      if (act.startsWith('navigate:')) showFrame(act.slice('navigate:'.length), true);
      else if (act === 'back') {
        if (overlayBackdrop.classList.contains('open')) closeOverlay();
        else if (historyStack.length) showFrame(historyStack.pop(), false);
      } else if (act.startsWith('overlay:')) openOverlay(act.slice('overlay:'.length));
      else if (act === 'close-overlay') closeOverlay();
      else if (act.startsWith('url:')) window.open(act.slice('url:'.length), '_blank', 'noopener');
    });

    if (START_ID) showFrame(START_ID, false);
  } catch (err) {
    showError('Lỗi hiển thị prototype: ' + (err && err.message ? err.message : String(err)));
  }
})();
</script>
</body>
</html>`

  return { html, fileName: htmlFileName(canvas, frames), frameCount: processed.length }
}
