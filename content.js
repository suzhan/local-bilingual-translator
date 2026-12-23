(() => {
if (globalThis.__localBilingualV4) return;
globalThis.__localBilingualV4 = true;
const TRANSLATION_CLASS = "local-bilingual-translation";
// HN uses inline spans in table cells for navigation and story metadata.
const HN_CHROME = '#hnmain :is(.pagetop,.subtext,.subline,.sitebit,.sitestr,.score,.age,.hnuser,.comhead,.rank,.votelinks,.morelink,.yclinks,.reply)';
const HN_TITLE = '#hnmain .titleline > a:first-of-type';
const HEADING = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
// Match the badge wrapper, including nested text, without filtering by wording.
const TAG_SELECTOR = [
  'shreddit-post-flair','shreddit-user-flair','shreddit-flair','faceplate-flair',
  '[slot*="flair" i]','[data-testid*="flair" i]','[noun*="flair" i]',
  '[data-click-id="flair"]','span[data-post-flair]','.flair','.linkflairlabel','.post-flair','.user-flair',
  'a[href*="flair_name" i]','a[href*="/flair/" i]',
  'a[rel~="tag"]','.badge','.chip','.pill',':is(span,a,div,li,button).tag','.topic-tag','.post-tag',
  '[data-testid="badge"]','[data-testid="chip"]','[data-testid="tag"]'
].join(',');
function isTag(element) {
  const wrapper = element.closest(TAG_SELECTOR);
  return !!wrapper && !wrapper.matches('html,body,main,article,shreddit-post,shreddit-comment') &&
    (wrapper.textContent || '').trim().length <= 120;
}
const SOURCE_ATTR = "data-local-bilingual-source";
// Most documentation/news sites render navigation and cards with generic
// <div>/<span>/<a> nodes rather than semantic paragraphs. Include those
// common text containers, then keep only the deepest candidate so a card is
// not translated again when one of its labels is already selected.
const TARGET_SELECTOR = "h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption,td,th,dt,dd,summary,a,button,label,caption,span,div,shreddit-post > [slot=title]";
let running = false;
let generation = 0;
let autoEnabled = false;
let manualSession = false;
let rescan = false;
const following = () => (autoEnabled || manualSession) && !pluginDisabled && !autoPaused && !document.hidden;
let autoPaused = false;
let pluginDisabled = false;
let autoTimer = 0;
let readingTimer = 0;
let filling = false;
let lastMotion = 0;
function scheduleReading() {
  clearTimeout(readingTimer);
  if (!following()) return;
  readingTimer = setTimeout(() => {
    readingTimer = 0;
    if (following() && !running && !autoTimer) translatePage({ quietWhenEmpty:true, fill:true });
  }, Math.max(50, 1500 - (performance.now() - lastMotion)));
  readingTimer.unref?.();
}
let lastUrl = location.href;
let viewportRevision = 0;
let lastStatus = { message: "准备就绪", state: "idle", completed: 0, total: 0 };
const activeRequests = new Set();
const sourceTranslations = new Map();
const rejectedSources = new WeakMap();
const uiLabels = new Map(Object.entries({
  Home:'首页', News:'新闻', Technology:'科技', Subscribe:'订阅', 'Sign In':'登录',
  'Sign in':'登录', 'Log in':'登录', 'Sign up':'注册', 'Watch Live':'观看直播',
  Search:'搜索', Share:'分享', Reply:'回复', Cancel:'取消', Settings:'设置',
  'Read more':'阅读更多', 'Show more':'显示更多', 'Show less':'收起', 'Learn more':'了解更多'
}));
let targetIndex = null;
const nearbyTargets = new Set();
let intersectionReady = false;
const visibilityObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
  intersectionReady = true;
  let entered = false;
  for (const entry of entries) {
    if (entry.isIntersecting) { nearbyTargets.add(entry.target); entered = true; }
    else nearbyTargets.delete(entry.target);
  }
  if (entered && following()) scheduleAutoTranslation(50);
}, { rootMargin: '0px' }) : null;
const isCurrent = run => run === generation;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "PROVIDER_CHANGED") {
    removeTranslations({message:"翻译服务已切换，点击翻译可继续"});
    return;
  }
  if (message.type === "START_TRANSLATION") {
    if (pluginDisabled) return sendResponse({ ok: false, error: "此网站位于“不使用插件”名单" });
    if (running) return sendResponse({ ok: false, error: "翻译正在进行中" });
    autoPaused = false;
    sendResponse({ ok: true });
    manualSession = true;
    lastMotion = performance.now();
    if (!document.hidden) translatePage();
  } else if (message.type === "REMOVE_TRANSLATION") {
    removeTranslations(); sendResponse({ ok: true });
  } else if (message.type === "GET_STATUS") {
    sendResponse({ ok: true, running, count: document.querySelectorAll(`.${TRANSLATION_CLASS}`).length, lastStatus });
  }
});
async function refreshAutoSettings() {
  const settings = await chrome.storage.sync.get({
    autoTranslate: false, autoDomains: [], disabledDomains: [], noAutoDomains: []
  });
  pluginDisabled = matchesDomainList(settings.disabledDomains);
  const autoExcluded = matchesDomainList(settings.noAutoDomains);
  autoEnabled = !pluginDisabled && !autoExcluded && (settings.autoTranslate || matchesDomainList(settings.autoDomains));
  if (pluginDisabled) {
    removeTranslations({ pause: false, message: "此网站位于“不使用插件”名单" });
    return;
  }
  if (autoEnabled && following()) { lastMotion = performance.now(); scheduleAutoTranslation(150); }
  else { clearTimeout(autoTimer); autoTimer = 0; }
}
refreshAutoSettings().catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  if (changes.idleFill || changes.autoSlots || changes.concurrency) {
    cancelRun();
    if (following()) scheduleAutoTranslation(0);
  }
  if (changes.endpoint || changes.model || changes.temperature) removeTranslations();
  if (changes.autoTranslate || changes.autoDomains || changes.disabledDomains || changes.noAutoDomains) {
    if (filling) cancelRun();
    autoPaused = false;
    refreshAutoSettings().catch(() => {});
  }
});
const pageObserver = new MutationObserver(mutations => {
  const hasPageContent = mutations.some(mutation => {
    if (mutation.target.parentElement?.closest(`.${TRANSLATION_CLASS}`) || mutation.target.closest?.(`.${TRANSLATION_CLASS}`)) return false;
    if (mutation.type === 'characterData') return true;
    return [...mutation.addedNodes].some(node =>
      node.nodeType === Node.TEXT_NODE || (node.nodeType === Node.ELEMENT_NODE && !node.matches?.(`.${TRANSLATION_CLASS}`))
    );
  });
  if (hasPageContent) {
    targetIndex = null;
    if (following()) scheduleAutoTranslation(100);
  }
});
pageObserver.observe(document.documentElement, { childList: true, characterData: true, subtree: true });
setInterval(() => {
  if (location.href === lastUrl) return;
  lastUrl = location.href;
  manualSession = false;
  cancelRun();
  autoPaused = false;
  if (following()) scheduleAutoTranslation(100);
}, 1000);
window.addEventListener('pagehide', cancelRun);
function viewportChanged() {
  viewportRevision++;
  lastMotion = performance.now();
  if (filling) cancelRun();
  clearTimeout(readingTimer);
  if (following()) scheduleAutoTranslation(65);
}
window.addEventListener('scroll', viewportChanged, { passive: true, capture: true });
window.addEventListener('resize', viewportChanged);
document.addEventListener?.('visibilitychange', () => {
  if (document.hidden) cancelRun();
  else viewportChanged();
});
window.addEventListener('pageshow', viewportChanged);
function inView(rect) {
  return rect.bottom > 0 && rect.top < window.innerHeight &&
    (rect.right == null || (rect.right > 0 && rect.left < window.innerWidth));
}
function normalizeDomain(value) {
  return String(value).toLowerCase().trim().replace(/^https?:\/\//, "").split("/")[0].replace(/^www\./, "").replace(/:\d+$/, "");
}
function matchesAutoDomain(domains) {
  return matchesDomainList(domains);
}
function matchesDomainList(domains) {
  const hostname = normalizeDomain(location.hostname);
  return (domains || []).map(normalizeDomain).filter(Boolean).some(rule => hostname === rule || hostname.endsWith(`.${rule}`));
}
function scheduleAutoTranslation(delay) {
  // Throttle, rather than debounce forever on news tickers or continuous scrolling.
  if (autoTimer) return;
  autoTimer = setTimeout(() => {
    autoTimer = 0;
    if (!following()) return;
    if (running) { rescan = true; return; }
    translatePage({ quietWhenEmpty: true });
  }, delay);
}
async function translatePage({ quietWhenEmpty = false, fill = false } = {}) {
  filling = fill;
  let allowFill = false;
  const run = ++generation;
  running = true;
  const startedAt = performance.now();
  let firstItemMs = null, completed = 0, cached = 0;
  try {
    announce(fill ? '正在检查本页剩余段落…' : '正在提取可见英文段落…', 'running', 0, 0);
    const config = await chrome.storage.sync.get({ batchSize: 8, concurrency: 1, minLength: 3, idleFill:true, autoSlots:true, endpoint:'' });
    allowFill = config.idleFill && !fill;
    if (!isCurrent(run)) return;
    if (fill && (!config.idleFill || !following())) return;
    const candidates = collectCandidates(config.minLength, fill);
    if (!candidates.length) {
      announce(fill ? '本页已加载的内容已处理' : quietWhenEmpty ? `当前视口已翻译，滚动后继续` : '没有发现需要翻译的英文段落', 'done', 0, 0);
      return;
    }
    // The translation POST itself verifies connectivity; no GET/POST preflight on the hot path.
    announce(`正在翻译 ${candidates.length} 段英文…`, 'running', 0, candidates.length);
    let cursor = 0;
    const scheduledViewport = viewportRevision;
    const displayed = new Set();
    const update = (item, isCached) => {
      if (!isCurrent(run) || displayed.has(item)) return;
      displayed.add(item); completed++; cached += Number(isCached);
      firstItemMs ??= performance.now() - startedAt;
      announce(`已显示 ${completed}/${candidates.length} 段`, 'running', completed, candidates.length);
    };
    let rejected = 0;
    const rollback = item => { if (displayed.delete(item)) completed--; };
    rollback.reject = item => {
      rejected++;
      for (const el of item.elements) rejectedSources.set(el, {text:item.text, until:Date.now()+60000});
    };
    // Article paragraphs use the worker's normal cache in reading order. A
    // cached later paragraph must not jump ahead of the one being read.
    for (const item of candidates) {
      const label = uiLabels.get(item.text);
      if (!label || item.prose || !item.elements.every(el => el.matches('button') ||
          el.closest('nav,button,[role="navigation"],[role="button"],[role="menuitem"]'))) continue;
      for (const el of item.elements) {
        if (insertTranslation(el, label)) update(item, true);
      }
    }
    const cacheable = candidates.filter(item => !displayed.has(item) && !item.prose && item.text.length <= 1800);
    for (let offset = 0; offset < cacheable.length; offset += 128) {
      const group = cacheable.slice(offset, offset + 128);
      await requestBatch(group, run, message => {
        const item = group[message.index];
        if (!item || !isCurrent(run)) return;
        let painted = false;
        for (const element of item.elements) {
          if (normalizeText(element.innerText) === item.text && insertTranslation(element, message.text)) painted = true;
        }
        if (painted) update(item, true);
      }, 'lookup');
      if (!isCurrent(run)) return;
    }
    const batches = TranslationCore.batches(candidates.filter(item => !displayed.has(item)),
      Math.max(1, Number(config.batchSize) || 8));
    let concurrency = Number(config.concurrency) || 1;
    if (config.autoSlots && /^http:\/\/192\.0\.2\.10:8080\/v1\/?$/.test(config.endpoint) && batches.length > 1) {
      concurrency = await chrome.runtime.sendMessage({type:'SLOTS'}).catch(() => 1) || 1;
    }
    // Requests run concurrently. Each batch may paint only after the previous
    // batch has validated or completed its fallback, including cache hits.
    let previous = Promise.resolve();
    async function worker() {
      while (isCurrent(run)) {
        if (scheduledViewport !== viewportRevision) { rescan = true; return; }
        const index = cursor++;
        if (index >= batches.length) return;
        // Earlier translations may already have pushed the next card off screen.
        const visible = batches[index].filter(item => item.elements.some(el =>
          el.isConnected && (fill || inView(el.getBoundingClientRect()))));
        const turn = previous;
        const work = translateWithFallback(visible, run, update, rollback, 0, turn);
        previous = Promise.all([turn, work]).then(() => {});
        await previous;
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, concurrency), batches.length) }, worker));
    if (!isCurrent(run)) return;
    const elapsedMs = performance.now() - startedAt;
    if (rejected) {
      announce(`已显示 ${completed} 段，${rejected} 段数字或链接核对失败，已保留原文`, 'error', completed, candidates.length);
      return;
    }
    announce(`翻译完成，共 ${completed} 段 · 首段 ${((firstItemMs || 0) / 1000).toFixed(2)} 秒 · 总耗时 ${(elapsedMs / 1000).toFixed(1)} 秒 · 缓存 ${cached} 段`, 'done', completed, candidates.length);
  } catch (error) {
    if (isCurrent(run)) {
      cancelRun();
      announce(`已显示 ${completed} 段：${error.message}`, 'error', completed, 0);
      // Offline/invalid model should not retry indefinitely on every mutation.
      autoPaused = true;
    }
  } finally {
    if (isCurrent(run)) {
      running = false;
      filling = false;
      if (rescan && following()) scheduleAutoTranslation(0);
      else if (allowFill && following()) scheduleReading();
      rescan = false;
    }
  }
}
function requestBatch(items, run, onItem, type = 'translate') {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: 'translation-v4' });
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(watchdog); activeRequests.delete(cancel);
      port.disconnect();
      if (error) reject(error); else resolve(result);
    };
    const cancel = () => finish(new DOMException('翻译已取消', 'AbortError'));
    let watchdog;
    const touch = () => { clearTimeout(watchdog); watchdog = setTimeout(() => finish(new Error('翻译后台响应超时，请重试')), 100_000); };
    activeRequests.add(cancel); touch();
    port.onDisconnect.addListener(() => finish(new Error(chrome.runtime.lastError?.message || '翻译后台连接已断开，请重试')));
    port.onMessage.addListener(message => {
      touch();
      if (!isCurrent(run)) return cancel();
      if (message.type === 'item') onItem(message);
      if (message.type === 'done') finish(null, message.metrics);
      if (message.type === 'error') { const error = new Error(message.error); error.retryable = message.retryable; finish(error); }
    });
    port.postMessage({ type, texts: items.map(item => item.text) });
  });
}
async function translateWithFallback(items, run, update, rollback, depth = 0, turn = Promise.resolve()) {
  if (!isCurrent(run) || !items.length) return;
  // Oversized paragraphs are isolated by batches(). Join chunks before painting.
  if (items.length === 1 && items[0].text.length > 1800) {
    const item = items[0];
    let rest = item.text;
    const output = [];
    while (rest && isCurrent(run)) {
      const boundary = rest.length <= 1500 ? rest.length : rest.lastIndexOf(' ', 1500);
      const end = boundary >= 750 || rest.length <= 1500 ? boundary : 1500;
      let part;
      await requestBatch([{ text: rest.slice(0, end) }], run, message => { part = message.rejected ? null : message.text; });
      if (!part) return rollback.reject(item);
      output.push(part);
      rest = rest.slice(end).trimStart();
    }
    await turn;
    if (!isCurrent(run)) return;
    for (const el of item.elements) {
      if (normalizeText(el.innerText) === item.text && insertTranslation(el, output.join(''))) update(item, false);
    }
    return;
  }
  const provisional = new Map();
  const accepted = new Set();
  try {
    const paint = message => {
      const item = items[message.index];
      if (!item || !isCurrent(run)) return;
      if (message.rejected) { accepted.add(item); rollback.reject(item); return; }
      if (message.cached) accepted.add(item);
      if (provisional.has(item)) return;
      const nodes = [];
      item.elements.forEach(element => {
        // Frameworks may replace text without replacing the element while inference runs.
        if (normalizeText(element.innerText) !== item.text) return;
        const node = insertTranslation(element, message.text);
        if (node) nodes.push([element, node]);
      });
      provisional.set(item, nodes);
      if (nodes.length) update(item, message.cached);
    };
    // A cache hit or duplicate can arrive before earlier streamed paragraphs.
    const ordered = items.length > 1;
    const waiting = new Map();
    let next = 0;
    const receive = message => {
      if (!ordered) return paint(message);
      if (message.index < next) return;
      waiting.set(message.index, message);
      while (waiting.has(next)) {
        paint(waiting.get(next));
        waiting.delete(next++);
      }
    };
    let ready = false;
    const buffered = [];
    const unlock = turn.then(() => {
      ready = true;
      if (isCurrent(run)) buffered.forEach(receive);
    });
    await Promise.all([unlock, requestBatch(items, run, message => {
      if (ready) receive(message); else buffered.push(message);
    })]);
  } catch (error) {
    await turn;
    for (const [item, nodes] of provisional) {
      if (accepted.has(item)) continue;
      for (const [source, node] of nodes) {
        node.remove();
        if (sourceTranslations.get(source)?.node === node) { source.removeAttribute(SOURCE_ATTR); sourceTranslations.delete(source); }
      }
      rollback(item);
    }
    if (!isCurrent(run)) return;
    const remaining = items.filter(item => !accepted.has(item));
    if (!error.retryable || remaining.length <= 1 || depth >= 5) throw error;
    const middle = Math.ceil(remaining.length / 2);
    await translateWithFallback(remaining.slice(0, middle), run, update, rollback, depth + 1);
    await translateWithFallback(remaining.slice(middle), run, update, rollback, depth + 1);
  }
}
function collectCandidates(minLength, fill = false) {
  for (const [source, record] of sourceTranslations) {
    let rawText = source.innerText || '';
    if (source.contains(record.node)) {
      const index = rawText.lastIndexOf(record.node.innerText);
      if (index >= 0) rawText = rawText.slice(0, index) + rawText.slice(index + record.node.innerText.length);
    }
    const currentText = normalizeText(rawText);
    if (!source.isConnected || !record.node.isConnected || currentText !== record.text) {
      record.node.remove(); source.removeAttribute(SOURCE_ATTR); sourceTranslations.delete(source);
    }
  }
  const height = window.innerHeight;
  const items = [];
  if (!targetIndex) {
    targetIndex = [...document.querySelectorAll(TARGET_SELECTOR)];
    if (visibilityObserver) {
      visibilityObserver.disconnect();
      nearbyTargets.clear(); intersectionReady = false;
      for (const element of targetIndex) visibilityObserver.observe(element);
    }
  }
  // A Reddit card may expose the same title through an overlay, accessibility
  // text and a visible title slot. Keep a single owner across viewport rescans.
  const seen = new Map();
  function alreadyShown(element, text) {
    const post = element.closest('shreddit-post,[data-testid="post-container"]');
    if (!post) return false;
    if (!seen.has(post)) seen.set(post, new Set());
    const keys = seen.get(post);
    if (keys.has(text)) return true;
    keys.add(text);
    return false;
  }
  for (const [source, record] of sourceTranslations) alreadyShown(source, record.text);
  const scanTargets = !fill && visibilityObserver && intersectionReady ? nearbyTargets : targetIndex;
  for (const element of scanTargets) {
    if (!element.isConnected) continue;
    if (element.hasAttribute(SOURCE_ATTR) || element.closest(`.${TRANSLATION_CLASS},script,style,noscript,textarea,input,select,option,code,pre,[contenteditable], [hidden], [aria-hidden="true"]`)) continue;
    if (element.closest(HN_CHROME) || isTag(element)) continue;
    const storyLink = element.closest(HN_TITLE);
    if (storyLink && storyLink !== element) continue;
    const title = element.closest('shreddit-post > [slot="title"]');
    if (title && title !== element) continue;
    // Inline links and emphasis belong to the paragraph, not separate fragments.
    const paragraph = element.closest('p') || element.closest(HEADING);
    if (!title && paragraph && paragraph !== element) continue;
    if (!storyLink && !title && !paragraph && element.querySelector(TARGET_SELECTOR)) continue;
    if (element.closest('shreddit-post [slot="full-post-link"],shreddit-post .sr-only,shreddit-post .screen-reader-text')) continue;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (!fill && !inView(rect)) continue;
    if (fill && (rect.right <= 0 || rect.left >= window.innerWidth || element.closest('[inert],dialog:not([open])'))) continue;
    if (getComputedStyle(element).visibility === 'hidden') continue;
    const text = normalizeText(element.innerText);
    const failed = rejectedSources.get(element);
    if (failed && failed.text === text && Date.now() < failed.until) continue;
    // Some feed variants use an unlabelled rounded span instead of a flair component.
    if (text.length <= 64 && !title && !paragraph &&
        element.closest('shreddit-post span.rounded-full,shreddit-post span.rounded-sm[style*="background-color"]') &&
        !element.closest('button,nav,[role="button"]')) continue;
    if (text.length < minLength || (text.length > 1800 && !paragraph) || !looksEnglish(text)) continue;
    if (/^[ru]\/[\w-]+$/i.test(text)) continue;
    const post = element.closest('shreddit-post');
    if (post && !title) {
      const heading = post.querySelector(':scope > [slot="title"]');
      if (heading && text === normalizeText(post.getAttribute('post-title') || heading.innerText)) continue;
    }
    const prose = element.matches('p') && !!(
      element.closest('article,shreddit-post,shreddit-comment,[role="article"],[slot="text-body"],.md') ||
      element.parentElement?.querySelector?.(':scope > p ~ p')
    );
    if (!prose && alreadyShown(element, text)) continue;
    items.push({ element, text, prose, visible: inView(rect), top: rect.top, above: rect.bottom <= 0 });
  }
  items.sort((a, b) => Number(b.visible) - Number(a.visible) || Number(a.above) - Number(b.above) || a.top - b.top);
  const unique = new Map();
  for (const item of items) {
    // Identical prose at two positions still needs two independent owners.
    const key = item.prose ? item.element : item.text;
    const existing = unique.get(key);
    if (existing) existing.elements.push(item.element);
    else unique.set(key, { ...item, elements: [item.element] });
  }
  return [...unique.values()];
}

function looksEnglish(text) {
  const latinWords = text.match(/[A-Za-z][A-Za-z'-]*/g) || [];
  const cjk = text.match(/[\u3400-\u9fff]/g) || [];
  // Navigation labels are often a single word ("Guide", "Welcome",
  // "Models"). Requiring two words left many visible parts untranslated.
  // Keep a small length floor to avoid translating initials or icon labels.
  return latinWords.length >= 1 && latinWords.join("").length >= Math.max(4, cjk.length * 1.5);
}

function normalizeText(text) {
  return (text || "").replace(/\s+/g, " ").trim();
}

function insertTranslation(source, translation) {
  if (!source.isConnected || !translation || source.hasAttribute(SOURCE_ATTR) || isTag(source)) return;
  const originalText = normalizeText(source.innerText);
  if (normalizeText(translation) === originalText) return;
  const translated = document.createElement("span");
  const heading = source.matches(HEADING) || source.matches('shreddit-post > [slot="title"]');
  const inline = !heading && !source.matches('p,blockquote,figcaption') &&
    originalText.length <= 32 && originalText.split(' ').length <= 5 &&
    (source.matches('button,label') || source.closest('nav,button,[role="navigation"],[role="menu"],[role="button"],[role="tab"],[role="menuitem"]') ||
      (source.closest('header,footer') && source.closest('a')));
  translated.className = TRANSLATION_CLASS;
  // Keep translations outside truncated Reddit previews, in the same named slot.
  // Keep the source domain beside the English link, outside the translated text.
  const story = source.matches(HN_TITLE);
  let anchor = story ? source.parentElement : source;
  const post = source.closest('shreddit-post');
  if (post) {
    for (let parent = source.parentElement; parent && parent !== post && parent.getAttribute; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      // Reddit also uses overflow:hidden on expanded, auto-height articles.
      // Only escape a genuinely clipped preview, never the whole article.
      const clipped = parent.scrollHeight > parent.clientHeight + 1 &&
        (Number(style.webkitLineClamp) > 0 || /hidden|clip/.test(style.overflowY));
      if (clipped || (Number(style.webkitLineClamp) > 0 && !parent.querySelector('p ~ p'))) anchor = parent;
    }
  }
  if (anchor.matches('shreddit-post > [slot="title"]')) translated.slot = 'title';
  else if (post && anchor.parentElement === post && anchor.slot) translated.slot = anchor.slot;
  translated.lang = "zh-CN";
  translated.textContent = translation;
  translated.setAttribute("data-local-bilingual-owned", "true");
  const style = getComputedStyle(source);
  const inside = anchor === source && !translated.slot &&
    (heading || source.matches('p,li,td,th')) &&
    !/flex|grid/.test(style.display) && !/hidden|clip/.test(style.overflowY) &&
    !(Number(style.webkitLineClamp) > 0);
  if (story) {
    translated.dataset.layout = 'hn-title';
  } else if (inline) {
    translated.dataset.layout = 'inline';
    translated.removeAttribute('slot');
  } else {
    translated.dataset.layout = heading ? 'heading' : 'paragraph';
    if (!heading) translated.dataset.body = "true";
    // Siblings outside clamped previews do not inherit their source's typography.
    if (!inside) {
      for (const key of ['font-family', 'font-size', 'font-weight', 'font-style', 'text-align', 'letter-spacing']) {
        const value = style.getPropertyValue?.(key);
        if (value) translated.style.setProperty(key, value, 'important');
      }
      applyReadableTheme(source, translated, anchor.parentElement);
    }
  }
  source.setAttribute(SOURCE_ATTR, "true");
  if (inline || inside) source.append(translated);
  else {
    // Several paragraphs can share one collapsed preview. Preserve reading order.
    let after = anchor;
    for (let next = anchor.nextElementSibling; next?.classList.contains(TRANSLATION_CLASS); next = next.nextElementSibling) {
      const previous = next.localBilingualSource;
      if (!previous || !(previous.compareDocumentPosition(source) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
      after = next;
    }
    translated.localBilingualSource = source;
    after.insertAdjacentElement("afterend", translated);
  }
  sourceTranslations.set(source, { node: translated, text: originalText });
  return translated;
}

function applyReadableTheme(source, translated, parent) {
  const background = effectiveBackground(parent);
  const sourceColor = parseColor(getComputedStyle(source).color);
  const black = [38, 50, 68, 1];
  const white = [235, 241, 248, 1];
  let textColor = contrastRatio(sourceColor, background) >= 4.5 ? sourceColor : null;
  if (!textColor) textColor = contrastRatio(black, background) >= contrastRatio(white, background) ? black : white;
  translated.style.setProperty("color", cssColor(textColor), "important");
}

function effectiveBackground(parent) {
  let result = [0, 0, 0, 0];
  for (let current = parent; current; current = current.parentElement) {
    const color = parseColor(getComputedStyle(current).backgroundColor);
    if (color[3] > 0) result = composite(result, color);
    if (result[3] >= 0.98) break;
  }
  const canvas = getComputedStyle(document.documentElement).colorScheme.includes("dark") ? [18, 20, 24, 1] : [255, 255, 255, 1];
  return composite(result, canvas);
}

function parseColor(value) {
  const parts = String(value).match(/[\d.]+/g)?.map(Number) || [];
  if (parts.length < 3) return [0, 0, 0, 0];
  return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
}

function composite(foreground, background) {
  const alpha = foreground[3] + background[3] * (1 - foreground[3]);
  if (!alpha) return [0, 0, 0, 0];
  return [0, 1, 2].map((index) =>
    (foreground[index] * foreground[3] + background[index] * background[3] * (1 - foreground[3])) / alpha
  ).concat(alpha);
}

function relativeLuminance(color) {
  const channels = color.slice(0, 3).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(foreground, background) {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function cssColor(color) {
  return `rgb(${color.slice(0, 3).map(Math.round).join(" ")})`;
}

function cancelRun() {
  generation++; running = false; rescan = false; filling = false;
  clearTimeout(readingTimer); readingTimer = 0;
  clearTimeout(autoTimer);
  autoTimer = 0;
  for (const cancel of [...activeRequests]) cancel();
}
function removeTranslations({ pause = true, message = "已移除译文，自动翻译已暂停；点击翻译可继续" } = {}) {
  manualSession = false;
  autoPaused = pause;
  cancelRun();
  document.querySelectorAll(`.${TRANSLATION_CLASS}`).forEach(element => element.remove());
  document.querySelectorAll(`[${SOURCE_ATTR}]`).forEach(element => element.removeAttribute(SOURCE_ATTR));
  sourceTranslations.clear();
  announce(message, 'done', 0, 0);
}
function announce(message, state, completed, total) {
  lastStatus = { message, state, completed, total };
  chrome.runtime.sendMessage({ type: 'TRANSLATION_PROGRESS', message, state, completed, total }).catch(() => {});
}
})();
