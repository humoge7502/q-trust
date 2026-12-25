# Q-Trust automation

The shared `scripts/` directory is for repository-wide verification, release,
multi-component research orchestration and stable command entry points. Do not
add subsystem-only implementations here when an owning directory exists.

## Ownership and command inventory

The [automation catalog](automation-catalog.json) identifies each original
shared entry, its canonical implementation, owner and lifecycle. To check
tracked files or inspect current literal callers (CI, docs, source, Makefiles
and historical references), run from the repository root:

```sh
python scripts/check_automation_catalog.py
python scripts/check_automation_catalog.py --references
```

The reference report is generated from the Git index. It is not a complete
call graph: constructed commands, imports by short module name, downstream
consumers and external scheduler configuration also require review. Newly
added root scripts are reported for classification rather than blocking
unrelated in-flight PRs. Existing catalog entries and forwarding shims are
validated in the Repository Layout job.

| Lifecycle / ownership | Canonical location |
| --- | --- |
| Paper analysis, figures and statistical audits | [paper/scripts/](../paper/scripts/) |
| Planner training, evaluation, sweep and RL experiments | [planner/scripts/](../planner/scripts/) |
| Inspector scanning and model training | [inspector/scripts/](../inspector/scripts/) |
| Database backup and restore | [ops/scripts/](../ops/scripts/) |
| Repository-wide verification and cross-component release | `scripts/` |
| Shared dataset construction and multi-model orchestration | `scripts/` |

The old `scripts/<name>` paths for relocated implementations are stable
entry points. They forward arguments and exit status to the canonical
code; standard Python imports of those wrappers also load the actual
module. The canonical implementation is the only place to edit behavior.
For shell wrappers, both the shim and implementation are executable.
Existing CI and Makefile commands, manuscript reproduction instructions,
cron examples and historical evidence keep their original paths.

## Safe execution and maintenance

- Verification checks are safe to run when their documented dependencies
  and inputs are present. `verify_all.sh` invokes multiple subsystems.
- Data ingestion and host scanning require authorized input; training,
  calibration and evaluation can download dependencies, use substantial
  CPU/GPU and write artifacts. Inspect inputs/outputs before executing.
- Backup/restore, publish and live-route tools are operator commands. Do
  not run against production without authorization. Use `--help` to
  inspect backup/restore options; Docker smoke tests run in the existing CI.
- Versioned training, corpus expansion and audit scripts are intentionally
  distinct reproducibility protocols, not proven duplicate implementations.
  Do not delete them merely because their names are similar.

See [repository layout](../docs/REPOSITORY_LAYOUT.md) and
[agent instructions](../AGENTS.md) for cross-cutting safety rules.
