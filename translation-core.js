/* Shared pure helpers: imported by the worker and content script; tested with node:test. */
(() => {
  function batches(items, size = 8) {
    const result = [];
    let current = [], chars = 0;
    for (const item of items) {
      // A tiny first batch reduces prompt latency; cap later batches by text length too.
      const limit = result.length ? Math.min(32, Math.max(1, size)) : Math.min(2, size);
      const budget = result.length ? 1800 : 600;
      if (current.length && (current.length >= limit || chars + item.text.length > budget)) {
        result.push(current); current = []; chars = 0;
      }
      current.push(item); chars += item.text.length;
    }
    if (current.length) result.push(current);
    return result;
  }

  // Emit only fully decoded JSON string items. Never paint an unterminated escape/string.
  class TranslationParser {
    constructor(onItem) {
      this.onItem = onItem; this.buffer = ''; this.pos = 0; this.started = false; this.count = 0;
      this.stringStart = -1; this.escaped = false;
    }
    push(text) {
      this.buffer += text;
      if (!this.started) {
        const match = /^\s*\{\s*"translations"\s*:\s*\[/.exec(this.buffer);
        if (!match) return;
        this.pos = match[0].length; this.started = true;
      }
      while (this.pos < this.buffer.length) {
        if (this.stringStart < 0) {
          while (/[\s,]/.test(this.buffer[this.pos] || '\0')) this.pos++;
          if (this.buffer[this.pos] !== '"') return;
          this.stringStart = this.pos++;
        }
        while (this.pos < this.buffer.length) {
          const char = this.buffer[this.pos++];
          if (this.escaped) { this.escaped = false; continue; }
          if (char === '\\') { this.escaped = true; continue; }
          if (char !== '"') continue;
          const value = JSON.parse(this.buffer.slice(this.stringStart, this.pos));
          this.stringStart = -1;
          this.onItem(this.count++, value);
          break;
        }
      }
    }
  }
  function cacheKey(config, text) {
    return JSON.stringify(['v5', config.endpoint.replace(/\/+$/, ''), config.model, config.temperature, text]);
  }
  globalThis.TranslationCore = { batches, TranslationParser, cacheKey };
})();
