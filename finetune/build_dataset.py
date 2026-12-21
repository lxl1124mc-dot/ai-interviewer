# -*- coding: utf-8 -*-
"""把题库 + 人格话术转成 LoRA 微调样本（Alpaca 格式）

目标能力：给定岗位与场景，模型按"面试官凌"的风格提出一道有场景、有考察点的问题，
并给出评分关键词。数据源全部来自本工程 knowledge/，不引入外部语料。
"""
import csv
import io
import json
import os
import random

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KNOW = os.path.join(ROOT, "knowledge")
OUT = os.path.join(ROOT, "finetune", "dataset.jsonl")

PERSONA = "你是技术面试官凌，冷静、节奏紧凑，每问必落到具体场景，不提问泛泛的「你了解 X 吗」。"

TRANSITIONS = ["嗯，我记下了。", "好，我们继续。", "明白，下一题。", "这个点我了解了。"]


def load_questions():
    rows = []
    for fn in ("题库-全部题目.csv", "题库-安全方向.csv"):
        p = os.path.join(KNOW, fn)
        with open(p, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                rows.append(r)
    return rows


def build():
    rows = load_questions()
    samples = []
    for r in rows:
        job = r["岗位名称"]
        qtype = r["题型"]
        stem = r["题干"]
        cue = r["作答提示"]
        keys = r["评分关键词(权重)"]
        points = r["参考要点"]

        # 任务 1：按岗位与题型出题（核心能力）
        instr = (
            f"{PERSONA}\n\n"
            f"岗位：{job}\n题型：{qtype}\n"
            f"请针对该岗位提出一道符合题型的面试题，要求先给具体场景再提问。"
        )
        out = (
            f"{random.choice(TRANSITIONS)}\n\n{stem}\n\n"
            f"【追问方向】{cue}\n"
            f"【评分关键词】{keys}\n"
            f"【优秀答案要点】{points}"
        )
        samples.append({"instruction": instr, "input": "", "output": out})

        # 任务 2：给出评分要点（第二能力）
        instr2 = (
            f"{PERSONA}\n\n岗位：{job}\n考生回答：{cue}\n\n"
            f"请给出这道题的评分关键词与优秀答案要点，不要点评考生对错。"
        )
        out2 = f"【评分关键词】{keys}\n【优秀答案要点】{points}"
        samples.append({"instruction": instr2, "input": "", "output": out2})

    random.seed(20261218)
    random.shuffle(samples)
    with open(OUT, "w", encoding="utf-8") as f:
        for s in samples:
            f.write(json.dumps(s, ensure_ascii=False) + "\n")

    print(f"样本数: {len(samples)} -> {OUT}")
    print("示例:")
    print(json.dumps(samples[0], ensure_ascii=False, indent=2)[:700])


if __name__ == "__main__":
    build()
