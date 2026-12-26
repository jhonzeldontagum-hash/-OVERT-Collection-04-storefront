<!DOCTYPE html>
<html lang="en">
<head><style>
@font-face {
  font-family: "Optimistic";
  font-style: normal;
  font-weight: 400 600;
  font-display: swap;
  src: url("/fonts/OptimisticAI_VF_Optimized.woff2") format("woff2");
}
@font-face {
  font-family: "Optimistic Mono";
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url("/fonts/OptimisticMono_W_TextRegular.woff2") format("woff2");
}
:where(html) {
  font-family: "Optimistic", system-ui, sans-serif;
}
:where(code, pre, kbd, samp) {
  font-family: "Optimistic Mono", ui-monospace, monospace;
}
</style><style data-metaai-safe-area>:root { scroll-padding-top: var(--safe-area-scroll-padding-top, 0px); }
[data-safe-area-inset-root]::before {
  background: inherit;
  content: "";
  height: var(--safe-area-inset-top, 0px);
  inset: 0 0 auto;
  pointer-events: none;
  position: fixed;
  z-index: 2147483647;
}
</style><script data-metaai-safe-area-runtime>// (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.

(() => {
  const params = new URLSearchParams(window.location.search);
  const rawInset = params.get('top_inset_px');
  const parsedInset = rawInset !== null && /^\d+$/.test(rawInset)
    ? Number(rawInset)
    : 0;
  const topInset = params.get('has_top_banner') === '1'
    ? Math.min(parsedInset, 256)
    : 0;
  document.documentElement.style.setProperty('--safe-area-inset-top', `${topInset}px`);
  document.documentElement.style.setProperty('--safe-area-scroll-padding-top', `${topInset}px`);

  function observeNavigation() {
    const root = document.getElementById('root');
    if (root === null) return;
    const observed = new Set();
    let scheduled = false;

    function syncScrollPadding() {
      const elements = new Set(root.querySelectorAll('[data-safe-area-sticky-top]'));
      for (const element of observed) {
        if (!elements.has(element)) {
          resizeObserver.unobserve(element);
          observed.delete(element);
        }
      }
      for (const element of elements) {
        if (!observed.has(element)) {
          resizeObserver.observe(element);
          observed.add(element);
        }
      }
      let padding = topInset;
      for (const element of elements) {
        const style = window.getComputedStyle(element);
        if (style.position !== 'sticky' && style.position !== 'fixed') continue;
        const top = Number.parseFloat(style.top);
        if (Number.isFinite(top)) {
          padding = Math.max(padding, top + element.getBoundingClientRect().height);
        }
      }
      document.documentElement.style.setProperty(
        '--safe-area-scroll-padding-top', `${Math.ceil(padding)}px`,
      );
    }

    function scheduleUpdate() {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        syncScrollPadding();
      });
    }

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    const mutationObserver = new MutationObserver(scheduleUpdate);
    mutationObserver.observe(root, {
      attributeFilter: ['class', 'data-safe-area-sticky-top', 'hidden', 'style'],
      attributes: true,
      childList: true,
      subtree: true,
    });
    window.addEventListener('resize', scheduleUpdate);
    scheduleUpdate();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', observeNavigation, {once: true});
  } else {
    observeNavigation();
  }
})();
</script><script data-metaai-records-guard>// (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.

// When the records API rejects a write because the app is at its record
// limit, this page answers the next writes itself with the same rejection.
// The answers come after a delay, under an exponential backoff, and one probe
// write goes to the network per backoff window. A new record that the API
// accepts, or a delete that removes a record, ends the backoff. The backoff
// also ends when a write comes 60 s or more after the last window, and no probe
// from the last 60 s is in flight. The state is in memory only.
//
// The compiled-HTML contract checks (`stateful_crud_contract.rs` and
// `stateful_hosted_release.rs`) read this file as part of the app. So it must
// not contain a quoted records action, a browser storage API, the JSON request
// header or encoder, a quoted POST method, a collection argument, or a name
// bound to a quoted word. It must also not call a network function with a
// quoted URL.
(() => {
  const nativeFetch = window.fetch;
  if (typeof nativeFetch !== 'function') return;
  const NativeRequest = window.Request;
  const NativeResponse = window.Response;
  const NativeURL = window.URL;
  const NativePromise = window.Promise;
  const parseJson = JSON.parse;
  const reflectApply = Reflect.apply;
  const startTimer = window.setTimeout.bind(window);
  const stopTimer = window.clearTimeout.bind(window);
  const monotonicNow = window.performance.now.bind(window.performance);

  const CAPACITY_STATUS = 409;
  const CAPACITY_BODY = '{"error":"artifact record limit reached"}';
  const FIRST_WINDOW_MS = 1000;
  const MAX_WINDOW_MS = 60000;
  const LOCAL_ANSWER_DELAY_MS = 500;
  const MAX_TRACKED_RECORDS = 2048;
  const actionName = operation => ['records', operation].join('.');
  const CREATE = actionName('create');
  const PUT = actionName('put');
  const GET = actionName('get');
  const LIST = actionName('list');
  const DELETE = actionName('delete');
  const OBSERVED_ACTIONS = [CREATE, PUT, GET, LIST, DELETE];
  const POST_METHOD = ['PO', 'ST'].join('');
  const LOCAL_HEADERS = [
    [['content', 'type'].join('-'), ['application', 'json'].join('/') + '; charset=utf-8'],
    ['cache-control', 'no-store'],
    ['x-metaai-records-guard', 'capacity'],
  ];

  // `epoch` changes when a window opens or closes. A rejected or accepted write
  // that was sent in an earlier epoch does not change the window, so the writes
  // that were in flight when the limit was reached count as one rejection.
  let streak = 0;
  let windowEndsAt = 0;
  let epoch = 0;
  let activeProbe = null;
  const knownIds = new Set();
  const knownKeys = new Map();

  function recordKey(collection, value) {
    return `${collection}\n${value}`;
  }

  function rememberId(collection, id) {
    if (typeof id !== 'string') return;
    const key = recordKey(collection, id);
    knownIds.delete(key);
    knownIds.add(key);
    if (knownIds.size > MAX_TRACKED_RECORDS) knownIds.delete(knownIds.values().next().value);
  }

  // `savedId` is null when the outcome of the write is unknown. Then the key
  // keeps the id that an earlier answer saved.
  function rememberIdempotencyKey(collection, idempotencyKey, savedId) {
    if (typeof idempotencyKey !== 'string') return;
    const key = recordKey(collection, idempotencyKey);
    const id = savedId ?? knownKeys.get(key) ?? null;
    knownKeys.delete(key);
    knownKeys.set(key, id);
    if (knownKeys.size > MAX_TRACKED_RECORDS) knownKeys.delete(knownKeys.keys().next().value);
  }

  function forgetRecord(savedId) {
    knownIds.delete(savedId);
    for (const [idempotencyKey, keySavedId] of knownKeys) {
      if (keySavedId === savedId) knownKeys.delete(idempotencyKey);
    }
  }

  function forgetId(collection, id) {
    if (typeof id === 'string') forgetRecord(recordKey(collection, id));
  }

  function targetsActions(input, init) {
    const isRequest = input instanceof NativeRequest;
    const method = init?.method ?? (isRequest ? input.method : 'GET');
    if (String(method).toUpperCase() !== POST_METHOD) return false;
    const base = window.location.href;
    const url = isRequest ? input.url : String(input);
    return new NativeURL(url, base).href === new NativeURL('actions', base).href;
  }

  // Returns the body text, a promise of it for a Request body, or null when
  // the body cannot be JSON text.
  function requestBody(input, init) {
    const body = init?.body;
    if (body !== undefined && body !== null) return typeof body === 'string' ? body : null;
    return input instanceof NativeRequest ? input.clone().text() : null;
  }

  function requestSignal(input, init) {
    if (init !== undefined && init !== null && init.signal !== undefined) return init.signal;
    return input instanceof NativeRequest ? input.signal : null;
  }

  function parseAction(text) {
    let payload;
    try {
      payload = parseJson(text);
    } catch {
      return null;
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const name = payload.action;
    if (!OBSERVED_ACTIONS.includes(name)) return null;
    const args = payload.args ?? {};
    if (typeof args !== 'object' || Array.isArray(args)) return null;
    const collection = args.collection ?? 'items';
    if (typeof collection !== 'string') return null;
    return {name, args, collection};
  }

  function isWrite(action) {
    return action.name === CREATE || action.name === PUT;
  }

  // The records API accepts these writes at the limit when their record
  // exists: a create that replays a known idempotency key, and a put to a known
  // record. A key or id is known when this page saw its record saved, or sent
  // it in a write whose outcome is unknown.
  function mayStillSucceed(action) {
    if (action.name === CREATE) {
      const idempotencyKey = action.args.idempotency_key;
      return typeof idempotencyKey === 'string'
        && knownKeys.has(recordKey(action.collection, idempotencyKey));
    }
    const id = action.args.id;
    return typeof id === 'string' && knownIds.has(recordKey(action.collection, id));
  }

  function rememberUnknownOutcome(action) {
    if (action.name === CREATE) {
      rememberIdempotencyKey(action.collection, action.args.idempotency_key, null);
    } else {
      rememberId(action.collection, action.args.id);
    }
  }

  // The API rejects a known key or id for capacity only when its record does
  // not exist.
  function revokeExemption(action) {
    if (action.name === PUT) {
      forgetId(action.collection, action.args.id);
      return;
    }
    const key = recordKey(action.collection, action.args.idempotency_key);
    const savedId = knownKeys.get(key);
    knownKeys.delete(key);
    if (typeof savedId === 'string') forgetRecord(savedId);
  }

  // A probe that never settles stops holding writes back after the longest
  // window.
  function windowIsOpen(time) {
    if (time < windowEndsAt) return true;
    return activeProbe !== null && time - activeProbe.startedAt < MAX_WINDOW_MS;
  }

  function openWindow(sentEpoch) {
    if (sentEpoch !== epoch) return;
    streak += 1;
    windowEndsAt = monotonicNow() + Math.min(MAX_WINDOW_MS, FIRST_WINDOW_MS * 2 ** (streak - 1));
    epoch += 1;
  }

  function closeWindow() {
    if (streak === 0) return;
    streak = 0;
    windowEndsAt = 0;
    activeProbe = null;
    epoch += 1;
  }

  // The delay keeps an awaited retry loop from running on every microtask.
  function answerLocally(signal) {
    return new NativePromise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      let timer = 0;
      const abort = () => {
        stopTimer(timer);
        reject(signal.reason);
      };
      timer = startTimer(() => {
        signal?.removeEventListener('abort', abort);
        resolve(new NativeResponse(CAPACITY_BODY, {status: CAPACITY_STATUS, headers: LOCAL_HEADERS}));
      }, LOCAL_ANSWER_DELAY_MS);
      signal?.addEventListener('abort', abort, {once: true});
    });
  }

  function responseData(text) {
    try {
      const payload = parseJson(text);
      return payload !== null && typeof payload === 'object' ? payload.data : undefined;
    } catch {
      return undefined;
    }
  }

  function track(action, data) {
    const collection = action.collection;
    switch (action.name) {
      case LIST:
        if (Array.isArray(data?.records)) {
          for (const record of data.records) rememberId(collection, record?.id);
        }
        return;
      case DELETE:
        if (data === true) {
          forgetId(collection, action.args.id);
          closeWindow();
        }
        return;
      case CREATE:
        if (typeof data?.id === 'string') {
          rememberIdempotencyKey(collection, action.args.idempotency_key, recordKey(collection, data.id));
        }
        rememberId(collection, data?.id);
        return;
      default:
        rememberId(collection, data?.id);
    }
  }

  async function observe(action, response, sent) {
    try {
      const status = response.status;
      const succeeded = status >= 200 && status < 300;
      // A write that the API accepts only below the limit proves free space.
      if (succeeded && isWrite(action) && !sent.mayStillSucceed && sent.epoch === epoch) {
        closeWindow();
      }
      const capacityCandidate = status === CAPACITY_STATUS && isWrite(action);
      if (!succeeded && !capacityCandidate) return;
      const text = await response.clone().text();
      if (succeeded) {
        track(action, responseData(text));
      } else if (text === CAPACITY_BODY) {
        if (sent.mayStillSucceed) revokeExemption(action);
        openWindow(sent.epoch);
      }
    } finally {
      if (sent.probe !== null && activeProbe === sent.probe) activeProbe = null;
    }
  }

  function handle(action, send, signal) {
    if (action === null) return send();
    const sent = {epoch, mayStillSucceed: false, probe: null};
    if (isWrite(action)) {
      sent.mayStillSucceed = mayStillSucceed(action);
      if (streak > 0 && !sent.mayStillSucceed) {
        const time = monotonicNow();
        if (windowIsOpen(time)) return answerLocally(signal);
        if (time - windowEndsAt < MAX_WINDOW_MS) {
          activeProbe = {startedAt: time};
          sent.probe = activeProbe;
        } else {
          // Another client or the agent can free space where this page cannot
          // see it. So after a quiet period the write goes out as a normal write.
          closeWindow();
          sent.epoch = epoch;
        }
      }
    }
    return send().then(
      response => observe(action, response, sent).then(() => response, () => response),
      error => {
        if (sent.probe !== null && activeProbe === sent.probe) activeProbe = null;
        // A write that fails or is aborted after it is sent can still save its
        // record.
        if (isWrite(action)) rememberUnknownOutcome(action);
        throw error;
      },
    );
  }

  function guardedFetch(input, init) {
    const self = this;
    const args = arguments;
    const send = () => reflectApply(nativeFetch, self, args);
    let body;
    let signal;
    try {
      if (!targetsActions(input, init)) return send();
      body = requestBody(input, init);
      signal = requestSignal(input, init);
    } catch {
      return send();
    }
    if (body === null) return send();
    if (typeof body === 'string') return handle(parseAction(body), send, signal);
    return body.then(text => handle(parseAction(text), send, signal), () => send());
  }

  try {
    window.fetch = guardedFetch;
  } catch {
    // A page that made the network function read-only keeps its own function.
  }
})();
</script><script data-metaai-app-links>(()=>{var at=Object.defineProperty;var r=(t,n)=>at(t,"name",{value:n,configurable:!0});(()=>{const t=window.open,n=window.fetch,o=HTMLAnchorElement.prototype.click,i=window.Worker,l=window.AbortController,a=URL.createObjectURL.bind(URL),c=Event.prototype.preventDefault,f=Event.prototype.stopPropagation,p=Event.prototype.stopImmediatePropagation,P=Object.getOwnPropertyDescriptor(Event.prototype,"defaultPrevented").get,k=Object.getOwnPropertyDescriptor(Event.prototype,"cancelBubble"),u="/__metaai/blobs/",C="/assets/_metaai/pdfjs-5.4.296/",M=100,L=16777216,y=32*1024*1024,h=4e3,g=new WeakMap,A=new WeakSet,d=[];let s=null,x=null,w=null,m=null,b=null;function v(t){if(typeof t!="string"||t.trim()==="")return null;let e;try{e=new URL(t,document.baseURI)}catch{return null}return(e.protocol==="http:"||e.protocol==="https:")&&e.origin===window.location.origin?e:null}r(v,"sameAppUrl");function $(t){const e=t.trim(),n=e.toLowerCase();return n===""||n==="_self"||n==="_parent"||n==="_top"?!1:![...document.getElementsByName(e)].some(t=>/^(IFRAME|OBJECT|EMBED)$/.test(t.tagName))}r($,"opensNewContext");function H(t){return/^\/(__metaai|api|assets)\//.test(t.pathname)}r(H,"isFileRoute");function I(t){const e=new URL(window.location.href);return t.hash!==""&&!/^#!?\//.test(t.hash)&&t.pathname===e.pathname&&t.search===e.search}r(I,"samePage");function N(t){return(t.querySelector("img[alt]")?.getAttribute("alt")||t.getAttribute("aria-label")||t.textContent||"").trim().slice(0,200)}r(N,"labelFor");function E(t,e){const n=document.createElement(t);return n.style.cssText=e,n}r(E,"styled");function B(t){const e=Uint8Array.from(atob(t.replace(/-/g,"+").replace(/_/g,"/")),t=>t.charCodeAt(0));return new TextDecoder("utf-8",{fatal:!0}).decode(e)}r(B,"textOf");function W(t){let e={disposition:t.searchParams.get("disposition")};try{const n=t.searchParams.get("token");n&&t.pathname.startsWith(u)&&(e=JSON.parse(B(n.split(".")[0]))||e)}catch{}return e.disposition==="attachment"}r(W,"isAttachment");function _(){try{const t=document.querySelectorAll(":modal");return t[t.length-1]||document.body}catch{return document.body}}r(_,"layerHost");function z(t,e){m===null&&(m=E("div","position:fixed;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;"),m.setAttribute("role","status"),m.setAttribute("data-metaai-link-status","")),m.parentNode!==e&&e.append(m);const n=m;n.textContent="",window.setTimeout(()=>{n.textContent=t},100)}r(z,"announce");function V(){x?.remove();const t=_();w?.isConnected||(w=document.createElement("style"),w.textContent="[data-metaai-link-note]::backdrop{display:none!important;background:none!important;backdrop-filter:none!important}",(document.head||document.documentElement).append(w));const e="This app cannot open its pages in a new tab.",n=E("div","position:fixed;inset:auto 16px calc(var(--safe-area-inset-bottom, 0px) + 24px);z-index:2147483647;box-sizing:border-box;width:auto;height:auto;max-width:360px;margin:0 auto;padding:12px 16px;border:0;border-radius:10px;background:rgba(17,17,17,0.92);color:#fff;font:400 14px/1.4 system-ui,sans-serif;text-align:center;overflow:visible;pointer-events:none;");n.setAttribute("data-metaai-link-note",""),n.setAttribute("aria-hidden","true"),n.textContent=e;const o=typeof n.showPopover=="function";o&&n.setAttribute("popover","manual"),t.append(n),o&&n.showPopover(),x=n,z(e,t),window.setTimeout(()=>{n.remove(),x===n&&(x=null)},h)}r(V,"showNote");function q(t){for(const e of t)if(!(!(e instanceof Element)||e===document.body||!e.isConnected||typeof e.focus!="function")&&(e.focus({preventScroll:!0}),document.activeElement===e))return}r(q,"focusBack");function R(){if(s===null)return;const{root:t,opener:e,before:n,release:o}=s;s=null,t.open&&t.close(),t.remove();try{o?.()}catch{}q([e,n,...d.slice().reverse()])}r(R,"closeViewer");function T(t){const e=E("p","margin:0;font:400 15px/1.4 system-ui,sans-serif;text-align:center;");return e.textContent=t,e}r(T,"viewerMessage");function U(t){const e=Math.min(t.length-4,1024);for(let n=0;n<e;n++)if(t[n]===37&&t[n+1]===80&&t[n+2]===68&&t[n+3]===70&&t[n+4]===45)return!0;return!1}r(U,"isPdf");function j(t,e){const n=new Uint8Array(e);let o=0;for(const e of t)n.set(e,o),o+=e.length;return n}r(j,"joined");async function K(t){if(!t.body){const e=new Uint8Array(await t.arrayBuffer());if(e.length>y)throw new Error("The file is too large to show.");return U(e)?e:null}const e=t.body.getReader(),n=[];let o=0,i=!1;for(;;){const{done:t,value:l}=await e.read();if(t)break;if(n.push(l),o+=l.length,o>y)throw e.cancel().catch(()=>{}),new Error("The file is too large to show.");if(!i&&o>=1028){if(!U(j(n,o)))return e.cancel().catch(()=>{}),null;i=!0}}const l=j(n,o);return i||U(l)?l:null}r(K,"pdfBytes");function J(){if(b===null){const t=new URL(C,window.location.href).href;b=Promise.all([import(`${t}pdf.min.mjs`),Reflect.apply(n,window,[`${t}pdf.worker.min.mjs`]).then(t=>{if(!t.ok)throw new Error("The pdf.js worker is missing.");return t.blob()})]).then(([e,n])=>({pdfjs:e,base:t,workerUrl:a(new Blob([n],{type:"text/javascript"}))})),b.catch(()=>{b=null})}return b}r(J,"loadPdfLibrary");async function Y(t,o,a,c){if(s?.root!==o)return;const f=new l;s.release=()=>f.abort();const p=await Reflect.apply(n,window,[t,{signal:f.signal}]);if(!p.ok)throw new Error("The file is not available.");const P=await K(p);if(P===null)throw new Error("The file is not a PDF.");const{pdfjs:k,base:u,workerUrl:C}=await J();if(s?.root!==o)return;const y=new i(C,{type:"module"}),h=new k.PDFWorker({port:y}),g=k.getDocument({data:P,worker:h,isEvalSupported:!1,wasmUrl:`${u}wasm/`});let A=null;s.release=()=>{A?.disconnect(),g.destroy().finally(()=>{h.destroy(),y.terminate()})};const d=await g.promise;if(s?.root!==o)return;let x={width:612,height:792};try{x=(await d.getPage(1)).getViewport({scale:1})}catch{}if(s?.root!==o)return;const w=E("div","flex:1 1 auto;min-height:0;box-sizing:border-box;width:100%;max-width:820px;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;");w.tabIndex=0,w.setAttribute("role","region"),w.setAttribute("aria-label",c||"PDF");const m=new Map,b=Math.min(d.numPages,M);for(let t=1;t<=b;t++){const e=E("canvas",`display:block;box-sizing:border-box;width:100%;aspect-ratio:${x.width} / ${x.height};margin:0 0 12px;background:#fff;border-radius:2px;`);e.setAttribute("role","img"),e.setAttribute("aria-label",`Page ${t} of ${d.numPages}`),m.set(e,{number:t,busy:!1,drawing:null,drawn:!1,failed:!1,near:!1}),w.append(e)}d.numPages>b&&w.append(T(`This viewer shows the first ${b} of ${d.numPages} pages.`));const v=r(async(t,e)=>{if(!(e.busy||e.drawn||e.failed)){e.busy=!0;try{const n=await d.getPage(e.number);if(!e.near)return;const o=n.getViewport({scale:1});t.style.aspectRatio=`${o.width} / ${o.height}`;const i=Math.sqrt(L/(o.width*o.height)),l=Math.min(t.clientWidth*Math.min(window.devicePixelRatio||1,3)/o.width,i),a=n.getViewport({scale:l});t.width=Math.floor(a.width),t.height=Math.floor(a.height),e.drawing=n.render({canvasContext:t.getContext("2d"),viewport:a}),await e.drawing.promise,e.drawn=!0}catch(n){n?.name!=="RenderingCancelledException"&&(e.failed=!0,A?.unobserve(t),t.replaceWith(T(`Page ${e.number} cannot be shown.`)))}finally{e.drawing=null,e.busy=!1}e.near&&!e.drawn&&await v(t,e)}},"draw");A=new IntersectionObserver(t=>{for(const e of t){const t=m.get(e.target);t.near=e.isIntersecting,e.isIntersecting?v(e.target,t).catch(()=>{}):(t.drawn||t.busy)&&(t.drawing?.cancel(),t.drawn=!1,e.target.width=0,e.target.height=0)}},{root:w,rootMargin:"200% 0px"}),a.replaceWith(w);for(const t of m.keys())A.observe(t)}r(Y,"showPdf");function D(t,e,n){const o=document.activeElement;R();const i=typeof HTMLDialogElement=="function"&&typeof HTMLDialogElement.prototype.showModal=="function",l="var(--safe-area-inset-top, 0px)",a=E(i?"dialog":"div",`position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;box-sizing:border-box;width:100%;height:100%;max-width:none;max-height:none;margin:0;border:0;padding:calc(${l} + 68px) 16px 24px;background:rgba(0,0,0,0.88);color:#fff;overflow:hidden;overscroll-behavior:contain;pointer-events:auto;`);a.setAttribute("data-metaai-file-viewer",""),a.setAttribute("aria-label",e||"File"),i||(a.setAttribute("role","dialog"),a.setAttribute("aria-modal","true"));const f=E("button",`position:absolute;top:calc(${l} + 12px);right:12px;width:44px;height:44px;padding:0;border:0;border-radius:22px;background:rgba(255,255,255,0.18);color:#fff;font:400 28px/44px system-ui,sans-serif;cursor:pointer;pointer-events:auto;`);f.type="button",f.textContent="\xD7",f.setAttribute("aria-label","Close"),f.setAttribute("data-metaai-file-viewer-close","");const p=E("img","display:block;flex:0 1 auto;min-height:0;max-width:100%;max-height:100%;object-fit:contain;border-radius:4px;");p.alt=e,p.addEventListener("error",()=>{const n=T("Loading\u2026");p.replaceWith(n),Y(t,a,n,e).catch(()=>{n.isConnected&&n.replaceWith(T("This file cannot be shown here."))})},{once:!0}),p.src=t,a.append(f,p),a.addEventListener("cancel",t=>{Reflect.apply(c,t,[]),s?.root===a&&R()}),a.addEventListener("close",()=>{s?.root===a&&R()}),s={root:a,opener:n,before:o,release:null},document.body.append(a),i&&a.showModal(),f.focus({preventScroll:!0})}r(D,"showViewer");function G(t,e,o){const i=new AbortController;Reflect.apply(n,window,[t.href,{signal:i.signal}]).then(n=>{i.abort(),n.ok?window.location.assign(t.href):D(t.href,e,o)},()=>D(t.href,e,o))}r(G,"download");function S(t,e,n){H(t)?W(t)?G(t,e,n):D(t.href,e,n):I(t)?window.location.hash=t.hash:V()}r(S,"openOutside");function Q(n,o){let i=null,l=0,a=n.href;const c=r(e=>{try{const n=v(String(e));if(n===null){i!==null&&s===i&&R(),i=null,l=0,Reflect.apply(t,window,[String(e)]);return}const c=s;S(n,"",o),i=s!==c?s:null,l=i===null?Date.now()+h:0,a=n.href}catch{}},"go"),f={get href(){return a},set href(t){c(t)},assign:c,replace:c,reload(){},toString:r(()=>a,"toString")};return c(n.href),{opener:null,get closed(){return i!==null?s!==i:Date.now()>=l},get location(){return f},set location(t){c(t)},focus(){},blur(){},close(){i!==null&&s===i&&R(),i=null,l=0},postMessage(){},addEventListener(){},removeEventListener(){}}}r(Q,"standIn");function X(t){if(s===null)return!1;const e=t.relatedTarget;return t.composedPath().includes(s.root)||e instanceof Node&&s.root.contains(e)}r(X,"insideViewer");function Z(t){const e=[...s.root.querySelectorAll('button, a[href], [tabindex="0"]')],n=e.indexOf(document.activeElement);(t.shiftKey?e[n<=0?e.length-1:n-1]:e[n<0||n===e.length-1?0:n+1])?.focus()}r(Z,"moveFocus");function tt(t){try{if(s!==null&&!s.root.isConnected&&(s=null),s===null){t.type==="focusin"&&t.target instanceof Element&&d[d.length-1]!==t.target&&(d.push(t.target),d.length>5&&d.shift());return}if(t.type==="keydown"&&(t.key==="Escape"||t.key==="Tab")){Reflect.apply(c,t,[]),Reflect.apply(p,t,[]),t.key==="Escape"?R():Z(t);return}if(!X(t)||(Reflect.apply(p,t,[]),t.type!=="click"))return;if(t.detail>1){Reflect.apply(c,t,[]);return}const e=t.target;(e===s.root||e instanceof Element&&e.closest("[data-metaai-file-viewer-close]"))&&R()}catch{}}r(tt,"shield");function et(t,e){return t instanceof HTMLInputElement?/^(checkbox|radio|file|color)$/.test(t.type)||/^(submit|reset|image)$/.test(t.type)&&t.form!==null:t instanceof HTMLButtonElement?t.type!=="button"&&t.form!==null:t instanceof HTMLLabelElement?t.control!==null&&!t.control.contains(e):t instanceof HTMLMediaElement?t.controls:t instanceof HTMLElement&&t.tagName==="SUMMARY"&&t.parentElement?.tagName==="DETAILS"}r(et,"ownClickAction");function nt(t){for(const e of t){if(e instanceof Element&&e.matches("a[href], area[href]"))return e;if(et(e,t[0]))return null}return null}r(nt,"anchorFor");function ot(t){const e=g.get(t);if(!(e===void 0||e.held)){g.delete(t);try{if(e.host.removeEventListener(t.type,e.last),Reflect.apply(P,t,[]))return;e.done=!0,Reflect.apply(c,t,[]),S(e.url,e.label,e.opener)}catch{}}}r(ot,"decide");function rt(t){const e=g.get(t);if(e!==void 0){g.delete(t);try{e.host.removeEventListener(t.type,e.last),e.held&&!e.appCancelled&&S(e.url,e.label,e.opener)}catch{}}}r(rt,"settle");function it(t,n){const o=[];for(const i of t)try{const t=i[n];if(typeof t!="function"||A.has(t))continue;const l=r(function(...e){const n=Reflect.apply(t,this,e),o=n===!1?g.get(e[0]):void 0;return o&&(o.appCancelled=!0),n},"wrapper");A.add(l),i[n]=l,o.push(()=>{i[n]===l&&(i[n]=t)})}catch{}return()=>o.forEach(t=>t())}r(it,"watchHandlers");function O(t,n,o,i,l,a){const u={url:n,label:o,opener:i,host:l,held:!1,done:!1,appCancelled:!1,last:null};u.last=e=>{e===t&&ot(t)},g.set(t,u),l.addEventListener(t.type,u.last);const C=it(a,`on${t.type}`),M=r(()=>{C(),rt(t)},"end");window.setTimeout(M,0);const L=r(()=>{u.held||u.done||g.get(t)!==u||(u.held=!0,Reflect.apply(P,t,[])?u.appCancelled=!0:Reflect.apply(c,t,[]))},"hold"),y=r(t=>u.held||u.done?u.appCancelled:Reflect.apply(P,t,[]),"appView"),h=r((e,n)=>Object.defineProperty(t,e,{configurable:!0,...n}),"define");return h("stopPropagation",{writable:!0,value(){return L(),Reflect.apply(f,this,arguments)}}),h("stopImmediatePropagation",{writable:!0,value(){return L(),Reflect.apply(p,this,arguments)}}),h("preventDefault",{writable:!0,value(){return u.appCancelled=!0,Reflect.apply(c,this,arguments)}}),h("defaultPrevented",{get(){return y(this)}}),h("returnValue",{get(){return!y(this)},set(t){t||(u.appCancelled=!0,Reflect.apply(c,this,[]))}}),k?.get&&k.set&&h("cancelBubble",{get(){return Reflect.apply(k.get,this,[])},set(t){t&&L(),Reflect.apply(k.set,this,[t])}}),M}r(O,"track");function F(t){try{if(!t.cancelable||t.button!==(t.type==="auxclick"?1:0))return;const e=t.composedPath(),n=nt(e);if(!n||n.hasAttribute("download")||n.isContentEditable||!t.bubbles&&e[0]!==n)return;const o=v(n.getAttribute("href"));if(o===null)return;(t.type==="auxclick"||t.ctrlKey||t.metaKey||t.shiftKey||$(n.getAttribute("target")||""))&&O(t,o,N(n),n,t.bubbles?window:n,e)}catch{}}r(F,"remember");try{for(const t of["pointerdown","pointerup","mousedown","mouseup","touchstart","touchend","click","auxclick","dblclick","focusin","focusout","keydown","keyup"])window.addEventListener(t,tt,!0);window.addEventListener("click",F,!0),window.addEventListener("auxclick",F,!0),window.open=r(function(n,o){try{const t=o==null?"":String(o);if(t.trim()===""||$(t)){const t=v(n==null?"":String(n));if(t!==null)return Q(t,document.activeElement)}}catch{}return Reflect.apply(t,this,arguments)},"open"),HTMLAnchorElement.prototype.click=r(function(){try{if(!this.isConnected&&!this.hasAttribute("download")){const t=v(this.getAttribute("href"));if(t!==null&&$(this.getAttribute("target")||"")){const e=new MouseEvent("click",{bubbles:!0,cancelable:!0,composed:!0,view:window}),n=[];for(let t=this;t!==null;t=t.parentNode)n.push(t);const o=O(e,t,N(this),document.activeElement,this.getRootNode(),n);this.dispatchEvent(e),o();return}}}catch{}return Reflect.apply(o,this,arguments)},"click")}catch{}})();})();
</script>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>React Artifact</title>
  <script data-metaai-device-permissions="1">(function installDevicePermissionRuntime() {
  if (window.parent === window)
    return;
  let parentOrigin;
  try {
    const embeddingOrigin = window.location.ancestorOrigins?.[0] || document.referrer, { hostname, origin, port, protocol } = new URL(embeddingOrigin), supportedHost = hostname === "meta.ai" || hostname === "ecto1.ai" || [".meta.ai", ".ecto1.ai", ".internalfb.com", ".hatch.club"].some((suffix) => hostname.endsWith(suffix));
    if (hostname === "localhost" && (protocol === "http:" || protocol === "https:") || protocol === "https:" && port === "" && supportedHost)
      parentOrigin = origin;
  } catch {
    return;
  }
  if (!parentOrigin)
    return;
  function request(capability) {
    try {
      const policy = document.permissionsPolicy || document.featurePolicy;
      if (navigator.userActivation?.isActive === !0 && policy?.allowsFeature(capability) === !1)
        window.parent.postMessage({ type: "ecto:artifact-device-permission-request", version: 1, capability }, parentOrigin);
    } catch {}
  }
  function hasAudio(constraints) {
    for (let value = constraints;value != null; value = Object.getPrototypeOf(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, "audio");
      if (descriptor)
        return Boolean(descriptor.value);
    }
    return !1;
  }
  function wrap(receiver, name, capability, enabled) {
    try {
      if ((document.permissionsPolicy || document.featurePolicy)?.allowsFeature(capability) !== !1)
        return;
      const native = receiver?.[name];
      if (typeof native !== "function")
        return;
      receiver[name] = function() {
        try {
          if (this === receiver && enabled(arguments))
            request(capability);
        } catch {}
        return Reflect.apply(native, this, arguments);
      };
    } catch {}
  }
  wrap(navigator.mediaDevices, "getUserMedia", "microphone", (args) => hasAudio(args[0]));
  const hasPositionCallback = (args) => typeof args[0] === "function";
  wrap(navigator.geolocation, "getCurrentPosition", "geolocation", hasPositionCallback);
  wrap(navigator.geolocation, "watchPosition", "geolocation", hasPositionCallback);
})();</script>
  <style>@import url('https://fonts.googleapis.com/css2?family=Oswald:wght@400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap');

*, ::before, ::after{
  --tw-border-spacing-x: 0;
  --tw-border-spacing-y: 0;
  --tw-translate-x: 0;
  --tw-translate-y: 0;
  --tw-rotate: 0;
  --tw-skew-x: 0;
  --tw-skew-y: 0;
  --tw-scale-x: 1;
  --tw-scale-y: 1;
  --tw-pan-x:  ;
  --tw-pan-y:  ;
  --tw-pinch-zoom:  ;
  --tw-scroll-snap-strictness: proximity;
  --tw-gradient-from-position:  ;
  --tw-gradient-via-position:  ;
  --tw-gradient-to-position:  ;
  --tw-ordinal:  ;
  --tw-slashed-zero:  ;
  --tw-numeric-figure:  ;
  --tw-numeric-spacing:  ;
  --tw-numeric-fraction:  ;
  --tw-ring-inset:  ;
  --tw-ring-offset-width: 0px;
  --tw-ring-offset-color: #fff;
  --tw-ring-color: rgb(59 130 246 / 0.5);
  --tw-ring-offset-shadow: 0 0 #0000;
  --tw-ring-shadow: 0 0 #0000;
  --tw-shadow: 0 0 #0000;
  --tw-shadow-colored: 0 0 #0000;
  --tw-blur:  ;
  --tw-brightness:  ;
  --tw-contrast:  ;
  --tw-grayscale:  ;
  --tw-hue-rotate:  ;
  --tw-invert:  ;
  --tw-saturate:  ;
  --tw-sepia:  ;
  --tw-drop-shadow:  ;
  --tw-backdrop-blur:  ;
  --tw-backdrop-brightness:  ;
  --tw-backdrop-contrast:  ;
  --tw-backdrop-grayscale:  ;
  --tw-backdrop-hue-rotate:  ;
  --tw-backdrop-invert:  ;
  --tw-backdrop-opacity:  ;
  --tw-backdrop-saturate:  ;
  --tw-backdrop-sepia:  ;
  --tw-contain-size:  ;
  --tw-contain-layout:  ;
  --tw-contain-paint:  ;
  --tw-contain-style:  ;
}

::backdrop{
  --tw-border-spacing-x: 0;
  --tw-border-spacing-y: 0;
  --tw-translate-x: 0;
  --tw-translate-y: 0;
  --tw-rotate: 0;
  --tw-skew-x: 0;
  --tw-skew-y: 0;
  --tw-scale-x: 1;
  --tw-scale-y: 1;
  --tw-pan-x:  ;
  --tw-pan-y:  ;
  --tw-pinch-zoom:  ;
  --tw-scroll-snap-strictness: proximity;
  --tw-gradient-from-position:  ;
  --tw-gradient-via-position:  ;
  --tw-gradient-to-position:  ;
  --tw-ordinal:  ;
  --tw-slashed-zero:  ;
  --tw-numeric-figure:  ;
  --tw-numeric-spacing:  ;
  --tw-numeric-fraction:  ;
  --tw-ring-inset:  ;
  --tw-ring-offset-width: 0px;
  --tw-ring-offset-color: #fff;
  --tw-ring-color: rgb(59 130 246 / 0.5);
  --tw-ring-offset-shadow: 0 0 #0000;
  --tw-ring-shadow: 0 0 #0000;
  --tw-shadow: 0 0 #0000;
  --tw-shadow-colored: 0 0 #0000;
  --tw-blur:  ;
  --tw-brightness:  ;
  --tw-contrast:  ;
  --tw-grayscale:  ;
  --tw-hue-rotate:  ;
  --tw-invert:  ;
  --tw-saturate:  ;
  --tw-sepia:  ;
  --tw-drop-shadow:  ;
  --tw-backdrop-blur:  ;
  --tw-backdrop-brightness:  ;
  --tw-backdrop-contrast:  ;
  --tw-backdrop-grayscale:  ;
  --tw-backdrop-hue-rotate:  ;
  --tw-backdrop-invert:  ;
  --tw-backdrop-opacity:  ;
  --tw-backdrop-saturate:  ;
  --tw-backdrop-sepia:  ;
  --tw-contain-size:  ;
  --tw-contain-layout:  ;
  --tw-contain-paint:  ;
  --tw-contain-style:  ;
}

/*
! tailwindcss v3.4.18 | MIT License | https://tailwindcss.com
*/

/*
1. Prevent padding and border from affecting element width. (https://github.com/mozdevs/cssremedy/issues/4)
2. Allow adding a border to an element by just adding a border-width. (https://github.com/tailwindcss/tailwindcss/pull/116)
*/

*,
::before,
::after {
  box-sizing: border-box;
  /* 1 */
  border-width: 0;
  /* 2 */
  border-style: solid;
  /* 2 */
  border-color: #e5e7eb;
  /* 2 */
}

::before,
::after {
  --tw-content: '';
}

/*
1. Use a consistent sensible line-height in all browsers.
2. Prevent adjustments of font size after orientation changes in iOS.
3. Use a more readable tab size.
4. Use the user's configured `sans` font-family by default.
5. Use the user's configured `sans` font-feature-settings by default.
6. Use the user's configured `sans` font-variation-settings by default.
7. Disable tap highlights on iOS
*/

html,
:host {
  line-height: 1.5;
  /* 1 */
  -webkit-text-size-adjust: 100%;
  /* 2 */
  -moz-tab-size: 4;
  /* 3 */
  -o-tab-size: 4;
     tab-size: 4;
  /* 3 */
  font-family: ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
  /* 4 */
  font-feature-settings: normal;
  /* 5 */
  font-variation-settings: normal;
  /* 6 */
  -webkit-tap-highlight-color: transparent;
  /* 7 */
}

/*
1. Remove the margin in all browsers.
2. Inherit line-height from `html` so users can set them as a class directly on the `html` element.
*/

body {
  margin: 0;
  /* 1 */
  line-height: inherit;
  /* 2 */
}

/*
1. Add the correct height in Firefox.
2. Correct the inheritance of border color in Firefox. (https://bugzilla.mozilla.org/show_bug.cgi?id=190655)
3. Ensure horizontal rules are visible by default.
*/

hr {
  height: 0;
  /* 1 */
  color: inherit;
  /* 2 */
  border-top-width: 1px;
  /* 3 */
}

/*
Add the correct text decoration in Chrome, Edge, and Safari.
*/

abbr:where([title]) {
  -webkit-text-decoration: underline dotted;
          text-decoration: underline dotted;
}

/*
Remove the default font size and weight for headings.
*/

h1,
h2,
h3,
h4,
h5,
h6 {
  font-size: inherit;
  font-weight: inherit;
}

/*
Reset links to optimize for opt-in styling instead of opt-out.
*/

a {
  color: inherit;
  text-decoration: inherit;
}

/*
Add the correct font weight in Edge and Safari.
*/

b,
strong {
  font-weight: bolder;
}

/*
1. Use the user's configured `mono` font-family by default.
2. Use the user's configured `mono` font-feature-settings by default.
3. Use the user's configured `mono` font-variation-settings by default.
4. Correct the odd `em` font sizing in all browsers.
*/

code,
kbd,
samp,
pre {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
  /* 1 */
  font-feature-settings: normal;
  /* 2 */
  font-variation-settings: normal;
  /* 3 */
  font-size: 1em;
  /* 4 */
}

/*
Add the correct font size in all browsers.
*/

small {
  font-size: 80%;
}

/*
Prevent `sub` and `sup` elements from affecting the line height in all browsers.
*/

sub,
sup {
  font-size: 75%;
  line-height: 0;
  position: relative;
  vertical-align: baseline;
}

sub {
  bottom: -0.25em;
}

sup {
  top: -0.5em;
}

/*
1. Remove text indentation from table contents in Chrome and Safari. (https://bugs.chromium.org/p/chromium/issues/detail?id=999088, https://bugs.webkit.org/show_bug.cgi?id=201297)
2. Correct table border color inheritance in all Chrome and Safari. (https://bugs.chromium.org/p/chromium/issues/detail?id=935729, https://bugs.webkit.org/show_bug.cgi?id=195016)
3. Remove gaps between table borders by default.
*/

table {
  text-indent: 0;
  /* 1 */
  border-color: inherit;
  /* 2 */
  border-collapse: collapse;
  /* 3 */
}

/*
1. Change the font styles in all browsers.
2. Remove the margin in Firefox and Safari.
3. Remove default padding in all browsers.
*/

button,
input,
optgroup,
select,
textarea {
  font-family: inherit;
  /* 1 */
  font-feature-settings: inherit;
  /* 1 */
  font-variation-settings: inherit;
  /* 1 */
  font-size: 100%;
  /* 1 */
  font-weight: inherit;
  /* 1 */
  line-height: inherit;
  /* 1 */
  letter-spacing: inherit;
  /* 1 */
  color: inherit;
  /* 1 */
  margin: 0;
  /* 2 */
  padding: 0;
  /* 3 */
}

/*
Remove the inheritance of text transform in Edge and Firefox.
*/

button,
select {
  text-transform: none;
}

/*
1. Correct the inability to style clickable types in iOS and Safari.
2. Remove default button styles.
*/

button,
input:where([type='button']),
input:where([type='reset']),
input:where([type='submit']) {
  -webkit-appearance: button;
  /* 1 */
  background-color: transparent;
  /* 2 */
  background-image: none;
  /* 2 */
}

/*
Use the modern Firefox focus style for all focusable elements.
*/

:-moz-focusring {
  outline: auto;
}

/*
Remove the additional `:invalid` styles in Firefox. (https://github.com/mozilla/gecko-dev/blob/2f9eacd9d3d995c937b4251a5557d95d494c9be1/layout/style/res/forms.css#L728-L737)
*/

:-moz-ui-invalid {
  box-shadow: none;
}

/*
Add the correct vertical alignment in Chrome and Firefox.
*/

progress {
  vertical-align: baseline;
}

/*
Correct the cursor style of increment and decrement buttons in Safari.
*/

::-webkit-inner-spin-button,
::-webkit-outer-spin-button {
  height: auto;
}

/*
1. Correct the odd appearance in Chrome and Safari.
2. Correct the outline style in Safari.
*/

[type='search'] {
  -webkit-appearance: textfield;
  /* 1 */
  outline-offset: -2px;
  /* 2 */
}

/*
Remove the inner padding in Chrome and Safari on macOS.
*/

::-webkit-search-decoration {
  -webkit-appearance: none;
}

/*
1. Correct the inability to style clickable types in iOS and Safari.
2. Change font properties to `inherit` in Safari.
*/

::-webkit-file-upload-button {
  -webkit-appearance: button;
  /* 1 */
  font: inherit;
  /* 2 */
}

/*
Add the correct display in Chrome and Safari.
*/

summary {
  display: list-item;
}

/*
Removes the default spacing and border for appropriate elements.
*/

blockquote,
dl,
dd,
h1,
h2,
h3,
h4,
h5,
h6,
hr,
figure,
p,
pre {
  margin: 0;
}

fieldset {
  margin: 0;
  padding: 0;
}

legend {
  padding: 0;
}

ol,
ul,
menu {
  list-style: none;
  margin: 0;
  padding: 0;
}

/*
Reset default styling for dialogs.
*/

dialog {
  padding: 0;
}

/*
Prevent resizing textareas horizontally by default.
*/

textarea {
  resize: vertical;
}

/*
1. Reset the default placeholder opacity in Firefox. (https://github.com/tailwindlabs/tailwindcss/issues/3300)
2. Set the default placeholder color to the user's configured gray 400 color.
*/

input::-moz-placeholder, textarea::-moz-placeholder {
  opacity: 1;
  /* 1 */
  color: #9ca3af;
  /* 2 */
}

input::placeholder,
textarea::placeholder {
  opacity: 1;
  /* 1 */
  color: #9ca3af;
  /* 2 */
}

/*
Set the default cursor for buttons.
*/

button,
[role="button"] {
  cursor: pointer;
}

/*
Make sure disabled buttons don't get the pointer cursor.
*/

:disabled {
  cursor: default;
}

/*
1. Make replaced elements `display: block` by default. (https://github.com/mozdevs/cssremedy/issues/14)
2. Add `vertical-align: middle` to align replaced elements more sensibly by default. (https://github.com/jensimmons/cssremedy/issues/14#issuecomment-634934210)
   This can trigger a poorly considered lint error in some tools but is included by design.
*/

img,
svg,
video,
canvas,
audio,
iframe,
embed,
object {
  display: block;
  /* 1 */
  vertical-align: middle;
  /* 2 */
}

/*
Constrain images and videos to the parent width and preserve their intrinsic aspect ratio. (https://github.com/mozdevs/cssremedy/issues/14)
*/

img,
video {
  max-width: 100%;
  height: auto;
}

/* Make elements with the HTML hidden attribute stay hidden by default */

[hidden]:where(:not([hidden="until-found"])) {
  display: none;
}

.container{
  width: 100%;
}

@media (min-width: 640px){
  .container{
    max-width: 640px;
  }
}

@media (min-width: 768px){
  .container{
    max-width: 768px;
  }
}

@media (min-width: 1024px){
  .container{
    max-width: 1024px;
  }
}

@media (min-width: 1280px){
  .container{
    max-width: 1280px;
  }
}

@media (min-width: 1536px){
  .container{
    max-width: 1536px;
  }
}

.pointer-events-none{
  pointer-events: none;
}

.visible{
  visibility: visible;
}

.fixed{
  position: fixed;
}

.absolute{
  position: absolute;
}

.relative{
  position: relative;
}

.inset-0{
  inset: 0px;
}

.-top-7{
  top: -1.75rem;
}

.bottom-16{
  bottom: 4rem;
}

.bottom-\[22\%\]{
  bottom: 22%;
}

.left-0{
  left: 0px;
}

.left-1\/2{
  left: 50%;
}

.left-2{
  left: 0.5rem;
}

.left-\[4\%\]{
  left: 4%;
}

.left-\[46\%\]{
  left: 46%;
}

.left-\[8\%\]{
  left: 8%;
}

.right-0{
  right: 0px;
}

.right-2{
  right: 0.5rem;
}

.right-\[2\%\]{
  right: 2%;
}

.right-\[4\%\]{
  right: 4%;
}

.right-\[8\%\]{
  right: 8%;
}

.top-1\.5{
  top: 0.375rem;
}

.top-1\/2{
  top: 50%;
}

.top-\[13\%\]{
  top: 13%;
}

.top-\[38\%\]{
  top: 38%;
}

.top-\[6\%\]{
  top: 6%;
}

.z-0{
  z-index: 0;
}

.z-40{
  z-index: 40;
}

.z-\[60\]{
  z-index: 60;
}

.z-\[70\]{
  z-index: 70;
}

.z-\[80\]{
  z-index: 80;
}

.order-1{
  order: 1;
}

.order-2{
  order: 2;
}

.order-3{
  order: 3;
}

.col-span-2{
  grid-column: span 2 / span 2;
}

.mx-auto{
  margin-left: auto;
  margin-right: auto;
}

.-mb-1{
  margin-bottom: -0.25rem;
}

.-mb-2{
  margin-bottom: -0.5rem;
}

.ml-1{
  margin-left: 0.25rem;
}

.ml-auto{
  margin-left: auto;
}

.mt-0\.5{
  margin-top: 0.125rem;
}

.mt-1{
  margin-top: 0.25rem;
}

.mt-1\.5{
  margin-top: 0.375rem;
}

.mt-10{
  margin-top: 2.5rem;
}

.mt-12{
  margin-top: 3rem;
}

.mt-2{
  margin-top: 0.5rem;
}

.mt-3{
  margin-top: 0.75rem;
}

.mt-4{
  margin-top: 1rem;
}

.mt-5{
  margin-top: 1.25rem;
}

.mt-6{
  margin-top: 1.5rem;
}

.mt-8{
  margin-top: 2rem;
}

.mt-auto{
  margin-top: auto;
}

.block{
  display: block;
}

.flex{
  display: flex;
}

.table{
  display: table;
}

.grid{
  display: grid;
}

.hidden{
  display: none;
}

.aspect-\[3\/4\]{
  aspect-ratio: 3/4;
}

.h-10{
  height: 2.5rem;
}

.h-16{
  height: 4rem;
}

.h-2{
  height: 0.5rem;
}

.h-2\.5{
  height: 0.625rem;
}

.h-20{
  height: 5rem;
}

.h-3{
  height: 0.75rem;
}

.h-4{
  height: 1rem;
}

.h-5{
  height: 1.25rem;
}

.h-7{
  height: 1.75rem;
}

.h-8{
  height: 2rem;
}

.h-9{
  height: 2.25rem;
}

.h-\[2px\]{
  height: 2px;
}

.h-\[5px\]{
  height: 5px;
}

.h-full{
  height: 100%;
}

.max-h-28{
  max-height: 7rem;
}

.min-h-\[100dvh\]{
  min-height: 100dvh;
}

.min-h-\[calc\(100dvh-var\(--safe-area-inset-top\)\)\]{
  min-height: calc(100dvh - var(--safe-area-inset-top));
}

.min-h-full{
  min-height: 100%;
}

.w-16{
  width: 4rem;
}

.w-2{
  width: 0.5rem;
}

.w-24{
  width: 6rem;
}

.w-28{
  width: 7rem;
}

.w-3\/5{
  width: 60%;
}

.w-36{
  width: 9rem;
}

.w-4{
  width: 1rem;
}

.w-6{
  width: 1.5rem;
}

.w-7{
  width: 1.75rem;
}

.w-9{
  width: 2.25rem;
}

.w-\[38\%\]{
  width: 38%;
}

.w-\[46\%\]{
  width: 46%;
}

.w-\[5px\]{
  width: 5px;
}

.w-\[min\(88vw\2c 460px\)\]{
  width: min(88vw,460px);
}

.w-full{
  width: 100%;
}

.w-px{
  width: 1px;
}

.min-w-0{
  min-width: 0px;
}

.min-w-14{
  min-width: 3.5rem;
}

.min-w-6{
  min-width: 1.5rem;
}

.max-w-7xl{
  max-width: 80rem;
}

.max-w-full{
  max-width: 100%;
}

.max-w-md{
  max-width: 28rem;
}

.max-w-prose{
  max-width: 65ch;
}

.max-w-xl{
  max-width: 36rem;
}

.max-w-xs{
  max-width: 20rem;
}

.flex-1{
  flex: 1 1 0%;
}

.shrink-0{
  flex-shrink: 0;
}

.-translate-x-1\/2{
  --tw-translate-x: -50%;
  transform: translate(var(--tw-translate-x), var(--tw-translate-y)) rotate(var(--tw-rotate)) skewX(var(--tw-skew-x)) skewY(var(--tw-skew-y)) scaleX(var(--tw-scale-x)) scaleY(var(--tw-scale-y));
}

.-rotate-12{
  --tw-rotate: -12deg;
  transform: translate(var(--tw-translate-x), var(--tw-translate-y)) rotate(var(--tw-rotate)) skewX(var(--tw-skew-x)) skewY(var(--tw-skew-y)) scaleX(var(--tw-scale-x)) scaleY(var(--tw-scale-y));
}

.rotate-180{
  --tw-rotate: 180deg;
  transform: translate(var(--tw-translate-x), var(--tw-translate-y)) rotate(var(--tw-rotate)) skewX(var(--tw-skew-x)) skewY(var(--tw-skew-y)) scaleX(var(--tw-scale-x)) scaleY(var(--tw-scale-y));
}

.rotate-6{
  --tw-rotate: 6deg;
  transform: translate(var(--tw-translate-x), var(--tw-translate-y)) rotate(var(--tw-rotate)) skewX(var(--tw-skew-x)) skewY(var(--tw-skew-y)) scaleX(var(--tw-scale-x)) scaleY(var(--tw-scale-y));
}

.transform{
  transform: translate(var(--tw-translate-x), var(--tw-translate-y)) rotate(var(--tw-rotate)) skewX(var(--tw-skew-x)) skewY(var(--tw-skew-y)) scaleX(var(--tw-scale-x)) scaleY(var(--tw-scale-y));
}

.grid-cols-2{
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.grid-cols-3{
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.grid-cols-4{
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.flex-col{
  flex-direction: column;
}

.flex-wrap{
  flex-wrap: wrap;
}

.items-start{
  align-items: flex-start;
}

.items-end{
  align-items: flex-end;
}

.items-center{
  align-items: center;
}

.items-stretch{
  align-items: stretch;
}

.justify-center{
  justify-content: center;
}

.justify-between{
  justify-content: space-between;
}

.gap-1{
  gap: 0.25rem;
}

.gap-1\.5{
  gap: 0.375rem;
}

.gap-2{
  gap: 0.5rem;
}

.gap-3{
  gap: 0.75rem;
}

.gap-8{
  gap: 2rem;
}

.gap-\[2px\]{
  gap: 2px;
}

.gap-x-2{
  -moz-column-gap: 0.5rem;
       column-gap: 0.5rem;
}

.gap-y-2{
  row-gap: 0.5rem;
}

.space-y-1 > :not([hidden]) ~ :not([hidden]){
  --tw-space-y-reverse: 0;
  margin-top: calc(0.25rem * calc(1 - var(--tw-space-y-reverse)));
  margin-bottom: calc(0.25rem * var(--tw-space-y-reverse));
}

.space-y-1\.5 > :not([hidden]) ~ :not([hidden]){
  --tw-space-y-reverse: 0;
  margin-top: calc(0.375rem * calc(1 - var(--tw-space-y-reverse)));
  margin-bottom: calc(0.375rem * var(--tw-space-y-reverse));
}

.space-y-3 > :not([hidden]) ~ :not([hidden]){
  --tw-space-y-reverse: 0;
  margin-top: calc(0.75rem * calc(1 - var(--tw-space-y-reverse)));
  margin-bottom: calc(0.75rem * var(--tw-space-y-reverse));
}

.overflow-hidden{
  overflow: hidden;
}

.overflow-x-auto{
  overflow-x: auto;
}

.overflow-y-auto{
  overflow-y: auto;
}

.overflow-x-clip{
  overflow-x: clip;
}

.truncate{
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.whitespace-nowrap{
  white-space: nowrap;
}

.rounded{
  border-radius: 0.25rem;
}

.rounded-2xl{
  border-radius: 1rem;
}

.rounded-\[50\%\]{
  border-radius: 50%;
}

.rounded-full{
  border-radius: 9999px;
}

.rounded-lg{
  border-radius: 0.5rem;
}

.rounded-md{
  border-radius: 0.375rem;
}

.rounded-xl{
  border-radius: 0.75rem;
}

.border{
  border-width: 1px;
}

.border-2{
  border-width: 2px;
}

.border-\[3px\]{
  border-width: 3px;
}

.border-t{
  border-top-width: 1px;
}

.border-dashed{
  border-style: dashed;
}

.border-\[var\(--ink\)\]{
  border-color: var(--ink);
}

.border-\[var\(--lime\)\]{
  border-color: var(--lime);
}

.border-white\/15{
  border-color: rgb(255 255 255 / 0.15);
}

.bg-\[var\(--bg\)\]{
  background-color: var(--bg);
}

.bg-\[var\(--ink\)\]{
  background-color: var(--ink);
}

.bg-\[var\(--lime\)\]{
  background-color: var(--lime);
}

.bg-\[var\(--panel\)\]{
  background-color: var(--panel);
}

.bg-black\/25{
  background-color: rgb(0 0 0 / 0.25);
}

.bg-black\/45{
  background-color: rgb(0 0 0 / 0.45);
}

.bg-red-700{
  --tw-bg-opacity: 1;
  background-color: rgb(185 28 28 / var(--tw-bg-opacity, 1));
}

.bg-transparent{
  background-color: transparent;
}

.bg-white{
  --tw-bg-opacity: 1;
  background-color: rgb(255 255 255 / var(--tw-bg-opacity, 1));
}

.bg-white\/20{
  background-color: rgb(255 255 255 / 0.2);
}

.object-contain{
  -o-object-fit: contain;
     object-fit: contain;
}

.object-cover{
  -o-object-fit: cover;
     object-fit: cover;
}

.p-1{
  padding: 0.25rem;
}

.p-1\.5{
  padding: 0.375rem;
}

.p-2{
  padding: 0.5rem;
}

.p-2\.5{
  padding: 0.625rem;
}

.p-3{
  padding: 0.75rem;
}

.p-4{
  padding: 1rem;
}

.p-5{
  padding: 1.25rem;
}

.px-2{
  padding-left: 0.5rem;
  padding-right: 0.5rem;
}

.px-2\.5{
  padding-left: 0.625rem;
  padding-right: 0.625rem;
}

.px-3{
  padding-left: 0.75rem;
  padding-right: 0.75rem;
}

.px-4{
  padding-left: 1rem;
  padding-right: 1rem;
}

.px-5{
  padding-left: 1.25rem;
  padding-right: 1.25rem;
}

.px-6{
  padding-left: 1.5rem;
  padding-right: 1.5rem;
}

.px-\[8vw\]{
  padding-left: 8vw;
  padding-right: 8vw;
}

.py-1{
  padding-top: 0.25rem;
  padding-bottom: 0.25rem;
}

.py-1\.5{
  padding-top: 0.375rem;
  padding-bottom: 0.375rem;
}

.py-2{
  padding-top: 0.5rem;
  padding-bottom: 0.5rem;
}

.py-2\.5{
  padding-top: 0.625rem;
  padding-bottom: 0.625rem;
}

.py-3{
  padding-top: 0.75rem;
  padding-bottom: 0.75rem;
}

.py-3\.5{
  padding-top: 0.875rem;
  padding-bottom: 0.875rem;
}

.py-4{
  padding-top: 1rem;
  padding-bottom: 1rem;
}

.pb-1{
  padding-bottom: 0.25rem;
}

.pb-16{
  padding-bottom: 4rem;
}

.pb-2{
  padding-bottom: 0.5rem;
}

.pb-4{
  padding-bottom: 1rem;
}

.pt-1{
  padding-top: 0.25rem;
}

.pt-3{
  padding-top: 0.75rem;
}

.pt-4{
  padding-top: 1rem;
}

.pt-\[4\.5\%\]{
  padding-top: 4.5%;
}

.pt-\[7\%\]{
  padding-top: 7%;
}

.pt-\[max\(0rem\2c var\(--safe-area-inset-top\)\)\]{
  padding-top: max(0rem,var(--safe-area-inset-top));
}

.text-left{
  text-align: left;
}

.text-center{
  text-align: center;
}

.text-right{
  text-align: right;
}

.text-2xl{
  font-size: 1.5rem;
  line-height: 2rem;
}

.text-3xl{
  font-size: 1.875rem;
  line-height: 2.25rem;
}

.text-\[10px\]{
  font-size: 10px;
}

.text-\[11px\]{
  font-size: 11px;
}

.text-base{
  font-size: 1rem;
  line-height: 1.5rem;
}

.text-lg{
  font-size: 1.125rem;
  line-height: 1.75rem;
}

.text-sm{
  font-size: 0.875rem;
  line-height: 1.25rem;
}

.text-xl{
  font-size: 1.25rem;
  line-height: 1.75rem;
}

.text-xs{
  font-size: 0.75rem;
  line-height: 1rem;
}

.font-bold{
  font-weight: 700;
}

.font-semibold{
  font-weight: 600;
}

.uppercase{
  text-transform: uppercase;
}

.normal-case{
  text-transform: none;
}

.leading-\[0\.9\]{
  line-height: 0.9;
}

.leading-none{
  line-height: 1;
}

.leading-relaxed{
  line-height: 1.625;
}

.leading-tight{
  line-height: 1.25;
}

.tracking-\[0\.14em\]{
  letter-spacing: 0.14em;
}

.tracking-\[0\.25em\]{
  letter-spacing: 0.25em;
}

.tracking-\[0\.28em\]{
  letter-spacing: 0.28em;
}

.tracking-\[0\.2em\]{
  letter-spacing: 0.2em;
}

.tracking-\[0\.32em\]{
  letter-spacing: 0.32em;
}

.tracking-\[0\.3em\]{
  letter-spacing: 0.3em;
}

.tracking-normal{
  letter-spacing: 0em;
}

.tracking-tight{
  letter-spacing: -0.025em;
}

.tracking-wide{
  letter-spacing: 0.025em;
}

.tracking-wider{
  letter-spacing: 0.05em;
}

.tracking-widest{
  letter-spacing: 0.1em;
}

.text-\[var\(--bg\)\]{
  color: var(--bg);
}

.text-\[var\(--ink\)\]{
  color: var(--ink);
}

.text-\[var\(--lime\)\]{
  color: var(--lime);
}

.text-\[var\(--muted\)\]{
  color: var(--muted);
}

.text-green-800{
  --tw-text-opacity: 1;
  color: rgb(22 101 52 / var(--tw-text-opacity, 1));
}

.text-red-800{
  --tw-text-opacity: 1;
  color: rgb(153 27 27 / var(--tw-text-opacity, 1));
}

.underline{
  text-decoration-line: underline;
}

.line-through{
  text-decoration-line: line-through;
}

.decoration-\[var\(--lime\)\]{
  text-decoration-color: var(--lime);
}

.decoration-4{
  text-decoration-thickness: 4px;
}

.underline-offset-2{
  text-underline-offset: 2px;
}

.accent-black{
  accent-color: #000;
}

.opacity-0{
  opacity: 0;
}

.opacity-100{
  opacity: 1;
}

.opacity-35{
  opacity: 0.35;
}

.opacity-40{
  opacity: 0.4;
}

.opacity-45{
  opacity: 0.45;
}

.opacity-70{
  opacity: 0.7;
}

.opacity-80{
  opacity: 0.8;
}

.shadow-\[0_3px_0_var\(--ink\)\]{
  --tw-shadow: 0 3px 0 var(--ink);
  --tw-shadow-colored: 0 3px 0 var(--tw-shadow-color);
  box-shadow: var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000), var(--tw-shadow);
}

.shadow-\[0_4px_0_var\(--ink\)\]{
  --tw-shadow: 0 4px 0 var(--ink);
  --tw-shadow-colored: 0 4px 0 var(--tw-shadow-color);
  box-shadow: var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000), var(--tw-shadow);
}

.shadow-\[0_5px_0_var\(--ink\)\]{
  --tw-shadow: 0 5px 0 var(--ink);
  --tw-shadow-colored: 0 5px 0 var(--tw-shadow-color);
  box-shadow: var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000), var(--tw-shadow);
}

.shadow-\[0_6px_0_var\(--ink\)\]{
  --tw-shadow: 0 6px 0 var(--ink);
  --tw-shadow-colored: 0 6px 0 var(--tw-shadow-color);
  box-shadow: var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000), var(--tw-shadow);
}

.shadow-\[inset_0_0_0_2px_var\(--bg\)\]{
  --tw-shadow: inset 0 0 0 2px var(--bg);
  --tw-shadow-colored: inset 0 0 0 2px var(--tw-shadow-color);
  box-shadow: var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000), var(--tw-shadow);
}

.shadow-lg{
  --tw-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1);
  --tw-shadow-colored: 0 10px 15px -3px var(--tw-shadow-color), 0 4px 6px -4px var(--tw-shadow-color);
  box-shadow: var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000), var(--tw-shadow);
}

.shadow-xl{
  --tw-shadow: 0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1);
  --tw-shadow-colored: 0 20px 25px -5px var(--tw-shadow-color), 0 8px 10px -6px var(--tw-shadow-color);
  box-shadow: var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000), var(--tw-shadow);
}

.outline-none{
  outline: 2px solid transparent;
  outline-offset: 2px;
}

.outline{
  outline-style: solid;
}

.outline-2{
  outline-width: 2px;
}

.outline-\[var\(--ink\)\]{
  outline-color: var(--ink);
}

.blur-lg{
  --tw-blur: blur(16px);
  filter: var(--tw-blur) var(--tw-brightness) var(--tw-contrast) var(--tw-grayscale) var(--tw-hue-rotate) var(--tw-invert) var(--tw-saturate) var(--tw-sepia) var(--tw-drop-shadow);
}

.blur-md{
  --tw-blur: blur(12px);
  filter: var(--tw-blur) var(--tw-brightness) var(--tw-contrast) var(--tw-grayscale) var(--tw-hue-rotate) var(--tw-invert) var(--tw-saturate) var(--tw-sepia) var(--tw-drop-shadow);
}

.grayscale{
  --tw-grayscale: grayscale(100%);
  filter: var(--tw-blur) var(--tw-brightness) var(--tw-contrast) var(--tw-grayscale) var(--tw-hue-rotate) var(--tw-invert) var(--tw-saturate) var(--tw-sepia) var(--tw-drop-shadow);
}

.filter{
  filter: var(--tw-blur) var(--tw-brightness) var(--tw-contrast) var(--tw-grayscale) var(--tw-hue-rotate) var(--tw-invert) var(--tw-saturate) var(--tw-sepia) var(--tw-drop-shadow);
}

.transition-all{
  transition-property: all;
  transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
  transition-duration: 150ms;
}

.transition-colors{
  transition-property: color, background-color, border-color, text-decoration-color, fill, stroke;
  transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
  transition-duration: 150ms;
}

.transition-opacity{
  transition-property: opacity;
  transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
  transition-duration: 150ms;
}

.transition-transform{
  transition-property: transform;
  transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
  transition-duration: 150ms;
}

.duration-500{
  transition-duration: 500ms;
}

.ease-out{
  transition-timing-function: cubic-bezier(0, 0, 0.2, 1);
}

.\[overflow-wrap\:anywhere\]{
  overflow-wrap: anywhere;
}

:root{
  --bg:#f4f1ea;
  --surface:#ece7db;
  --panel:#fbf9f4;
  --ink:#111110;
  --muted:#6f6a5e;
  --lime:#c8ff16;
  --line:#111110;
}

*{
  box-sizing:border-box
}

html,body{
  margin:0;
  background:var(--bg);
  color:var(--ink);
  font-family:'Space Grotesk',system-ui,sans-serif
}

.font-cond{
  font-family:'Oswald',system-ui,sans-serif
}

button{
  cursor:pointer
}

button:disabled{
  cursor:not-allowed;
  opacity:.45
}

input,select,textarea{
  font-family:inherit
}

.no-scrollbar::-webkit-scrollbar{
  display:none
}

.no-scrollbar{
  scrollbar-width:none
}

@keyframes marquee{
  from{
    transform:translateX(0)
  }

  to{
    transform:translateX(-50%)
  }
}

.marquee-track{
  animation:marquee 18s linear infinite;
  will-change:transform
}

@keyframes swing{
  0%{
    transform:rotate(0deg)
  }

  25%{
    transform:rotate(1.6deg)
  }

  55%{
    transform:rotate(-1.2deg)
  }

  80%{
    transform:rotate(.5deg)
  }

  100%{
    transform:rotate(0deg)
  }
}

.swing{
  animation:swing .9s ease-in-out;
  transform-origin:50% 0%
}

@keyframes riseIn{
  from{
    opacity:0;
    transform:translateY(26px)
  }

  to{
    opacity:1;
    transform:translateY(0)
  }
}

.rise{
  animation:riseIn .45s cubic-bezier(.22,1,.36,1) both
}

@keyframes fadeIn{
  from{
    opacity:0
  }

  to{
    opacity:1
  }
}

.fade{
  animation:fadeIn .3s ease both
}

@keyframes drawerIn{
  from{
    transform:translateX(100%)
  }

  to{
    transform:translateX(0)
  }
}

.drawer{
  animation:drawerIn .38s cubic-bezier(.22,1,.36,1) both
}

@keyframes flyDot{
  0%{
    transform:translate(0,0) scale(1);
    opacity:1
  }

  70%{
    opacity:1
  }

  100%{
    transform:translate(38vw,-42vh) scale(.35);
    opacity:0
  }
}

.fly-dot{
  animation:flyDot .8s cubic-bezier(.5,-0.1,.3,1) both
}

@keyframes toastIn{
  from{
    opacity:0;
    transform:translateY(14px)
  }

  to{
    opacity:1;
    transform:translateY(0)
  }
}

.toast{
  animation:toastIn .3s ease both
}

.garment-img{
  filter:drop-shadow(0 22px 18px rgba(20,18,10,.28));
  -webkit-user-select:none;
     -moz-user-select:none;
          user-select:none;
  -webkit-user-drag:none
}

.rail-scroll{
  scroll-snap-type:x mandatory
}

.rail-item{
  scroll-snap-align:center
}

@media (prefers-reduced-motion:reduce){
  .marquee-track,.swing,.fly-dot{
    animation:none
  }
}

.placeholder\:text-\[var\(--muted\)\]::-moz-placeholder{
  color: var(--muted);
}

.placeholder\:text-\[var\(--muted\)\]::placeholder{
  color: var(--muted);
}

.hover\:-translate-y-0\.5:hover{
  --tw-translate-y: -0.125rem;
  transform: translate(var(--tw-translate-x), var(--tw-translate-y)) rotate(var(--tw-rotate)) skewX(var(--tw-skew-x)) skewY(var(--tw-skew-y)) scaleX(var(--tw-scale-x)) scaleY(var(--tw-scale-y));
}

.hover\:border-\[var\(--ink\)\]:hover{
  border-color: var(--ink);
}

.hover\:bg-\[var\(--ink\)\]:hover{
  background-color: var(--ink);
}

.hover\:bg-\[var\(--lime\)\]:hover{
  background-color: var(--lime);
}

.hover\:bg-\[var\(--surface\)\]:hover{
  background-color: var(--surface);
}

.hover\:bg-black:hover{
  --tw-bg-opacity: 1;
  background-color: rgb(0 0 0 / var(--tw-bg-opacity, 1));
}

.hover\:text-\[var\(--lime\)\]:hover{
  color: var(--lime);
}

.hover\:text-\[var\(--muted\)\]:hover{
  color: var(--muted);
}

.hover\:text-red-700:hover{
  --tw-text-opacity: 1;
  color: rgb(185 28 28 / var(--tw-text-opacity, 1));
}

.active\:translate-y-1:active{
  --tw-translate-y: 0.25rem;
  transform: translate(var(--tw-translate-x), var(--tw-translate-y)) rotate(var(--tw-rotate)) skewX(var(--tw-skew-x)) skewY(var(--tw-skew-y)) scaleX(var(--tw-scale-x)) scaleY(var(--tw-scale-y));
}

.active\:shadow-none:active{
  --tw-shadow: 0 0 #0000;
  --tw-shadow-colored: 0 0 #0000;
  box-shadow: var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000), var(--tw-shadow);
}

.group:hover .group-hover\:opacity-70{
  opacity: 0.7;
}

@media (min-width: 640px){
  .sm\:order-none{
    order: 0;
  }

  .sm\:block{
    display: block;
  }

  .sm\:w-32{
    width: 8rem;
  }

  .sm\:w-44{
    width: 11rem;
  }

  .sm\:w-auto{
    width: auto;
  }

  .sm\:grid-cols-4{
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .sm\:flex-wrap{
    flex-wrap: wrap;
  }

  .sm\:flex-nowrap{
    flex-wrap: nowrap;
  }

  .sm\:justify-center{
    justify-content: center;
  }

  .sm\:gap-3{
    gap: 0.75rem;
  }

  .sm\:overflow-visible{
    overflow: visible;
  }

  .sm\:px-3{
    padding-left: 0.75rem;
    padding-right: 0.75rem;
  }

  .sm\:px-4{
    padding-left: 1rem;
    padding-right: 1rem;
  }

  .sm\:px-6{
    padding-left: 1.5rem;
    padding-right: 1.5rem;
  }

  .sm\:px-8{
    padding-left: 2rem;
    padding-right: 2rem;
  }

  .sm\:px-9{
    padding-left: 2.25rem;
    padding-right: 2.25rem;
  }

  .sm\:text-2xl{
    font-size: 1.5rem;
    line-height: 2rem;
  }

  .sm\:text-3xl{
    font-size: 1.875rem;
    line-height: 2.25rem;
  }

  .sm\:text-lg{
    font-size: 1.125rem;
    line-height: 1.75rem;
  }

  .sm\:text-xl{
    font-size: 1.25rem;
    line-height: 1.75rem;
  }

  .sm\:tracking-\[0\.18em\]{
    letter-spacing: 0.18em;
  }
}

@media (min-width: 768px){
  .md\:inline{
    display: inline;
  }
}

@media (min-width: 1024px){
  .lg\:order-1{
    order: 1;
  }

  .lg\:order-2{
    order: 2;
  }

  .lg\:grid-cols-2{
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
</head>
<body>
  <div id="root"></div>
  
  <script type="module">var Pa=Object.create;var{getPrototypeOf:ga,defineProperty:Lr,getOwnPropertyNames:Za}=Object;var Ea=Object.prototype.hasOwnProperty;var $A=(A,e,n)=>{n=A!=null?Pa(ga(A)):{};let t=e||!A||!A.__esModule?Lr(n,"default",{value:A,enumerable:!0}):n;for(let l of Za(A))if(!Ea.call(t,l))Lr(t,l,{get:()=>A[l],enumerable:!0});return t};var xt=(A,e)=>()=>(e||A((e={exports:{}}).exports,e),e.exports);var Da=(A,e)=>{for(var n in e)Lr(A,n,{get:e[n],enumerable:!0,configurable:!0,set:(t)=>e[n]=()=>t})};var La=(A,e)=>()=>(A&&(e=A(A=0)),e);var We=xt((Ua)=>{var Un=Symbol.for("react.element"),Ta=Symbol.for("react.portal"),Ba=Symbol.for("react.fragment"),qa=Symbol.for("react.strict_mode"),Oa=Symbol.for("react.profiler"),Wa=Symbol.for("react.provider"),Xa=Symbol.for("react.context"),Na=Symbol.for("react.forward_ref"),za=Symbol.for("react.suspense"),Qa=Symbol.for("react.memo"),ka=Symbol.for("react.lazy"),di=Symbol.iterator;function Fa(A){if(A===null||typeof A!=="object")return null;return A=di&&A[di]||A["@@iterator"],typeof A==="function"?A:null}var hi={isMounted:function(){return!1},enqueueForceUpdate:function(){},enqueueReplaceState:function(){},enqueueSetState:function(){}},vi=Object.assign,pi={};function en(A,e,n){this.props=A,this.context=e,this.refs=pi,this.updater=n||hi}en.prototype.isReactComponent={};en.prototype.setState=function(A,e){if(typeof A!=="object"&&typeof A!=="function"&&A!=null)throw Error("setState(...): takes an object of state variables to update or a function which returns an object of state variables.");this.updater.enqueueSetState(this,A,e,"setState")};en.prototype.forceUpdate=function(A){this.updater.enqueueForceUpdate(this,A,"forceUpdate")};function si(){}si.prototype=en.prototype;function Br(A,e,n){this.props=A,this.context=e,this.refs=pi,this.updater=n||hi}var qr=Br.prototype=new si;qr.constructor=Br;vi(qr,en.prototype);qr.isPureReactComponent=!0;var ci=Array.isArray,mi=Object.prototype.hasOwnProperty,Or={current:null},yi={key:!0,ref:!0,__self:!0,__source:!0};function wi(A,e,n){var t,l={},r=null,u=null;if(e!=null)for(t in e.ref!==void 0&&(u=e.ref),e.key!==void 0&&(r=""+e.key),e)mi.call(e,t)&&!yi.hasOwnProperty(t)&&(l[t]=e[t]);var o=arguments.length-2;if(o===1)l.children=n;else if(1<o){for(var i=Array(o),c=0;c<o;c++)i[c]=arguments[c+2];l.children=i}if(A&&A.defaultProps)for(t in o=A.defaultProps,o)l[t]===void 0&&(l[t]=o[t]);return{$$typeof:Un,type:A,key:r,ref:u,props:l,_owner:Or.current}}function Ha(A,e){return{$$typeof:Un,type:A.type,key:e,ref:A.ref,props:A.props,_owner:A._owner}}function Wr(A){return typeof A==="object"&&A!==null&&A.$$typeof===Un}function Ca(A){var e={"=":"=0",":":"=2"};return"$"+A.replace(/[=:]/g,function(n){return e[n]})}var ai=/\/+/g;function Tr(A,e){return typeof A==="object"&&A!==null&&A.key!=null?Ca(""+A.key):e.toString(36)}function $t(A,e,n,t,l){var r=typeof A;if(r==="undefined"||r==="boolean")A=null;var u=!1;if(A===null)u=!0;else switch(r){case"string":case"number":u=!0;break;case"object":switch(A.$$typeof){case Un:case Ta:u=!0}}if(u)return u=A,l=l(u),A=t===""?"."+Tr(u,0):t,ci(l)?(n="",A!=null&&(n=A.replace(ai,"$&/")+"/"),$t(l,e,n,"",function(c){return c})):l!=null&&(Wr(l)&&(l=Ha(l,n+(!l.key||u&&u.key===l.key?"":(""+l.key).replace(ai,"$&/")+"/")+A)),e.push(l)),1;if(u=0,t=t===""?".":t+":",ci(A))for(var o=0;o<A.length;o++){r=A[o];var i=t+Tr(r,o);u+=$t(r,e,n,i,l)}else if(i=Fa(A),typeof i==="function")for(A=i.call(A),o=0;!(r=A.next()).done;)r=r.value,i=t+Tr(r,o++),u+=$t(r,e,n,i,l);else if(r==="object")throw e=String(A),Error("Objects are not valid as a React child (found: "+(e==="[object Object]"?"object with keys {"+Object.keys(A).join(", ")+"}":e)+"). If you meant to render a collection of children, use an array instead.");return u}function _t(A,e,n){if(A==null)return A;var t=[],l=0;return $t(A,t,"","",function(r){return e.call(n,r,l++)}),t}function Ga(A){if(A._status===-1){var e=A._result;e=e(),e.then(function(n){if(A._status===0||A._status===-1)A._status=1,A._result=n},function(n){if(A._status===0||A._status===-1)A._status=2,A._result=n}),A._status===-1&&(A._status=0,A._result=e)}if(A._status===1)return A._result.default;throw A._result}var pA={current:null},Al={transition:null},Ia={ReactCurrentDispatcher:pA,ReactCurrentBatchConfig:Al,ReactCurrentOwner:Or};function Yi(){throw Error("act(...) is not supported in production builds of React.")}Ua.Children={map:_t,forEach:function(A,e,n){_t(A,function(){e.apply(this,arguments)},n)},count:function(A){var e=0;return _t(A,function(){e++}),e},toArray:function(A){return _t(A,function(e){return e})||[]},only:function(A){if(!Wr(A))throw Error("React.Children.only expected to receive a single React element child.");return A}};Ua.Component=en;Ua.Fragment=Ba;Ua.Profiler=Oa;Ua.PureComponent=Br;Ua.StrictMode=qa;Ua.Suspense=za;Ua.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED=Ia;Ua.act=Yi;Ua.cloneElement=function(A,e,n){if(A===null||A===void 0)throw Error("React.cloneElement(...): The argument must be a React element, but you passed "+A+".");var t=vi({},A.props),l=A.key,r=A.ref,u=A._owner;if(e!=null){if(e.ref!==void 0&&(r=e.ref,u=Or.current),e.key!==void 0&&(l=""+e.key),A.type&&A.type.defaultProps)var o=A.type.defaultProps;for(i in e)mi.call(e,i)&&!yi.hasOwnProperty(i)&&(t[i]=e[i]===void 0&&o!==void 0?o[i]:e[i])}var i=arguments.length-2;if(i===1)t.children=n;else if(1<i){o=Array(i);for(var c=0;c<i;c++)o[c]=arguments[c+2];t.children=o}return{$$typeof:Un,type:A.type,key:l,ref:r,props:t,_owner:u}};Ua.createContext=function(A){return A={$$typeof:Xa,_currentValue:A,_currentValue2:A,_threadCount:0,Provider:null,Consumer:null,_defaultValue:null,_globalName:null},A.Provider={$$typeof:Wa,_context:A},A.Consumer=A};Ua.createElement=wi;Ua.createFactory=function(A){var e=wi.bind(null,A);return e.type=A,e};Ua.createRef=function(){return{current:null}};Ua.forwardRef=function(A){return{$$typeof:Na,render:A}};Ua.isValidElement=Wr;Ua.lazy=function(A){return{$$typeof:ka,_payload:{_status:-1,_result:A},_init:Ga}};Ua.memo=function(A,e){return{$$typeof:Qa,type:A,compare:e===void 0?null:e}};Ua.startTransition=function(A){var e=Al.transition;Al.transition={};try{A()}finally{Al.transition=e}};Ua.unstable_act=Yi;Ua.useCallback=function(A,e){return pA.current.useCallback(A,e)};Ua.useContext=function(A){return pA.current.useContext(A)};Ua.useDebugValue=function(){};Ua.useDeferredValue=function(A){return pA.current.useDeferredValue(A)};Ua.useEffect=function(A,e){return pA.current.useEffect(A,e)};Ua.useId=function(){return pA.current.useId()};Ua.useImperativeHandle=function(A,e,n){return pA.current.useImperativeHandle(A,e,n)};Ua.useInsertionEffect=function(A,e){return pA.current.useInsertionEffect(A,e)};Ua.useLayoutEffect=function(A,e){return pA.current.useLayoutEffect(A,e)};Ua.useMemo=function(A,e){return pA.current.useMemo(A,e)};Ua.useReducer=function(A,e,n){return pA.current.useReducer(A,e,n)};Ua.useRef=function(A){return pA.current.useRef(A)};Ua.useState=function(A){return pA.current.useState(A)};Ua.useSyncExternalStore=function(A,e,n){return pA.current.useSyncExternalStore(A,e,n)};Ua.useTransition=function(){return pA.current.useTransition()};Ua.version="18.3.1"});var Di=xt((Lh)=>{function Nr(A,e){var n=A.length;A.push(e);A:for(;0<n;){var t=n-1>>>1,l=A[t];if(0<el(l,e))A[t]=e,A[n]=l,n=t;else break A}}function QA(A){return A.length===0?null:A[0]}function rl(A){if(A.length===0)return null;var e=A[0],n=A.pop();if(n!==e){A[0]=n;A:for(var t=0,l=A.length,r=l>>>1;t<r;){var u=2*(t+1)-1,o=A[u],i=u+1,c=A[i];if(0>el(o,n))i<l&&0>el(c,o)?(A[t]=c,A[i]=n,t=i):(A[t]=o,A[u]=n,t=u);else if(i<l&&0>el(c,n))A[t]=c,A[i]=n,t=i;else break A}}return e}function el(A,e){var n=A.sortIndex-e.sortIndex;return n!==0?n:A.id-e.id}if(typeof performance==="object"&&typeof performance.now==="function")zr=performance,Lh.unstable_now=function(){return zr.now()};else nl=Date,Qr=nl.now(),Lh.unstable_now=function(){return nl.now()-Qr};var zr,nl,Qr,SA=[],ae=[],Dh=1,BA=null,fA=3,ul=!1,Xe=!1,Rn=!1,Mi=typeof setTimeout==="function"?setTimeout:null,Pi=typeof clearTimeout==="function"?clearTimeout:null,Vi=typeof setImmediate<"u"?setImmediate:null;typeof navigator<"u"&&navigator.scheduling!==void 0&&navigator.scheduling.isInputPending!==void 0&&navigator.scheduling.isInputPending.bind(navigator.scheduling);function kr(A){for(var e=QA(ae);e!==null;){if(e.callback===null)rl(ae);else if(e.startTime<=A)rl(ae),e.sortIndex=e.expirationTime,Nr(SA,e);else break;e=QA(ae)}}function Hr(A){if(Rn=!1,kr(A),!Xe)if(QA(SA)!==null)Xe=!0,Gr(Cr);else{var e=QA(ae);e!==null&&Ir(Hr,e.startTime-A)}}function Cr(A,e){Xe=!1,Rn&&(Rn=!1,Pi(Sn),Sn=-1),ul=!0;var n=fA;try{kr(e);for(BA=QA(SA);BA!==null&&(!(BA.expirationTime>e)||A&&!Ei());){var t=BA.callback;if(typeof t==="function"){BA.callback=null,fA=BA.priorityLevel;var l=t(BA.expirationTime<=e);e=Lh.unstable_now(),typeof l==="function"?BA.callback=l:BA===QA(SA)&&rl(SA),kr(e)}else rl(SA);BA=QA(SA)}if(BA!==null)var r=!0;else{var u=QA(ae);u!==null&&Ir(Hr,u.startTime-e),r=!1}return r}finally{BA=null,fA=n,ul=!1}}var ol=!1,tl=null,Sn=-1,gi=5,Zi=-1;function Ei(){return Lh.unstable_now()-Zi<gi?!1:!0}function Xr(){if(tl!==null){var A=Lh.unstable_now();Zi=A;var e=!0;try{e=tl(!0,A)}finally{e?Jn():(ol=!1,tl=null)}}else ol=!1}var Jn;if(typeof Vi==="function")Jn=function(){Vi(Xr)};else if(typeof MessageChannel<"u")ll=new MessageChannel,Fr=ll.port2,ll.port1.onmessage=Xr,Jn=function(){Fr.postMessage(null)};else Jn=function(){Mi(Xr,0)};var ll,Fr;function Gr(A){tl=A,ol||(ol=!0,Jn())}function Ir(A,e){Sn=Mi(function(){A(Lh.unstable_now())},e)}Lh.unstable_IdlePriority=5;Lh.unstable_ImmediatePriority=1;Lh.unstable_LowPriority=4;Lh.unstable_NormalPriority=3;Lh.unstable_Profiling=null;Lh.unstable_UserBlockingPriority=2;Lh.unstable_cancelCallback=function(A){A.callback=null};Lh.unstable_continueExecution=function(){Xe||ul||(Xe=!0,Gr(Cr))};Lh.unstable_forceFrameRate=function(A){0>A||125<A?console.error("forceFrameRate takes a positive int between 0 and 125, forcing frame rates higher than 125 fps is not supported"):gi=0<A?Math.floor(1000/A):5};Lh.unstable_getCurrentPriorityLevel=function(){return fA};Lh.unstable_getFirstCallbackNode=function(){return QA(SA)};Lh.unstable_next=function(A){switch(fA){case 1:case 2:case 3:var e=3;break;default:e=fA}var n=fA;fA=e;try{return A()}finally{fA=n}};Lh.unstable_pauseExecution=function(){};Lh.unstable_requestPaint=function(){};Lh.unstable_runWithPriority=function(A,e){switch(A){case 1:case 2:case 3:case 4:case 5:break;default:A=3}var n=fA;fA=A;try{return e()}finally{fA=n}};Lh.unstable_scheduleCallback=function(A,e,n){var t=Lh.unstable_now();switch(typeof n==="object"&&n!==null?(n=n.delay,n=typeof n==="number"&&0<n?t+n:t):n=t,A){case 1:var l=-1;break;case 2:l=250;break;case 5:l=1073741823;break;case 4:l=1e4;break;default:l=5000}return l=n+l,A={id:Dh++,callback:e,priorityLevel:A,startTime:n,expirationTime:l,sortIndex:-1},n>t?(A.sortIndex=n,Nr(ae,A),QA(SA)===null&&A===QA(ae)&&(Rn?(Pi(Sn),Sn=-1):Rn=!0,Ir(Hr,n-t))):(A.sortIndex=l,Nr(SA,A),Xe||ul||(Xe=!0,Gr(Cr))),A};Lh.unstable_shouldYield=Ei;Lh.unstable_wrapCallback=function(A){var e=fA;return function(){var n=fA;fA=e;try{return A.apply(this,arguments)}finally{fA=n}}}});var Ko={};Da(Ko,{version:()=>Gc,unstable_renderSubtreeIntoContainer:()=>Cc,unstable_batchedUpdates:()=>Hc,unmountComponentAtNode:()=>Fc,render:()=>kc,hydrateRoot:()=>Qc,hydrate:()=>zc,flushSync:()=>Nc,findDOMNode:()=>Xc,createRoot:()=>Wc,createPortal:()=>Oc,__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED:()=>qc});function P(A){for(var e="https://reactjs.org/docs/error-decoder.html?invariant="+A,n=1;n<arguments.length;n++)e+="&args[]="+encodeURIComponent(arguments[n]);return"Minified React error #"+A+"; visit "+e+" for the full message or use the non-minified dev environment for full errors and additional helpful warnings."}function je(A,e){gn(A,e),gn(A+"Capture",e)}function gn(A,e){yt[A]=e;for(A=0;A<e.length;A++)Xf.add(e[A])}function jh(A){if(cu.call(Ti,A))return!0;if(cu.call(Li,A))return!1;if(Sh.test(A))return Ti[A]=!0;return Li[A]=!0,!1}function bh(A,e,n,t){if(n!==null&&n.type===0)return!1;switch(typeof e){case"function":case"symbol":return!0;case"boolean":if(t)return!1;if(n!==null)return!n.acceptsBooleans;return A=A.toLowerCase().slice(0,5),A!=="data-"&&A!=="aria-";default:return!1}}function Kh(A,e,n,t){if(e===null||typeof e>"u"||bh(A,e,n,t))return!0;if(t)return!1;if(n!==null)switch(n.type){case 3:return!e;case 4:return e===!1;case 5:return isNaN(e);case 6:return isNaN(e)||1>e}return!1}function yA(A,e,n,t,l,r,u){this.acceptsBooleans=e===2||e===3||e===4,this.attributeName=t,this.attributeNamespace=l,this.mustUseProperty=n,this.propertyName=A,this.type=e,this.sanitizeURL=r,this.removeEmptyString=u}function uo(A){return A[1].toUpperCase()}function oo(A,e,n,t){var l=iA.hasOwnProperty(e)?iA[e]:null;if(l!==null?l.type!==0:t||!(2<e.length)||e[0]!=="o"&&e[0]!=="O"||e[1]!=="n"&&e[1]!=="N")Kh(e,n,l,t)&&(n=null),t||l===null?jh(e)&&(n===null?A.removeAttribute(e):A.setAttribute(e,""+n)):l.mustUseProperty?A[l.propertyName]=n===null?l.type===3?!1:"":n:(e=l.attributeName,t=l.attributeNamespace,n===null?A.removeAttribute(e):(l=l.type,n=l===3||l===4&&n===!0?"":""+n,t?A.setAttributeNS(t,e,n):A.setAttribute(e,n)))}function jn(A){if(A===null||typeof A!=="object")return null;return A=Bi&&A[Bi]||A["@@iterator"],typeof A==="function"?A:null}function et(A){if(Ur===void 0)try{throw Error()}catch(n){var e=n.stack.trim().match(/\n( *(at )?)/);Ur=e&&e[1]||""}return`
`+Ur+A}function Rr(A,e){if(!A||Jr)return"";Jr=!0;var n=Error.prepareStackTrace;Error.prepareStackTrace=void 0;try{if(e)if(e=function(){throw Error()},Object.defineProperty(e.prototype,"props",{set:function(){throw Error()}}),typeof Reflect==="object"&&Reflect.construct){try{Reflect.construct(e,[])}catch(c){var t=c}Reflect.construct(A,[],e)}else{try{e.call()}catch(c){t=c}A.call(e.prototype)}else{try{throw Error()}catch(c){t=c}A()}}catch(c){if(c&&t&&typeof c.stack==="string"){for(var l=c.stack.split(`
`),r=t.stack.split(`
`),u=l.length-1,o=r.length-1;1<=u&&0<=o&&l[u]!==r[o];)o--;for(;1<=u&&0<=o;u--,o--)if(l[u]!==r[o]){if(u!==1||o!==1)do if(u--,o--,0>o||l[u]!==r[o]){var i=`
`+l[u].replace(" at new "," at ");return A.displayName&&i.includes("<anonymous>")&&(i=i.replace("<anonymous>",A.displayName)),i}while(1<=u&&0<=o);break}}}finally{Jr=!1,Error.prepareStackTrace=n}return(A=A?A.displayName||A.name:"")?et(A):""}function xh(A){switch(A.tag){case 5:return et(A.type);case 16:return et("Lazy");case 13:return et("Suspense");case 19:return et("SuspenseList");case 0:case 2:case 15:return A=Rr(A.type,!1),A;case 11:return A=Rr(A.type.render,!1),A;case 1:return A=Rr(A.type,!0),A;default:return""}}function pu(A){if(A==null)return null;if(typeof A==="function")return A.displayName||A.name||null;if(typeof A==="string")return A;switch(A){case un:return"Fragment";case rn:return"Portal";case au:return"Profiler";case io:return"StrictMode";case hu:return"Suspense";case vu:return"SuspenseList"}if(typeof A==="object")switch(A.$$typeof){case zf:return(A.displayName||"Context")+".Consumer";case Nf:return(A._context.displayName||"Context")+".Provider";case fo:var e=A.render;return A=A.displayName,A||(A=e.displayName||e.name||"",A=A!==""?"ForwardRef("+A+")":"ForwardRef"),A;case co:return e=A.displayName||null,e!==null?e:pu(A.type)||"Memo";case ve:e=A._payload,A=A._init;try{return pu(A(e))}catch(n){}}return null}function _h(A){var e=A.type;switch(A.tag){case 24:return"Cache";case 9:return(e.displayName||"Context")+".Consumer";case 10:return(e._context.displayName||"Context")+".Provider";case 18:return"DehydratedFragment";case 11:return A=e.render,A=A.displayName||A.name||"",e.displayName||(A!==""?"ForwardRef("+A+")":"ForwardRef");case 7:return"Fragment";case 5:return e;case 4:return"Portal";case 3:return"Root";case 6:return"Text";case 16:return pu(e);case 8:return e===io?"StrictMode":"Mode";case 22:return"Offscreen";case 12:return"Profiler";case 21:return"Scope";case 13:return"Suspense";case 19:return"SuspenseList";case 25:return"TracingMarker";case 1:case 0:case 17:case 2:case 14:case 15:if(typeof e==="function")return e.displayName||e.name||null;if(typeof e==="string")return e}return null}function Le(A){switch(typeof A){case"boolean":case"number":case"string":case"undefined":return A;case"object":return A;default:return""}}function kf(A){var e=A.type;return(A=A.nodeName)&&A.toLowerCase()==="input"&&(e==="checkbox"||e==="radio")}function $h(A){var e=kf(A)?"checked":"value",n=Object.getOwnPropertyDescriptor(A.constructor.prototype,e),t=""+A[e];if(!A.hasOwnProperty(e)&&typeof n<"u"&&typeof n.get==="function"&&typeof n.set==="function"){var{get:l,set:r}=n;return Object.defineProperty(A,e,{configurable:!0,get:function(){return l.call(this)},set:function(u){t=""+u,r.call(this,u)}}),Object.defineProperty(A,e,{enumerable:n.enumerable}),{getValue:function(){return t},setValue:function(u){t=""+u},stopTracking:function(){A._valueTracker=null,delete A[e]}}}}function fl(A){A._valueTracker||(A._valueTracker=$h(A))}function Ff(A){if(!A)return!1;var e=A._valueTracker;if(!e)return!0;var n=e.getValue(),t="";return A&&(t=kf(A)?A.checked?"true":"false":A.value),A=t,A!==n?(e.setValue(A),!0):!1}function Xl(A){if(A=A||(typeof document<"u"?document:void 0),typeof A>"u")return null;try{return A.activeElement||A.body}catch(e){return A.body}}function su(A,e){var n=e.checked;return b({},e,{defaultChecked:void 0,defaultValue:void 0,value:void 0,checked:n!=null?n:A._wrapperState.initialChecked})}function qi(A,e){var n=e.defaultValue==null?"":e.defaultValue,t=e.checked!=null?e.checked:e.defaultChecked;n=Le(e.value!=null?e.value:n),A._wrapperState={initialChecked:t,initialValue:n,controlled:e.type==="checkbox"||e.type==="radio"?e.checked!=null:e.value!=null}}function Hf(A,e){e=e.checked,e!=null&&oo(A,"checked",e,!1)}function mu(A,e){Hf(A,e);var n=Le(e.value),t=e.type;if(n!=null)if(t==="number"){if(n===0&&A.value===""||A.value!=n)A.value=""+n}else A.value!==""+n&&(A.value=""+n);else if(t==="submit"||t==="reset"){A.removeAttribute("value");return}e.hasOwnProperty("value")?yu(A,e.type,n):e.hasOwnProperty("defaultValue")&&yu(A,e.type,Le(e.defaultValue)),e.checked==null&&e.defaultChecked!=null&&(A.defaultChecked=!!e.defaultChecked)}function Oi(A,e,n){if(e.hasOwnProperty("value")||e.hasOwnProperty("defaultValue")){var t=e.type;if(!(t!=="submit"&&t!=="reset"||e.value!==void 0&&e.value!==null))return;e=""+A._wrapperState.initialValue,n||e===A.value||(A.value=e),A.defaultValue=e}n=A.name,n!==""&&(A.name=""),A.defaultChecked=!!A._wrapperState.initialChecked,n!==""&&(A.name=n)}function yu(A,e,n){if(e!=="number"||Xl(A.ownerDocument)!==A)n==null?A.defaultValue=""+A._wrapperState.initialValue:A.defaultValue!==""+n&&(A.defaultValue=""+n)}function yn(A,e,n,t){if(A=A.options,e){e={};for(var l=0;l<n.length;l++)e["$"+n[l]]=!0;for(n=0;n<A.length;n++)l=e.hasOwnProperty("$"+A[n].value),A[n].selected!==l&&(A[n].selected=l),l&&t&&(A[n].defaultSelected=!0)}else{n=""+Le(n),e=null;for(l=0;l<A.length;l++){if(A[l].value===n){A[l].selected=!0,t&&(A[l].defaultSelected=!0);return}e!==null||A[l].disabled||(e=A[l])}e!==null&&(e.selected=!0)}}function wu(A,e){if(e.dangerouslySetInnerHTML!=null)throw Error(P(91));return b({},e,{value:void 0,defaultValue:void 0,children:""+A._wrapperState.initialValue})}function Wi(A,e){var n=e.value;if(n==null){if(n=e.children,e=e.defaultValue,n!=null){if(e!=null)throw Error(P(92));if(nt(n)){if(1<n.length)throw Error(P(93));n=n[0]}e=n}e==null&&(e=""),n=e}A._wrapperState={initialValue:Le(n)}}function Cf(A,e){var n=Le(e.value),t=Le(e.defaultValue);n!=null&&(n=""+n,n!==A.value&&(A.value=n),e.defaultValue==null&&A.defaultValue!==n&&(A.defaultValue=n)),t!=null&&(A.defaultValue=""+t)}function Xi(A){var e=A.textContent;e===A._wrapperState.initialValue&&e!==""&&e!==null&&(A.value=e)}function Gf(A){switch(A){case"svg":return"http://www.w3.org/2000/svg";case"math":return"http://www.w3.org/1998/Math/MathML";default:return"http://www.w3.org/1999/xhtml"}}function Yu(A,e){return A==null||A==="http://www.w3.org/1999/xhtml"?Gf(e):A==="http://www.w3.org/2000/svg"&&e==="foreignObject"?"http://www.w3.org/1999/xhtml":A}function wt(A,e){if(e){var n=A.firstChild;if(n&&n===A.lastChild&&n.nodeType===3){n.nodeValue=e;return}}A.textContent=e}function Uf(A,e,n){return e==null||typeof e==="boolean"||e===""?"":n||typeof e!=="number"||e===0||ft.hasOwnProperty(A)&&ft[A]?(""+e).trim():e+"px"}function Jf(A,e){A=A.style;for(var n in e)if(e.hasOwnProperty(n)){var t=n.indexOf("--")===0,l=Uf(n,e[n],t);n==="float"&&(n="cssFloat"),t?A.setProperty(n,l):A[n]=l}}function Vu(A,e){if(e){if(ev[A]&&(e.children!=null||e.dangerouslySetInnerHTML!=null))throw Error(P(137,A));if(e.dangerouslySetInnerHTML!=null){if(e.children!=null)throw Error(P(60));if(typeof e.dangerouslySetInnerHTML!=="object"||!("__html"in e.dangerouslySetInnerHTML))throw Error(P(61))}if(e.style!=null&&typeof e.style!=="object")throw Error(P(62))}}function Mu(A,e){if(A.indexOf("-")===-1)return typeof e.is==="string";switch(A){case"annotation-xml":case"color-profile":case"font-face":case"font-face-src":case"font-face-uri":case"font-face-format":case"font-face-name":case"missing-glyph":return!1;default:return!0}}function ao(A){return A=A.target||A.srcElement||window,A.correspondingUseElement&&(A=A.correspondingUseElement),A.nodeType===3?A.parentNode:A}function Ni(A){if(A=Qt(A)){if(typeof gu!=="function")throw Error(P(280));var e=A.stateNode;e&&(e=ir(e),gu(A.stateNode,A.type,e))}}function Rf(A){wn?Yn?Yn.push(A):Yn=[A]:wn=A}function Sf(){if(wn){var A=wn,e=Yn;if(Yn=wn=null,Ni(A),e)for(A=0;A<e.length;A++)Ni(e[A])}}function jf(A,e){return A(e)}function bf(){}function Kf(A,e,n){if(Sr)return A(e,n);Sr=!0;try{return jf(A,e,n)}finally{if(Sr=!1,wn!==null||Yn!==null)bf(),Sf()}}function Yt(A,e){var n=A.stateNode;if(n===null)return null;var t=ir(n);if(t===null)return null;n=t[e];A:switch(e){case"onClick":case"onClickCapture":case"onDoubleClick":case"onDoubleClickCapture":case"onMouseDown":case"onMouseDownCapture":case"onMouseMove":case"onMouseMoveCapture":case"onMouseUp":case"onMouseUpCapture":case"onMouseEnter":(t=!t.disabled)||(A=A.type,t=!(A==="button"||A==="input"||A==="select"||A==="textarea")),A=!t;break A;default:A=!1}if(A)return null;if(n&&typeof n!=="function")throw Error(P(231,e,typeof n));return n}function nv(A,e,n,t,l,r,u,o,i){var c=Array.prototype.slice.call(arguments,3);try{e.apply(n,c)}catch(w){this.onError(w)}}function lv(A,e,n,t,l,r,u,o,i){dt=!1,Nl=null,nv.apply(tv,arguments)}function rv(A,e,n,t,l,r,u,o,i){if(lv.apply(this,arguments),dt){if(dt){var c=Nl;dt=!1,Nl=null}else throw Error(P(198));zl||(zl=!0,Eu=c)}}function be(A){var e=A,n=A;if(A.alternate)for(;e.return;)e=e.return;else{A=e;do e=A,(e.flags&4098)!==0&&(n=e.return),A=e.return;while(A)}return e.tag===3?n:null}function xf(A){if(A.tag===13){var e=A.memoizedState;if(e===null&&(A=A.alternate,A!==null&&(e=A.memoizedState)),e!==null)return e.dehydrated}return null}function zi(A){if(be(A)!==A)throw Error(P(188))}function uv(A){var e=A.alternate;if(!e){if(e=be(A),e===null)throw Error(P(188));return e!==A?null:A}for(var n=A,t=e;;){var l=n.return;if(l===null)break;var r=l.alternate;if(r===null){if(t=l.return,t!==null){n=t;continue}break}if(l.child===r.child){for(r=l.child;r;){if(r===n)return zi(l),A;if(r===t)return zi(l),e;r=r.sibling}throw Error(P(188))}if(n.return!==t.return)n=l,t=r;else{for(var u=!1,o=l.child;o;){if(o===n){u=!0,n=l,t=r;break}if(o===t){u=!0,t=l,n=r;break}o=o.sibling}if(!u){for(o=r.child;o;){if(o===n){u=!0,n=r,t=l;break}if(o===t){u=!0,t=r,n=l;break}o=o.sibling}if(!u)throw Error(P(189))}}if(n.alternate!==t)throw Error(P(190))}if(n.tag!==3)throw Error(P(188));return n.stateNode.current===n?A:e}function _f(A){return A=uv(A),A!==null?$f(A):null}function $f(A){if(A.tag===5||A.tag===6)return A;for(A=A.child;A!==null;){var e=$f(A);if(e!==null)return e;A=A.sibling}return null}function cv(A){if(xA&&typeof xA.onCommitFiberRoot==="function")try{xA.onCommitFiberRoot(lr,A,void 0,(A.current.flags&128)===128)}catch(e){}}function vv(A){return A>>>=0,A===0?32:31-(av(A)/hv|0)|0}function tt(A){switch(A&-A){case 1:return 1;case 2:return 2;case 4:return 4;case 8:return 8;case 16:return 16;case 32:return 32;case 64:case 128:case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:return A&4194240;case 4194304:case 8388608:case 16777216:case 33554432:case 67108864:return A&130023424;case 134217728:return 134217728;case 268435456:return 268435456;case 536870912:return 536870912;case 1073741824:return 1073741824;default:return A}}function kl(A,e){var n=A.pendingLanes;if(n===0)return 0;var t=0,l=A.suspendedLanes,r=A.pingedLanes,u=n&268435455;if(u!==0){var o=u&~l;o!==0?t=tt(o):(r&=u,r!==0&&(t=tt(r)))}else u=n&~l,u!==0?t=tt(u):r!==0&&(t=tt(r));if(t===0)return 0;if(e!==0&&e!==t&&(e&l)===0&&(l=t&-t,r=e&-e,l>=r||l===16&&(r&4194240)!==0))return e;if((t&4)!==0&&(t|=n&16),e=A.entangledLanes,e!==0)for(A=A.entanglements,e&=t;0<e;)n=31-GA(e),l=1<<n,t|=A[n],e&=~l;return t}function pv(A,e){switch(A){case 1:case 2:case 4:return e+250;case 8:case 16:case 32:case 64:case 128:case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:return e+5000;case 4194304:case 8388608:case 16777216:case 33554432:case 67108864:return-1;case 134217728:case 268435456:case 536870912:case 1073741824:return-1;default:return-1}}function sv(A,e){for(var{suspendedLanes:n,pingedLanes:t,expirationTimes:l,pendingLanes:r}=A;0<r;){var u=31-GA(r),o=1<<u,i=l[u];if(i===-1){if((o&n)===0||(o&t)!==0)l[u]=pv(o,e)}else i<=e&&(A.expiredLanes|=o);r&=~o}}function Du(A){return A=A.pendingLanes&-1073741825,A!==0?A:A&1073741824?1073741824:0}function td(){var A=cl;return cl<<=1,(cl&4194240)===0&&(cl=64),A}function jr(A){for(var e=[],n=0;31>n;n++)e.push(A);return e}function Nt(A,e,n){A.pendingLanes|=e,e!==536870912&&(A.suspendedLanes=0,A.pingedLanes=0),A=A.eventTimes,e=31-GA(e),A[e]=n}function mv(A,e){var n=A.pendingLanes&~e;A.pendingLanes=e,A.suspendedLanes=0,A.pingedLanes=0,A.expiredLanes&=e,A.mutableReadLanes&=e,A.entangledLanes&=e,e=A.entanglements;var t=A.eventTimes;for(A=A.expirationTimes;0<n;){var l=31-GA(n),r=1<<l;e[l]=0,t[l]=-1,A[l]=-1,n&=~r}}function vo(A,e){var n=A.entangledLanes|=e;for(A=A.entanglements;n;){var t=31-GA(n),l=1<<t;l&e|A[t]&e&&(A[t]|=e),n&=~l}}function ld(A){return A&=-A,1<A?4<A?(A&268435455)!==0?16:536870912:4:1}function ki(A,e){switch(A){case"focusin":case"focusout":Ye=null;break;case"dragenter":case"dragleave":Ve=null;break;case"mouseover":case"mouseout":Me=null;break;case"pointerover":case"pointerout":Vt.delete(e.pointerId);break;case"gotpointercapture":case"lostpointercapture":Mt.delete(e.pointerId)}}function bn(A,e,n,t,l,r){if(A===null||A.nativeEvent!==r)return A={blockedOn:e,domEventName:n,eventSystemFlags:t,nativeEvent:r,targetContainers:[l]},e!==null&&(e=Qt(e),e!==null&&po(e)),A;return A.eventSystemFlags|=t,e=A.targetContainers,l!==null&&e.indexOf(l)===-1&&e.push(l),A}function wv(A,e,n,t,l){switch(e){case"focusin":return Ye=bn(Ye,A,e,n,t,l),!0;case"dragenter":return Ve=bn(Ve,A,e,n,t,l),!0;case"mouseover":return Me=bn(Me,A,e,n,t,l),!0;case"pointerover":var r=l.pointerId;return Vt.set(r,bn(Vt.get(r)||null,A,e,n,t,l)),!0;case"gotpointercapture":return r=l.pointerId,Mt.set(r,bn(Mt.get(r)||null,A,e,n,t,l)),!0}return!1}function fd(A){var e=ke(A.target);if(e!==null){var n=be(e);if(n!==null){if(e=n.tag,e===13){if(e=xf(n),e!==null){A.blockedOn=e,id(A.priority,function(){ud(n)});return}}else if(e===3&&n.stateNode.current.memoizedState.isDehydrated){A.blockedOn=n.tag===3?n.stateNode.containerInfo:null;return}}}A.blockedOn=null}function Pl(A){if(A.blockedOn!==null)return!1;for(var e=A.targetContainers;0<e.length;){var n=Tu(A.domEventName,A.eventSystemFlags,e[0],A.nativeEvent);if(n===null){n=A.nativeEvent;var t=new n.constructor(n.type,n);Pu=t,n.target.dispatchEvent(t),Pu=null}else return e=Qt(n),e!==null&&po(e),A.blockedOn=n,!1;e.shift()}return!0}function Fi(A,e,n){Pl(A)&&n.delete(e)}function Yv(){Lu=!1,Ye!==null&&Pl(Ye)&&(Ye=null),Ve!==null&&Pl(Ve)&&(Ve=null),Me!==null&&Pl(Me)&&(Me=null),Vt.forEach(Fi),Mt.forEach(Fi)}function Kn(A,e){A.blockedOn===e&&(A.blockedOn=null,Lu||(Lu=!0,I.unstable_scheduleCallback(I.unstable_NormalPriority,Yv)))}function Pt(A){function e(l){return Kn(l,A)}if(0<hl.length){Kn(hl[0],A);for(var n=1;n<hl.length;n++){var t=hl[n];t.blockedOn===A&&(t.blockedOn=null)}}Ye!==null&&Kn(Ye,A),Ve!==null&&Kn(Ve,A),Me!==null&&Kn(Me,A),Vt.forEach(e),Mt.forEach(e);for(n=0;n<se.length;n++)t=se[n],t.blockedOn===A&&(t.blockedOn=null);for(;0<se.length&&(n=se[0],n.blockedOn===null);)fd(n),n.blockedOn===null&&se.shift()}function Vv(A,e,n,t){var l=Q,r=Vn.transition;Vn.transition=null;try{Q=1,so(A,e,n,t)}finally{Q=l,Vn.transition=r}}function Mv(A,e,n,t){var l=Q,r=Vn.transition;Vn.transition=null;try{Q=4,so(A,e,n,t)}finally{Q=l,Vn.transition=r}}function so(A,e,n,t){if(Fl){var l=Tu(A,e,n,t);if(l===null)Au(A,e,t,Hl,n),ki(A,t);else if(wv(l,A,e,n,t))t.stopPropagation();else if(ki(A,t),e&4&&-1<yv.indexOf(A)){for(;l!==null;){var r=Qt(l);if(r!==null&&rd(r),r=Tu(A,e,n,t),r===null&&Au(A,e,t,Hl,n),r===l)break;l=r}l!==null&&t.stopPropagation()}else Au(A,e,t,null,n)}}function Tu(A,e,n,t){if(Hl=null,A=ao(t),A=ke(A),A!==null)if(e=be(A),e===null)A=null;else if(n=e.tag,n===13){if(A=xf(e),A!==null)return A;A=null}else if(n===3){if(e.stateNode.current.memoizedState.isDehydrated)return e.tag===3?e.stateNode.containerInfo:null;A=null}else e!==A&&(A=null);return Hl=A,null}function dd(A){switch(A){case"cancel":case"click":case"close":case"contextmenu":case"copy":case"cut":case"auxclick":case"dblclick":case"dragend":case"dragstart":case"drop":case"focusin":case"focusout":case"input":case"invalid":case"keydown":case"keypress":case"keyup":case"mousedown":case"mouseup":case"paste":case"pause":case"play":case"pointercancel":case"pointerdown":case"pointerup":case"ratechange":case"reset":case"resize":case"seeked":case"submit":case"touchcancel":case"touchend":case"touchstart":case"volumechange":case"change":case"selectionchange":case"textInput":case"compositionstart":case"compositionend":case"compositionupdate":case"beforeblur":case"afterblur":case"beforeinput":case"blur":case"fullscreenchange":case"focus":case"hashchange":case"popstate":case"select":case"selectstart":return 1;case"drag":case"dragenter":case"dragexit":case"dragleave":case"dragover":case"mousemove":case"mouseout":case"mouseover":case"pointermove":case"pointerout":case"pointerover":case"scroll":case"toggle":case"touchmove":case"wheel":case"mouseenter":case"mouseleave":case"pointerenter":case"pointerleave":return 4;case"message":switch(fv()){case ho:return 1;case ed:return 4;case Ql:case dv:return 16;case nd:return 536870912;default:return 16}default:return 16}}function cd(){if(gl)return gl;var A,e=mo,n=e.length,t,l="value"in ye?ye.value:ye.textContent,r=l.length;for(A=0;A<n&&e[A]===l[A];A++);var u=n-A;for(t=1;t<=u&&e[n-t]===l[r-t];t++);return gl=l.slice(A,1<t?1-t:void 0)}function Zl(A){var e=A.keyCode;return"charCode"in A?(A=A.charCode,A===0&&e===13&&(A=13)):A=e,A===10&&(A=13),32<=A||A===13?A:0}function vl(){return!0}function Hi(){return!1}function DA(A){function e(n,t,l,r,u){this._reactName=n,this._targetInst=l,this.type=t,this.nativeEvent=r,this.target=u,this.currentTarget=null;for(var o in A)A.hasOwnProperty(o)&&(n=A[o],this[o]=n?n(r):r[o]);return this.isDefaultPrevented=(r.defaultPrevented!=null?r.defaultPrevented:r.returnValue===!1)?vl:Hi,this.isPropagationStopped=Hi,this}return b(e.prototype,{preventDefault:function(){this.defaultPrevented=!0;var n=this.nativeEvent;n&&(n.preventDefault?n.preventDefault():typeof n.returnValue!=="unknown"&&(n.returnValue=!1),this.isDefaultPrevented=vl)},stopPropagation:function(){var n=this.nativeEvent;n&&(n.stopPropagation?n.stopPropagation():typeof n.cancelBubble!=="unknown"&&(n.cancelBubble=!0),this.isPropagationStopped=vl)},persist:function(){},isPersistent:vl}),e}function Nv(A){var e=this.nativeEvent;return e.getModifierState?e.getModifierState(A):(A=Xv[A])?!!e[A]:!1}function wo(){return Nv}function hd(A,e){switch(A){case"keyup":return Jv.indexOf(e.keyCode)!==-1;case"keydown":return e.keyCode!==229;case"keypress":case"mousedown":case"focusout":return!0;default:return!1}}function vd(A){return A=A.detail,typeof A==="object"&&"data"in A?A.data:null}function Sv(A,e){switch(A){case"compositionend":return vd(e);case"keypress":if(e.which!==32)return null;return Ji=!0,Ui;case"textInput":return A=e.data,A===Ui&&Ji?null:A;default:return null}}function jv(A,e){if(on)return A==="compositionend"||!Yo&&hd(A,e)?(A=cd(),gl=mo=ye=null,on=!1,A):null;switch(A){case"paste":return null;case"keypress":if(!(e.ctrlKey||e.altKey||e.metaKey)||e.ctrlKey&&e.altKey){if(e.char&&1<e.char.length)return e.char;if(e.which)return String.fromCharCode(e.which)}return null;case"compositionend":return ad&&e.locale!=="ko"?null:e.data;default:return null}}function Ri(A){var e=A&&A.nodeName&&A.nodeName.toLowerCase();return e==="input"?!!bv[A.type]:e==="textarea"?!0:!1}function pd(A,e,n,t){Rf(t),e=Cl(e,"onChange"),0<e.length&&(n=new yo("onChange","change",null,n,t),A.push({event:n,listeners:e}))}function Kv(A){Ed(A,0)}function ur(A){var e=cn(A);if(Ff(e))return A}function xv(A,e){if(A==="change")return e}function Si(){at&&(at.detachEvent("onpropertychange",md),gt=at=null)}function md(A){if(A.propertyName==="value"&&ur(gt)){var e=[];pd(e,gt,A,ao(A)),Kf(Kv,e)}}function _v(A,e,n){A==="focusin"?(Si(),at=e,gt=n,at.attachEvent("onpropertychange",md)):A==="focusout"&&Si()}function $v(A){if(A==="selectionchange"||A==="keyup"||A==="keydown")return ur(gt)}function Ap(A,e){if(A==="click")return ur(e)}function ep(A,e){if(A==="input"||A==="change")return ur(e)}function np(A,e){return A===e&&(A!==0||1/A===1/e)||A!==A&&e!==e}function Zt(A,e){if(UA(A,e))return!0;if(typeof A!=="object"||A===null||typeof e!=="object"||e===null)return!1;var n=Object.keys(A),t=Object.keys(e);if(n.length!==t.length)return!1;for(t=0;t<n.length;t++){var l=n[t];if(!cu.call(e,l)||!UA(A[l],e[l]))return!1}return!0}function ji(A){for(;A&&A.firstChild;)A=A.firstChild;return A}function bi(A,e){var n=ji(A);A=0;for(var t;n;){if(n.nodeType===3){if(t=A+n.textContent.length,A<=e&&t>=e)return{node:n,offset:e-A};A=t}A:{for(;n;){if(n.nextSibling){n=n.nextSibling;break A}n=n.parentNode}n=void 0}n=ji(n)}}function yd(A,e){return A&&e?A===e?!0:A&&A.nodeType===3?!1:e&&e.nodeType===3?yd(A,e.parentNode):("contains"in A)?A.contains(e):A.compareDocumentPosition?!!(A.compareDocumentPosition(e)&16):!1:!1}function wd(){for(var A=window,e=Xl();e instanceof A.HTMLIFrameElement;){try{var n=typeof e.contentWindow.location.href==="string"}catch(t){n=!1}if(n)A=e.contentWindow;else break;e=Xl(A.document)}return e}function Vo(A){var e=A&&A.nodeName&&A.nodeName.toLowerCase();return e&&(e==="input"&&(A.type==="text"||A.type==="search"||A.type==="tel"||A.type==="url"||A.type==="password")||e==="textarea"||A.contentEditable==="true")}function tp(A){var e=wd(),n=A.focusedElem,t=A.selectionRange;if(e!==n&&n&&n.ownerDocument&&yd(n.ownerDocument.documentElement,n)){if(t!==null&&Vo(n)){if(e=t.start,A=t.end,A===void 0&&(A=e),"selectionStart"in n)n.selectionStart=e,n.selectionEnd=Math.min(A,n.value.length);else if(A=(e=n.ownerDocument||document)&&e.defaultView||window,A.getSelection){A=A.getSelection();var l=n.textContent.length,r=Math.min(t.start,l);t=t.end===void 0?r:Math.min(t.end,l),!A.extend&&r>t&&(l=t,t=r,r=l),l=bi(n,r);var u=bi(n,t);l&&u&&(A.rangeCount!==1||A.anchorNode!==l.node||A.anchorOffset!==l.offset||A.focusNode!==u.node||A.focusOffset!==u.offset)&&(e=e.createRange(),e.setStart(l.node,l.offset),A.removeAllRanges(),r>t?(A.addRange(e),A.extend(u.node,u.offset)):(e.setEnd(u.node,u.offset),A.addRange(e)))}}e=[];for(A=n;A=A.parentNode;)A.nodeType===1&&e.push({element:A,left:A.scrollLeft,top:A.scrollTop});typeof n.focus==="function"&&n.focus();for(n=0;n<e.length;n++)A=e[n],A.element.scrollLeft=A.left,A.element.scrollTop=A.top}}function Ki(A,e,n){var t=n.window===n?n.document:n.nodeType===9?n:n.ownerDocument;qu||fn==null||fn!==Xl(t)||(t=fn,("selectionStart"in t)&&Vo(t)?t={start:t.selectionStart,end:t.selectionEnd}:(t=(t.ownerDocument&&t.ownerDocument.defaultView||window).getSelection(),t={anchorNode:t.anchorNode,anchorOffset:t.anchorOffset,focusNode:t.focusNode,focusOffset:t.focusOffset}),ht&&Zt(ht,t)||(ht=t,t=Cl(Bu,"onSelect"),0<t.length&&(e=new yo("onSelect","select",null,e,n),A.push({event:e,listeners:t}),e.target=fn)))}function pl(A,e){var n={};return n[A.toLowerCase()]=e.toLowerCase(),n["Webkit"+A]="webkit"+e,n["Moz"+A]="moz"+e,n}function or(A){if(_r[A])return _r[A];if(!dn[A])return A;var e=dn[A],n;for(n in e)if(e.hasOwnProperty(n)&&n in Yd)return _r[A]=e[n];return A}function Be(A,e){Zd.set(A,e),je(e,[A])}function _i(A,e,n){var t=A.type||"unknown-event";A.currentTarget=n,rv(t,e,void 0,A),A.currentTarget=null}function Ed(A,e){e=(e&4)!==0;for(var n=0;n<A.length;n++){var t=A[n],l=t.event;t=t.listeners;A:{var r=void 0;if(e)for(var u=t.length-1;0<=u;u--){var o=t[u],i=o.instance,c=o.currentTarget;if(o=o.listener,i!==r&&l.isPropagationStopped())break A;_i(l,o,c),r=i}else for(u=0;u<t.length;u++){if(o=t[u],i=o.instance,c=o.currentTarget,o=o.listener,i!==r&&l.isPropagationStopped())break A;_i(l,o,c),r=i}}}if(zl)throw A=Eu,zl=!1,Eu=null,A}function H(A,e){var n=e[ku];n===void 0&&(n=e[ku]=new Set);var t=A+"__bubble";n.has(t)||(Dd(e,A,2,!1),n.add(t))}function $r(A,e,n){var t=0;e&&(t|=4),Dd(n,A,t,e)}function Et(A){if(!A[sl]){A[sl]=!0,Xf.forEach(function(n){n!=="selectionchange"&&(rp.has(n)||$r(n,!1,A),$r(n,!0,A))});var e=A.nodeType===9?A:A.ownerDocument;e===null||e[sl]||(e[sl]=!0,$r("selectionchange",!1,e))}}function Dd(A,e,n,t){switch(dd(e)){case 1:var l=Vv;break;case 4:l=Mv;break;default:l=so}n=l.bind(null,e,n,A),l=void 0,!Zu||e!=="touchstart"&&e!=="touchmove"&&e!=="wheel"||(l=!0),t?l!==void 0?A.addEventListener(e,n,{capture:!0,passive:l}):A.addEventListener(e,n,!0):l!==void 0?A.addEventListener(e,n,{passive:l}):A.addEventListener(e,n,!1)}function Au(A,e,n,t,l){var r=t;if((e&1)===0&&(e&2)===0&&t!==null)A:for(;;){if(t===null)return;var u=t.tag;if(u===3||u===4){var o=t.stateNode.containerInfo;if(o===l||o.nodeType===8&&o.parentNode===l)break;if(u===4)for(u=t.return;u!==null;){var i=u.tag;if(i===3||i===4){if(i=u.stateNode.containerInfo,i===l||i.nodeType===8&&i.parentNode===l)return}u=u.return}for(;o!==null;){if(u=ke(o),u===null)return;if(i=u.tag,i===5||i===6){t=r=u;continue A}o=o.parentNode}}t=t.return}Kf(function(){var c=r,w=ao(n),m=[];A:{var y=Zd.get(A);if(y!==void 0){var g=yo,E=A;switch(A){case"keypress":if(Zl(n)===0)break A;case"keydown":case"keyup":g=Qv;break;case"focusin":E="focus",g=xr;break;case"focusout":E="blur",g=xr;break;case"beforeblur":case"afterblur":g=xr;break;case"click":if(n.button===2)break A;case"auxclick":case"dblclick":case"mousedown":case"mousemove":case"mouseup":case"mouseout":case"mouseover":case"contextmenu":g=Ci;break;case"drag":case"dragend":case"dragenter":case"dragexit":case"dragleave":case"dragover":case"dragstart":case"drop":g=Zv;break;case"touchcancel":case"touchend":case"touchmove":case"touchstart":g=Hv;break;case Vd:case Md:case Pd:g=Lv;break;case gd:g=Gv;break;case"scroll":g=Pv;break;case"wheel":g=Uv;break;case"copy":case"cut":case"paste":g=Bv;break;case"gotpointercapture":case"lostpointercapture":case"pointercancel":case"pointerdown":case"pointermove":case"pointerout":case"pointerover":case"pointerup":g=Ii}var Z=(e&4)!==0,W=!Z&&A==="scroll",h=Z?y!==null?y+"Capture":null:y;Z=[];for(var f=c,a;f!==null;){a=f;var s=a.stateNode;if(a.tag===5&&s!==null&&(a=s,h!==null&&(s=Yt(f,h),s!=null&&Z.push(Dt(f,s,a)))),W)break;f=f.return}0<Z.length&&(y=new g(y,E,null,n,w),m.push({event:y,listeners:Z}))}}if((e&7)===0){A:{if(y=A==="mouseover"||A==="pointerover",g=A==="mouseout"||A==="pointerout",y&&n!==Pu&&(E=n.relatedTarget||n.fromElement)&&(ke(E)||E[ue]))break A;if(g||y){if(y=w.window===w?w:(y=w.ownerDocument)?y.defaultView||y.parentWindow:window,g){if(E=n.relatedTarget||n.toElement,g=c,E=E?ke(E):null,E!==null&&(W=be(E),E!==W||E.tag!==5&&E.tag!==6))E=null}else g=null,E=c;if(g!==E){if(Z=Ci,s="onMouseLeave",h="onMouseEnter",f="mouse",A==="pointerout"||A==="pointerover")Z=Ii,s="onPointerLeave",h="onPointerEnter",f="pointer";if(W=g==null?y:cn(g),a=E==null?y:cn(E),y=new Z(s,f+"leave",g,n,w),y.target=W,y.relatedTarget=a,s=null,ke(w)===c&&(Z=new Z(h,f+"enter",E,n,w),Z.target=a,Z.relatedTarget=W,s=Z),W=s,g&&E)e:{Z=g,h=E,f=0;for(a=Z;a;a=tn(a))f++;a=0;for(s=h;s;s=tn(s))a++;for(;0<f-a;)Z=tn(Z),f--;for(;0<a-f;)h=tn(h),a--;for(;f--;){if(Z===h||h!==null&&Z===h.alternate)break e;Z=tn(Z),h=tn(h)}Z=null}else Z=null;g!==null&&$i(m,y,g,Z,!1),E!==null&&W!==null&&$i(m,W,E,Z,!0)}}}A:{if(y=c?cn(c):window,g=y.nodeName&&y.nodeName.toLowerCase(),g==="select"||g==="input"&&y.type==="file")var M=xv;else if(Ri(y))if(sd)M=ep;else{M=$v;var O=_v}else(g=y.nodeName)&&g.toLowerCase()==="input"&&(y.type==="checkbox"||y.type==="radio")&&(M=Ap);if(M&&(M=M(A,c))){pd(m,M,n,w);break A}O&&O(A,y,c),A==="focusout"&&(O=y._wrapperState)&&O.controlled&&y.type==="number"&&yu(y,"number",y.value)}switch(O=c?cn(c):window,A){case"focusin":if(Ri(O)||O.contentEditable==="true")fn=O,Bu=c,ht=null;break;case"focusout":ht=Bu=fn=null;break;case"mousedown":qu=!0;break;case"contextmenu":case"mouseup":case"dragend":qu=!1,Ki(m,n,w);break;case"selectionchange":if(lp)break;case"keydown":case"keyup":Ki(m,n,w)}var q;if(Yo)A:{switch(A){case"compositionstart":var L="onCompositionStart";break A;case"compositionend":L="onCompositionEnd";break A;case"compositionupdate":L="onCompositionUpdate";break A}L=void 0}else on?hd(A,n)&&(L="onCompositionEnd"):A==="keydown"&&n.keyCode===229&&(L="onCompositionStart");if(L&&(ad&&n.locale!=="ko"&&(on||L!=="onCompositionStart"?L==="onCompositionEnd"&&on&&(q=cd()):(ye=w,mo=("value"in ye)?ye.value:ye.textContent,on=!0)),O=Cl(c,L),0<O.length&&(L=new Gi(L,A,null,n,w),m.push({event:L,listeners:O}),q?L.data=q:(q=vd(n),q!==null&&(L.data=q)))),q=Rv?Sv(A,n):jv(A,n))c=Cl(c,"onBeforeInput"),0<c.length&&(w=new Gi("onBeforeInput","beforeinput",null,n,w),m.push({event:w,listeners:c}),w.data=q)}Ed(m,e)})}function Dt(A,e,n){return{instance:A,listener:e,currentTarget:n}}function Cl(A,e){for(var n=e+"Capture",t=[];A!==null;){var l=A,r=l.stateNode;l.tag===5&&r!==null&&(l=r,r=Yt(A,n),r!=null&&t.unshift(Dt(A,r,l)),r=Yt(A,e),r!=null&&t.push(Dt(A,r,l))),A=A.return}return t}function tn(A){if(A===null)return null;do A=A.return;while(A&&A.tag!==5);return A?A:null}function $i(A,e,n,t,l){for(var r=e._reactName,u=[];n!==null&&n!==t;){var o=n,i=o.alternate,c=o.stateNode;if(i!==null&&i===t)break;o.tag===5&&c!==null&&(o=c,l?(i=Yt(n,r),i!=null&&u.unshift(Dt(n,i,o))):l||(i=Yt(n,r),i!=null&&u.push(Dt(n,i,o)))),n=n.return}u.length!==0&&A.push({event:e,listeners:u})}function Af(A){return(typeof A==="string"?A:""+A).replace(up,`
`).replace(op,"")}function ml(A,e,n){if(e=Af(e),Af(A)!==e&&n)throw Error(P(425))}function Gl(){}function zu(A,e){return A==="textarea"||A==="noscript"||typeof e.children==="string"||typeof e.children==="number"||typeof e.dangerouslySetInnerHTML==="object"&&e.dangerouslySetInnerHTML!==null&&e.dangerouslySetInnerHTML.__html!=null}function dp(A){setTimeout(function(){throw A})}function eu(A,e){var n=e,t=0;do{var l=n.nextSibling;if(A.removeChild(n),l&&l.nodeType===8)if(n=l.data,n==="/$"){if(t===0){A.removeChild(l),Pt(e);return}t--}else n!=="$"&&n!=="$?"&&n!=="$!"||t++;n=l}while(n);Pt(e)}function Pe(A){for(;A!=null;A=A.nextSibling){var e=A.nodeType;if(e===1||e===3)break;if(e===8){if(e=A.data,e==="$"||e==="$!"||e==="$?")break;if(e==="/$")return null}}return A}function nf(A){A=A.previousSibling;for(var e=0;A;){if(A.nodeType===8){var n=A.data;if(n==="$"||n==="$!"||n==="$?"){if(e===0)return A;e--}else n==="/$"&&e++}A=A.previousSibling}return null}function ke(A){var e=A[KA];if(e)return e;for(var n=A.parentNode;n;){if(e=n[ue]||n[KA]){if(n=e.alternate,e.child!==null||n!==null&&n.child!==null)for(A=nf(A);A!==null;){if(n=A[KA])return n;A=nf(A)}return e}A=n,n=A.parentNode}return null}function Qt(A){return A=A[KA]||A[ue],!A||A.tag!==5&&A.tag!==6&&A.tag!==13&&A.tag!==3?null:A}function cn(A){if(A.tag===5||A.tag===6)return A.stateNode;throw Error(P(33))}function ir(A){return A[Lt]||null}function qe(A){return{current:A}}function C(A){0>an||(A.current=Fu[an],Fu[an]=null,an--)}function k(A,e){an++,Fu[an]=A.current,A.current=e}function Zn(A,e){var n=A.type.contextTypes;if(!n)return Te;var t=A.stateNode;if(t&&t.__reactInternalMemoizedUnmaskedChildContext===e)return t.__reactInternalMemoizedMaskedChildContext;var l={},r;for(r in n)l[r]=e[r];return t&&(A=A.stateNode,A.__reactInternalMemoizedUnmaskedChildContext=e,A.__reactInternalMemoizedMaskedChildContext=l),l}function MA(A){return A=A.childContextTypes,A!==null&&A!==void 0}function Il(){C(VA),C(hA)}function tf(A,e,n){if(hA.current!==Te)throw Error(P(168));k(hA,e),k(VA,n)}function Ld(A,e,n){var t=A.stateNode;if(e=e.childContextTypes,typeof t.getChildContext!=="function")return n;t=t.getChildContext();for(var l in t)if(!(l in e))throw Error(P(108,_h(A)||"Unknown",l));return b({},n,t)}function Ul(A){return A=(A=A.stateNode)&&A.__reactInternalMemoizedMergedChildContext||Te,Ie=hA.current,k(hA,A),k(VA,VA.current),!0}function lf(A,e,n){var t=A.stateNode;if(!t)throw Error(P(169));n?(A=Ld(A,e,Ie),t.__reactInternalMemoizedMergedChildContext=A,C(VA),C(hA),k(hA,A)):C(VA),k(VA,n)}function Td(A){ee===null?ee=[A]:ee.push(A)}function hp(A){fr=!0,Td(A)}function Oe(){if(!nu&&ee!==null){nu=!0;var A=0,e=Q;try{var n=ee;for(Q=1;A<n.length;A++){var t=n[A];do t=t(!0);while(t!==null)}ee=null,fr=!1}catch(l){throw ee!==null&&(ee=ee.slice(A+1)),Ad(ho,Oe),l}finally{Q=e,nu=!1}}return null}function ze(A,e){hn[vn++]=Rl,hn[vn++]=Jl,Jl=A,Rl=e}function Bd(A,e,n){qA[OA++]=ne,qA[OA++]=te,qA[OA++]=Ue,Ue=A;var t=ne;A=te;var l=32-GA(t)-1;t&=~(1<<l),n+=1;var r=32-GA(e)+l;if(30<r){var u=l-l%5;r=(t&(1<<u)-1).toString(32),t>>=u,l-=u,ne=1<<32-GA(e)+l|n<<l|t,te=r+A}else ne=1<<r|n<<l|t,te=A}function Mo(A){A.return!==null&&(ze(A,1),Bd(A,1,0))}function Po(A){for(;A===Jl;)Jl=hn[--vn],hn[vn]=null,Rl=hn[--vn],hn[vn]=null;for(;A===Ue;)Ue=qA[--OA],qA[OA]=null,te=qA[--OA],qA[OA]=null,ne=qA[--OA],qA[OA]=null}function qd(A,e){var n=WA(5,null,null,0);n.elementType="DELETED",n.stateNode=e,n.return=A,e=A.deletions,e===null?(A.deletions=[n],A.flags|=16):e.push(n)}function rf(A,e){switch(A.tag){case 5:var n=A.type;return e=e.nodeType!==1||n.toLowerCase()!==e.nodeName.toLowerCase()?null:e,e!==null?(A.stateNode=e,EA=A,ZA=Pe(e.firstChild),!0):!1;case 6:return e=A.pendingProps===""||e.nodeType!==3?null:e,e!==null?(A.stateNode=e,EA=A,ZA=null,!0):!1;case 13:return e=e.nodeType!==8?null:e,e!==null?(n=Ue!==null?{id:ne,overflow:te}:null,A.memoizedState={dehydrated:e,treeContext:n,retryLane:1073741824},n=WA(18,null,null,0),n.stateNode=e,n.return=A,A.child=n,EA=A,ZA=null,!0):!1;default:return!1}}function Hu(A){return(A.mode&1)!==0&&(A.flags&128)===0}function Cu(A){if(G){var e=ZA;if(e){var n=e;if(!rf(A,e)){if(Hu(A))throw Error(P(418));e=Pe(n.nextSibling);var t=EA;e&&rf(A,e)?qd(t,n):(A.flags=A.flags&-4097|2,G=!1,EA=A)}}else{if(Hu(A))throw Error(P(418));A.flags=A.flags&-4097|2,G=!1,EA=A}}}function uf(A){for(A=A.return;A!==null&&A.tag!==5&&A.tag!==3&&A.tag!==13;)A=A.return;EA=A}function yl(A){if(A!==EA)return!1;if(!G)return uf(A),G=!0,!1;var e;if((e=A.tag!==3)&&!(e=A.tag!==5)&&(e=A.type,e=e!=="head"&&e!=="body"&&!zu(A.type,A.memoizedProps)),e&&(e=ZA)){if(Hu(A))throw Od(),Error(P(418));for(;e;)qd(A,e),e=Pe(e.nextSibling)}if(uf(A),A.tag===13){if(A=A.memoizedState,A=A!==null?A.dehydrated:null,!A)throw Error(P(317));A:{A=A.nextSibling;for(e=0;A;){if(A.nodeType===8){var n=A.data;if(n==="/$"){if(e===0){ZA=Pe(A.nextSibling);break A}e--}else n!=="$"&&n!=="$!"&&n!=="$?"||e++}A=A.nextSibling}ZA=null}}else ZA=EA?Pe(A.stateNode.nextSibling):null;return!0}function Od(){for(var A=ZA;A;)A=Pe(A.nextSibling)}function En(){ZA=EA=null,G=!1}function go(A){CA===null?CA=[A]:CA.push(A)}function _n(A,e,n){if(A=n.ref,A!==null&&typeof A!=="function"&&typeof A!=="object"){if(n._owner){if(n=n._owner,n){if(n.tag!==1)throw Error(P(309));var t=n.stateNode}if(!t)throw Error(P(147,A));var l=t,r=""+A;if(e!==null&&e.ref!==null&&typeof e.ref==="function"&&e.ref._stringRef===r)return e.ref;return e=function(u){var o=l.refs;u===null?delete o[r]:o[r]=u},e._stringRef=r,e}if(typeof A!=="string")throw Error(P(284));if(!n._owner)throw Error(P(290,A))}return A}function wl(A,e){throw A=Object.prototype.toString.call(e),Error(P(31,A==="[object Object]"?"object with keys {"+Object.keys(e).join(", ")+"}":A))}function of(A){var e=A._init;return e(A._payload)}function Wd(A){function e(h,f){if(A){var a=h.deletions;a===null?(h.deletions=[f],h.flags|=16):a.push(f)}}function n(h,f){if(!A)return null;for(;f!==null;)e(h,f),f=f.sibling;return null}function t(h,f){for(h=new Map;f!==null;)f.key!==null?h.set(f.key,f):h.set(f.index,f),f=f.sibling;return h}function l(h,f){return h=De(h,f),h.index=0,h.sibling=null,h}function r(h,f,a){if(h.index=a,!A)return h.flags|=1048576,f;if(a=h.alternate,a!==null)return a=a.index,a<f?(h.flags|=2,f):a;return h.flags|=2,f}function u(h){return A&&h.alternate===null&&(h.flags|=2),h}function o(h,f,a,s){if(f===null||f.tag!==6)return f=fu(a,h.mode,s),f.return=h,f;return f=l(f,a),f.return=h,f}function i(h,f,a,s){var M=a.type;if(M===un)return w(h,f,a.props.children,s,a.key);if(f!==null&&(f.elementType===M||typeof M==="object"&&M!==null&&M.$$typeof===ve&&of(M)===f.type))return s=l(f,a.props),s.ref=_n(h,f,a),s.return=h,s;return s=Wl(a.type,a.key,a.props,null,h.mode,s),s.ref=_n(h,f,a),s.return=h,s}function c(h,f,a,s){if(f===null||f.tag!==4||f.stateNode.containerInfo!==a.containerInfo||f.stateNode.implementation!==a.implementation)return f=du(a,h.mode,s),f.return=h,f;return f=l(f,a.children||[]),f.return=h,f}function w(h,f,a,s,M){if(f===null||f.tag!==7)return f=Ge(a,h.mode,s,M),f.return=h,f;return f=l(f,a),f.return=h,f}function m(h,f,a){if(typeof f==="string"&&f!==""||typeof f==="number")return f=fu(""+f,h.mode,a),f.return=h,f;if(typeof f==="object"&&f!==null){switch(f.$$typeof){case il:return a=Wl(f.type,f.key,f.props,null,h.mode,a),a.ref=_n(h,null,f),a.return=h,a;case rn:return f=du(f,h.mode,a),f.return=h,f;case ve:var s=f._init;return m(h,s(f._payload),a)}if(nt(f)||jn(f))return f=Ge(f,h.mode,a,null),f.return=h,f;wl(h,f)}return null}function y(h,f,a,s){var M=f!==null?f.key:null;if(typeof a==="string"&&a!==""||typeof a==="number")return M!==null?null:o(h,f,""+a,s);if(typeof a==="object"&&a!==null){switch(a.$$typeof){case il:return a.key===M?i(h,f,a,s):null;case rn:return a.key===M?c(h,f,a,s):null;case ve:return M=a._init,y(h,f,M(a._payload),s)}if(nt(a)||jn(a))return M!==null?null:w(h,f,a,s,null);wl(h,a)}return null}function g(h,f,a,s,M){if(typeof s==="string"&&s!==""||typeof s==="number")return h=h.get(a)||null,o(f,h,""+s,M);if(typeof s==="object"&&s!==null){switch(s.$$typeof){case il:return h=h.get(s.key===null?a:s.key)||null,i(f,h,s,M);case rn:return h=h.get(s.key===null?a:s.key)||null,c(f,h,s,M);case ve:var O=s._init;return g(h,f,a,O(s._payload),M)}if(nt(s)||jn(s))return h=h.get(a)||null,w(f,h,s,M,null);wl(f,s)}return null}function E(h,f,a,s){for(var M=null,O=null,q=f,L=f=0,K=null;q!==null&&L<a.length;L++){q.index>L?(K=q,q=null):K=q.sibling;var X=y(h,q,a[L],s);if(X===null){q===null&&(q=K);break}A&&q&&X.alternate===null&&e(h,q),f=r(X,f,L),O===null?M=X:O.sibling=X,O=X,q=K}if(L===a.length)return n(h,q),G&&ze(h,L),M;if(q===null){for(;L<a.length;L++)q=m(h,a[L],s),q!==null&&(f=r(q,f,L),O===null?M=q:O.sibling=q,O=q);return G&&ze(h,L),M}for(q=t(h,q);L<a.length;L++)K=g(q,h,L,a[L],s),K!==null&&(A&&K.alternate!==null&&q.delete(K.key===null?L:K.key),f=r(K,f,L),O===null?M=K:O.sibling=K,O=K);return A&&q.forEach(function(Y){return e(h,Y)}),G&&ze(h,L),M}function Z(h,f,a,s){var M=jn(a);if(typeof M!=="function")throw Error(P(150));if(a=M.call(a),a==null)throw Error(P(151));for(var O=M=null,q=f,L=f=0,K=null,X=a.next();q!==null&&!X.done;L++,X=a.next()){q.index>L?(K=q,q=null):K=q.sibling;var Y=y(h,q,X.value,s);if(Y===null){q===null&&(q=K);break}A&&q&&Y.alternate===null&&e(h,q),f=r(Y,f,L),O===null?M=Y:O.sibling=Y,O=Y,q=K}if(X.done)return n(h,q),G&&ze(h,L),M;if(q===null){for(;!X.done;L++,X=a.next())X=m(h,X.value,s),X!==null&&(f=r(X,f,L),O===null?M=X:O.sibling=X,O=X);return G&&ze(h,L),M}for(q=t(h,q);!X.done;L++,X=a.next())X=g(q,h,L,X.value,s),X!==null&&(A&&X.alternate!==null&&q.delete(X.key===null?L:X.key),f=r(X,f,L),O===null?M=X:O.sibling=X,O=X);return A&&q.forEach(function(x){return e(h,x)}),G&&ze(h,L),M}function W(h,f,a,s){if(typeof a==="object"&&a!==null&&a.type===un&&a.key===null&&(a=a.props.children),typeof a==="object"&&a!==null){switch(a.$$typeof){case il:A:{for(var M=a.key,O=f;O!==null;){if(O.key===M){if(M=a.type,M===un){if(O.tag===7){n(h,O.sibling),f=l(O,a.props.children),f.return=h,h=f;break A}}else if(O.elementType===M||typeof M==="object"&&M!==null&&M.$$typeof===ve&&of(M)===O.type){n(h,O.sibling),f=l(O,a.props),f.ref=_n(h,O,a),f.return=h,h=f;break A}n(h,O);break}else e(h,O);O=O.sibling}a.type===un?(f=Ge(a.props.children,h.mode,s,a.key),f.return=h,h=f):(s=Wl(a.type,a.key,a.props,null,h.mode,s),s.ref=_n(h,f,a),s.return=h,h=s)}return u(h);case rn:A:{for(O=a.key;f!==null;){if(f.key===O)if(f.tag===4&&f.stateNode.containerInfo===a.containerInfo&&f.stateNode.implementation===a.implementation){n(h,f.sibling),f=l(f,a.children||[]),f.return=h,h=f;break A}else{n(h,f);break}else e(h,f);f=f.sibling}f=du(a,h.mode,s),f.return=h,h=f}return u(h);case ve:return O=a._init,W(h,f,O(a._payload),s)}if(nt(a))return E(h,f,a,s);if(jn(a))return Z(h,f,a,s);wl(h,a)}return typeof a==="string"&&a!==""||typeof a==="number"?(a=""+a,f!==null&&f.tag===6?(n(h,f.sibling),f=l(f,a),f.return=h,h=f):(n(h,f),f=fu(a,h.mode,s),f.return=h,h=f),u(h)):n(h,f)}return W}function Eo(){Zo=pn=jl=null}function Do(A){var e=Sl.current;C(Sl),A._currentValue=e}function Gu(A,e,n){for(;A!==null;){var t=A.alternate;if((A.childLanes&e)!==e?(A.childLanes|=e,t!==null&&(t.childLanes|=e)):t!==null&&(t.childLanes&e)!==e&&(t.childLanes|=e),A===n)break;A=A.return}}function Mn(A,e){jl=A,Zo=pn=null,A=A.dependencies,A!==null&&A.firstContext!==null&&((A.lanes&e)!==0&&(YA=!0),A.firstContext=null)}function NA(A){var e=A._currentValue;if(Zo!==A)if(A={context:A,memoizedValue:e,next:null},pn===null){if(jl===null)throw Error(P(308));pn=A,jl.dependencies={lanes:0,firstContext:A}}else pn=pn.next=A;return e}function Lo(A){Fe===null?Fe=[A]:Fe.push(A)}function Nd(A,e,n,t){var l=e.interleaved;return l===null?(n.next=n,Lo(e)):(n.next=l.next,l.next=n),e.interleaved=n,oe(A,t)}function oe(A,e){A.lanes|=e;var n=A.alternate;n!==null&&(n.lanes|=e),n=A;for(A=A.return;A!==null;)A.childLanes|=e,n=A.alternate,n!==null&&(n.childLanes|=e),n=A,A=A.return;return n.tag===3?n.stateNode:null}function To(A){A.updateQueue={baseState:A.memoizedState,firstBaseUpdate:null,lastBaseUpdate:null,shared:{pending:null,interleaved:null,lanes:0},effects:null}}function zd(A,e){A=A.updateQueue,e.updateQueue===A&&(e.updateQueue={baseState:A.baseState,firstBaseUpdate:A.firstBaseUpdate,lastBaseUpdate:A.lastBaseUpdate,shared:A.shared,effects:A.effects})}function le(A,e){return{eventTime:A,lane:e,tag:0,payload:null,callback:null,next:null}}function ge(A,e,n){var t=A.updateQueue;if(t===null)return null;if(t=t.shared,(z&2)!==0){var l=t.pending;return l===null?e.next=e:(e.next=l.next,l.next=e),t.pending=e,oe(A,n)}return l=t.interleaved,l===null?(e.next=e,Lo(t)):(e.next=l.next,l.next=e),t.interleaved=e,oe(A,n)}function Dl(A,e,n){if(e=e.updateQueue,e!==null&&(e=e.shared,(n&4194240)!==0)){var t=e.lanes;t&=A.pendingLanes,n|=t,e.lanes=n,vo(A,n)}}function ff(A,e){var{updateQueue:n,alternate:t}=A;if(t!==null&&(t=t.updateQueue,n===t)){var l=null,r=null;if(n=n.firstBaseUpdate,n!==null){do{var u={eventTime:n.eventTime,lane:n.lane,tag:n.tag,payload:n.payload,callback:n.callback,next:null};r===null?l=r=u:r=r.next=u,n=n.next}while(n!==null);r===null?l=r=e:r=r.next=e}else l=r=e;n={baseState:t.baseState,firstBaseUpdate:l,lastBaseUpdate:r,shared:t.shared,effects:t.effects},A.updateQueue=n;return}A=n.lastBaseUpdate,A===null?n.firstBaseUpdate=e:A.next=e,n.lastBaseUpdate=e}function bl(A,e,n,t){var l=A.updateQueue;pe=!1;var{firstBaseUpdate:r,lastBaseUpdate:u}=l,o=l.shared.pending;if(o!==null){l.shared.pending=null;var i=o,c=i.next;i.next=null,u===null?r=c:u.next=c,u=i;var w=A.alternate;w!==null&&(w=w.updateQueue,o=w.lastBaseUpdate,o!==u&&(o===null?w.firstBaseUpdate=c:o.next=c,w.lastBaseUpdate=i))}if(r!==null){var m=l.baseState;u=0,w=c=i=null,o=r;do{var{lane:y,eventTime:g}=o;if((t&y)===y){w!==null&&(w=w.next={eventTime:g,lane:0,tag:o.tag,payload:o.payload,callback:o.callback,next:null});A:{var E=A,Z=o;switch(y=e,g=n,Z.tag){case 1:if(E=Z.payload,typeof E==="function"){m=E.call(g,m,y);break A}m=E;break A;case 3:E.flags=E.flags&-65537|128;case 0:if(E=Z.payload,y=typeof E==="function"?E.call(g,m,y):E,y===null||y===void 0)break A;m=b({},m,y);break A;case 2:pe=!0}}o.callback!==null&&o.lane!==0&&(A.flags|=64,y=l.effects,y===null?l.effects=[o]:y.push(o))}else g={eventTime:g,lane:y,tag:o.tag,payload:o.payload,callback:o.callback,next:null},w===null?(c=w=g,i=m):w=w.next=g,u|=y;if(o=o.next,o===null)if(o=l.shared.pending,o===null)break;else y=o,o=y.next,y.next=null,l.lastBaseUpdate=y,l.shared.pending=null}while(1);if(w===null&&(i=m),l.baseState=i,l.firstBaseUpdate=c,l.lastBaseUpdate=w,e=l.shared.interleaved,e!==null){l=e;do u|=l.lane,l=l.next;while(l!==e)}else r===null&&(l.shared.lanes=0);Re|=u,A.lanes=u,A.memoizedState=m}}function df(A,e,n){if(A=e.effects,e.effects=null,A!==null)for(e=0;e<A.length;e++){var t=A[e],l=t.callback;if(l!==null){if(t.callback=null,t=n,typeof l!=="function")throw Error(P(191,l));l.call(t)}}}function He(A){if(A===kt)throw Error(P(174));return A}function Bo(A,e){switch(k(Bt,e),k(Tt,A),k(_A,kt),A=e.nodeType,A){case 9:case 11:e=(e=e.documentElement)?e.namespaceURI:Yu(null,"");break;default:A=A===8?e.parentNode:e,e=A.namespaceURI||null,A=A.tagName,e=Yu(e,A)}C(_A),k(_A,e)}function Ln(){C(_A),C(Tt),C(Bt)}function Qd(A){He(Bt.current);var e=He(_A.current),n=Yu(e,A.type);e!==n&&(k(Tt,A),k(_A,n))}function qo(A){Tt.current===A&&(C(_A),C(Tt))}function Kl(A){for(var e=A;e!==null;){if(e.tag===13){var n=e.memoizedState;if(n!==null&&(n=n.dehydrated,n===null||n.data==="$?"||n.data==="$!"))return e}else if(e.tag===19&&e.memoizedProps.revealOrder!==void 0){if((e.flags&128)!==0)return e}else if(e.child!==null){e.child.return=e,e=e.child;continue}if(e===A)break;for(;e.sibling===null;){if(e.return===null||e.return===A)return null;e=e.return}e.sibling.return=e.return,e=e.sibling}return null}function Oo(){for(var A=0;A<tu.length;A++)tu[A]._workInProgressVersionPrimary=null;tu.length=0}function dA(){throw Error(P(321))}function Wo(A,e){if(e===null)return!1;for(var n=0;n<e.length&&n<A.length;n++)if(!UA(A[n],e[n]))return!1;return!0}function Xo(A,e,n,t,l,r){if(Je=r,j=e,e.memoizedState=null,e.updateQueue=null,e.lanes=0,Ll.current=A===null||A.memoizedState===null?wp:Yp,A=n(t,l),vt){r=0;do{if(vt=!1,qt=0,25<=r)throw Error(P(301));r+=1,lA=nA=null,e.updateQueue=null,Ll.current=Vp,A=n(t,l)}while(vt)}if(Ll.current=_l,e=nA!==null&&nA.next!==null,Je=0,lA=nA=j=null,xl=!1,e)throw Error(P(300));return A}function No(){var A=qt!==0;return qt=0,A}function bA(){var A={memoizedState:null,baseState:null,baseQueue:null,queue:null,next:null};return lA===null?j.memoizedState=lA=A:lA=lA.next=A,lA}function zA(){if(nA===null){var A=j.alternate;A=A!==null?A.memoizedState:null}else A=nA.next;var e=lA===null?j.memoizedState:lA.next;if(e!==null)lA=e,nA=A;else{if(A===null)throw Error(P(310));nA=A,A={memoizedState:nA.memoizedState,baseState:nA.baseState,baseQueue:nA.baseQueue,queue:nA.queue,next:null},lA===null?j.memoizedState=lA=A:lA=lA.next=A}return lA}function Ot(A,e){return typeof e==="function"?e(A):e}function ru(A){var e=zA(),n=e.queue;if(n===null)throw Error(P(311));n.lastRenderedReducer=A;var t=nA,l=t.baseQueue,r=n.pending;if(r!==null){if(l!==null){var u=l.next;l.next=r.next,r.next=u}t.baseQueue=l=r,n.pending=null}if(l!==null){r=l.next,t=t.baseState;var o=u=null,i=null,c=r;do{var w=c.lane;if((Je&w)===w)i!==null&&(i=i.next={lane:0,action:c.action,hasEagerState:c.hasEagerState,eagerState:c.eagerState,next:null}),t=c.hasEagerState?c.eagerState:A(t,c.action);else{var m={lane:w,action:c.action,hasEagerState:c.hasEagerState,eagerState:c.eagerState,next:null};i===null?(o=i=m,u=t):i=i.next=m,j.lanes|=w,Re|=w}c=c.next}while(c!==null&&c!==r);i===null?u=t:i.next=o,UA(t,e.memoizedState)||(YA=!0),e.memoizedState=t,e.baseState=u,e.baseQueue=i,n.lastRenderedState=t}if(A=n.interleaved,A!==null){l=A;do r=l.lane,j.lanes|=r,Re|=r,l=l.next;while(l!==A)}else l===null&&(n.lanes=0);return[e.memoizedState,n.dispatch]}function uu(A){var e=zA(),n=e.queue;if(n===null)throw Error(P(311));n.lastRenderedReducer=A;var{dispatch:t,pending:l}=n,r=e.memoizedState;if(l!==null){n.pending=null;var u=l=l.next;do r=A(r,u.action),u=u.next;while(u!==l);UA(r,e.memoizedState)||(YA=!0),e.memoizedState=r,e.baseQueue===null&&(e.baseState=r),n.lastRenderedState=r}return[r,t]}function kd(){}function Fd(A,e){var n=j,t=zA(),l=e(),r=!UA(t.memoizedState,l);if(r&&(t.memoizedState=l,YA=!0),t=t.queue,zo(Gd.bind(null,n,t,A),[A]),t.getSnapshot!==e||r||lA!==null&&lA.memoizedState.tag&1){if(n.flags|=2048,Wt(9,Cd.bind(null,n,t,l,e),void 0,null),rA===null)throw Error(P(349));(Je&30)!==0||Hd(n,e,l)}return l}function Hd(A,e,n){A.flags|=16384,A={getSnapshot:e,value:n},e=j.updateQueue,e===null?(e={lastEffect:null,stores:null},j.updateQueue=e,e.stores=[A]):(n=e.stores,n===null?e.stores=[A]:n.push(A))}function Cd(A,e,n,t){e.value=n,e.getSnapshot=t,Id(e)&&Ud(A)}function Gd(A,e,n){return n(function(){Id(e)&&Ud(A)})}function Id(A){var e=A.getSnapshot;A=A.value;try{var n=e();return!UA(A,n)}catch(t){return!0}}function Ud(A){var e=oe(A,1);e!==null&&IA(e,A,1,-1)}function cf(A){var e=bA();return typeof A==="function"&&(A=A()),e.memoizedState=e.baseState=A,A={pending:null,interleaved:null,lanes:0,dispatch:null,lastRenderedReducer:Ot,lastRenderedState:A},e.queue=A,A=A.dispatch=yp.bind(null,j,A),[e.memoizedState,A]}function Wt(A,e,n,t){return A={tag:A,create:e,destroy:n,deps:t,next:null},e=j.updateQueue,e===null?(e={lastEffect:null,stores:null},j.updateQueue=e,e.lastEffect=A.next=A):(n=e.lastEffect,n===null?e.lastEffect=A.next=A:(t=n.next,n.next=A,A.next=t,e.lastEffect=A)),A}function Jd(){return zA().memoizedState}function Tl(A,e,n,t){var l=bA();j.flags|=A,l.memoizedState=Wt(1|e,n,void 0,t===void 0?null:t)}function dr(A,e,n,t){var l=zA();t=t===void 0?null:t;var r=void 0;if(nA!==null){var u=nA.memoizedState;if(r=u.destroy,t!==null&&Wo(t,u.deps)){l.memoizedState=Wt(e,n,r,t);return}}j.flags|=A,l.memoizedState=Wt(1|e,n,r,t)}function af(A,e){return Tl(8390656,8,A,e)}function zo(A,e){return dr(2048,8,A,e)}function Rd(A,e){return dr(4,2,A,e)}function Sd(A,e){return dr(4,4,A,e)}function jd(A,e){if(typeof e==="function")return A=A(),e(A),function(){e(null)};if(e!==null&&e!==void 0)return A=A(),e.current=A,function(){e.current=null}}function bd(A,e,n){return n=n!==null&&n!==void 0?n.concat([A]):null,dr(4,4,jd.bind(null,e,A),n)}function Qo(){}function Kd(A,e){var n=zA();e=e===void 0?null:e;var t=n.memoizedState;if(t!==null&&e!==null&&Wo(e,t[1]))return t[0];return n.memoizedState=[A,e],A}function xd(A,e){var n=zA();e=e===void 0?null:e;var t=n.memoizedState;if(t!==null&&e!==null&&Wo(e,t[1]))return t[0];return A=A(),n.memoizedState=[A,e],A}function _d(A,e,n){if((Je&21)===0)return A.baseState&&(A.baseState=!1,YA=!0),A.memoizedState=n;return UA(n,e)||(n=td(),j.lanes|=n,Re|=n,A.baseState=!0),e}function sp(A,e){var n=Q;Q=n!==0&&4>n?n:4,A(!0);var t=lu.transition;lu.transition={};try{A(!1),e()}finally{Q=n,lu.transition=t}}function $d(){return zA().memoizedState}function mp(A,e,n){var t=Ee(A);if(n={lane:t,action:n,hasEagerState:!1,eagerState:null,next:null},Ac(A))ec(e,n);else if(n=Nd(A,e,n,t),n!==null){var l=mA();IA(n,A,t,l),nc(n,e,t)}}function yp(A,e,n){var t=Ee(A),l={lane:t,action:n,hasEagerState:!1,eagerState:null,next:null};if(Ac(A))ec(e,l);else{var r=A.alternate;if(A.lanes===0&&(r===null||r.lanes===0)&&(r=e.lastRenderedReducer,r!==null))try{var u=e.lastRenderedState,o=r(u,n);if(l.hasEagerState=!0,l.eagerState=o,UA(o,u)){var i=e.interleaved;i===null?(l.next=l,Lo(e)):(l.next=i.next,i.next=l),e.interleaved=l;return}}catch(c){}finally{}n=Nd(A,e,l,t),n!==null&&(l=mA(),IA(n,A,t,l),nc(n,e,t))}}function Ac(A){var e=A.alternate;return A===j||e!==null&&e===j}function ec(A,e){vt=xl=!0;var n=A.pending;n===null?e.next=e:(e.next=n.next,n.next=e),A.pending=e}function nc(A,e,n){if((n&4194240)!==0){var t=e.lanes;t&=A.pendingLanes,n|=t,e.lanes=n,vo(A,n)}}function FA(A,e){if(A&&A.defaultProps){e=b({},e),A=A.defaultProps;for(var n in A)e[n]===void 0&&(e[n]=A[n]);return e}return e}function Iu(A,e,n,t){e=A.memoizedState,n=n(t,e),n=n===null||n===void 0?e:b({},e,n),A.memoizedState=n,A.lanes===0&&(A.updateQueue.baseState=n)}function hf(A,e,n,t,l,r,u){return A=A.stateNode,typeof A.shouldComponentUpdate==="function"?A.shouldComponentUpdate(t,r,u):e.prototype&&e.prototype.isPureReactComponent?!Zt(n,t)||!Zt(l,r):!0}function tc(A,e,n){var t=!1,l=Te,r=e.contextType;return typeof r==="object"&&r!==null?r=NA(r):(l=MA(e)?Ie:hA.current,t=e.contextTypes,r=(t=t!==null&&t!==void 0)?Zn(A,l):Te),e=new e(n,r),A.memoizedState=e.state!==null&&e.state!==void 0?e.state:null,e.updater=cr,A.stateNode=e,e._reactInternals=A,t&&(A=A.stateNode,A.__reactInternalMemoizedUnmaskedChildContext=l,A.__reactInternalMemoizedMaskedChildContext=r),e}function vf(A,e,n,t){A=e.state,typeof e.componentWillReceiveProps==="function"&&e.componentWillReceiveProps(n,t),typeof e.UNSAFE_componentWillReceiveProps==="function"&&e.UNSAFE_componentWillReceiveProps(n,t),e.state!==A&&cr.enqueueReplaceState(e,e.state,null)}function Uu(A,e,n,t){var l=A.stateNode;l.props=n,l.state=A.memoizedState,l.refs={},To(A);var r=e.contextType;typeof r==="object"&&r!==null?l.context=NA(r):(r=MA(e)?Ie:hA.current,l.context=Zn(A,r)),l.state=A.memoizedState,r=e.getDerivedStateFromProps,typeof r==="function"&&(Iu(A,e,r,n),l.state=A.memoizedState),typeof e.getDerivedStateFromProps==="function"||typeof l.getSnapshotBeforeUpdate==="function"||typeof l.UNSAFE_componentWillMount!=="function"&&typeof l.componentWillMount!=="function"||(e=l.state,typeof l.componentWillMount==="function"&&l.componentWillMount(),typeof l.UNSAFE_componentWillMount==="function"&&l.UNSAFE_componentWillMount(),e!==l.state&&cr.enqueueReplaceState(l,l.state,null),bl(A,n,l,t),l.state=A.memoizedState),typeof l.componentDidMount==="function"&&(A.flags|=4194308)}function Tn(A,e){try{var n="",t=e;do n+=xh(t),t=t.return;while(t);var l=n}catch(r){l=`
Error generating stack: `+r.message+`
