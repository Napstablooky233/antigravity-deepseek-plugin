---
name: deepseek
description: Collaborate directly with the user's DeepSeek coding agent — including DeepSeek V4.1 Flash (`deepseek-flash`) and `deepseek-v4-pro` — so Antigravity and DeepSeek co-code, inspect files, edit modules, and review each other's work inside the workspace.
---

# DeepSeek Coding Agent Collaboration

This plugin integrates the user's DeepSeek API (`deepseek-flash` V4.1 Flash, `deepseek-v4-pro`, etc.) directly into Antigravity's coding and agent workflow.

## Available Tools
1. `deepseek_agent`: Runs an autonomous multi-step DeepSeek coding/review agent loop scoped strictly to `workspace_dir`.
   - `mode: "code"` (default): DeepSeek can use `list_files`, `read_file` (with total line count), `search_files` (with glob/regex), `git_inspect` (read-only status/diff/log), `write_file`, `edit_file` (strict unique match / `replace_all`), `multi_edit`, `move_file`, `delete_file`, and optionally `run_check` (allowlisted test/typecheck/lint commands when enabled in the Control Center).
   - `mode: "review"`: Read-only access (`list_files`, `read_file`, `search_files`, `git_inspect`, plus optional `run_check`) for code reviews, bug hunting, and architecture audits.
   - `session_id`: Pass a previously returned `session_id` to resume from the saved checkpoint (with automatic external-edit drift detection and cache-friendly watermark compaction).
   - `allowed_paths`: Optional relative write-scope prefixes to lock file edits to specific modules.
   - `model`: defaults to `deepseek-flash` (DeepSeek V4.1 Flash); also supports `deepseek-v4-pro` or any live model ID.
2. `deepseek_swarm`: Runs a **Many-to-One DeepSeek Swarm** inside `workspace_dir`:
   - Up to `4` parallel writer workers (`writers[]`) with strictly non-overlapping `allowed_paths` write locks so modules are coded concurrently without file conflicts.
   - Followed by `1` (or at most `2`) centralized read-only reviewer/tester agent(s) that inspect cross-module integration, diffs, and (if enabled) run allowlisted verification checks.
3. `deepseek_chat`: Lightweight single-turn or multi-turn (`conversation_id`) Q&A / brainstorming with DeepSeek.
4. `deepseek_status`: Checks API key configuration, live `/models`, default model, and balance.
5. `open_deepseek`: Opens the DeepSeek Control Center panel (manage API key, Swarm settings, `run_check`, compaction, workload split, and collaboration roles).
