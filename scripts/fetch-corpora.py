"""Download public training and evaluation inputs. No document uploads."""

from pathlib import Path
from urllib.request import urlopen
from shutil import copyfileobj

ROOT = Path(__file__).resolve().parents[1] / ".data"
AINL = "https://huggingface.co/datasets/iis-research-team/AINL-Eval-2025/resolve/2a4f19c9503ab5016022e23212e4b2dd5f3200de"
APT = "https://huggingface.co/datasets/smksaha/apt-eval/resolve/main"
RUSSIAN = "https://raw.githubusercontent.com/CoffeBank/Ru-hard-detection-dataset/main/main"

files = {
    "ainl-train.csv": f"{AINL}/train.csv",
    "ainl-dev.csv": f"{AINL}/dev_full.csv",
    "apt-edited.csv": f"{APT}/merged_apt_eval_dataset.csv",
    "apt-original.csv": f"{APT}/original.csv",
}
for kind in ("init", "generation", "polish", "fusion"):
    source = "init" if kind == "init" else f"chatgpt-{kind}"
    files[f"cheat-{kind}.jsonl"] = f"https://raw.githubusercontent.com/botianzhe/CHEAT/main/data/ieee-{source}.jsonl"
for genre, names in {
    "scientific_texts": ["orig_scientific", "generated_scientific", "paraphrased_scientific"],
    "essay": ["original_essay", "generated_essays", "paraphrased_essays"],
}.items():
    for kind, filename in zip(("human", "generated", "rewritten"), names):
        files[f"ru-{genre}-{kind}.json"] = f"{RUSSIAN}/{genre}/{filename}.json"

ROOT.mkdir(exist_ok=True)
for name, url in files.items():
    target = ROOT / name
    if target.exists():
        continue
    partial = target.with_suffix(".partial")
    print(f"Downloading {name}", flush=True)
    with urlopen(url, timeout=30) as response, partial.open("wb") as file:
        copyfileobj(response, file)
    partial.replace(target)
