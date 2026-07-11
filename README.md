# Uptime Monitor (MVP)

A tiny full-stack app that periodically pings a list of URLs and shows whether
each one is up or down, along with response time — built as a strict MVP.

- **Backend**: Node.js + Express + SQLite (`better-sqlite3`). Pings every
  registered URL on a fixed interval (default: every 60s) and stores the
  HTTP status code, response time, and timestamp of each check.
- **Frontend**: Plain HTML/CSS/JS (no build step) served by nginx. Polls the
  API every 5 seconds and renders a live status table.
- **Storage**: SQLite file on a Docker volume, so data survives restarts.

## Architecture

```
┌─────────────┐        every 5s (poll)        ┌──────────────┐
│  Frontend   │ ─────────────────────────────▶ │   Backend    │
│  (nginx,    │ ◀───────────────────────────── │  (Express)   │
│  port 8080) │        JSON status data         │  port 4000   │
└─────────────┘                                 └──────┬───────┘
                                                        │ every 60s
                                                        ▼
                                                ┌──────────────┐
                                                │  Monitored   │
                                                │  URLs (web)  │
                                                └──────┬───────┘
                                                        │
                                                        ▼
                                                 ┌─────────────┐
                                                 │   SQLite    │
                                                 │  (volume)   │
                                                 └─────────────┘
```

## 1-Line Setup

```bash
docker compose up --build
```

Then open:
- Frontend dashboard: **http://localhost:8080**
- Backend API directly: **http://localhost:4000/api/urls**

That's it — both containers build, the SQLite DB is created automatically on
first run, and the backend starts pinging any registered URLs immediately.

## Testing Steps (verify "up" and "down" detection)

1. Run `docker compose up --build` and open http://localhost:8080.
2. **Add a healthy URL**: type `https://example.com` into the input box and
   click **Add URL**.
   - Within a few seconds it should show a 🟢 **UP** badge with a `200`
     status code and a response time in milliseconds.
3. **Add a broken/unreachable URL**, for example:
   `https://this-domain-does-not-exist-1234.com`
   - It should show a 🔴 **DOWN** badge (the request fails to resolve/connect,
     so it's recorded as down with no status code).
   - You can also test a URL that resolves but returns an error, e.g.
     `https://httpstat.us/500`, to see a 🔴 **DOWN** badge with status code
     `500`.
4. The dashboard auto-refreshes every 5 seconds, and the backend re-checks
   every registered URL every ~60 seconds, so status will update on its own
   without reloading the page.
5. You can remove a URL from monitoring with the ✕ button in its row.

### Verifying via the API directly (optional)

```bash
# Register a healthy URL
curl -X POST http://localhost:4000/api/urls \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com", "name": "Example"}'

# Register a broken URL
curl -X POST http://localhost:4000/api/urls \
  -H "Content-Type: application/json" \
  -d '{"url": "https://this-domain-does-not-exist-1234.com", "name": "Broken"}'

# See current status of everything being monitored
curl http://localhost:4000/api/urls
```

## Cost & Ops Considerations

Two small guardrails are already in the code, since this app's ongoing
compute cost scales directly with how many URLs it's pinging:

- **Rate limiting** on `POST /api/urls` — max 10 registrations per IP per
  minute (`express-rate-limit`), so a bug or bad actor can't spike the
  registration rate.
- **A hard cap on total monitored URLs** — `MAX_MONITORED_URLS` (default
  100). Once hit, new registrations are rejected with a clear `429` until
  one is removed, rather than letting the background ping job (and the
  cloud compute cost behind it) grow unbounded.

Beyond the code, here's how I'd think about cost and operability if this
went to the cloud deployment sketched above:

- **Fargate Spot** for this workload — it's not latency- or
  availability-critical, so Spot capacity (interruption-tolerant, ~70%
  cheaper than on-demand) is a reasonable default rather than on-demand
  Fargate.
- **Skip the NAT Gateway.** Giving the Fargate tasks a public IP directly
  (as in the sketch above) avoids a NAT Gateway's ~$32/month fixed cost —
  a fine tradeoff at this MVP's traffic level, though it's the first thing
  to revisit if these move to private subnets for security later.
- **Cap CloudWatch log retention** (e.g. 7 days) instead of the infinite
  default — logs are a quiet, easy-to-forget recurring cost.
- **An ECR lifecycle policy** to auto-expire old/untagged images, so the
  registry doesn't grow indefinitely across every build.
- **Scale to zero outside business hours** if this ends up being a
  staging/demo tool rather than something monitored 24/7 — since Fargate
  bills by the second while a task is running, this is the single biggest
  lever available.
- **One CloudWatch alarm on unhealthy target count → SNS.** Cost-conscious
  and "we'd actually notice if it broke" go together — cutting cost without
  any alerting isn't a real tradeoff, just a blind spot.

## API Reference

| Method | Endpoint                    | Description                                   |
|--------|------------------------------|-----------------------------------------------|
| POST   | `/api/urls`                  | Register a new URL (`{ url, name? }`). Rate-limited (10/min/IP) and capped at `MAX_MONITORED_URLS` total. |
| GET    | `/api/urls`                  | List all URLs with latest status              |
| GET    | `/api/urls/:id/checks`       | Get recent check history for one URL          |
| POST   | `/api/urls/:id/check-now`    | Force an immediate check                      |
| DELETE | `/api/urls/:id`              | Stop monitoring a URL                         |
| GET    | `/api/health`                 | Backend health check                          |

## Configuration

Environment variables (set in `docker-compose.yml`):

- `CHECK_INTERVAL_MS` — how often to re-check all URLs (default `60000`)
- `CHECK_TIMEOUT_MS` — per-request timeout before marking a check as failed
  (default `5000`)
- `MAX_MONITORED_URLS` — hard cap on total registered URLs (default `100`),
  a cost/ops guardrail since compute cost scales with this number

## Deployment Sketch (Light)

For a real deployment, the two containers map cleanly onto managed
container services rather than a self-managed cluster, since this is an MVP
with modest scale (a few dozen URLs, checks once a minute):

- **ECR** — a repository per image (backend, frontend)
- **ECS Fargate** — one service per container, so there's no server
  patching to manage
- **ALB** — a single public load balancer in front of both services,
  routing by path (`/api/*` → backend, everything else → frontend), so the
  whole app is reachable from one domain
- **Database** — swap the local SQLite file for a small managed Postgres
  instance (e.g. RDS) once you need multiple backend replicas, since SQLite
  doesn't handle concurrent writers across machines well. For this MVP's
  scale, a single Fargate task with its local SQLite file is also fine.
- **Secrets/config** — environment variables via the platform's secrets
  manager (e.g. AWS Secrets Manager / SSM Parameter Store). Note: the
  frontend currently hardcodes `http://localhost:4000` as the backend URL,
  which only works for local docker-compose — a real deployment would need
  that to be environment-specific (e.g. a relative path once both services
  share the ALB's domain) rather than hardcoded.

Hypothetical Terraform sketch (illustrative only, not production-hardened):

```hcl
resource "aws_ecr_repository" "backend" {
  name = "uptime-backend"
}

resource "aws_ecs_cluster" "monitor" {
  name = "uptime-monitor"
}

resource "aws_ecs_task_definition" "backend" {
  family                   = "uptime-backend"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "256"
  memory                   = "512"
  container_definitions = jsonencode([
    {
      name         = "backend"
      image        = "${aws_ecr_repository.backend.repository_url}:latest"
      portMappings = [{ containerPort = 4000 }]
      environment  = [{ name = "CHECK_INTERVAL_MS", value = "60000" }]
    }
  ])
}

resource "aws_ecs_service" "backend" {
  name            = "uptime-backend"
  cluster         = aws_ecs_cluster.monitor.id
  task_definition = aws_ecs_task_definition.backend.arn
  desired_count   = 1
  launch_type     = "FARGATE"
  load_balancer {
    target_group_arn = aws_lb_target_group.backend.arn
    container_name   = "backend"
    container_port   = 4000
  }
}

resource "aws_lb" "main" {
  name               = "uptime-monitor-alb"
  load_balancer_type = "application"
  subnets            = data.aws_subnets.default.ids
}

resource "aws_lb_target_group" "backend" {
  name        = "uptime-backend-tg"
  port        = 4000
  protocol    = "HTTP"
  vpc_id      = data.aws_vpc.default.id
  target_type = "ip"
}

# Frontend would be a near-identical task definition + service + target
# group, with an ALB listener rule routing "/api/*" to the backend target
# group and everything else to the frontend's.
```

## Project Structure

```
.
├── backend/           # Express API + SQLite + background ping scheduler
│   ├── server.js
│   ├── db.js
│   ├── package.json
│   └── Dockerfile
├── frontend/           # Static HTML/CSS/JS dashboard, served by nginx
│   ├── index.html
│   ├── app.js
│   ├── style.css
│   └── Dockerfile
├── docker-compose.yml
├── AI_LOG.md           # AI collaboration log (see below)
└── README.md
```

See **AI_LOG.md** for the AI collaboration log (tools used, prompts, and
course corrections).
