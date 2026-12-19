# DeepSeek Plugin for Antigravity (v0.4.0 — Swarm & Tool Loop Ready)

Collaborate with **DeepSeek V4.1 Flash** (`deepseek-flash`) and every live model on your DeepSeek API account (`GET /models`), plus any custom model ID.

## Highlights
- **Many-to-One DeepSeek Swarm (`deepseek_swarm`)**: Fan out up to 4 parallel writer workers with strictly non-overlapping `allowed_paths` write locks, then consolidate verification in 1–2 centralized read-only reviewer/tester agents.
- **Closed-Loop Agent Tools**: Read-only `git_inspect` (`status`/`diff`/`log`), `search_files` with glob/regex, `multi_edit`/`move_file`/`delete_file`, strict `edit_file` uniqueness checks, and optional Control Center–gated allowlisted `run_check` verification.
- **Cache-Friendly Compaction & Session Resume**: Append-only until watermark to maximize DeepSeek Prefix KV Cache hits, plus persistent `session_id` checkpoints with external-edit drift detection.
- **DeepSeek V4.1 Flash (`deepseek-flash`) by Default**: Full Control Center for roles, per-stage workload splits, Swarm topology, and auto-synced `rules/AGENTS.md`.
