# Converting Hy-MT3 for WebLLM

[Hy-MT3 1.8B](https://huggingface.co/tencent/Hy-MT3-1.8B) is Tencent's translation model (Apache 2.0, 102 languages). WebLLM has no build of it, so [convert.py](convert.py) makes one from Tencent's own weights with [MLC](https://github.com/mlc-ai/mlc-llm), the tools WebLLM's models are made with. It is a trial for Nook Bench; Nook doesn't use it. The result, about 1 GB, is not committed.

MLC doesn't list Hy-MT3's design (`hunyuan_v1_dense`), but it is Qwen3's under other names, which MLC does support. The script only renames the two norms inside attention, and works out one position setting (`rope_theta`) that Tencent's config writes as a stretch factor.

## Converting

Set up the tools and the environment variables as for [Harrier](../harrier/README.md#once-the-tools), then:

```sh
hf download tencent/Hy-MT3-1.8B --local-dir hy-mt3
python models/hy-mt3/convert.py hy-mt3 bench/public/hy-mt3/resolve/main
npm run bench:zip
```

It takes about 8 minutes on 4 cores. The bench lists the model only when that folder is there. After converting again, put the new library's SHA-256 in [bench/models.json](../../bench/models.json). In a browser that had already unpacked the old build, press **Delete** and then **Unpack** in the bench: it keeps using the old files until then.

## Prompts

Use Tencent's own prompts, from the model card, as one user message with no system message. Tencent's format puts a separator after a system message, which WebLLM would also add when there is none, so the build leaves it out.
