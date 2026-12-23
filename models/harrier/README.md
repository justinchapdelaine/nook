# Converting Harrier for WebLLM

Nook groups tabs with an embedding model, Microsoft's Harrier 270M, and E12 compared the two sizes, [0.6B](https://huggingface.co/microsoft/harrier-oss-v1-0.6b) and [270M](https://huggingface.co/microsoft/harrier-oss-v1-270m). WebLLM has no build of either, so this folder makes them from Microsoft's own weights with [MLC](https://github.com/mlc-ai/mlc-llm), the tools WebLLM's models are made with. The results, about 336 and 151 MB, are not committed. Each is packed into the bench only when it is in `bench/public/harrier/`, and E12 says so and skips Harrier when neither is.

- [harrier_model.py](harrier_model.py): the model, as WebLLM's embedding pipeline calls it. The two sizes share a name but not a design: 0.6B is built like Qwen3 and 270M like Gemma 3. MLC lists a Qwen3 embedding type, but it is written for MLC's server: it needs a cache and leaves the last step, picking and scaling the answer, to the server. This version does both in the model, so WebLLM needs no changes.
- [convert.py](convert.py): converts the weights to 4 bits and compiles the model code, in one command of about 3 minutes.

## Once: the tools

What it was made with: mlc-llm at commit `f84d991` with its submodules (TVM `45221f2`), Python 3.13, LLVM 18, emsdk 3.1.56, on Linux.

1. Clone mlc-llm with its submodules, and emsdk, and activate emsdk 3.1.56.
2. Build TVM in `3rdparty/tvm/build` with CMake, with `-DTVM_TIRX_USE_LLVM="/usr/bin/llvm-config --link-shared"` (needs `llvm-18-dev`, `libzstd-dev` and `zlib1g-dev`). MLC's own server engine isn't needed.
3. In `web/` of mlc-llm, run `make dist/wasm/mlc_wasm_runtime.bc`; in `3rdparty/tvm/web/`, run `make dist/wasm/wasm_runtime.bc dist/wasm/tvmjs_support.bc dist/wasm/webgpu_runtime.bc`. Set `TVM_SOURCE_DIR` and `TVM_HOME` to `3rdparty/tvm` for both.
4. In a Python environment, install TVM's bundled `tvm-ffi` from source, and `apache-tvm-ffi-orcjit`, `numpy`, `torch`, `transformers`, `safetensors`, `ml_dtypes`, `pydantic`, `tqdm` and `requests`.

## Converting

```sh
M=/path/to/mlc-llm
export MLC_LLM_SOURCE_DIR=$M TVM_HOME=$M/3rdparty/tvm
export TVM_LIBRARY_PATH=$TVM_HOME/build/lib TVM_TIRX_LIBRARY_PATH=$TVM_HOME/build/lib
export PYTHONPATH=$TVM_HOME/python:$TVM_HOME/3rdparty/tvm-tirx/python:$M/python
hf download microsoft/harrier-oss-v1-0.6b --revision f9b9dc8d367d443f2479d27aa5d8d2850c0774ee --local-dir harrier-0.6b
hf download microsoft/harrier-oss-v1-270m --revision 31de22b673913c7d658c0f03f792d77c2dcf8ebd --local-dir harrier-270m
python models/harrier/convert.py harrier-0.6b bench/public/harrier/harrier-0.6b/resolve/main
python models/harrier/convert.py harrier-270m bench/public/harrier/harrier-270m/resolve/main
npm run bench:zip
```

`--quantization q4f32_1` makes the build for a GPU without `shader-f16`, such as the software one in the cloud test environment. The package holds one build of each size.

## How it was checked

The converted models' answers were compared with the original models run in PyTorch, with their weights rounded to 4 bits the same way. On E12's 200 tabs, through WebLLM on a software GPU, the vectors have a cosine similarity of 0.999 on average with that reference and of 0.97 to 0.98 with the uncompressed model, for both sizes. Grouping E12's eleven windows from them scores a pair F1 of 0.78 for 0.6B and 0.74 for 270M (0.82 and 0.70 without compression, so differences this small are partly luck).

For 270M, the running values are also made 8 times smaller, because Gemma's grow past what half precision can hold.

Two things in MLC's defaults had to be avoided, both explained in the code: its token lookup unpacks the whole 300 MB table on every request, and in half precision it merges two steps in a way that stops with an error when several texts are sent at once. WebLLM also leaves out the tokens Harrier needs at the ends of a text, so [bench/lib/harrier.ts](../../bench/lib/harrier.ts) adds them.
