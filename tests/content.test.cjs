// Content lifecycle regression tests with a minimal DOM/Chrome double (not a real browser).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function event() { const listeners = []; return { addListener: fn => listeners.push(fn), emit: (...args) => listeners.forEach(fn => fn(...args)) }; }
function setup(texts, mode = 'normal', options = {}) {
  const nodes = [], progress = [], connections = [];
  const events = {}; let onIntersection;
  const root = { parentElement: null, querySelector: selector => options.article && selector === ':scope > p ~ p' };
  class Element {
    constructor(text = '', tag = 'p') { this.textContent = text; this.tag = tag; this.attrs = new Map(); this.children = []; this.isConnected = true; this.parentElement = root; this.style = { setProperty() {} }; this.dataset = {}; this.className = ''; }
    get innerText() { return this.textContent + this.children.filter(n => n.isConnected).map(n => '\n' + n.innerText).join(''); }
    closest(selector) { return selector === this.tag ? this : null; }
    querySelector() { return null; }
    getBoundingClientRect() { this.layoutReads = (this.layoutReads || 0) + 1; const top = this.top || 0; return { width: 300, height: 40, top, bottom: top + 40 }; }
    hasAttribute(key) { return this.attrs.has(key); }
    setAttribute(key, value) { this.attrs.set(key, value); }
    removeAttribute(key) { this.attrs.delete(key); }
    contains(node) { return this.children.includes(node); }
    matches(selector) { return selector.split(',').includes(this.tag); }
    append(node) { this.children.push(node); node.parentElement = this; nodes.push(node); }
    insertAdjacentElement(where, node) { nodes.push(node); }
    remove() { this.isConnected = false; }
  }
  const sources = texts.map(text => new Element(text)); nodes.push(...sources);
  const document = { addEventListener(name, fn) { events[name] = fn; }, documentElement: root, createElement: tag => new Element('', tag), querySelectorAll: selector => {
    if (selector.startsWith('.')) return nodes.filter(n => n.isConnected && n.className === 'local-bilingual-translation');
    if (selector.startsWith('[')) return sources.filter(n => n.hasAttribute('data-local-bilingual-source'));
    return sources.filter(n => n.isConnected);
  } };
  const chrome = { runtime: { onMessage: event(), sendMessage: async message => progress.push(message), connect: () => {
    let closed = false;
    const port = { onMessage: event(), onDisconnect: event(), disconnect: () => { if (!closed) { closed = true; port.onDisconnect.emit(); } }, postMessage: message => {
      if (message.type === 'lookup') {
        setTimeout(() => {
          if (closed) return;
          message.texts.forEach((text, index) => {
            if (options.cached?.includes(text)) port.onMessage.emit({ type: 'item', index, text: '缓存 ' + text, cached: true });
          });
          port.onMessage.emit({ type: 'done' });
        }, 0);
        return;
      }
      port.texts = message.texts;
      connections.push(port);
      if (options.gated) return;
      setTimeout(() => {
        if (closed) return;
        message.texts.forEach((text, index) => port.onMessage.emit({ type: 'item', index, text: '中文 ' + text, cached: false }));
      }, 15);
      setTimeout(() => {
        if (closed) return;
        port.onMessage.emit(mode === 'invalid' && message.texts.length > 1 ? { type: 'error', error: 'bad format', retryable: true } : { type: 'done' });
      }, 40);
    } };
    return port;
  } }, storage: { sync: { get: async defaults => ({ ...defaults, batchSize: options.batchSize || 8, concurrency: options.concurrency || 1, autoTranslate: !!options.auto, autoDomains: [] }) }, onChanged: event() } };
  const context = vm.createContext({ chrome, document, location: { href: 'https://test.example/', hostname: 'test.example' }, window: { innerHeight: 900, addEventListener(name, fn) { events[name] = fn; } },
    ...(options.intersection ? { IntersectionObserver: class { constructor(fn) { onIntersection = fn; } observe() {} disconnect() {} } } : {}),
    MutationObserver: class { observe() {} }, Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 }, performance, DOMException, setTimeout, clearTimeout, setInterval: (...args) => setInterval(...args).unref(), getComputedStyle: () => ({ visibility: 'visible', color: 'rgb(0, 0, 0)', backgroundColor: 'rgba(0,0,0,0)', colorScheme: 'light' }) });
  for (const file of ['translation-core.js', 'content.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
  const command = type => { let response; chrome.runtime.onMessage.emit({ type }, {}, value => { response = value; }); return response; };
  const done = async () => { for (let i = 0; i < 100; i++) { if (!command('GET_STATUS').running) return; await sleep(5); } throw new Error('did not finish'); };
  return { document, sources, nodes, progress, connections, command, done, events, intersect: entries => onIntersection(entries), count: () => document.querySelectorAll('.local-bilingual-translation').length };
}
test('remove during generation prevents stale painting and permits immediate restart', async () => {
  const app = setup(['Hello world', 'Next sentence']);
  app.command('START_TRANSLATION'); await sleep(5); app.command('REMOVE_TRANSLATION');
  assert.equal(app.command('GET_STATUS').running, false);
  app.command('START_TRANSLATION'); await app.done(); await sleep(50);
  assert.equal(app.count(), 2); assert.equal(app.command('GET_STATUS').lastStatus.state, 'done');
  app.command('REMOVE_TRANSLATION'); await sleep(50); assert.equal(app.count(), 0);
});
test('invalid batch rolls back provisional DOM before split retry and restores source ownership', async () => {
  const app = setup(['Hello world', 'Next sentence'], 'invalid');
  app.command('START_TRANSLATION'); await app.done();
  assert.equal(app.count(), 2); assert.equal(app.connections.length, 3);
  assert.equal(app.command('GET_STATUS').lastStatus.completed, 2);
  app.command('START_TRANSLATION'); await app.done(); assert.equal(app.connections.length, 3);
});
test('source changed during inference is never paired with stale translation', async () => {
  const app = setup(['Original paragraph']); app.command('START_TRANSLATION'); await sleep(5);
  app.sources[0].textContent = 'Replacement paragraph'; await app.done(); assert.equal(app.count(), 0);
  app.command('START_TRANSLATION'); await app.done(); assert.equal(app.count(), 1);
});
test('translated list source is stable across rescans; changed text is retranslated', async () => {
  const app = setup(['List item words']); app.sources[0].tag = 'li';
  app.command('START_TRANSLATION'); await app.done();
  app.command('START_TRANSLATION'); await app.done(); assert.equal(app.connections.length, 1); assert.equal(app.count(), 1);
  app.sources[0].textContent = 'New list words'; app.command('START_TRANSLATION'); await app.done();
  assert.equal(app.connections.length, 2); assert.equal(app.count(), 1);
});

test('cached tail paragraphs paint before uncached first batch completes', async () => {
  const app = setup(['Fresh headline', 'Fresh description', 'Previously translated footer'], 'normal', { cached: ['Previously translated footer'], gated: true });
  app.command('START_TRANSLATION');
  const deadline = Date.now() + 1000;
  while (!app.connections.length && Date.now() < deadline) await sleep(2);
  assert.equal(app.count(), 1);
  assert.ok(app.nodes.some(n => n.isConnected && n.textContent === '缓存 Previously translated footer'));
  assert.equal(app.connections.length, 1);
  app.connections[0].onMessage.emit({ type: 'item', index: 0, text: '新标题' });
  app.connections[0].onMessage.emit({ type: 'item', index: 1, text: '新描述' });
  app.connections[0].onMessage.emit({ type: 'done' });
  await app.done();
  assert.equal(app.count(), 3);
  assert.equal(app.connections.length, 1);
});

test('scroll scans only nearby targets after intersection index is ready', async () => {
  const app = setup(['Visible paragraph', ...Array.from({ length: 500 }, (_, i) => `Distant paragraph ${i}`)], 'normal', { auto: true, intersection: true });
  app.sources.slice(1).forEach(source => { source.top = 10000; });
  await sleep(230); await app.done();
  app.intersect(app.sources.map((target, i) => ({ target, isIntersecting: i === 0 })));
  app.sources.forEach(source => { source.layoutReads = 0; });
  app.events.scroll();
  await sleep(200); await app.done();
  assert.equal(app.sources.slice(1).reduce((sum, source) => sum + source.layoutReads, 0), 0);
  app.command('REMOVE_TRANSLATION');
});

test('generic navigation and card containers are included', async () => {
  const app = setup(['Guide', 'Browse models', 'Run models locally or use larger models in Ollama cloud'], 'normal');
  app.sources[0].tag = 'a';
  app.sources[1].tag = 'span';
  app.sources[2].tag = 'div';
  app.command('START_TRANSLATION');
  await app.done();
  assert.equal(app.count(), 3);
});
test('one translation per Reddit title slot, including repeated scans and separate cards', async () => {
  const title = 'Moonlight reflected off the rivers of Bangladesh';
  const app = setup([title,title,title,'r/space']);
  const [copy,first,second] = app.sources;
  const slot = 'shreddit-post > [slot="title"]';
  for (const heading of [first,second]) {
    const post = { querySelector: () => heading, getAttribute: () => title };
    for (const node of heading===first ? [copy,first] : [second]) {
      node.closest = selector => selector === slot ? (node===heading ? heading : null) : selector.startsWith('shreddit-post,') || selector==='shreddit-post' ? post : null;
      node.matches = selector => selector===slot && node===heading;
    }
  }
  for (let i=0;i<2;i++) {
    app.command('START_TRANSLATION'); await app.done();
    assert.equal(app.count(),2);
    assert.equal(app.nodes.filter(n=>n.slot==='title').length,2);
    assert.equal(copy.hasAttribute('data-local-bilingual-source'),false);
  }
});
test('manual session follows only the viewport and stops after removal', async () => {
  const app=setup(['First visible story','Second distant story']);
  app.sources[1].top=2000;
  app.command('START_TRANSLATION'); await app.done();
  assert.equal(app.count(),1);
  app.sources[0].top=-1000; app.sources[1].top=40;
  app.events.scroll(); await sleep(95); await app.done();
  assert.equal(app.count(),2);
  app.command('REMOVE_TRANSLATION'); app.events.scroll(); await sleep(130);
  assert.equal(app.count(),0);
});
test('oversized paragraph is split and rendered only once', async () => {
  const app=setup(['A sentence of English text. '.repeat(85)]);
  app.command('START_TRANSLATION'); await app.done();
  assert.equal(app.connections.length,2);
  assert.equal(app.count(),1);
});

test('hidden tabs defer work until visible again', async () => {
  const app=setup(['New visible paragraph']);
  app.document.hidden=true;
  app.command('START_TRANSLATION'); app.events.scroll(); await sleep(100);
  assert.equal(app.connections.length,0);
  app.document.hidden=false; app.events.visibilitychange(); await sleep(100); await app.done();
  assert.equal(app.count(),1);
  assert.equal(app.nodes.at(-1).dataset.body,'true');
});
test('native typography keeps short controls inline and gives headlines and prose their own lines', async () => {
  const app = setup(['Subscribe', 'Breaking news', 'An article paragraph']);
  app.sources[0].tag='button';
  app.sources[1].tag='h2';
  for(let pass=0;pass<2;pass++) {
    app.command('START_TRANSLATION'); await app.done();
    assert.equal(app.count(),3);
    assert.deepEqual(app.sources.map(el=>el.children[0].dataset.layout),['inline','heading','paragraph']);
  }
  app.command('REMOVE_TRANSLATION');
  assert.equal(app.count(),0);
});

test('article paragraphs stream in reading order, even with repeated text and concurrency four', async () => {
  const app = setup(['Opening paragraph', 'Second paragraph', 'Opening paragraph'], 'normal',
    {article:true, gated:true, batchSize:1, concurrency:4, cached:['Second paragraph']});
  app.sources[0].top=-25; app.sources[1].top=8; app.sources[2].top=80;
  app.command('START_TRANSLATION');
  await sleep(15);
  assert.equal(app.connections.length,3);
  for (const i of [2,1,0]) {
    const port=app.connections[i];
    assert.equal(port.texts.length,1);
    assert.equal(port.texts[0],app.sources[i].textContent);
    port.onMessage.emit({type:'item',index:0,text:'译文'+i,cached:i===1});
    if(i>0)assert.equal(app.count(),0);
    port.onMessage.emit({type:'done'});
  }
  await app.done();
  assert.deepEqual(app.nodes.slice(3).map(n=>n.textContent),['译文0','译文1','译文2']);

  app.command('START_TRANSLATION'); await app.done();
  assert.equal(app.count(),3);
  assert.equal(app.connections.length,3);
});

test('batched article paints in order even if the last item hits cache first', async () => {
  const app=setup(['First sentence','Next sentence'],'normal',{article:true,gated:true});
  app.command('START_TRANSLATION'); await sleep(10);
  const port=app.connections[0];
  assert.equal(port.texts.length,2);
  port.onMessage.emit({type:'item',index:1,text:'次段',cached:true});
  assert.equal(app.count(),0);
  port.onMessage.emit({type:'item',index:0,text:'首段'});
  assert.deepEqual(app.nodes.slice(-2).map(el=>el.textContent),['首段','次段']);
  port.onMessage.emit({type:'done'}); await app.done();
});
test('common controls bypass the model but prose does not',async()=>{
  const app=setup(['Subscribe','Home']);
  app.sources[0].tag='button';
  app.command('START_TRANSLATION');await app.done();
  assert.equal(app.sources[0].children[0].textContent,'订阅');
  assert.equal(app.connections[0].texts[0],'Home');
});
test('reading idle translates remaining page, scroll preempts offscreen generation', async()=>{
  const app=setup(['Visible story','Far below','Even farther'],'normal',{gated:true,article:true,batchSize:1});
  app.sources[1].top=2000;app.sources[2].top=4000;
  const finish=(i)=>{const p=app.connections[i];p.onMessage.emit({type:'item',index:0,text:'段落'+i});p.onMessage.emit({type:'done'});};
  app.command('START_TRANSLATION');await sleep(20);finish(0);await app.done();
  assert.equal(app.connections.length,1);
  await sleep(1570);assert.equal(app.connections[1].texts[0],'Far below');
  app.sources[1].top=-2000;app.sources[2].top=30;
  app.events.scroll();await sleep(110);
  assert.equal(app.connections[2].texts[0],'Even farther');finish(2);await app.done();
  assert.equal(app.count(),2);
  await sleep(1550);assert.equal(app.connections[3].texts[0],'Far below');finish(3);await app.done();
  assert.equal(app.count(),3);
  app.command('REMOVE_TRANSLATION');
});
test('HN navigation and metadata stay untouched; Chinese follows the whole title line', async () => {
  const app=setup(['Hacker News','past','A Little Gift: Inboxctl','xlii.space','137 points','xlii','53 comments']);
  const link=app.sources[2];
  let inserted;
  for (const el of app.sources) {
    el.tag='a';
    el.closest=selector=>selector.startsWith('#hnmain :is(') && el!==link ? el : null;
  }
  link.matches=selector=>selector.startsWith('#hnmain .titleline >');
  link.parentElement={parentElement:null,matches:()=>false,insertAdjacentElement(where,node){
    assert.equal(where,'afterend'); inserted=node; app.nodes.push(node);
  }};
  app.command('START_TRANSLATION');await app.done();
  assert.equal(app.connections[0].texts.length,1);
  assert.equal(app.connections[0].texts[0],link.textContent);
  assert.equal(inserted.dataset.layout,'hn-title');
  app.command('START_TRANSLATION');await app.done();assert.equal(app.count(),1);
  app.command('REMOVE_TRANSLATION');assert.equal(app.count(),0);
});
test('flair stays untranslated even when cached; identical prose still translates', async () => {
  const label='News - General';
  const app=setup([label,label,'News - Breaches & Ransoms','Security news'], 'normal',{cached:[label]});
  for (const el of [app.sources[0],app.sources[2]]) {
    el.tag='span';
    el.closest=selector=>selector.includes('shreddit-post-flair') ? el : null;
  }
  app.command('START_TRANSLATION'); await app.done();
  assert.equal(app.count(),2);
  assert.equal(app.sources[1].children[0].textContent,'缓存 '+label);
  assert.deepEqual([...app.connections[0].texts],['Security news']);
  assert.equal(app.sources[0].hasAttribute('data-local-bilingual-source'),false);
  app.command('REMOVE_TRANSLATION');
});
