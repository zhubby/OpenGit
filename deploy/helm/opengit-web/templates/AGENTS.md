# deploy/helm/opengit-web/templates/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- `deployment.yaml` requires one non-root Web BFF replica and passes optional public Git clone origins to the Web container. It optionally shares a local socket with an isolated Git import container, provides both containers with matching GitLab and GHES instance lists and separate read-only CA mounts, and uses process-only startup/liveness plus dependency-aware readiness.
- `service.yaml` exposes the HTTP port inside the cluster.
- `ingress.yaml` is opt-in and disables NGINX buffering for the SSE response while setting bounded read/send timeouts.

[PROTOCOL]: Update this header, then check AGENTS.md
