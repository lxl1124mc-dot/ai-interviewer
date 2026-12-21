# -*- coding: utf-8 -*-
"""Qwen3-0.6B LoRA 微调：面试官出题能力（纯 torch 实现，不依赖 datasets）

用法：python finetune/train_lora.py
产出：finetune/adapter/ 下的 LoRA 权重，finetune/train_log.json 训练记录
"""
import json
import os
import time

import torch
from peft import LoraConfig, get_peft_model, TaskType
from torch.utils.data import Dataset, DataLoader
from transformers import AutoModelForCausalLM, AutoTokenizer, get_cosine_schedule_with_warmup

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "finetune", "dataset.jsonl")
OUT = os.path.join(ROOT, "finetune", "adapter")
LOG = os.path.join(ROOT, "finetune", "train_log.json")
MODEL = os.environ.get("FT_MODEL", "Qwen/Qwen3-0.6B")

MAX_LEN = 256
EPOCHS = 3
BATCH = 2
ACCUM = 1
LR = 2e-4


class QADataset(Dataset):
    def __init__(self, path, tok):
        self.ex = []
        with open(path, encoding="utf-8") as f:
            for line in f:
                self.ex.append(json.loads(line))
        self.tok = tok

    def __len__(self):
        return len(self.ex)

    def __getitem__(self, i):
        e = self.ex[i]
        prompt = "### 指令\n" + e["instruction"] + "\n\n### 回答\n"
        full = prompt + e["output"] + "<|endoftext|>"
        enc = self.tok(full, truncation=True, max_length=MAX_LEN)
        p_len = len(self.tok(prompt, truncation=True, max_length=MAX_LEN)["input_ids"])
        labels = enc["input_ids"].copy()
        for j in range(min(p_len, len(labels))):
            labels[j] = -100
        return {
            "input_ids": enc["input_ids"],
            "attention_mask": enc["attention_mask"],
            "labels": labels,
        }


def collate(batch):
    mx = max(len(x["input_ids"]) for x in batch)
    pad = 0
    out = {"input_ids": [], "attention_mask": [], "labels": []}
    for x in batch:
        n = mx - len(x["input_ids"])
        out["input_ids"].append(x["input_ids"] + [pad] * n)
        out["attention_mask"].append(x["attention_mask"] + [0] * n)
        out["labels"].append(x["labels"] + [-100] * n)
    return {k: torch.tensor(v, dtype=torch.long) for k, v in out.items()}


def main():
    t0 = time.time()
    print("模型:", MODEL, flush=True)
    print("CUDA:", torch.cuda.is_available(), flush=True)

    tok = AutoTokenizer.from_pretrained(MODEL, trust_remote_code=True)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token

    ds = QADataset(DATA, tok)
    print("样本数:", len(ds), flush=True)
    dl = DataLoader(ds, batch_size=BATCH, shuffle=True, collate_fn=collate)

    model = AutoModelForCausalLM.from_pretrained(MODEL, torch_dtype=torch.float32, trust_remote_code=True)
    lora = LoraConfig(
        task_type=TaskType.CAUSAL_LM,
        r=16, lora_alpha=32, lora_dropout=0.05,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj"],
        bias="none",
    )
    model = get_peft_model(model, lora)
    model.print_trainable_parameters()

    opt = torch.optim.AdamW(model.parameters(), lr=LR)
    total_steps = (len(dl) // ACCUM) * EPOCHS
    sched = get_cosine_schedule_with_warmup(opt, int(total_steps * 0.1), total_steps)

    model.train()
    step = 0
    losses = []
    for ep in range(EPOCHS):
        ep_loss = 0.0
        for i, batch in enumerate(dl):
            out = model(**batch)
            loss = out.loss / ACCUM
            loss.backward()
            ep_loss += loss.item()
            if (i + 1) % ACCUM == 0:
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                opt.step()
                sched.step()
                opt.zero_grad()
                step += 1
        avg = ep_loss / max(1, len(dl) / ACCUM)
        losses.append(round(avg, 4))
        print(f"epoch {ep+1}/{EPOCHS}  loss={avg:.4f}  elapsed={time.time()-t0:.0f}s", flush=True)

    os.makedirs(OUT, exist_ok=True)
    model.save_pretrained(OUT)
    tok.save_pretrained(OUT)

    log = {
        "model": MODEL,
        "samples": len(ds),
        "epochs": EPOCHS,
        "batch": BATCH,
        "accum": ACCUM,
        "lora_r": 16,
        "lora_alpha": 32,
        "learning_rate": LR,
        "losses": losses,
        "final_loss": losses[-1],
        "seconds": round(time.time() - t0, 1),
        "cuda": torch.cuda.is_available(),
        "trainable_params": sum(p.numel() for p in model.parameters() if p.requires_grad),
        "total_params": sum(p.numel() for p in model.parameters()),
    }
    with open(LOG, "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=2)
    print("训练完成:", json.dumps(log, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
