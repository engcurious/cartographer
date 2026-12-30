# AI Agent

For any Payload-related work, reference the skill at `node_modules/payload/skills/payload/SKILL.md`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->


## Cartographer

This project uses agentic coding with Codex in VS Code.

- Keep solutions simple. Avoid overengineering.
- Break larger tasks into a few focused steps. Implement one step at a time.
- Use Payload v4 beta and SQLite. Follow the official Payload v4 documentation.
- Prefer Payload’s built-in features. Avoid custom scripts when Payload already provides the functionality.
- Use Payload’s native UI components, layouts, and styles. Do not add third-party design systems, UI frameworks, or stylesheets.
- Use npm and keep package-lock.json as the project lockfile.
- When citing documentation, link to official sources.
- Use npm for all package installations and project scripts. Do not use pnpm or create a pnpm lockfile.
- During early development, skip migration files for schema changes. If a reset is needed, recreate only the disposable local SQLite database from the current Payload schema.

Payload v4 documentation: https://payloadcms.com/docs/beta