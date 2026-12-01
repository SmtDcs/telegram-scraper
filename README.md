# TeleHarvest v2.0 — AI-Agent-Ready Telegram Scraper & Intelligence Suite

[![Python 3.12+](https://img.shields.io/badge/python-3.12+-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![MCP Ready](https://img.shields.io/badge/MCP-25%20Tools%20Built--In-10B981)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**TeleHarvest v2.0** is a complete, security-hardened Telegram scraping, multimodal indexing (OCR + Voice Transcription), hybrid semantic search, channel network discovery, BI analytics, and export suite — built to be effortless for **both non-technical humans (1-Click Launch + Guided Simple/Pro TR/EN Web Dashboard)** and **AI Agents (25-Tool Native MCP Server + `SKILL.md` + `--json` CLI)**.

> Launch in 1 click (`./start.sh` on macOS/Linux, `start.bat` on Windows, or `uv run tgscrape start`) — or connect your AI agent and say: *"Inspect and scrape `@durov`, discover similar channels, and export BI metrics + Gephi graph."*

---

## Accountless vs. MTProto: What Works Without Logging In?

Telegram enforces strict protocol rules on what can be read anonymously:

| Target Type | Accountless (`t.me/s/`) | MTProto Login (`Telethon`) | Account Ban Risk |
|---|:---:|:---:|---|
| **Public Broadcast Channels** (e.g. `@telegram`) | **YES** (instant, no API keys) | **YES** (full history, comments, media) | **NONE** on `t.me/s/` |
| **Public Groups / Supergroups** (e.g. `@some_chat`) | **NO** *(Telegram never exposes group history on `t.me/s/`)* | **YES** (messages, topics, members, live) | **LOW** (safe preset) |
| **Private Channels & Private Groups** (`t.me/+...`) | **NO** | **YES** (any chat you are a member of) | **LOW** (safe preset) |
| **Similar Channels, Stories & Global Search** | **NO** | **YES** | **LOW** |
| **Live Real-Time Tracking (New / Edit / Delete)** | **NO** | **YES** | **LOW** |

Run `uv run tgscrape inspect <link>` anytime (or paste any link in the Web Home Smart Inspector) to check a target **without an account** before scraping!

---

## 1-Click Launch (Humans)

```bash
# macOS / Linux (creates env, checks build, starts server & opens browser)
./start.sh

# Windows
start.bat

# Or via CLI anytime:
uv run tgscrape start
```
The dashboard includes:
- **Simple view (6 essential sections)** by default, with a **Full** toggle for all 12 sections.
- **Turkish / English (`TR` / `EN`)** live language switcher.
- **Smart Link Inspector Home**: Paste `@durov` or any `t.me/` URL -> auto-detects accountless vs. 60-second QR login flow + 1-click presets (`Last 100`, `Last 500 + Media`).
- **1-Click "Connect AI Agent (MCP)" Modal** right in the sidebar to copy Claude Code / Cursor / Antigravity / `uvx` setup snippets.

---

## Quick Start for AI Agents (Zero Friction)

### Option 1: Built-In MCP Server (`tgscrape mcp` — 25 Tools)
```bash
git clone https://github.com/SmtDcs/telegram-scraper.git telegram-scraper
cd telegram-scraper
uv sync --python 3.12
```

**Claude Code (1 Command):**
```bash
claude mcp add teleharvest -- uv --directory /ABSOLUTE/PATH/TO/telegram-scraper run tgscrape mcp
```

**Cursor / Antigravity / Windsurf / Claude Desktop (`mcp.json`):**
```json
{
  "mcpServers": {
    "teleharvest": {
      "command": "uv",
      "args": ["--directory", "/ABSOLUTE/PATH/TO/telegram-scraper", "run", "tgscrape", "mcp"]
    }
  }
}
```

**Or Zero-Clone via `uvx` (from Git URL or PyPI):**
```json
{
  "mcpServers": {
    "teleharvest": {
      "command": "uvx",
      "args": ["--from", "git+https://github.com/SmtDcs/telegram-scraper", "tgscrape", "mcp"]
    }
  }
}
```

Your AI agent immediately gets **25 native Telegram tools**:
`inspect_telegram_target`, `scrape_public_channel`, `list_accounts`, `list_dialogs`, `list_chats`, `scrape_chat`, `scrape_members`, `search_messages`, `get_message_thread`, `get_analytics`, `export_dataset`, `get_overview_stats`, `discover_similar_channels`, `global_telegram_search`, `scrape_stories`, `list_stories`, `get_channel_bi_metrics`, `semantic_search_messages`, plus agent-mode AI tools that need no key: `get_ai_setup`, `get_messages_for_ai`, `save_message_labels`, `save_translations`, `get_photos_for_ocr`, `save_ocr_texts`, `enrich_media`.

> A Telegram account session can be open in only one process, so Telegram doesn't revoke it as a duplicate login. While the web server (`tgscrape start`) is running, the tools that talk to Telegram through your account (`list_dialogs`, `scrape_chat`, `scrape_members`, `discover_similar_channels`, `global_telegram_search`, `scrape_stories`) and the matching CLI commands report that the account is in use. Stop the server to use them from an agent, or run those jobs from the web UI. Tools that read the local archive, public channels and the AI tools work either way.

### Option 2: Agent Skill + `--json` CLI (No MCP Needed)
The repository includes [`AGENTS.md`](AGENTS.md), [`CLAUDE.md`](CLAUDE.md), and a portable Agent Skill at [`.agents/skills/teleharvest/SKILL.md`](.agents/skills/teleharvest/SKILL.md).

---

## What's New in v2.0 & Key Features
- **Zero-Auth Public Channel Scraper (`t.me/s/`):** Instant scraping with `HTTP 429` retry backoff, multi-photo albums, SHA-256 media dedup, and Smart `inspect` target diagnostics.
- **Full MTProto Scraper (`Telethon`) + Safety Shield (`AccountSafetyGuard`):** QR Code (Web UI + terminal ASCII), Phone+OTP+2FA, `StringSession`, SOCKS5/HTTP/MTProxy tester, gap-free incremental sync, `fcntl.flock` session protection, `safe`/`balanced`/`fast` presets, and automatic FloodWait/freeze quarantine.
- **Snowball Channel Discovery & Gephi Graph Mapping:** `GetChannelRecommendationsRequest` + forward network edges (`discover`), plus **`edgelist_csv`** (Gephi) & **`graph_json`** exports.
- **Global Telegram Search:** Search unjoined public channels and messages across Telegram (`global-search`).
- **Ephemeral Stories Archiver:** Archive active 24h stories + media before expiration (`stories` / `/api/chats/{id}/scrape-stories`).
- **Multimodal OCR + Voice Transcription indexed into FTS5:** Gemini Vision OCR (`ocr`) + `gemini-3.5-transcribe` audio/voice/video_note transcription (`transcribe`) automatically searchable via SQLite FTS5.
- **Auto-Translation & Hybrid Semantic Vector Search:** Multi-language batch translation (`translate`) + 768-dim `gemini-embedding-001` vectors (`embed`) fused with FTS5 via Reciprocal Rank Fusion (`semantic-search`).
- **Channel BI Metrics & Native Broadcast Stats:** Automatic **ER %** (engagement / views), **ERR %** (reach / subscribers), posts/day, plus native Telegram `GetBroadcastStatsRequest` inspection (`bi-stats`).
- **11 Export Formats:** `json`, `jsonl`, `csv` (UTF-8 BOM), 4-sheet **Excel (`.xlsx`)**, self-contained **HTML Archive**, **Markdown**, filtered **SQLite (`.db`)**, `members_csv`, `members_json`, **`edgelist_csv` (Gephi)**, and **`graph_json`**.
- **Security Hardening:** Optional Bearer `API_TOKEN`, strict localhost CORS, `X-Content-Type-Options: nosniff` + attachment downgrade on `.html`/`.svg`, SSRF-checked webhooks, `0700`/`0600` data directory permissions.

---

## CLI Reference (`tgscrape`)

```bash
# Inspect any link without an account (channel vs group vs private)
uv run tgscrape inspect https://t.me/tradesberserk_chat --json

# Accountless public broadcast channel scrape
uv run tgscrape public @telegram --limit 200 --media --json

# Authorize an MTProto account (QR code in terminal or Phone+OTP+2FA)
uv run tgscrape auth add
uv run tgscrape auth list
uv run tgscrape auth export-string 1

# Browse joined chats & scrape private channels or public groups
uv run tgscrape dialogs
uv run tgscrape scrape @group_or_channel --limit 500 --comments --media
uv run tgscrape scrape @group_or_channel --incremental
uv run tgscrape scrape @group_or_channel --resume-backfill
uv run tgscrape media-retry --limit 200

# Harvest group members & admins
uv run tgscrape members @group_name --limit 2000

# Live monitor in terminal
uv run tgscrape listen

# Search (SQLite FTS5) & Export (11 formats)
uv run tgscrape search "bitcoin OR ethereum" --json
uv run tgscrape export xlsx --chat-id -100123456789
uv run tgscrape export members_csv --chat-id -100123456789
uv run tgscrape export edgelist_csv  # Gephi graph CSV
uv run tgscrape export graph_json    # Network nodes+edges JSON
uv run tgscrape export sqlite        # secret-free filtered DB

# Discovery, Stories, Global Search & BI Metrics (v2.0)
uv run tgscrape discover @seed_channel --depth 1 --json
uv run tgscrape global-search "bitcoin" --type channels --json
uv run tgscrape stories -100123456789 --json
uv run tgscrape bi-stats --days 30 --json

# AI Digest, Auto-Tagging, OCR, Transcription, Translation & Semantic Search
uv run tgscrape ai digest --limit 150
uv run tgscrape ai classify --limit 50
uv run tgscrape ai ask "What were the main announcements this week?"
uv run tgscrape ai ocr --limit 25
uv run tgscrape ai transcribe --limit 20
uv run tgscrape ai translate --lang Turkish --limit 40
uv run tgscrape ai embed --limit 200
uv run tgscrape ai semantic-search "crypto inflows" --json

# Start MCP Server (for AI agents) or 1-Click Web Dashboard
uv run tgscrape mcp
uv run tgscrape start
uv run tgscrape serve --host 127.0.0.1 --port 8765
```

---

## Adding your Telegram key and free AI

You never need to edit `.env`; every key has a paste box in the dashboard.

- **Telegram app (needed only for groups, private channels and members):** open *Telegram accounts*, press *Add account*, then open [my.telegram.org/apps](https://my.telegram.org/apps), select everything on the page and paste it. `api_id` and `api_hash` are extracted, checked with Telegram (no SMS is sent) and saved once. Every later account only needs a phone number or QR scan. The CLI does the same: `tgscrape auth add` asks you to paste the page the first time.

### AI without paying

TeleHarvest uses the cheapest thing that works, in this order:

1. **On your computer, no key, no quota.** `./start.sh` installs the offline pack on first run (or run `uv sync --extra local`): voice transcription with faster-whisper, multilingual semantic search with fastembed and photo OCR with RapidOCR. Models download once into `data/models`. Set `TELEHARVEST_LIGHT=1` to skip it.
2. **Your own AI agent.** Connected through MCP (Claude Code, Cursor, Command Code...), your agent can label, translate, summarise and read photos itself: `get_messages_for_ai` → `save_message_labels` / `save_translations`, and `get_photos_for_ocr` → `save_ocr_texts`. No key on the TeleHarvest side.
3. **Free cloud keys** for digests, labels, translation and Q&A in the dashboard. Open *AI tools* and paste any of these into the single box; the service is detected from the key and checked before saving:

| Service | Free tier (checked November 2026) | Key looks like |
|---|---|---|
| [Google Gemini](https://aistudio.google.com/apikey) | free, no card; prompts may be used to improve Google products | `AIza…` or `AQ.…` |
| [Groq](https://console.groq.com/keys) | free plan, very fast; also Whisper transcription | `gsk_…` |
| [OpenRouter](https://openrouter.ai/settings/keys) | `:free` models, 20/min and 50/day (1,000/day after a one-time $10 top-up) | `sk-or-…` |
| [Cloudflare Workers AI](https://dash.cloudflare.com/profile/api-tokens) | 10,000 neurons a day | account ID + API token |

Add more than one and `AI_PROVIDER=auto` (the default) moves to the next service when one hits its limit. Free-tier limits change often; check the provider's page.

## Environment Variables (`.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `TG_API_ID` / `TG_API_HASH` | *(optional)* | Default Telegram app for every account (or paste it once in the dashboard) |
| `HOST` / `PORT` | `127.0.0.1` / `8765` | Web Dashboard bind address |
| `API_TOKEN` | *(empty)* | Enables Bearer auth on `/api/*` & `/ws` (**required** when binding non-localhost / Docker) |
| `CORS_ORIGINS` | localhost ports | Comma-separated allowed browser origins |
| `SAFETY_PRESET` | `safe` | `safe` (`1.5–3.5s`), `balanced` (`0.8–2.0s`), `fast` (`0.4–1.2s`) |
| `FLOOD_WAIT_MAX_SLEEP` | `300` | Above this duration (sec), jobs pause safely instead of waiting |
| `MAX_MEDIA_SIZE_MB` | `50` | Maximum media download size per file |
| `ALLOW_PRIVATE_WEBHOOKS` | `false` | Set `true` only to allow local/private network webhooks (e.g. local n8n) |
| `AI_PROVIDER` | `auto` | `auto` (try every configured service in order), or put one first: `gemini`, `groq`, `openrouter`, `cloudflare`, `openai`, `ollama` |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | `gemini-flash-lite-latest` | Google Gemini (the alias follows Google's current Flash-Lite) |
| `GROQ_API_KEY` / `GROQ_MODEL` | `openai/gpt-oss-120b` | Groq free plan |
| `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` | `openrouter/free` | OpenRouter free models |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_MODEL` | `@cf/openai/gpt-oss-20b` | Cloudflare Workers AI |
| `PREFER_LOCAL_AI` / `LOCAL_WHISPER_MODEL` | `true` / `small` | Use the offline pack first; whisper size `base`, `small`, `medium`, `large-v3-turbo` |

---

## Docker

```bash
# For non-localhost exposure, set API_TOKEN in .env first
docker compose up -d --build
```

## Development & Tests

```bash
# Run full test suite
uv run pytest -v

# Rebuild React + TypeScript + Tailwind frontend into backend/tgscrape/static/
cd frontend && npm install && npm run build
```

## Disclaimer & Safety Notice

Use TeleHarvest responsibly and only on channels, groups, and data you are authorized to access under Telegram's Terms of Service and applicable privacy laws. High-frequency MTProto scraping—especially aggressive member enumeration or bio harvesting on fresh/VoIP accounts or datacenter IPs—can lead to temporary `FloodWait` limits or account freezes. Prefer a dedicated secondary account on a clean IP with the default `safe` preset.

## License

[MIT](LICENSE)
