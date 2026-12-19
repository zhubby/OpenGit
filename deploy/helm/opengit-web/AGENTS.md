# deploy/helm/opengit-web/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- `Chart.yaml` declares the independent Web BFF chart.
- `values.yaml` contains image, OpenGit target, TLS CA, session Secret, PVC and Web data-source/API-origin references.
- `templates/` renders a single Deployment and ClusterIP Service with HTTP health probes.

The chart never creates credential Secrets. The deployment operator must create the
session key and OpenGit CA Secrets before installing the chart.

[PROTOCOL]: Update this header, then check AGENTS.md
