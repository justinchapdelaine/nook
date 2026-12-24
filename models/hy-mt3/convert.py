"""Converts Tencent's Hy-MT3 1.8B into the files WebLLM loads. See README.md.

    python convert.py <folder with the original model> <output folder> [--quantization q4f16_1]
"""

import argparse
import dataclasses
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

from mlc_llm.interface.compile import compile  # noqa: E402
from mlc_llm.interface.compiler_flags import ModelConfigOverride, OptimizationFlags  # noqa: E402
from mlc_llm.interface.convert_weight import convert_weight  # noqa: E402
from mlc_llm.loader import ExternMapping  # noqa: E402
from mlc_llm.model import MODELS  # noqa: E402
from mlc_llm.model.qwen3 import qwen3_loader  # noqa: E402
from mlc_llm.quantization import QUANTIZATION  # noqa: E402
from mlc_llm.support.auto_target import detect_target_and_host  # noqa: E402
from tvm_tirx.runtime import cpu  # noqa: E402

NAME = "Hy-MT3-1.8B"
# As WebLLM's own builds: the window is what one request may use by default, the chunk how much of
# a prompt is read at once.
CONTEXT = 4096
CHUNK = 1024


def qwen3_config(config: dict) -> dict:
    """Hy-MT3's config as a Qwen3 one. The layers are the same; only the position setting is written differently."""
    scaling = config["rope_scaling"]
    if config["model_type"] != "hunyuan_v1_dense" or scaling["type"] != "dynamic" or scaling["factor"] != 1.0:
        raise ValueError("Not the Hy-MT3 this was written for")
    # Labelled "dynamic", but a fixed alpha only stretches the base, so it can be worked out here.
    dim = config["head_dim"]
    theta = config["rope_theta"] * scaling["alpha"] ** (dim / (dim - 2))
    dropped = {"rope_scaling", "architectures"}
    return {
        **{key: value for key, value in config.items() if key not in dropped},
        "model_type": "qwen3",
        "rope_theta": theta,
    }


def parameter_map(config, quantization) -> ExternMapping:
    """MLC's own Qwen3 name mapping, with Hy-MT3's names for the two norms inside attention."""
    mapping = qwen3_loader.huggingface(config, quantization)
    renamed = {".q_norm.": ".query_layernorm.", ".k_norm.": ".key_layernorm."}
    for names in mapping.param_map.values():
        for i, name in enumerate(names):
            for ours, theirs in renamed.items():
                name = name.replace(ours, theirs)
            names[i] = name
    return mapping


def chat_config(config: dict, quantization: str) -> dict:
    """The mlc-chat-config.json WebLLM reads. The prompt format is Tencent's chat_template.jinja."""
    return {
        "version": "0.1.0",
        "model_type": "qwen3",
        "quantization": quantization,
        "vocab_size": config["vocab_size"],
        "context_window_size": CONTEXT,
        "prefill_chunk_size": CHUNK,
        "sliding_window_size": -1,
        "attention_sink_size": -1,
        "temperature": 0.7,
        "top_p": 0.6,
        "repetition_penalty": 1.0,
        "tokenizer_files": ["tokenizer.json", "tokenizer_config.json"],
        "tokenizer_info": {
            "token_postproc_method": "byte_level",
            "prepend_space_in_encode": False,
            "strip_space_in_decode": False,
        },
        "conv_template": {
            "name": "hy-mt3",
            # Tencent's format puts <｜hy_place▁holder▁no▁3｜> after a system message. WebLLM fills this
            # in even when there is none, and Tencent's own prompts have none, so it is left out.
            "system_template": "{system_message}",
            "system_message": "",
            "system_prefix_token_ids": [config["bos_token_id"]],
            "add_role_after_system_message": True,
            "roles": {"user": "<｜hy_User｜>", "assistant": "<｜hy_Assistant｜>"},
            "role_templates": {
                "user": "{user_message}",
                "assistant": "{assistant_message}",
                "tool": "{tool_message}",
            },
            "messages": [],
            "seps": ["", "<｜hy_place▁holder▁no▁2｜>"],
            "role_content_sep": "",
            "role_empty_sep": "",
            "stop_str": [],
            "stop_token_ids": [config["eos_token_id"]],
            "function_string": "",
            "use_function_calling": False,
        },
        "pad_token_id": config["pad_token_id"],
        "bos_token_id": config["bos_token_id"],
        "eos_token_id": config["eos_token_id"],
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--quantization", default="q4f16_1")
    args = parser.parse_args()
    source, output = args.source.resolve(), args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    original = json.loads((source / "config.json").read_text())
    config = qwen3_config(original)
    quantization = QUANTIZATION[args.quantization]
    model = dataclasses.replace(
        MODELS["qwen3"], source={"huggingface-safetensor": parameter_map}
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

    lib = f"{NAME}-{args.quantization}-ctx4k_cs1k-webgpu.wasm"
    target, build = detect_target_and_host("webgpu")
    compile(
        config={**config, "context_window_size": CONTEXT, "prefill_chunk_size": CHUNK},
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
        json.dumps(chat_config(original, args.quantization), indent=2, ensure_ascii=False)
    )


if __name__ == "__main__":
    main()
