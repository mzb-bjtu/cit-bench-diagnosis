# CIT-Bench Diagnosis v1.0.0

**Which part of an integrated test workshop should an engineer change first to finish a batch sooner?** CIT-Bench Diagnosis provides 1,057 synthetic workshop cases for evaluating that decision. Each case gives you the original task and resource configuration, one recorded baseline execution, and reference results for seven intervention scopes. **Makespan** is the elapsed time from the first product release to the final delivery.

[Dataset inventory](dataset.json) · [Evaluation specification](evaluation.json) · [File checksums](SHA256SUMS)

## What the benchmark asks you to predict

A workshop can change equipment allocation (`R`), automated guided vehicle (AGV) assignments to docking positions (`T`), or which eligible test operation carries a fixed rework obligation (`F`). A **scope** is the set of axes allowed to change. `R`, `T`, and `F` are single-axis scopes. `RT`, `RF`, `TF`, and `RTF` are combined scopes. Each scope changes exactly its named axes while preserving the equipment inventory, active fleet size, and rework workload.

**Inputs.** Read the original workshop configuration and its **C1 baseline observation**. C1 is the event log of one completed execution under the original configuration. It records when tests, transport, waiting, rework, and delivery occurred.

**Prediction.** Rank the seven scopes by expected makespan, shortest first. For example, a ranking starting with `RT` recommends checking a joint equipment and transport change first. The ranking prioritizes interventions to investigate. Selecting a concrete equipment reassignment or docking configuration is a separate decision.

**Reference answer.** The dataset provides one selected configuration per scope and its makespans from three paired confirmation runs. The mean confirmed makespan determines the reference rank. For the [example case](cases/F04-fba35fff85381726eebb-0.json.gz), `R` ranks first at 18,616.4 seconds, compared with 21,790.0 seconds for the baseline across the same three seeds.

## See a workshop run

![Replay of a Type II fault. An AGV delivers the product to a repair room, returns it to the original station, and the product is retested.](media/c1-type-ii-repair.gif)

The clip follows product `j0003` in training case `F04-fba35fff85381726eebb-0`. This workshop has eight products and two active AGVs. The clip covers 7,620–8,035 seconds on a **single recorded baseline run**. The times in the previous section are means over three separate confirmation runs.

On Windows, double-click [demo/open-demo.cmd](demo/open-demo.cmd). Alternatively, run the following from the dataset root with Python 3.9 or later and open the local URL it prints.

~~~bash
python demo/serve.py
~~~

Select **Case catalog** to switch cases. Use **Play**, the timeline, or the previous and next event controls to inspect the run. Click a vehicle or station for details. The **Rankings** tab shows the seven reference results. The viewer supports current versions of Chrome, Edge, and Firefox.

For file-only use, open `demo/index.html` directly, select **Open local dataset**, then choose the unzipped folder containing `index.json`, `cases/`, and `layouts/`. If the repository is deployed to a static host, open `demo/` under the project URL.

## Read the data in Python

The cases use UTF-8 JSON compressed with gzip. [read_case.py](read_case.py) uses Python's standard library to open a case and its corresponding layout.

~~~bash
python read_case.py F04-fba35fff85381726eebb-0
~~~

~~~python
from pathlib import Path
from read_case import load_case

case, layout = load_case(Path("."), "F04-fba35fff85381726eebb-0")
products = case["original"]["jobs"]
baseline_events = case["observation"]["events"]
reference_order = case["reference"]["reference_order"]
~~~

## Coverage and files

| Dimension | Coverage |
| --- | --- |
| Workshop cases | 1,057 |
| Layouts | 24 layouts in 8 layout families |
| Fixed splits | 744 train, 143 validation, 170 test |
| Workload sizes | 344 small (6–9 products), 359 medium (12–20), 354 large (20–30) |
| Quality scenarios | 350 Type I, 363 Type II, 344 mixed |

Each product has 6–12 baseline operations with precedence constraints. Type I faults are repaired and retested at the original station. Type II faults require transport to a dedicated repair location and a return trip for retesting. Mixed cases contain both fault types.

| File or directory | What it provides |
| --- | --- |
| [index.json](index.json) | Case identifiers, split, workload size, quality scenario, layout family, relative paths, and reference ranks |
| `cases/*.json.gz` | Original configuration, C1 event log, seven reference results, and 21 pairwise comparisons per case |
| `layouts/*.json` | Workshop dimensions in meters, room geometry, and the road graph |
| [evaluation.json](evaluation.json) | Scope names, random seeds, ranking rule, tie tolerance, and metric conventions |
| [dataset.json](dataset.json) | Dataset edition, schema identifiers, coverage, and source checksum |
| `demo/` and `media/` | Read-only replay viewer, display assets, and the animated example |

Each case record has the following top-level fields.

- **`case_id` and `mother_id`** identify the case record and its underlying workshop instance. Use `case_id` to look up the data and `split` in the index to select a cohort.
- **`original`** contains the baseline equipment and vehicle assignments, inventory, the vehicle handling time, resource locations, and admission capacity. Each product's task specifies its release time, operation durations, equipment requirements, operation precedence, and eligible rooms.
- **`observation`** contains the C1 events in seconds and their sequence numbers. Each event records a type and the relevant identifiers. Job, vehicle, and location identifiers in C1 are case-local aliases, so a name in C1 need not match a name in `original` or the layout.
- **`reference`** contains the baseline confirmation times, the reference order, and the selected configuration and times for each scope. `selected_confirm_s` holds the three makespans; `paired_gain_s` holds baseline minus intervention for each seed, so positive values mean time saved. The installation index identifies an archived equipment change. Expanding it to individual assignments requires the original configuration catalog.
- **`pairs`** contains the 21 archived unordered pairs of scopes, the comparison status, and signed per-run `left_advantage_s` values. Positive values favor the left scope. These pair labels are stored alongside the final scope ranking.

## Evaluate a ranking

1. Fit on the training split and select settings on the validation split. Use the test split for the final evaluation.
2. Use `original`, `observation`, and the layout as prediction inputs. For evaluation only, use `reference`, `pairs`, and the reference ranks carried in `index.json`.
3. Rank scopes by their predicted makespan. Compare the result to the reference ranks, which sort mean confirmed makespan in ascending order. C1 uses random seed `797`. Each reference comparison uses the same three seeds `967`, `971`, and `977` for both original and intervention configurations. Ranks use a tie tolerance of 0.000001 seconds. Treat any scope tied for first as a valid first choice.
4. For normalized discounted cumulative gain (NDCG) at cutoffs 1, 3, and 7, assign relevance `max(0, k + 1 - reference_rank)`, discount an item at predicted position `i` by `1 / log2(i + 1)`, then divide by the ideal discounted sum for that case.

The reference results describe the configurations found and confirmed by a bounded procedure. They serve as a common comparison standard for the prediction task.

## Replay and collision checking

Before dispatch, the original simulator checked whether a proposed AGV trip would conflict with other vehicles' committed trajectories. The public event log provides dispatch, pickup, drop-off, and return times. It does not store the original continuous trajectories or path reservations. The viewer reconstructs motion by matching those times to routes on the published road graph. Dashed paths and translucent markers indicate multiple compatible routes or positions. The animation therefore illustrates execution events and is not a collision certificate.

The public edition contains the benchmark records, final evaluation labels, a file reader, and a replay viewer. Creating a new schedule requires a separate solver and execution model. Run `sha256sum -c SHA256SUMS` from the dataset root to verify the published files. The dataset owner has not yet specified reuse terms for this edition.

