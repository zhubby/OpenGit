# deploy/helm/opengit-web/templates/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- `deployment.yaml` requires one non-root Web BFF replica, mounts existing Secrets and uses process-only startup/liveness plus dependency-aware readiness.
- `service.yaml` exposes the HTTP port inside the cluster.
- `ingress.yaml` is opt-in and disables NGINX buffering for the SSE response while setting bounded read/send timeouts.

[PROTOCOL]: Update this header, then check AGENTS.md
