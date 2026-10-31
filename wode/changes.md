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

## Wode: agent customization

- Preserve plain agent prompts and the SDK-generated skill catalog, without SDK default instructions or wrappers.
- Discover agents and skills in `.vscode` and `~/.wode/wodi` directories.
- Disable bundled agents and skills, plus SDK instruction loading.
- Add `wode.disabledAgents` and `wode.disabledSkills`.
- Ban default agent in ordinary Copilot SDK chats.
- Add `<workspace_root>`.
- Add `wodi/powershell.md`. Remove `powershell`'s `description`.
- Preserve skills across model switches.
- Hide preloaded skill steps in the UI.
- Fix stale MCP startup state.

## Wode: conversations and execution

- Restore the selected model and BYOK configuration when reopening chats.
- Preserve agent selection across first send, chat switches, and agent-generated messages.
- Keep session-list renames synchronized with the default chat title.
- Fix history cleanup after checkpoint restore.
- Fix history fork, including after compaction.
- Distinguish foreground, subagent, and attached-terminal activity, with a terminal stop action.
- Retry resumable transient Copilot failures once after 30 minutes.
- Add `wode.chat.run` and `wode.sessions.run` for integration testing.

## Wode: session tools

- Add `wodi/send_message.md`, `wodi/send_message.message.md`, and `wodi/send_message.session.md`.
- Disable feedback, agent-merge, and artifact tools and artifact guidance.
- Refresh `create_session` model choices and list valid IDs in errors.
- Preserve explicit folders and uncommitted files with `create_session` and `worktree: false`.
- Restore cold target chats and steer active turns with `send_message`.
- Embed sender in the message of `send_message`.

## Wode: subagents

- Add `wodi/task.prompt.md` and `wodi/task.model.md`.
- Deduplicate `task` model choices and remove `reasoning_effort` and `context_tier`.
- Honor BYOK model defaults from agent files.
- Fix `disable-model-invocation: true`.
- Add `cancel_agent`.
- Preserve custom-agent names in subagent history.
- Sanitize child-agent prompts.
