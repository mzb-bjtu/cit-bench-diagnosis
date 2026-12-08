"""Read published case and layout records with the Python standard library."""
import argparse
import gzip
import json
from pathlib import Path
import re


def load_index(root):
    return json.loads((Path(root) / "index.json").read_bytes())["cases"]


def load_case(root, case_id, index=None):
    root = Path(root)
    records = load_index(root) if index is None else index
    row = next((r for r in records if r["case_id"] == case_id), None)
    if row is None:
        raise ValueError(f"Unknown case: {case_id}")
    if not re.fullmatch(r"cases/[A-Za-z0-9.-]+\.json\.gz", row["path"]):
        raise ValueError("Invalid case path in the dataset index")
    if not re.fullmatch(r"layouts/LAYOUT-[A-Za-z0-9.-]+\.json", row["layout_path"]):
        raise ValueError("Invalid layout path in the dataset index")
    with gzip.open(root / row["path"], "rt", encoding="utf-8") as stream:
        case = json.load(stream)
    layout = json.loads((root / row["layout_path"]).read_bytes())
    if case["case_id"] != case_id or layout["layout_id"] != case["original"]["layout_id"]:
        raise ValueError("The index, case and layout identifiers do not match")
    return case, layout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case_id")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent)
    args = parser.parse_args()
    case, layout = load_case(args.root, args.case_id)
    print(json.dumps({
        "case_id": args.case_id, "layout_id": layout["layout_id"],
        "jobs": len(case["original"]["jobs"]), "events": len(case["observation"]["events"]),
        "reference_order": case["reference"]["reference_order"],
    }, indent=2))


if __name__ == "__main__":
    main()

