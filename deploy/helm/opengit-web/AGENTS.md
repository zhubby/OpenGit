# deploy/helm/opengit-web/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- `Chart.yaml` declares the independent Web BFF chart.
- `values.yaml` defines optional `web.gitHttpOrigin` and `web.gitSshOrigin` for Git clients, repository import sidecar settings, the default-empty `imports.gitlabHttpInstances` list for trusted self-managed GitLab instances over HTTP, optional GitLab and GHES CA Secret references, image, OpenGit target and optional compatible version, TLS CA, session Secret, PVC, optional fixed NodePort and Web data-source/API-origin references.
- `templates/` requires one Deployment replica and renders a Service with `/api/live` startup/liveness and `/api/ready` readiness probes. The Service defaults to ClusterIP and supports a fixed NodePort for a trusted reverse proxy.

The chart never creates credential Secrets. The deployment operator must create the
session key and OpenGit CA Secrets before installing the chart. The optional Ingress
only renders when explicitly enabled and is configured for unbuffered SSE.

[PROTOCOL]: Update this header, then check AGENTS.md
