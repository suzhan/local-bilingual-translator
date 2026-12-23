const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function event() { const listeners = []; return { addListener: fn => listeners.push(fn), emit: (...args) => listeners.forEach(fn => fn(...args)) }; }
function setup(fetchImpl, session = {}, sources = {}, local) {
  const config = { endpoint: 'http://localhost:11434', model: 'test', temperature: 0.1, concurrency: 1 };
  const chrome = { runtime: { onInstalled: event(), onConnect: event(), onMessage: event() }, storage: { local, onChanged: event(), sync: { get: async defaults => ({ ...defaults, ...config }), set: async () => {} }, session: { get: async () => session, set: async value => Object.assign(session, value) } } };
  const context = vm.createContext({ chrome, crypto: require("node:crypto").webcrypto, TextEncoder, URL, fetch: fetchImpl, performance, AbortController, AbortSignal, DOMException, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval });
  const read = name => sources[name] ?? fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
  context.importScripts = name => vm.runInContext(read(name), context);
  vm.runInContext(read('background.js'), context);
  function request(texts, type = 'translate', incognito = false) {
    const messages = []; const port = { sender:{tab:{incognito}}, name: 'translation-v4', onDisconnect: event(), onMessage: event(), postMessage: message => messages.push(message) };
    chrome.runtime.onConnect.emit(port); port.onMessage.emit({ type, texts });
    return { messages, cancel: () => port.onDisconnect.emit(), done: async () => {
      for (let i = 0; i < 36000; i++) { const final = messages.find(m => ['done', 'error'].includes(m.type)); if (final) { port.onDisconnect.emit(); return final; } await sleep(5); }
      port.onDisconnect.emit(); throw new Error('test request timed out');
    } };
  }
  return { request, config, chrome, context };
}

module.exports = { setup };
