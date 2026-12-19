# deploy/helm/opengit-web/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- `Chart.yaml` declares the independent Web BFF chart.
- `values.yaml` contains image, OpenGit target and optional compatible version, TLS CA, session Secret, PVC and Web data-source/API-origin references.
- `templates/` requires one Deployment replica and renders a ClusterIP Service with `/api/live` startup/liveness and `/api/ready` readiness probes.

The chart never creates credential Secrets. The deployment operator must create the
session key and OpenGit CA Secrets before installing the chart. The optional Ingress
only renders when explicitly enabled and is configured for unbuffered SSE.

[PROTOCOL]: Update this header, then check AGENTS.md
