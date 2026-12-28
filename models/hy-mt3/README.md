# Converting Hy-MT3 for WebLLM

[Hy-MT3 1.8B](https://huggingface.co/tencent/Hy-MT3-1.8B) is Tencent's translation model (Apache 2.0, 102 languages). WebLLM has no build of it, so [convert.py](convert.py) makes one from Tencent's own weights with [MLC](https://github.com/mlc-ai/mlc-llm), the tools WebLLM's models are made with. Nook translates with it (`translator` in [models/models.json](../../models/models.json)). The result, about 1 GB a build, is not committed; it is hosted at [Plateule/Hy-MT3-1.8B-MLC](https://huggingface.co/Plateule/Hy-MT3-1.8B-MLC).

MLC doesn't list Hy-MT3's design (`hunyuan_v1_dense`), but it is Qwen3's under other names, which MLC does support. The script only renames the two norms inside attention, and works out one position setting (`rope_theta`) that Tencent's config writes as a stretch factor.

## Converting

Set up the tools and the environment variables as for [Harrier](../harrier/README.md#once-the-tools), then:

```sh
hf download tencent/Hy-MT3-1.8B --local-dir hy-mt3
python models/hy-mt3/convert.py hy-mt3 out/q4f16_1 --quantization q4f16_1
python models/hy-mt3/convert.py hy-mt3 out/q4f32_1 --quantization q4f32_1
```

Each build takes about 8 minutes on 4 cores. WebLLM loads `q4f16_1` on graphics cards with `shader-f16` and `q4f32_1` on the others.

## Hosting

The repository on Hugging Face holds each build's weights in a folder of its name, and both `.wasm` libraries in `lib/`. Nook downloads only the weights: `npm run fetch:libs` puts the libraries in the package and checks them against the SHA-256 in [models/models.json](../../models/models.json), so update those after converting again. Give new weights a new address too, or browsers that have the old files keep them.

## Prompts

Nook uses Tencent's own prompt, from the model card, as one user message with no system message, one text at a time (`translatePrompt` in [translate.ts](../../extension/core/tasks/translate.ts)). It names the source language when it is known, which the card's prompt doesn't. Tencent's format puts a separator after a system message, which WebLLM would also add when there is none, so the build leaves it out.
