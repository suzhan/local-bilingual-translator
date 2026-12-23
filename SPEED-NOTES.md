# v0.6.0 speed changes / 速度优化

- Cache lookup runs outside the inference queue, in groups of up to 128 paragraphs. Only misses enter translation batches. Cache isolation, final validation, and session-only persistence remain unchanged.
- Scroll scans use IntersectionObserver and a reusable element index. Page content mutations invalidate the index. Browsers without the observer use the original full-scan fallback.
- Automatic scheduling is throttled instead of repeatedly resetting a debounce timer. After a viewport change, automatic runs finish the current batch then rescan the new view.
- Styles are read before insertion into the live DOM. The streaming parser keeps its string/escape cursor between chunks, reducing repeated scans of long outputs.

缓存查询独立于模型队列；滚动扫描复用附近段落索引；自动调度不再被持续滚动无限推迟；流式解析不重复扫描已收到的字符。模型、提示词和默认并发没有改变。

## Reproduce / 复测

Run `node --test tests/*.test.cjs`, then `node tests/speed-benchmark.cjs` with local Ollama running. The latter loads baseline worker code from commit `9c2ef1f` using `git show`, alternates old/new runs, and compares batches of 8 and 16 with the same 16 sentences. Override `BASELINE_REF`, `OLLAMA_MODEL`, or `OLLAMA_ENDPOINT` as needed. A Git checkout containing the baseline commit is required for this comparison script.

本机首轮对比：无缓存总耗时在 1.5–1.9 秒区间波动，16 段批次没有稳定优于 8 段，因此保留默认值。部分命中缓存时，新查询约 6ms 返回已有译文；旧版已有译文要等待前面未缓存批次完成。该计时包含模拟消息轮询，不包含真实 Chrome 绘制；模型冷启动、长文章和多任务负载应单独测量。

Final alternating comparison (qwen3:0.6b, same prompt, hot model):

| Scenario | v0.5.0 | v0.6.0 |
| --- | --- | --- |
| 16 uncached sentences, mean of 3 runs, batch 8 | 1538 ms | 1532 ms |
| First cached results, 14 cached sentences behind 2 new ones | 265 ms | 6 ms |
| Total time for that mixed-cache run | 271 ms | 218 ms |

该样本说明缓存等待明显减少；无缓存生成平均耗时基本不变，不能将缓存收益描述为模型整体推理加速。

The changes target cache latency and browser scheduling overhead. They do not claim a guaranteed improvement in model tokens per second. All 18 regression tests passed. Tests exercise cache bypass during blocked inference, cached-tail rendering, forward-only parsing, and offscreen layout avoidance, in addition to existing lifecycle regressions. Real Chrome rendering has not been benchmarked in this run. Reload the extension and refresh existing tabs when upgrading.
