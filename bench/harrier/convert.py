"""Converts one of Microsoft's Harrier models (0.6B or 270M) into the files Nook Bench packs for E12. See README.md.

    python convert.py <folder with the original model> <output folder> [--quantization q4f16_1]
"""

import argparse
import dataclasses
import functools
import json
import os
import shutil
import sys
import tempfile
import types
from pathlib import Path

# Only the compiler half of mlc_llm is needed. Its __init__ also loads the native server engine,
# which would have to be built first, so stand in an empty package that points at the same folder.
os.environ.setdefault("SKIP_LOADING_MLCLLM_SO", "1")
package = types.ModuleType("mlc_llm")
package.__path__ = [os.path.join(os.environ["MLC_LLM_SOURCE_DIR"], "python", "mlc_llm")]
sys.modules["mlc_llm"] = package

import tvm_tirx  # noqa: E402
from mlc_llm.compiler_pass import pipeline  # noqa: E402
from mlc_llm.interface.compile import compile  # noqa: E402
from mlc_llm.interface.compiler_flags import ModelConfigOverride, OptimizationFlags  # noqa: E402
from mlc_llm.interface.convert_weight import convert_weight  # noqa: E402
from mlc_llm.model import MODELS  # noqa: E402
from mlc_llm.model.qwen3 import qwen3_loader  # noqa: E402
from mlc_llm.quantization import QUANTIZATION, make_quantization_functions  # noqa: E402
from mlc_llm.support.auto_target import detect_target_and_host  # noqa: E402
from tvm_tirx.runtime import cpu  # noqa: E402

from harrier_model import GEMMA_SHRINK, HarrierModel, is_gemma  # noqa: E402

# For half precision, MLC merges "add, then normalize" into one step that only handles a single text
# or a single token at a time. We send several whole texts, which makes it fail when it runs.
pipeline.FuseAddRMSNorm = lambda target: tvm_tirx.transform.Sequential([])

# Texts longer than CONTEXT tokens are refused; WebLLM sends BATCH texts at a time.
CONTEXT = 256
BATCH = 16

# By the model_type in the original config.json. WebLLM leaves the tokenizer's own first and last
# tokens out, so the bench puts them around each text.
HARRIERS = {
    "qwen3": {"name": "Harrier 0.6B", "id": "harrier-0.6b", "wrap": ["", "<|endoftext|>"]},
    "gemma3_text": {"name": "Harrier 270M", "id": "harrier-270m", "wrap": ["<bos>", "<eos>"]},
}


def gemma_norm(shrink: int, weight, dtype):
    """Gemma stores a norm's weight without the 1 that belongs in it."""
    return ((weight + 1) / shrink).astype(dtype)


def parameter_map(config, quantization):
    """MLC's own Qwen3 name mapping, taking the parameter names from HarrierModel."""
    original = qwen3_loader.Qwen3LMHeadModel
    qwen3_loader.Qwen3LMHeadModel = HarrierModel
    try:
        mapping = qwen3_loader.huggingface_embedding(config, quantization)
    finally:
        qwen3_loader.Qwen3LMHeadModel = original
    if is_gemma(config):
        for name, func in mapping.map_func.items():
            if name.endswith("norm.weight"):
                shrink = GEMMA_SHRINK if "layernorm" in name and ".post_" in name else 1
                mapping.map_func[name] = functools.partial(gemma_norm, shrink, **func.keywords)
    return mapping


def chat_config(config: dict, quantization: str) -> dict:
    """The mlc-chat-config.json WebLLM reads. The chat fields must be there but go unused."""
    return {
        "version": "0.1.0",
        "model_type": "harrier",
        "quantization": quantization,
        "vocab_size": config["vocab_size"],
        "context_window_size": CONTEXT,
        "prefill_chunk_size": CONTEXT,
        "sliding_window_size": -1,
        "attention_sink_size": -1,
        "tokenizer_files": ["tokenizer.json", "tokenizer_config.json"],
        "tokenizer_info": {
            "token_postproc_method": "byte_level",
            "prepend_space_in_encode": False,
            "strip_space_in_decode": False,
        },
        "conv_template": {
            "name": "LM",
            "system_template": "{system_message}",
            "system_message": "",
            "roles": {"user": "", "assistant": ""},
            "role_templates": {"user": "{user_message}", "assistant": "{assistant_message}"},
            "messages": [],
            "seps": [""],
            "stop_str": [],
            "stop_token_ids": [config["eos_token_id"]],
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--quantization", default="q4f16_1")
    args = parser.parse_args()
    source, output = args.source.resolve(), args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    config = json.loads((source / "config.json").read_text())
    known = HARRIERS[config["model_type"]]
    # Gemma's name for the setting MLC's Qwen3 config needs.
    config.setdefault("hidden_act", config.get("hidden_activation"))
    quantization = QUANTIZATION[args.quantization]
    model = dataclasses.replace(
        MODELS["qwen3-embedding"],
        name="harrier",
        model=HarrierModel,
        source={"huggingface-safetensor": parameter_map},
        quantize=make_quantization_functions(HarrierModel),
    )

    with tempfile.TemporaryDirectory() as folder:
        config_file = Path(folder) / "config.json"
        config_file.write_text(json.dumps(config))
        convert_weight(
            config=config_file,
            quantization=quantization,
            model=model,
            device=cpu(),
            source=source / "model.safetensors",
            source_format="huggingface-safetensor",
            output=output,
        )

    lib = f"{known['id']}-{args.quantization}-ctx{CONTEXT}-batch{BATCH}-webgpu.wasm"
    target, build = detect_target_and_host("webgpu")
    sizes = {
        "context_window_size": CONTEXT,
        "prefill_chunk_size": CONTEXT,
        "max_batch_size": BATCH,
    }
    compile(
        config={**config, **sizes},
        quantization=quantization,
        model_type=model,
        target=target,
        opt=OptimizationFlags(),
        build_func=build,
        system_lib_prefix="",
        output=output / lib,
        overrides=ModelConfigOverride(),
    )

    for name in ("tokenizer.json", "tokenizer_config.json"):
        shutil.copy(source / name, output)
    (output / "mlc-chat-config.json").write_text(
        json.dumps(chat_config(config, args.quantization), indent=2)
    )
    size = json.loads((output / "tensor-cache.json").read_text())["metadata"]["ParamBytes"]
    # What the bench reads to know which build it was packed with (bench/lib/harrier.ts).
    summary = {
        "name": known["name"],
        "id": known["id"],
        "wrap": known["wrap"],
        "quantization": args.quantization,
        "lib": lib,
        "needsF16": "f16" in args.quantization,
        "bytes": int(size),
    }
    (output / "build.json").write_text(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
