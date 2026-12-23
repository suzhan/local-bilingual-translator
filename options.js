const DEFAULTS = {
  endpoint: "http://127.0.0.1:11434", model: "qwen3:0.6b", batchSize: 8,
  autoSlots: true, idleFill: true, concurrency: 1, autoTranslate: false, autoDomains: [], disabledDomains: [], noAutoDomains: []
};
const DOMAIN_LIST_IDS = new Set(["autoDomains", "disabledDomains", "noAutoDomains"]);
const ids = Object.keys(DEFAULTS);
const originCommand = `launchctl setenv OLLAMA_ORIGINS "chrome-extension://${chrome.runtime.id}"`;
document.querySelector("#originCommand").textContent = originCommand;
document.querySelector("#copyCommand").addEventListener("click", async () => {
  await navigator.clipboard.writeText(originCommand);
  document.querySelector("#copyCommand").textContent = "已复制";
});

async function restore() {
  const values = await chrome.storage.sync.get(DEFAULTS);
  ids.forEach((id) => {
    const element = document.getElementById(id);
    if (element.type === "checkbox") element.checked = values[id];
    else if (DOMAIN_LIST_IDS.has(id)) element.value = (values[id] || []).join("\n");
    else element.value = values[id];
  });
}

document.querySelector("#save").addEventListener("click", async () => {
  try {
    const chosen = provider.value ? readProfile() : null;
    if (chosen) await grant(chosen);
    const values = {
      endpoint: document.querySelector("#endpoint").value.trim().replace(/\/+$/, ""),
      model: document.querySelector("#model").value.trim(),
      batchSize: Math.min(32, Math.max(1, (Number(document.querySelector("#batchSize").value) || 8))),
      concurrency: Math.min(4, Math.max(1, (Number(document.querySelector("#concurrency").value) || 1))),
      autoSlots: document.querySelector("#autoSlots").checked,
      idleFill: document.querySelector("#idleFill").checked,
      autoTranslate: document.querySelector("#autoTranslate").checked,
      autoDomains: parseDomains(document.querySelector("#autoDomains").value),
      disabledDomains: parseDomains(document.querySelector("#disabledDomains").value),
      noAutoDomains: parseDomains(document.querySelector("#noAutoDomains").value)
    };
    const next = {active:chosen?.id || '',list:profiles.list.slice()};
    if (chosen) {
      const index = next.list.findIndex(p=>p.id === chosen.id);
      if (index < 0) next.list.push(chosen); else next.list[index] = chosen;
    }
    await chrome.storage.sync.set(values);
    await saveProviders(next);
    flash("saveResult", "设置已保存", true);
    await refreshSlots();
  } catch(error) { flash("saveResult",error.message,false); }
});

function parseDomains(value) {
  return [...new Set(value.split(/[\n,]+/).map((item) => item.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].replace(/^www\./, "").replace(/:\d+$/, "")).filter(Boolean))];
}

document.querySelector("#test").addEventListener("click", async () => {
  const button = document.querySelector("#test");
  button.disabled = true;
  flash("testResult", "正在连接…");
  try {
    const config = {
      endpoint: document.querySelector("#endpoint").value.trim().replace(/\/+$/, ""),
      model: document.querySelector("#model").value.trim()
    };
    const response = await chrome.runtime.sendMessage({ type: "CHECK_OLLAMA", config });
    if (!response?.ok) throw new Error(response?.error || "连接失败");
    if (!response.selectedInstalled) {
      const names = response.models.slice(0, 8).join("、") || "无";
      throw new Error(`已连接，未找到 ${config.model}。可用模型（最多 8 个）：${names}`);
    }
    flash("testResult", "连接成功，模型可用。点击「保存设置」生效。", true);
  } catch (error) {
    flash("testResult", error.message, false);
  } finally { button.disabled = false; }
});

function flash(id, message, ok) {
  const target = document.getElementById(id);
  target.textContent = message;
  target.className = ok === undefined ? "" : ok ? "ok" : "bad";
}

document.querySelector("#lanPreset").addEventListener("click", () => {
  document.querySelector("#endpoint").value = "http://192.0.2.10:8080/v1";
  document.querySelector("#model").value = "qwen4-35b-a3b";
  flash("testResult", "已填入，测试连接后请保存设置。");
});

document.querySelector('#clearCache').addEventListener('click', async () => {
  const ok = await chrome.runtime.sendMessage({type:'CLEAR_CACHE'}).catch(() => false);
  flash('cacheResult', ok ? '本机翻译缓存已清空' : '清空失败，请重试', ok);
});
async function refreshSlots() {
  const n = await chrome.runtime.sendMessage({type:'SLOTS'}).catch(() => null);
  if (n) document.querySelector('#slots').textContent = '已保存配置的有效并发数为 ' + n;
}

const byId = id => document.getElementById(id);
const provider = byId('provider');
let profiles = {active:'',list:[]};
const current = () => profiles.list.find(p => p.id === provider.value);

function showProfile() {
  const item = current();
  byId('local').hidden = !!provider.value;
  byId('external').hidden = !provider.value;
  byId('deleteProvider').hidden = !item;
  byId('save').textContent = provider.value ? '保存并使用此服务' : '保存设置';
  byId('providerName').value = item?.name || '';
  byId('remoteEndpoint').value = item?.endpoint || '';
  byId('remoteModel').value = item?.model || '';
  byId('stream').checked = item?.stream !== false;
  byId('key').value = '';
  byId('key').placeholder = item ? '已保存，留空沿用原密钥' : '粘贴密钥，不含 Bearer';
  flash('externalResult','');
  flash('saveResult','');
}
function renderProviders() {
  provider.replaceChildren(new Option('本机或局域网',''));
  for (const item of profiles.list) provider.add(new Option(item.name + ' · ' + item.model,item.id));
  provider.add(new Option('＋ 添加 OpenAI 兼容服务','new'));
  provider.value = profiles.active;
  showProfile();
}
function readProfile() {
  const old = current();
  const endpoint = Providers.base(byId('remoteEndpoint').value);
  const key = byId('key').value.trim();
  if (!key && old && old.endpoint !== endpoint) throw new Error('地址已更改，请重新输入对应的 API Key');
  return Providers.validate({id:old?.id || crypto.randomUUID(),name:byId('providerName').value,
    endpoint, model:byId('remoteModel').value, apiKey:key || old?.apiKey, stream:byId('stream').checked});
}
async function grant(item) {
  const allowed = await chrome.permissions.request({origins:[Providers.origin(item.endpoint)]});
  if (!allowed) throw new Error('未授权该服务地址，配置未切换');
}
async function saveProviders(next) {
  const changed = JSON.stringify(profiles.list.find(p=>p.id===profiles.active)) !==
    JSON.stringify(next.list.find(p=>p.id===next.active));
  await chrome.storage.local.set({providers:next});
  profiles = next;
  renderProviders();
  if (changed) {
    const tabs = await chrome.tabs.query({});
    await Promise.allSettled(tabs.filter(t=>t.id).map(t=>chrome.tabs.sendMessage(t.id,{type:'PROVIDER_CHANGED'})));
  }
}
provider.addEventListener('change',showProfile);
byId('remoteEndpoint').addEventListener('input',()=>{
  byId('key').value = '';
  byId('key').placeholder = '更换地址后请重新输入 API Key';
  flash('externalResult','');
});
byId('testExternal').addEventListener('click',async()=>{
  const button = byId('testExternal');
  button.disabled = true;
  try {
    const item = readProfile();
    await grant(item);
    flash('externalResult','正在测试翻译…');
    const result = await chrome.runtime.sendMessage({type:'TEST_EXTERNAL', profile:item});
    if (!result?.ok) throw new Error(result?.error || '测试失败');
    flash('externalResult','测试成功 · ' + result.sample + '。保存设置后生效。',true);
  } catch(error) { flash('externalResult',error.message,false); }
  finally {button.disabled=false;}
});
byId('deleteProvider').addEventListener('click',async()=>{
  const old=current();
  if (!old || !confirm('删除「'+old.name+'」及本机密钥？若正在使用，将切回本机或局域网。')) return;
  try {
    await saveProviders({active:profiles.active === old.id ? '' : profiles.active,
      list:profiles.list.filter(p=>p.id!==old.id)});
    flash('saveResult','配置已删除',true);
    await refreshSlots();
  } catch(error) {flash('saveResult',error.message,false);}
});
async function init() {
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  const data = await chrome.storage.local.get('providers');
  profiles = data.providers || profiles;
  renderProviders();
  await restore();
  byId('save').disabled=false;
  await refreshSlots();
}
byId('save').disabled=true;
init().catch(error=>flash('saveResult',error.message,false));
