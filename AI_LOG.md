# AI Collaboration Log

This document is the "peek behind the curtain" for how this project was built
with AI assistance, as requested in the assignment.

## AI Tech Stack

- **Assistant**: Claude (Anthropic), used directly in chat to generate the
  full backend, frontend, Docker setup, and documentation in one session.
- **Underlying model**: Claude Sonnet 5.
- **Workflow**: Single conversational session — described the desired
  end-to-end app, then had Claude generate all files directly (backend API,
  frontend dashboard, Dockerfiles, docker-compose.yml, README) rather than
  writing boilerplate by hand.

> If you also used an in-editor assistant (Cursor/Copilot) to tweak files
> locally, add a note here about which files it touched and what it changed.

## The Prompts That Shipped It

The core prompt that generated this entire scaffold (backend framework,
frontend UI, Docker orchestration, and docs) in one pass was, in substance:

> "Build a simple uptime monitor: a backend API that registers URLs, pings
> them periodically, and stores status code / response time / timestamp for
> each check; a frontend that lists monitored URLs with up/down status and
> latest response time, updating dynamically; everything orchestrated with
> a single `docker compose up`; plus a deployment sketch and clear testing
> steps for verifying both 'up' and 'down' detection. Keep it a strict MVP —
> no over-engineering."

From there, follow-up refinements (in the same spirit, paraphrased) included:

- "Use SQLite instead of an external database so `docker compose up` works
  completely out of the box with zero external dependencies."
- "Make the frontend a plain HTML/CSS/JS page with no build step, served by
  nginx, instead of a React app — this is an MVP and a build pipeline adds
  unnecessary complexity."
- "Add a manual 'check now' endpoint and make sure a newly registered URL
  gets pinged immediately instead of waiting for the next interval tick, so
  testing/demoing doesn't require waiting a full minute."
- "Write the README so the up/down verification steps are copy-pasteable —
  a healthy URL and a broken one, with exact `curl` commands as an
  alternative to the UI."

## The Course Corrections

**Initial issue**: The first draft of the backend used `axios` for making
HTTP requests to the monitored URLs. On review, this was unnecessary — since
the project already targets Node.js 20 in the Dockerfile, the native global
`fetch` API (available since Node 18) covers everything needed (timeouts via
`AbortController`, following redirects, reading status codes) with one fewer
dependency to install and maintain. The fix was to explicitly drop `axios`
from `package.json` and rewrite `pingUrl()` in `server.js` to use `fetch` +
`AbortController` directly, which also slightly reduced the Docker image
build time.

**Second issue**: The first pass at the frontend tried to call the backend
using a relative path (`/api/urls`) and rely on nginx to reverse-proxy those
requests to the backend container. That's a reasonable pattern in general,
but it added an nginx reverse-proxy config file and a dependency on Docker's
internal DNS resolving correctly before the frontend could show anything —
extra moving parts for an MVP. The simpler fix used instead: the frontend
JS calls the backend directly at `http://localhost:4000` (the host-mapped
port from `docker-compose.yml`), since the *browser* — not the nginx
container — is what makes those requests. This removed the need for any
nginx proxy configuration entirely while keeping both services independently
reachable.

**Third issue**: After running the app locally and checking Docker Desktop's
image list, the backend image came in at **813 MB** — far larger than the
frontend's 76 MB. The original `backend/Dockerfile` used a single
`node:20-slim` stage and installed `python3`, `make`, and `g++` via `apt-get`
so that `better-sqlite3`'s native binding could compile — but that entire
build toolchain was staying in the final image, even though it's only
needed once during `npm install` and never again at runtime. The fix: split
the Dockerfile into a two-stage build — a `build` stage (`node:20-alpine` +
the compiler toolchain) that installs and compiles dependencies, and a
separate clean runtime stage (`node:20-alpine`, no build tools) that only
copies the finished `/app` folder (code + compiled `node_modules`) from the
build stage via `COPY --from=build`. Docker discards the build stage's
layers from the final image, so the compiler toolchain never ships. Both
stages use the same Alpine/musl base so the compiled native binary stays
compatible between them. Expected result: roughly 100–150 MB instead of
813 MB — worth confirming with `docker images` after a rebuild.

> **Note on scope**: an earlier pass also built out a full multi-file
> Terraform module (ECR + ECS Fargate + ALB with path-based routing, IAM,
> security groups, a runtime config-templating mechanism for the frontend's
> API URL, etc.) with its own README. On review, that was more than the
> assignment asked for — it explicitly requests a **brief** note or snippet,
> not a working IaC deployment, and over-engineering "keep it light" is its
> own kind of miss. It was pared back down to the single illustrative
> snippet in the main README. One real gap that surfaced during that
> attempt and is worth calling out: the frontend currently hardcodes
> `http://localhost:4000` as the backend URL, which only works for local
> docker-compose. A real deployment would need the frontend's API base URL
> to be environment-specific (e.g. relative paths behind a shared load
> balancer) rather than hardcoded — flagged here rather than solved, to
> keep the deliverable at the scope the assignment asked for.

> Replace or extend this section with any additional corrections you made
> while running/adapting the project locally (e.g. dependency version
> pinning, port conflicts on your machine, etc.).

## Deliberate Additions (Cost/Ops)

Not a correction — a follow-up prompt specifically asked for a cost/ops
review of the repo. Rather than expanding the infra (the earlier scope
lesson above applied here too), the two changes made were small,
code-level guardrails: rate-limiting `POST /api/urls` (10/min per IP via
`express-rate-limit`) and a hard cap on total monitored URLs
(`MAX_MONITORED_URLS`, default 100). Both target the same root cause —
this app's ongoing compute cost scales directly with how many URLs it's
pinging every interval, so that's the one write path worth protecting.
Everything else discussed (Fargate Spot, skipping the NAT Gateway, log
retention, ECR lifecycle policies, scale-to-zero, alerting) was written up
as a "Cost & Ops Considerations" section in the README instead of
implemented, since those are cloud-deployment decisions with nothing to
actually run or verify in this repo. Verified locally before shipping: ran
the server with a low `MAX_MONITORED_URLS`, confirmed the 4th registration
returned `429`; separately hammered the endpoint with 13 rapid requests
against the default rate limit and confirmed requests 11–13 were rejected
with a clear error while the first 10 succeeded.
