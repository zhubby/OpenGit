# deploy/helm/opengit-web/templates/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- `deployment.yaml` requires one non-root Web BFF replica and passes optional public Git clone origins to the Web container. It optionally shares a local socket and the self-managed GitLab HTTP instance list with an isolated Git import container, provides separate read-only CA mounts for GitLab and GHES, and uses process-only startup/liveness plus dependency-aware readiness.
- `service.yaml` exposes the HTTP port inside the cluster.
- `ingress.yaml` is opt-in and disables NGINX buffering for the SSE response while setting bounded read/send timeouts.

[PROTOCOL]: Update this header, then check AGENTS.md
