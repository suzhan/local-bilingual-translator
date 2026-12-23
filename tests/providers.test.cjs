const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup}=require('./worker-harness.cjs');
const profile={id:'a',name:'Demo',model:'test-zh',endpoint:'https://example.org/compatible/v1/chat/completions',apiKey:'fake-test-only',stream:true};
function service(fetchImpl,p=profile){
  const providers={active:p.id,list:[p]};
  const disk={get:async()=>({providers}),set:async()=>{},setAccessLevel:async()=>{}};
  const app=setup(fetchImpl,{},{},disk);
  app.chrome.permissions={contains:async q=>q.origins[0]==='https://example.org/*'};
  app.chrome.runtime.getURL=()=> 'options';
  return app;
}
function reply(content='{"translations":["早上好。"]}'){
  return Response.json({choices:[{message:{content},finish_reason:'stop'}]});
}
test('third party stream uses exact endpoint, bearer key, standard payload and ordered translated items',async()=>{
  let request;
  const app=service(async(url,options)=>{
    request={url,options};
    return new Response('data: '+JSON.stringify({choices:[{delta:{content:'{"translations":["早上好。"]}'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  });
  const job=app.request(['Good morning.']);
  assert.equal((await job.done()).type,'done');
  assert.equal(job.messages.find(m=>m.type==='item').text,'早上好。');
  assert.equal(request.url,profile.endpoint);
  assert.equal(request.options.headers.Authorization,'Bearer '+profile.apiKey);
  assert.equal(request.options.redirect,'error');
  assert.deepEqual(Object.keys(JSON.parse(request.options.body)).sort(),['messages','model','stream']);
  assert.ok(!JSON.stringify(job.messages).includes(profile.apiKey));
});
test('custom path and non-stream JSON returned in Markdown',async()=>{
  let path,body;
  const app=service(async(url,opts)=>{path=url;body=JSON.parse(opts.body);return reply('```json\n{"translations":["翻译测试"]}\n```')},{...profile,endpoint:'https://example.org/gateway/',stream:false});
  const job=app.request(['Translation test']);assert.equal((await job.done()).type,'done');
  assert.equal(job.messages.find(m=>m.type==='item').text,'翻译测试');
  assert.equal(path,'https://example.org/gateway/chat/completions');assert.equal(body.stream,false);
});
test('refuses invalid endpoints or missing host permission before fetch',async()=>{
  let calls=0;
  for(const endpoint of ['http://example.org/v1','https://user@host.test/v1','https://example.org/?key=invalid','https://elsewhere.test/v1']){
    const app=service(async()=>{calls++;return reply()},{...profile,endpoint});
    assert.equal((await app.request(['Sample']).done()).type,'error');
  }
  assert.equal(calls,0);
});
test('service error does not echo credential',async()=>{
  const app=service(async()=>new Response(profile.apiKey,{status:401}));
  const err=await app.request(['Sample']).done();
  assert.match(err.error,/401/);assert.ok(!err.error.includes(profile.apiKey));
});
test('settings test uses fixed sample, bypasses cache and retains active config',async()=>{
  const calls=[];
  const app=service(async(url,opts)=>{calls.push(JSON.parse(opts.body));return reply()});
  const result=await new Promise(resolve=>app.chrome.runtime.onMessage.emit({type:'TEST_EXTERNAL',profile:{...profile,model:'temporary'}},{url:'options'},resolve));
  assert.equal(result.sample,'早上好。');
  await app.request(['Good morning.']).done();
  assert.deepEqual(calls.map(c=>c.model),['temporary','test-zh']);
  assert.equal(calls[0].messages[1].content,'["Good morning."]');
});
