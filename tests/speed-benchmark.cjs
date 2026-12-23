// Same prompt/model, alternating revisions. No model unloads or Ollama configuration changes.
const { execFileSync } = require('node:child_process');
const { setup } = require('./worker-harness.cjs');
const baseline = process.env.BASELINE_REF || '9c2ef1f';
const sources = Object.fromEntries(['background.js', 'translation-core.js'].map(name =>
  [name, execFileSync('git', ['show', `${baseline}:${name}`], { encoding: 'utf8' })]));
const texts = [
  'Local translation keeps your browsing content on this computer.',
  'The service is healthy and all database replicas are online.',
  'Check the network connection before restarting the application.',
  'The deployment completed successfully without any downtime.',
  'A rolling update replaces the old containers one at a time.',
  'The cache reduces repeated work and improves response time.',
  'Please preserve the original numbers, URLs and product names.',
  'The server received too many requests within the last minute.',
  'You can cancel the current task and start a new translation.',
  'Automatic translation processes new content as you scroll.',
  'A smaller first batch makes the first paragraph appear earlier.',
  'The backup should be stored separately from the production data.',
  'This setting controls the maximum number of concurrent requests.',
  'The model stays loaded for thirty minutes after the request.',
  'The application displays a clear error when the server is offline.',
  'Measure latency and translation quality using the same input text.'
];
async function measure(modern, size, cachedTail) {
  let calls = 0;
  const app = setup((...args) => { calls++; return fetch(...args); }, {}, modern ? {} : sources);
  Object.assign(app.config, { endpoint: process.env.OLLAMA_ENDPOINT || 'http://127.0.0.1:11434', model: process.env.OLLAMA_MODEL || 'qwen3:0.6b' });
  const values = new Map();
  let start = null, cacheMs = null;
  async function request(items, type = 'translate') {
    const req = app.request(items.map(i => i.text), type);
    const final = await req.done();
    if (final.type !== 'done') throw new Error(final.error);
    for (const message of req.messages.filter(m => m.type === 'item')) {
      values.set(items[message.index].text, message.text);
      if (start !== null && message.cached) cacheMs ??= performance.now() - start;
    }
  }
  const items = texts.map(text => ({ text }));
  if (cachedTail) await request(items.slice(2));
  values.clear(); calls = 0;
  start = performance.now();
  if (modern) await request(items, 'lookup');
  for (const batch of app.context.TranslationCore.batches(items.filter(i => !values.has(i.text)), size)) await request(batch);
  if (values.size !== texts.length) throw new Error('Missing translations');
  return { revision: modern ? 'new' : baseline, batch: size, cachedTail, cacheMs: cacheMs === null ? null : Math.round(cacheMs), totalMs: Math.round(performance.now() - start), calls };
}
(async () => {
  await measure(false, 8, false);
  const rows = [];
  for (let round = 0; round < 3; round++) {
    const modes = round % 2 ? [[true, 16], [true, 8], [false, 8]] : [[false, 8], [true, 8], [true, 16]];
    for (const [modern, size] of modes) rows.push({ round: round + 1, ...await measure(modern, size, false) });
  }
  for (const modern of [false, true]) rows.push(await measure(modern, modern ? 16 : 8, true));
  console.table(rows);
  console.log('Hot local model; includes harness polling, excludes real Chrome layout. Same 16 sentences and unchanged translation prompt.');
})().catch(error => { console.error(error); process.exitCode = 1; });
