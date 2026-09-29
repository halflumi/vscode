# Downstream changes

## Wode: distribution

- Brand as Wode. Add `wode/build.py`.
- Enable in-app updates from local installers without an upstream update feed.
- Preserve the built-in Copilot SDK and avoid dependency-copy races during packaging.
- Adapt formatting and hygiene to downstream conventions.

## Wode: workbench UI

- Use Ctrl+Enter to start new chats in Agents.
- Hide inline diff statistics in session lists.
- Hide the Changes pill.
- Disable automatic session Changes computation and Git-diff monitoring.
- Disable chat-session hover previews.
- Replace the context-usage spinner with text.
- Perf: Batch subagent finalization when rendering completed chat responses.

## Wode: model access

- Stream thinking live and preserve reasoning IDs for replay.
- Fix language-model request-ID collisions.
- Fix image read.
- Advertise BYOK vision and reasoning-effort support.

## Wode: context and compaction

- Fix BYOK context usage and prompt-budget reporting.
- Keep context usage visible across queued turns.
- Show the usage source message in the usage hover.
- Hide empty Session Info sections in the usage hover.
- Add `wodi/compact.agent.md`.
- Add per-session background-compaction threshold config.
