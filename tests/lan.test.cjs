const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./worker-harness.cjs');
const config = {endpoint:'http://192.0.2.10:11434',model:'sample'};
function check(worker) {
  return new Promise(resolve => worker.chrome.runtime.onMessage.emit({type:'CHECK_OLLAMA', config}, {}, resolve));
}
test('test uses LAN form values without saving and refreshes every time', async () => {
  assert.ok(require('../manifest.json').host_permissions.includes(config.endpoint+'/*'));
  const calls = [];
  const worker = setup(async url => {
    calls.push(url);
    return Response.json({models:[{name:'sample:latest'}]});
  });
  worker.chrome.storage.sync.set = () => assert.fail('unexpected save');
  for(let i=0;i<2;i++) assert.equal((await check(worker)).selectedInstalled,true);
  assert.deepEqual(calls, Array(2).fill(['/api/tags','/api/show']).flat().map(path=>config.endpoint+path));
});
test('LAN connection errors identify host, HTTP denial and missing model separately', async () => {
  assert.match((await check(setup(async()=>{throw new TypeError('Failed to fetch')}))).error,/192\.0\.2\.10:11434/);
  assert.match((await check(setup(async()=>new Response('',{status:403})))).error,/403/);
  const result = await check(setup(async()=>Response.json({models:[{name:'other'}]})));
  assert.equal(result.selectedInstalled,false);
  assert.equal(result.models[0],'other');
});
test('llama.cpp checks exact model ID and streams only translated content', async () => {
  const endpoint = 'http://192.0.2.10:8080/v1';
  const model = 'qwen4-35b-a3b';
  const app = setup(async (url, options) => {
    if (url === endpoint+'/models') return Response.json({data:[{id:model}]});
    assert.equal(url,endpoint+'/chat/completions');
    const body = JSON.parse(options.body);
    assert.equal(body.model,model);
    assert.equal(body.response_format.type,'json_schema');
    const chunks = [{reasoning_content:'ignored'},{content:'{"translations":['},{content:'"早上好！"]}'},{}];
    return new Response(chunks.map((delta,i)=>'data: '+JSON.stringify({choices:[{delta,finish_reason:i===3?'stop':null}]})+'\r\n\r\n').join('')+'data: [DONE]\n\n');
  });
  Object.assign(app.config,{endpoint:endpoint+'/',model});
  const status = await new Promise(resolve=>app.chrome.runtime.onMessage.emit({type:'CHECK_OLLAMA',config:app.config},{},resolve));
  assert.equal(status.selectedInstalled,true);
  const job=app.request(['Good morning!']);
  assert.equal((await job.done()).type,'done');
  assert.equal(job.messages.find(m=>m.type==='item').text,'早上好！');
});
test('update migrates only stale LAN endpoint and respects later overrides', async () => {
  const legacy = 'http://192.0.2.10:11434';
  for (const endpoint of [legacy+'/', 'http://127.0.0.1:11434','http://localhost:11434','http://192.0.2.10:8080/v1']) {
    const app = setup();
    const saved = {endpoint,model:'custom',batchSize:5};
    app.chrome.storage.sync.get = async defaults => ({...defaults,...saved});
    const update = () => new Promise(resolve => {
      app.chrome.storage.sync.set = async values => { Object.assign(saved,values); resolve(); };
      app.chrome.runtime.onInstalled.emit({reason:'update'});
    });
    await update();
    assert.equal(saved.batchSize,5);
    assert.equal(saved.endpoint,endpoint.startsWith(legacy)?'http://192.0.2.10:8080/v1':endpoint);
    assert.equal(saved.model,endpoint.startsWith(legacy)?'qwen4-35b-a3b':'custom');
    saved.endpoint=legacy;
    await update();
    assert.equal(saved.endpoint,legacy);
  }
});
test('LAN concurrency observes server limits, caps at four, probes once, and falls back safely',async()=>{
  for(const [slots,n] of [[1,1],[2,2],[8,4],[null,1]]){
    let calls=0;
    const app=setup(async url=>{calls++;assert.equal(url,'http://192.0.2.10:8080/props');return Response.json({total_slots:slots})});
    Object.assign(app.config,{endpoint:'http://192.0.2.10:8080/v1',autoSlots:true});
    const probe=()=>new Promise(resolve=>app.chrome.runtime.onMessage.emit({type:'SLOTS'},{},resolve));
    assert.deepEqual(await Promise.all([probe(),probe()]),[n,n]);assert.equal(calls,1);
  }
});
test('disk cache survives restart, stores hashed keys, expires and clears',async()=>{
  const data={};let calls=0;
  const disk={setAccessLevel:async()=>{},get:async()=>data,set:async v=>Object.assign(data,v)};
  const app=()=>setup(async()=>{calls++;return new Response(JSON.stringify({message:{content:'{"translations":["译文"]}'},done:true}))}, {},{},disk);
  const source=['Never store this original text'];
  await app().request(source).done();
  await new Promise(r=>setTimeout(r,250));
  assert.equal(JSON.stringify(data).includes(source[0]),false);
  await app().request(source).done();assert.equal(calls,1);
  data.translationsV6[0][2]=Date.now()-1;
  const last=app();await last.request(source).done();assert.equal(calls,2);
  last.chrome.runtime.getURL=()=> 'options';
  assert.equal(await new Promise(resolve=>last.chrome.runtime.onMessage.emit({type:'CLEAR_CACHE'},{url:'options'},resolve)),true);
  assert.equal(data.translationsV6.length,0);
  await last.request(source).done();assert.equal(calls,3);
});
test('incognito requests cannot read or write normal-tab translations',async()=>{
  let calls=0;
  const app=setup(async()=>new Response(JSON.stringify({message:{content:JSON.stringify({translations:['译文'+(++calls)]})},done:true})));
  for(const [privateTab,expected] of [[false,'译文1'],[true,'译文2'],[true,'译文3'],[false,'译文1']]){
    const job=app.request(['Private example'],'translate',privateTab);await job.done();
    assert.equal(job.messages.find(m=>m.type==='item').text,expected);
  }
  assert.equal(calls,3);
});
