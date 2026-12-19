---
name: deepseek
description: Collaborate directly with the user's DeepSeek coding agent — including DeepSeek V4.1 Flash (`deepseek-flash`) and `deepseek-v4-pro` — so Antigravity and DeepSeek co-code, inspect files, edit modules, and review each other's work inside the workspace.
---

# DeepSeek Coding Agent Collaboration

This plugin integrates the user's DeepSeek API (`deepseek-flash` V4.1 Flash, `deepseek-v4-pro`, etc.) directly into Antigravity's coding and agent workflow.

## Available Tools
1. `deepseek_agent`: Runs an autonomous multi-step DeepSeek coding/review agent loop scoped strictly to `workspace_dir`.
   - `mode: "code"` (default): DeepSeek can list, search, read, write, and edit files in `workspace_dir` and return a summary + `filesChanged`.
   - `mode: "review"`: Read-only access (`list_files`, `read_file`, `search_files`) for code reviews, bug hunting, and architecture audits.
   - `model`: defaults to `deepseek-flash` (DeepSeek V4.1 Flash); also supports `deepseek-v4-pro` or any live model ID.
2. `deepseek_chat`: Lightweight single-turn or multi-turn (`conversation_id`) Q&A / brainstorming with DeepSeek.
3. `deepseek_status`: Checks API key configuration, live `/models`, default model, and balance.
4. `open_deepseek`: Opens the DeepSeek configuration/status panel (use only when the user wants to manage their API key, check balance, or inspect the panel).
