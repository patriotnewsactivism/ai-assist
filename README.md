# Think Tank

Think Tank is an authenticated workspace for reviewing a question, draft, dataset, or code proposal through a multi-agent debate. It streams each turn, saves the discussion, and exports the final result and debate record.

## Getting started

Use Node.js 22.12+ on the Node 22 release line, or Node.js 24. Docker and the Compose plugin are required for the container path.

```bash
npm ci
cp .env.example .env
```

Configure one AI provider key. OpenRouter is sufficient, and `THINKTANK_FREE_ONLY=true` limits model calls to free OpenRouter models and disables paid speech. Set `THINKTANK_ACCESS_KEY` and `THINKTANK_SESSION_SECRET` for browser login, `THINKTANK_API_KEYS` for machine callers, or both. See [.env.example](.env.example) for optional Tavily search, GitHub import and PR creation, speech, and rate limits.

### Development

Start the backend API:

```bash
npm run dev
```

In a second terminal, start Vite with `npx vite`. Open `http://localhost:5173` in your browser. Vite proxies `/api` to the backend on port 5000.

### Building

Build the frontend for production:

```bash
npm run build
```

The server will serve the production build from the `dist/` directory.

### Docker deployment

Run `docker compose up --build -d`, then open `http://localhost:5000`. Use `docker compose ps` and `npm run smoke -- http://localhost:5000` to verify the running service. The container runs as an unprivileged user with a read-only root and an app-owned volume for run history. Code mode can produce proposals. Production does not execute the generated code.

Compose binds to loopback by default. For a public domain, put one HTTPS reverse proxy in front of the container and set `THINKTANK_TRUST_PROXY=1` only if the proxy replaces forwarded headers and clients cannot reach the app directly. Configure the proxy to stream event responses without buffering. When invoking `npm start` directly, keep the built frontend and the writable run directory with the server.

Run one replica per storage volume. Rate limits and live debate state are in memory. The authenticated workspace shares its run history across browser and API-key callers. Keep `/app/runs` private and back up the volume. Completed runs and partial progress survive container replacement. In-flight debates are marked interrupted when the new process reads their records.

### Release and rollback

1. Build the candidate image with a unique tag and run the smoke script against a disposable container and empty volume.
2. Record the active image ID and keep that image available. Wait for active debates to finish, and preserve the production run volume during replacement.
3. After replacement, run `npm run smoke -- https://thinktank.donmatthews.live`. Open a browser session and run a one-round debate after a change to providers or streaming. Check application logs for errors.
4. If readiness or smoke checks fail, redeploy the recorded image on the same run volume and repeat the checks.

`GET /api/healthz` reports process liveness and the local run storage status. `GET /api/readyz` returns 503 until the server, run storage, and production frontend are ready. Neither probe sends AI requests. Request logs carry an `X-Request-ID`, status, route template, and duration. Debate completion entries carry the original request ID and session ID.

CI runs `npm ci`, the frontend build, TypeScript, automated tests, a production dependency audit, and a Docker smoke check. The integration tests cover provider timeout/fallback, source attribution, stream replay, and persistence across restart.

## How a debate works

The browser starts an adaptive council. The router classifies the task and selects three complementary specialists from twelve disciplines, including systems architecture, statistics, economics, policy, and user experience. If classification falls back to keywords, the server chooses a roster from the task and mode. Each specialist sees earlier contributions and responds to a specific claim. A challenger tests the council’s strongest positions, the synthesizer weighs the tradeoffs, and the judge records agreement, dissent, and the score. The same roster carries unresolved questions into the next round.

With `THINKTANK_FREE_ONLY=true`, the router and classic sessions still use the pinned free model. The adaptive council rotates through three server-selected free model IDs and stays on that allowlist during fallback. Turn cards report the model that answered. Configure `TAVILY_API_KEY` to give the investigator live search.

## API Endpoints

### Authentication and rate limits

Every `/api/*` route requires authentication, except `GET /api/healthz`, `GET /api/readyz`, and `/api/auth/*`.

- **Machine callers:** `Authorization: Bearer <key>` with a key from `THINKTANK_API_KEYS`.
- **Browser:** the UI shows a login screen; `POST /api/auth/login {"key": "<THINKTANK_ACCESS_KEY>"}` sets a 12-hour `HttpOnly; SameSite=Strict` session cookie (`Secure` in production). `POST /api/auth/logout` clears it; `GET /api/auth/session` reports state.
- Unauthenticated requests get `401`. Throttled requests get `429` with `Retry-After`.

| Limit | Default |
|---|---|
| Failed logins | 5 per IP per 15 min, then locked out |
| `POST /api/debate` | 10 per hour per principal; 2 debates running at once, server-wide |
| Repo import/push, uploads, fetch-url | 30 per 10 min per principal |
| TTS | 120 per 10 min per principal |
| All other `/api` | 300 per 10 min per principal |

Limits are in-memory per process and are tunable via `THINKTANK_RL_*` / `THINKTANK_MAX_CONCURRENT_DEBATES`.

### POST /api/debate
Start a new debate session.

**Request:**
```json
{
  "input": "Your task or question",
  "maxRounds": 4,
  "council": "adaptive"
}
```

API clients can omit `council` for the classic roster. Adaptive streams emit a `council` roster event before the first turn and include a `memberId` on each turn. The start call returns a `sessionId`. Subscribe to `GET /api/debate/stream/{sessionId}` for server-sent events. An event ID can be reused as the `Last-Event-ID` request header or `after` query parameter to resume after the last received event.

| Endpoint | Purpose |
|---|---|
| `GET /api/debate/runs` | List saved debates |
| `GET /api/debate/runs/{sessionId}` | Read the saved debate and its current status |
| `GET /api/debate/runs/{sessionId}/export/pdf` | Download the report as PDF |
| `GET /api/debate/runs/{sessionId}/export/markdown` | Download the report as Markdown |
| `DELETE /api/debate/runs/{sessionId}` | Delete a saved debate after it stops running |

## Examples

### Code Generation
```
Write a complete TypeScript REST API with authentication, database integration, and rate limiting
```

### Research
```
Deep research on the latest advances in AI safety and their implications for the industry
```

### Data Synthesis
```
Compare three transit options using the attached ridership and operating cost data.
```

## Development Notes

- Personas adapt based on detected mode (CODE_MODE uses compiler/security focus; others use research focus)
- CSS imports in React components are handled by Vite
- TypeScript is strict (`strict: true`) with index access and optional property checking

## License

ISC
