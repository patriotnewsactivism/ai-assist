# AI Debate Engine

A web-based system where two AI agents debate and refine ideas through an adversarial loop until they reach perfection. Built for deep research, code generation, and data synthesis.

## Features

- **Adversarial AI Loop**: Creator and Auditor LLMs challenge each other iteratively
- **Multi-Mode Classification**: Automatically routes tasks to RESEARCH_MODE, DATA_MODE, or CODE_MODE
- **Real-time Visualization**: Watch the debate unfold side-by-side with Creator vs. Auditor panels
- **Web Interface**: Modern React UI with Vite, responsive design
- **Fast Refinement**: Get better results quicker through iterative self-improvement

## Getting Started

### Prerequisites

- Node.js 18+
- DeepSeek API key

### Installation

```bash
npm install
```

### Configuration

Create a `.env` file in the root directory:

```
# Required — primary AI provider
GEMINI_API_KEY=your_gemini_key_here

# Optional — add any of these to unlock additional providers
OPENAI_API_KEY=your_openai_key_here
ANTHROPIC_API_KEY=your_anthropic_key_here
DEEPSEEK_API_KEY=your_deepseek_key_here   # only if credits available

# Optional features
TAVILY_API_KEY=your_tavily_key_here       # enables live web search
GITHUB_TOKEN=your_github_token_here       # enables repo import + PR push

# Required — authentication (the server refuses to start without them)
THINKTANK_ACCESS_KEY=at_least_24_random_chars       # browser login
THINKTANK_SESSION_SECRET=at_least_32_random_chars   # signs the session cookie
THINKTANK_API_KEYS=apex:at_least_24_random_chars    # machine callers, `id:key`, comma-separated
```

For local development only you can set `THINKTANK_AUTH=disabled` instead (refused when `NODE_ENV=production`).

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

The Docker image builds the React frontend and runs the API as an unprivileged user. Compose keeps saved debate runs in a named volume.

1. Copy `.env.example` to `.env`. Set at least one AI provider key and either `THINKTANK_ACCESS_KEY` with `THINKTANK_SESSION_SECRET`, or `THINKTANK_API_KEYS`. For browser login, use the access key and session secret.
2. Run `docker compose up --build -d`.
3. Open `http://localhost:5000` and check `docker compose ps` for a healthy container.

Compose binds to `127.0.0.1:5000` by default. Set `THINKTANK_BIND` and `THINKTANK_PORT` in your shell or Compose `.env` to change the host binding. For a public domain, put an HTTPS reverse proxy in front of port 5000. The app trusts one proxy hop for client IP based rate limits. Keep one app replica because run state and rate limits are process local.

Update with `docker compose up --build -d`; stop with `docker compose down`. The `think-tank-runs` volume survives both commands. `docker compose down -v` deletes saved runs.

## How It Works

### 1. Input Classification (Router)
You submit a task or question. The router analyzes it and classifies it into one of three modes:
- **RESEARCH_MODE** 🔍 — Deep research and data synthesis
- **DATA_MODE** 📊 — Data analysis and structuring
- **CODE_MODE** 💻 — Code generation and refinement

### 2. Adversarial Loop
Two AI personas engage in a debate:
- **Creator** (The Architect / The Harvester) — Produces or refines the output
- **Auditor** (The Compiler / The Validator) — Critiques and provides feedback

The loop continues until:
- The Auditor responds with "PERFECT" (quality threshold met)
- Max iterations reached (default: 4, configurable up to 10)

### 3. Result
View the final refined output and explore the complete debate history showing how the agents challenged and improved each other's work.

## Architecture

- **Backend**: Express.js + TypeScript
- **Frontend**: React + Vite + TypeScript
- **AI Engine**: DeepSeek API (via OpenAI SDK)
- **State Management**: React hooks

See `CLAUDE.md` for detailed technical architecture.

## API Endpoints

### Authentication and rate limits

Every `/api/*` route requires authentication, except `GET /api/healthz` and `/api/auth/*`.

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

Limits are in-memory per process (the Railway service runs a single replica) and are tunable via `THINKTANK_RL_*` / `THINKTANK_MAX_CONCURRENT_DEBATES`.

### POST /api/debate
Start a new debate session.

**Request:**
```json
{
  "input": "Your task or question",
  "maxIterations": 4
}
```

**Response:**
```json
{
  "sessionId": "timestamp",
  "routing": {
    "mode": "CODE_MODE",
    "confidence_score": 95,
    "extracted_goal": "..."
  },
  "iterations": [
    {
      "iteration": 1,
      "auditorFeedback": "...",
      "creatorOutput": "...",
      "isPerfect": false
    }
  ],
  "finalOutput": "..."
}
```

### GET /api/debate/:sessionId
Get the status of an ongoing or completed debate session.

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
Compare and contrast React, Vue, and Svelte ecosystems with pros/cons for 2024
```

## Development Notes

- The engine uses stateless Creator contexts (fresh each iteration) and stateful Auditor history
- Personas adapt based on detected mode (CODE_MODE uses compiler/security focus; others use research focus)
- CSS imports in React components are handled by Vite
- TypeScript is strict (`strict: true`) with index access and optional property checking

## License

ISC

<!-- redeploy trigger -->

<!-- build: 1782612718 -->
