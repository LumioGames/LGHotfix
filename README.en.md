[简体中文](README.md) | **English**

# LGHotfix · Cross-Platform TypeScript Game Hot-Update Kit

**`@lumiogames/update-kit`** compiles a restricted TypeScript game loop to portable bytecode and signs code, assets, configuration and files for Web, iOS, Android, desktop and WeChat Mini Games. It supports incremental downloads, dual-region publishing and startup recovery. Distribution of downloaded logic requires separate channel authorization. [Integration guide (ZH)](packaging/docs/business.md)

Web games prepare required startup bundles on launch, prefetch upcoming chapters in-session, or load optional packs on demand. Both code and asset versions are pinned at startup so active sessions remain consistent while newly opened sessions adopt newly published releases.

## Quick Navigation

| What I want to do | Start here |
| --- | --- |
| Install the plugin into a game project | [Install Guide (ZH)](packaging/INSTALL.md) |
| Browse public APIs and integration steps | [Plugin Manual (ZH)](packaging/README.md) |
| Let an AI coding agent integrate LGHotfix | [Copy-Ready Agent Prompt (ZH)](packaging/AGENTS.md) |
| Run dual-region publishing & Web game demos | [Examples (ZH)](examples/README.md) |
| Maintain or verify the repository | [Maintainer Entry (ZH)](.spec/AGENTS.md) |

## Installation & Verification

Requires **Node.js >= 22.13.0**. The `packaging/` directory is a standalone deliverable package (`@lumiogames/update-kit`):

```sh
# Pack from the standalone plugin directory (or run `npm run packaging` at repo root)
cd packaging
npm pack

# Install the packed tarball inside your game repository
npm install ./vendor/lumiogames-update-kit-0.2.0.tgz

# Verify CLI (keygen, pack, publish, rollback) and ESM exports
npx --no-install game-update --help
node --input-type=module -e "import { createHotfixClient } from '@lumiogames/update-kit/hotfix'; import { createWebHotfixHost } from '@lumiogames/update-kit/hotfix/browser'; console.log(typeof createHotfixClient, typeof createWebHotfixHost)"
```

## Public Entry Points (`@lumiogames/update-kit`)

- **Signed business releases (format 2)** use `/hotfix/business` for boot and configuration, `/hotfix/vm` for the interpreter, and `/hotfix/browser`, `/hotfix/capacitor`, `/hotfix/desktop` or `/hotfix/wechat` for the host.
- **Chunked Web Hotfix (format 2)**
  - `@lumiogames/update-kit/hotfix` — startup preparation, prefetch, on-demand loading, and session pinning
  - `@lumiogames/update-kit/hotfix/browser` — IndexedDB + Web Locks storage host with resumable downloads
  - `@lumiogames/update-kit/hotfix/protocol` — manifest & artifact path contract
- **Whole-Release Assets & Host Adapters (format 1)**:
  - `@lumiogames/update-kit`, `/assets`, `/browser`, `/mini`, `/program`, `/portable-crypto`
- **Publishing CLI**:
  - `game-update keygen` / `pack` / `publish` / `rollback` — Ed25519 manifest signing, content-addressed bundle packing, staged dual-origin CDN publishing (S3/OSS/local), and signed rollback.

## Local Demos & Tests

From the full repository root:

```sh
npm ci
npm run build
npm test              # Unit, integration and publishing tests
npm run test:browser  # Chrome or Chromium
npm run packaging
npm run test:package  # Install the tarball in an empty project and run its CLI and VM
npm run example:business  # Signed logic, assets and crash recovery
npm run example:web   # Interactive browser demo with signed chunked bundles
npm run example       # Dual-origin whole-release publish, recovery, and rollback demo
```

## License

LGHotfix source code and documentation are open-source under the **Apache License 2.0** ([LICENSE](LICENSE)). Bundled templates and third-party tools follow their respective licenses ([.spec/LICENSE](.spec/LICENSE)).

## Lumio Games Ecosystem

LGHotfix is part of the public toolchain from [Lumio Games (lumio.games)](https://lumio.games/), an AI-Native game development platform built for commercial-grade games (China mainland mirror: [lumiogames.cn](https://lumiogames.cn/)):

- **[Lumio Games](https://lumio.games/)** — Cross-platform instant-play browser game platform (China mainland: [lumiogames.cn](https://lumiogames.cn/))
- **[Lumio Games Studio](https://lumio.games/studio/)** — Free serverless game hosting, release management, SDK docs, and author API keys
- **[Engineering Blog](https://blog.lumio.games/)** — Game systems, AI workflows, and engineering notes (China mainland: [blog.lumiogames.cn](https://blog.lumiogames.cn/))
- **[Developer Wiki](https://wiki.lumio.games/docs/index.html)** — *Vibe Games: All You Need*: multilingual AI game dev & 20-platform publishing handbook (China mainland: [wiki.lumiogames.cn](https://wiki.lumiogames.cn/docs/index.html))
- **Related Guides & Free Tools**: [Signed Hot-Update & Dual-CDN Architecture](https://wiki.lumio.games/docs/hotfix-dual-cdn.html) · [Lumio Toolchain Overview](https://wiki.lumio.games/docs/lumio-toolchain-overview.html) · [H5 / WebGPU Bundle Checker](https://lumio.games/tools/h5-bundle-check.html)
- **[LGUI](https://github.com/LumioGames/LGUI)** — Engine-independent game UI framework for AI agents with browser preview and Unity export (source-available)
- **[Bowerbird](https://github.com/LumioGames/Bowerbird)** — Local-first web game asset manager & 16-tool MCP server (source-available / plugin SDK MIT)
- **[LumioTemplate](https://github.com/LumioGames/LumioTemplate)** — AI-coding game starter template for Claude Code, Codex, and Cursor (source-available)
- **[LumioSDK](https://github.com/LumioGames/LumioSDK)** — `@lumiogames/sdk` for sign-in, cloud saves, leaderboards, achievements, and chat (source-available)
- **[LumioAgentSpec](https://github.com/LumioGames/LumioAgentSpec)** — Spec-driven multi-agent development and review framework plugin (MIT)
