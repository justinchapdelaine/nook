# Converting Harrier 0.6B for WebLLM

E12 tries grouping tabs with an embedding model: [Harrier 0.6B](https://huggingface.co/microsoft/harrier-oss-v1-0.6b) from Microsoft (MIT licence). WebLLM has no build of it, so this folder makes one from Microsoft's own weights with [MLC](https://github.com/mlc-ai/mlc-llm), the tools WebLLM's models are made with. The result, about 336 MB, is not committed. It is packed into the bench only when it is in `bench/public/harrier/`, and E12 says so and skips Harrier when it isn't.

- [harrier_model.py](harrier_model.py): the model, as WebLLM's embedding pipeline calls it. Harrier has Qwen3's design, and MLC lists a Qwen3 embedding type, but that one is written for MLC's server: it needs a cache and leaves the last step, picking and scaling the answer, to the server. This version does both in the model, so WebLLM needs no changes.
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
hf download microsoft/harrier-oss-v1-0.6b --revision f9b9dc8d367d443f2479d27aa5d8d2850c0774ee --local-dir harrier
python bench/harrier/convert.py harrier bench/public/harrier/resolve/main
npm run bench:zip
```

`--quantization q4f32_1` makes the build for a GPU without `shader-f16`, such as the software one in the cloud test environment. The package holds one build at a time.

## How it was checked

The converted model's answers were compared with the original model run in PyTorch, with its weights rounded to 4 bits the same way. On E12's 200 tabs, through WebLLM on a software GPU, the vectors have a cosine similarity of 0.999 on average with that reference (0.998 at worst), and of 0.98 with the uncompressed model. Grouping E12's eleven windows from them scores a pair F1 of 0.78, the same as the reference, and 0.82 without compression.

Two things in MLC's defaults had to be avoided, both explained in the code: its token lookup unpacks the whole 300 MB table on every request, and in half precision it merges two steps in a way that stops with an error when several texts are sent at once. WebLLM also leaves out the closing token Harrier needs, so [lib/harrier.ts](../lib/harrier.ts) adds it.
