# -*- coding: utf-8 -*-
"""微调前后对比：同一提示词，基座 vs LoRA，各跑固定测试集，记录输出与耗时。"""
import json
import os
import time

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "Qwen/Qwen3-0.6B"
ADAPTER = os.path.join(ROOT, "finetune", "adapter")
OUT = os.path.join(ROOT, "finetune", "compare.json")

TESTS = [
    "### 指令\n你是技术面试官凌，冷静、节奏紧凑，每问必落到具体场景，不提问泛泛的「你了解 X 吗」。\n\n岗位：前端开发工程师\n题型：技术原理\n请针对该岗位提出一道符合题型的面试题，要求先给具体场景再提问。\n\n### 回答\n",
    "### 指令\n你是技术面试官凌，冷静、节奏紧凑，每问必落到具体场景，不提问泛泛的「你了解 X 吗」。\n\n岗位：网络安全工程师\n题型：场景排查\n请针对该岗位提出一道符合题型的面试题，要求先给具体场景再提问。\n\n### 回答\n",
    "### 指令\n你是技术面试官凌，冷静、节奏紧凑，每问必落到具体场景，不提问泛泛的「你了解 X 吗」。\n\n岗位：后端开发工程师\n题型：技术原理\n请针对该岗位提出一道符合题型的面试题，要求先给具体场景再提问。\n\n### 回答\n",
]


def gen(model, tok, prompt):
    ids = tok(prompt, return_tensors="pt")
    t0 = time.time()
    with torch.no_grad():
        out = model.generate(
            **ids,
            max_new_tokens=100,
            do_sample=False,
            pad_token_id=tok.pad_token_id,
        )
    dt = time.time() - t0
    text = tok.decode(out[0][ids["input_ids"].shape[1]:], skip_special_tokens=True)
    return text, round(dt, 2)


def main():
    tok = AutoTokenizer.from_pretrained(BASE, trust_remote_code=True)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token

    base = AutoModelForCausalLM.from_pretrained(BASE, torch_dtype=torch.float32, trust_remote_code=True)
    base.eval()

    lora = PeftModel.from_pretrained(base, ADAPTER)
    lora.eval()

    result = {"model": BASE, "adapter": ADAPTER, "cases": []}

    for i, p in enumerate(TESTS):
        b_out, b_t = gen(base, tok, p)
        l_out, l_t = gen(lora, tok, p)
        case = {
            "case": i + 1,
            "job": p.split("岗位：")[1].split("\n")[0],
            "base": {"text": b_out, "seconds": b_t},
            "lora": {"text": l_out, "seconds": l_t},
        }
        result["cases"].append(case)
        print("=" * 60)
        print("用例", i + 1, case["job"])
        print("[基座]", b_t, "s\n", b_out[:280])
        print("[LoRA]", l_t, "s\n", l_out[:280])

    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print("已保存:", OUT)


if __name__ == "__main__":
    main()
