# Hosted compute services

This directory owns independent hosted-compute components whose deployment
and test paths can migrate with the repository. See
[ADR 0007](../docs/adr/0007-monorepo-boundaries.md) for the complete component
map and protected external entry points.

| Service | Source | Runtime identity |
| --- | --- | --- |
| CodeBERTa inference | [ml-inference/](ml-inference/) | Compose service `ml-inference`, port 8010 |
| Scanner | [../scanner-service/](../scanner-service/) | Existing Vercel project root |
| ONNX planner | [../planner-service/](../planner-service/) | Existing Vercel project root |
| Full planner | [../planner/](../planner/) | Existing Render/Docker context and Python package |

Run the inference contract tests from the repository root (no model download):

```sh
python -m pytest services/ml-inference/tests/ -v
```

Compose commands remain unchanged. The root Compose manifest resolves the
new service context. Do not change the service DNS name, image, environment
variables, API routes or strict authentication as part of a path move.
