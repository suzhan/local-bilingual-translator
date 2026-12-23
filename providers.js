(() => {
  function base(input) {
    let url;
    try { url = new URL(input.trim()); } catch { throw new Error('请填写完整的 HTTPS 接口地址'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.hostname.includes('*')) {
      throw new Error('第三方地址仅支持 HTTPS，请勿在地址中填写密钥、查询参数或片段');
    }
    return url.href.replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/i, '').replace(/\/+$/, '');
  }
  function origin(endpoint) { return new URL(base(endpoint)).origin + '/*'; }
  function validate(profile) {
    const endpoint = base(profile.endpoint);
    const model = profile.model.trim();
    if (!model) throw new Error('请填写模型 ID');
    if (!profile.apiKey || !/^[!-~]+$/.test(profile.apiKey)) throw new Error('请填写有效的 API Key，不含 Bearer 前缀');
    return {id:profile.id, name:profile.name.trim() || model, endpoint, model,
      apiKey:profile.apiKey, stream:profile.stream !== false, external:true};
  }
  globalThis.Providers = {base,origin,validate};
})();
