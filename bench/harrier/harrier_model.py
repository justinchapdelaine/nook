"""Harrier 0.6B (Qwen3 layers) as a WebLLM embedding model.

WebLLM calls `prefill(ids, mask)` with right-padded batches and reads the output at position 0
of each row. MLC's own Qwen3 embedding model needs a KV cache and leaves pooling to its server
engine, so this version runs without a cache and does the pooling and normalizing itself.
"""

import math

from mlc_llm import op as op_ext
from mlc_llm.model.qwen3.qwen3_model import Qwen3Config, Qwen3Embedding, Qwen3MLP
from mlc_llm.op import extern
from mlc_llm.quantization.group_quantization import GroupQuantizeEmbedding
from tvm import te
from tvm.relax.frontend import nn
from tvm.relax.frontend.nn import Tensor, op
from tvm.relax.frontend.nn.llm._prefill_kernels import _attention_sequence_prefill
from tvm_tirx import ir, tirx
from tvm_tirx.target import Target


def rotary(x: Tensor, theta: float) -> Tensor:
    """Rotary position embedding over (batch, seq, heads, dim), in float32 like the original."""

    def f(x: te.Tensor):
        b, s, h, d = x.shape
        half = int(d) // 2

        def at(i, j, k, m):
            freq = tirx.exp(
                (m % half).astype("float32") * tirx.const(-2.0 * math.log(theta) / int(d), "float32")
            )
            angle = j.astype("float32") * freq
            own = x[i, j, k, m].astype("float32")
            # rotate_half: the first half gets minus the second half, the second gets the first
            other = tirx.if_then_else(
                m < half, -x[i, j, k, m + half], x[i, j, k, m - half]
            ).astype("float32")
            return (own * tirx.cos(angle) + other * tirx.sin(angle)).astype(x.dtype)

        return te.compute((b, s, h, d), at, name="rotary")

    return op.tensor_expr_op(f, name_hint="rotary", args=[x])


class Attention(nn.Module):
    def __init__(self, config: Qwen3Config):
        self.d = config.head_dim
        self.h_q = config.num_attention_heads
        self.h_kv = config.num_key_value_heads
        self.theta = config.rope_theta
        self.c_attn = nn.Linear(
            config.hidden_size, (self.h_q + 2 * self.h_kv) * self.d, bias=config.attention_bias
        )
        self.o_proj = nn.Linear(
            self.h_q * self.d, config.hidden_size, bias=config.attention_bias
        )
        self.q_norm = nn.RMSNorm(self.d, -1, config.rms_norm_eps, bias=False)
        self.k_norm = nn.RMSNorm(self.d, -1, config.rms_norm_eps, bias=False)

    def forward(self, x: Tensor) -> Tensor:
        d, h_q, h_kv = self.d, self.h_q, self.h_kv
        b, s, _ = x.shape
        qkv = op.reshape(self.c_attn(x), (b, s, h_q + 2 * h_kv, d))
        q, k, v = op.split(qkv, [h_q, h_q + h_kv], axis=2)
        q = rotary(self.q_norm(q), self.theta)
        k = rotary(self.k_norm(k), self.theta)
        # Causal, so right padding never reaches the real tokens and needs no mask.
        out, _ = op.tensor_ir_op(
            _attention_sequence_prefill(
                h_kv=h_kv,
                h_q=h_q,
                d=d,
                dtype=q.dtype,
                target=extern.get_store().target or Target("webgpu"),  # none while converting weights
                causal=1,
                sm_scale=d**-0.5,
            ),
            "sequence_prefill",
            [q, k, v],
            [
                Tensor.placeholder([b, s, h_q, d], q.dtype),
                Tensor.placeholder([b, s, h_q], q.dtype),
            ],
        )
        return self.o_proj(op.reshape(out, (b, s, h_q * d)))


class Layer(nn.Module):
    def __init__(self, config: Qwen3Config):
        self.self_attn = Attention(config)
        self.mlp = Qwen3MLP(config)
        self.input_layernorm = nn.RMSNorm(config.hidden_size, -1, config.rms_norm_eps, bias=False)
        self.post_attention_layernorm = nn.RMSNorm(
            config.hidden_size, -1, config.rms_norm_eps, bias=False
        )

    def forward(self, x: Tensor) -> Tensor:
        x = x + self.self_attn(self.input_layernorm(x))
        return x + self.mlp(self.post_attention_layernorm(x))


def embed(table: nn.Module, ids: Tensor) -> Tensor:
    """Looks the tokens up. MLC's own lookup unpacks the whole compressed table (300 MB) for every
    request here, because the compiler doesn't merge the two steps, so take the rows first."""
    b, s = ids.shape
    if not isinstance(table, GroupQuantizeEmbedding):
        return table(ids)
    flat = op.reshape(ids, (b * s,))
    rows = op.tensor_expr_op(
        lambda weight, scale: table.config._dequantize(
            weight, scale, axis=-1, out_shape=[weight.shape[0], ir.IntImm("int64", table.dim)]
        ),
        name_hint="dequantize_rows",
        args=[op.take(table.q_weight, flat, axis=0), op.take(table.q_scale, flat, axis=0)],
    )
    return op.reshape(rows, (b, s, table.dim))


class Backbone(nn.Module):
    def __init__(self, config: Qwen3Config):
        self.embed_tokens = Qwen3Embedding(config.vocab_size, config.hidden_size)
        self.layers = nn.ModuleList([Layer(config) for _ in range(config.num_hidden_layers)])
        self.norm = nn.RMSNorm(config.hidden_size, -1, config.rms_norm_eps, bias=False)

    def forward(self, ids: Tensor) -> Tensor:
        x = embed(self.embed_tokens, ids)
        for layer in self.layers:
            x = layer(x)
        return self.norm(x)


def pool_last(hidden: Tensor, mask: Tensor) -> Tensor:
    """The last real token of each row, normalized, at every position of that row (WebLLM reads
    position 0). The sum runs over 1024 squared values, so it is done in float32."""

    def last(h: te.Tensor, mask: te.Tensor):
        b, s, n = h.shape
        r = te.reduce_axis((0, s), name="r")
        count = te.compute((b,), lambda i: te.sum(mask[i, r], axis=r), name="count")
        return te.compute(
            (b, n), lambda i, m: h[i, count[i] - 1, m].astype("float32"), name="last"
        )

    def unit(x: te.Tensor):
        b, n = x.shape
        r = te.reduce_axis((0, n), name="r")
        sq = te.compute((b,), lambda i: te.sum(x[i, r] * x[i, r], axis=r), name="sq")
        return te.compute((b, n), lambda i, m: x[i, m] / tirx.sqrt(sq[i]), name="unit")

    def spread(x: te.Tensor, mask: te.Tensor):
        b, n = x.shape
        return te.compute((b, mask.shape[1], n), lambda i, j, m: x[i, m], name="spread")

    x = op.tensor_expr_op(last, name_hint="last_token", args=[hidden, mask])
    x = op.tensor_expr_op(unit, name_hint="unit_length", args=[x])
    return op.tensor_expr_op(spread, name_hint="spread", args=[x, mask])


class HarrierModel(nn.Module):
    def __init__(self, config: Qwen3Config):
        self.model = Backbone(config)
        self.dtype = config.dtype

    def to(self, dtype=None):
        super().to(dtype=dtype)
        if dtype is not None:
            self.dtype = dtype

    def prefill(self, inputs: Tensor, attention_mask: Tensor) -> Tensor:
        op_ext.configure()
        return pool_last(self.model(inputs), attention_mask)

    def get_default_spec(self):
        ids = lambda: nn.spec.Tensor(["batch_size", "seq_len"], "int32")  # noqa: E731
        spec = {
            "prefill": {
                "inputs": ids(),
                "attention_mask": ids(),
                "$": {"param_mode": "packed", "effect_mode": "none"},
            }
        }
        return nn.spec.ModuleSpec.from_raw(spec, self)
