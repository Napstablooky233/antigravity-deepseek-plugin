import fs from 'node:fs';
import path from 'node:path';

const bundle = fs.readFileSync(path.resolve('deepseek.bundle.js'), 'utf8').replace(/<\/script>/gi, '<\\/script>');
const logoPath = path.resolve('..', 'assets', 'logo.png');
const logoDataUri = `data:image/png;base64,${fs.readFileSync(logoPath).toString('base64')}`;
const outPath = path.resolve('..', 'panel.html');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DeepSeek Control Center</title>
  <style>
    :root {
      color-scheme: dark;
      --ds-blue: #4D6BFE;
      --ds-blue-2: #38BDF8;
      --ds-blue-soft: rgba(77, 107, 254, 0.14);
      --fb-bg1: #0f1117;
      --fb-bg2: #161923;
      --fb-bg3: #1e2230;
      --fb-t1: #f3f5fa;
      --fb-t2: #949cb0;
      --fb-border: rgba(255, 255, 255, 0.09);
      --fb-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
    }
    :root[data-theme="light"] {
      color-scheme: light;
      --fb-bg1: #f6f8fc;
      --fb-bg2: #ffffff;
      --fb-bg3: #eef1f8;
      --fb-t1: #141824;
      --fb-t2: #5d667b;
      --fb-border: rgba(20, 24, 36, 0.10);
      --fb-shadow: 0 6px 20px rgba(15, 23, 42, 0.06);
    }
    :root {
      --bg1: var(--color-background-primary, var(--fb-bg1));
      --bg2: var(--color-background-secondary, var(--fb-bg2));
      --bg3: var(--color-background-tertiary, var(--fb-bg3));
      --t1: var(--color-text-primary, var(--fb-t1));
      --t2: var(--color-text-secondary, var(--fb-t2));
      --border: var(--color-border-primary, var(--fb-border));
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 14px 14px 28px;
      background: var(--bg1);
      color: var(--t1);
      font-family: var(--font-sans, "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
      font-size: 13px;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }
    .container {
      max-width: 580px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    /* Hero Header with DeepSeek Whale Logo & Master Switch */
    .hero {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 16px;
      border-radius: 16px;
      background: linear-gradient(135deg, rgba(77, 107, 254, 0.16), rgba(56, 189, 248, 0.06) 55%, var(--bg2));
      border: 1px solid rgba(77, 107, 254, 0.28);
      box-shadow: var(--fb-shadow);
    }
    .hero.is-off {
      background: var(--bg2);
      border-color: var(--border);
    }
    .hero-left {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .logo-wrap {
      width: 40px;
      height: 40px;
      border-radius: 12px;
      padding: 2px;
      background: linear-gradient(135deg, var(--ds-blue), var(--ds-blue-2));
      flex-shrink: 0;
      box-shadow: 0 4px 14px rgba(77, 107, 254, 0.35);
    }
    .hero.is-off .logo-wrap {
      filter: grayscale(0.75);
      opacity: 0.7;
      box-shadow: none;
    }
    .logo-img {
      width: 100%;
      height: 100%;
      border-radius: 10px;
      display: block;
      object-fit: cover;
      background: #fff;
    }
    .hero-meta { min-width: 0; }
    .hero-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .hero-title {
      font-weight: 700;
      font-size: 14.5px;
      letter-spacing: -0.01em;
    }
    .status-chip {
      font-size: 10.5px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
    }
    .chip-on {
      background: rgba(34, 197, 94, 0.16);
      color: #22c55e;
      border: 1px solid rgba(34, 197, 94, 0.32);
    }
    .chip-off {
      background: var(--bg3);
      color: var(--t2);
      border: 1px solid var(--border);
    }
    .hero-sub {
      font-size: 11.5px;
      color: var(--t2);
      margin-top: 2px;
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .bal-text { color: var(--ds-blue-2); font-weight: 600; }
    .warn-text { color: #f59e0b; }
    .hero-right {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }
    .icon-btn {
      width: 30px;
      height: 30px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--bg2);
      color: var(--t2);
      font-size: 14px;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: all 0.15s;
    }
    .icon-btn:hover { color: var(--t1); border-color: var(--ds-blue); }

    /* iOS-style Master & Mini Switches */
    .master-switch, .mini-switch {
      position: relative;
      display: inline-block;
      cursor: pointer;
    }
    .master-switch { width: 46px; height: 26px; }
    .mini-switch { width: 38px; height: 22px; flex-shrink: 0; }
    .master-switch input, .mini-switch input { opacity: 0; width: 0; height: 0; }
    .slider {
      position: absolute;
      inset: 0;
      background: var(--bg3);
      border: 1px solid var(--border);
      border-radius: 999px;
      transition: background 0.2s, border-color 0.2s;
    }
    .slider::before {
      content: "";
      position: absolute;
      left: 3px;
      top: 50%;
      transform: translateY(-50%);
      border-radius: 50%;
      background: #fff;
      transition: transform 0.2s;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
    }
    .master-switch .slider::before { width: 18px; height: 18px; }
    .mini-switch .slider::before { width: 15px; height: 15px; }
    .master-switch input:checked + .slider,
    .mini-switch input:checked + .slider {
      background: linear-gradient(135deg, var(--ds-blue), var(--ds-blue-2));
      border-color: transparent;
    }
    .master-switch input:checked + .slider::before { transform: translate(20px, -50%); }
    .mini-switch input:checked + .slider::before { transform: translate(15px, -50%); }

    /* Banners & Toasts */
    .paused-banner {
      padding: 10px 12px;
      border-radius: 12px;
      font-size: 12px;
      background: rgba(245, 158, 11, 0.11);
      border: 1px solid rgba(245, 158, 11, 0.30);
      color: #f59e0b;
    }
    .toast {
      padding: 9px 12px;
      border-radius: 10px;
      font-size: 12px;
      font-weight: 500;
    }
    .toast.ok {
      background: rgba(34, 197, 94, 0.12);
      border: 1px solid rgba(34, 197, 94, 0.32);
      color: #22c55e;
    }
    .toast.err {
      background: rgba(239, 68, 68, 0.12);
      border: 1px solid rgba(239, 68, 68, 0.32);
      color: #f87171;
    }

    .settings-body {
      display: flex;
      flex-direction: column;
      gap: 12px;
      transition: opacity 0.2s;
    }
    .settings-body.dimmed {
      opacity: 0.45;
      pointer-events: none;
    }

    /* Cards */
    .card {
      background: var(--bg2);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px 15px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      box-shadow: var(--fb-shadow);
    }
    .card.compact { padding: 12px 15px; }
    .section-head, .row-between {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .card h3 {
      margin: 0;
      font-size: 13.5px;
      font-weight: 650;
      letter-spacing: -0.01em;
    }
    .section-sub {
      margin: 2px 0 0;
      font-size: 11.5px;
      color: var(--t2);
    }
    .muted-inline { font-weight: 400; font-size: 11.5px; color: var(--t2); }
    .pill, .badge {
      font-size: 11px;
      font-weight: 600;
      padding: 3px 9px;
      border-radius: 999px;
      background: var(--bg3);
      color: var(--t2);
      border: 1px solid var(--border);
      white-space: nowrap;
    }
    .pill-write { color: #60a5fa; border-color: rgba(77, 107, 254, 0.32); background: var(--ds-blue-soft); }
    .pill-read { color: #2dd4bf; border-color: rgba(45, 212, 191, 0.32); background: rgba(45, 212, 191, 0.12); }
    .badge.warn { color: #f59e0b; border-color: rgba(245, 158, 11, 0.32); }

    /* Segmented Control */
    .segmented {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      padding: 4px;
      border-radius: 12px;
      background: var(--bg1);
      border: 1px solid var(--border);
    }
    .seg-btn {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      padding: 9px 11px;
      border-radius: 9px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--t2);
      text-align: left;
      cursor: pointer;
      font-family: inherit;
      transition: all 0.15s;
    }
    .seg-btn:hover { color: var(--t1); }
    .seg-btn.active {
      background: var(--bg2);
      border-color: rgba(77, 107, 254, 0.45);
      color: var(--t1);
      box-shadow: 0 2px 10px rgba(77, 107, 254, 0.16);
    }
    .seg-title { font-size: 12.5px; font-weight: 600; }
    .seg-desc { font-size: 11px; opacity: 0.78; }

    /* Fine-Grained Role Matrix */
    .role-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(168px, 1fr));
      gap: 8px;
    }
    .role-card {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 10px 11px;
      border-radius: 11px;
      border: 1px solid var(--border);
      background: var(--bg1);
      cursor: pointer;
      transition: border-color 0.15s, transform 0.12s, background 0.15s;
    }
    .role-card:hover:not(.conflict) {
      border-color: rgba(77, 107, 254, 0.5);
      transform: translateY(-1px);
    }
    .role-card.selected {
      border-color: var(--ds-blue);
      background: linear-gradient(145deg, rgba(77, 107, 254, 0.14), rgba(56, 189, 248, 0.04));
    }
    .role-card.selected.kind-lock {
      border-color: #f59e0b;
      background: rgba(245, 158, 11, 0.10);
    }
    .role-card.conflict {
      opacity: 0.42;
      cursor: not-allowed;
      border-style: dashed;
    }
    .role-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .check-box {
      width: 17px;
      height: 17px;
      border-radius: 5px;
      border: 1.5px solid var(--border);
      background: var(--bg2);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      font-weight: 700;
      color: #fff;
    }
    .check-box.is-checked {
      background: var(--ds-blue);
      border-color: var(--ds-blue);
    }
    .kind-lock .check-box.is-checked {
      background: #f59e0b;
      border-color: #f59e0b;
      color: #000;
    }
    .role-tag {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 6px;
    }
    .tag-write { background: rgba(77, 107, 254, 0.15); color: #60a5fa; }
    .tag-read { background: rgba(45, 212, 191, 0.14); color: #2dd4bf; }
    .tag-lock { background: rgba(245, 158, 11, 0.15); color: #f59e0b; }
    .role-title { font-size: 12.5px; font-weight: 650; }
    .role-sub { font-size: 10.5px; font-weight: 400; color: var(--t2); }
    .role-desc { font-size: 11px; color: var(--t2); line-height: 1.35; }
    .conflict-pill {
      margin-top: 2px;
      font-size: 10px;
      font-weight: 600;
      color: #f59e0b;
    }

    /* Workload Split Bar */
    .split-bar {
      display: flex;
      height: 10px;
      border-radius: 999px;
      overflow: hidden;
      background: var(--bg1);
      border: 1px solid var(--border);
    }
    .split-agy {
      background: linear-gradient(90deg, #8b5cf6, #38bdf8);
      transition: width 0.15s ease;
    }
    .split-ds {
      background: linear-gradient(90deg, #4D6BFE, #2563eb);
      transition: width 0.15s ease;
    }
    .split-legend {
      display: flex;
      justify-content: space-between;
      font-size: 11.5px;
      color: var(--t2);
    }
    .split-legend strong { color: var(--t1); }
    .split-bar.mini { height: 6px; }
    .overall-weight-box {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 10px 11px;
      border-radius: 10px;
      background: var(--bg1);
      border: 1px solid var(--border);
    }
    .stage-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 8px;
    }
    .stage-item {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 8px 10px;
      border-radius: 10px;
      background: var(--bg1);
      border: 1px solid var(--border);
    }
    .stage-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11.5px;
    }
    .stage-name { font-weight: 600; }
    .stage-val { font-size: 10.5px; color: var(--t2); font-variant-numeric: tabular-nums; }
    .lock-note { font-size: 10px; color: #f59e0b; font-weight: 500; }
    .preset-card-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(168px, 1fr));
      gap: 8px;
    }
    .preset-card {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 9px 10px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--bg1);
      color: var(--t1);
      text-align: left;
      font-family: inherit;
      cursor: pointer;
      transition: border-color 0.15s, transform 0.12s, background 0.15s;
    }
    .preset-card:hover {
      border-color: rgba(77, 107, 254, 0.5);
      transform: translateY(-1px);
    }
    .preset-card.active {
      border-color: var(--ds-blue);
      background: linear-gradient(145deg, rgba(77, 107, 254, 0.16), rgba(56, 189, 248, 0.05));
      box-shadow: 0 2px 10px rgba(77, 107, 254, 0.18);
    }
    .preset-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
    }
    .preset-title { font-size: 12px; font-weight: 650; }
    .preset-ratio { font-size: 10.5px; font-weight: 600; color: var(--ds-blue-2); }
    .preset-desc { font-size: 10.5px; color: var(--t2); }
    .preset-tags {
      font-size: 10px;
      color: var(--t2);
      opacity: 0.85;
      font-variant-numeric: tabular-nums;
      margin-top: 2px;
    }
    .split-summary {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 10px 11px;
      border-radius: 10px;
      background: var(--bg1);
      border: 1px solid var(--border);
    }
    .stage-pills-row {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .stage-chip {
      font-size: 10.5px;
      padding: 2px 7px;
      border-radius: 6px;
      background: var(--bg2);
      border: 1px solid var(--border);
      color: var(--t2);
    }
    .stage-chip strong { color: var(--t1); }
    .btn-link {
      align-self: flex-start;
      padding: 2px 0;
      border: none;
      background: transparent;
      color: var(--ds-blue-2);
      font-family: inherit;
      font-size: 11px;
      font-weight: 550;
      cursor: pointer;
    }
    .btn-link:hover { text-decoration: underline; }
    .fine-sliders-panel {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-top: 4px;
    }

    /* Form Controls */
    .grid-two {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 10px;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .field label { font-size: 12px; font-weight: 550; }
    select, input[type="text"], input[type="password"], textarea {
      width: 100%;
      padding: 8px 10px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--bg1);
      color: var(--t1);
      font-family: inherit;
      font-size: 12px;
      outline: none;
      transition: border-color 0.15s;
    }
    select:focus, input:focus, textarea:focus { border-color: var(--ds-blue); }
    textarea { resize: vertical; }
    .toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 12px;
      border-radius: 10px;
      background: var(--bg1);
      border: 1px solid var(--border);
    }
    .toggle-title { font-size: 12.5px; font-weight: 600; }
    .toggle-sub { font-size: 11px; color: var(--t2); margin-top: 1px; }
    input[type="range"] {
      width: 100%;
      accent-color: var(--ds-blue);
      cursor: pointer;
    }
    .preset-chips {
      display: flex;
      gap: 6px;
    }
    .chip-btn {
      flex: 1;
      padding: 4px 0;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: var(--bg1);
      color: var(--t2);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.12s;
    }
    .chip-btn:hover { color: var(--t1); border-color: var(--ds-blue); }
    .chip-btn.active {
      background: var(--ds-blue-soft);
      border-color: var(--ds-blue);
      color: var(--ds-blue-2);
    }
    .key-label {
      display: flex;
      align-items: center;
      gap: 7px;
      font-weight: 600;
      font-size: 12.5px;
    }
    .key-body { margin-top: 6px; padding-top: 10px; border-top: 1px solid var(--border); }
    .hint { font-size: 11px; color: var(--t2); }
    a { color: var(--ds-blue-2); text-decoration: none; }
    .btn-ghost {
      padding: 5px 10px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg3);
      color: var(--t1);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .btn-danger-xs {
      padding: 4px 8px;
      border-radius: 7px;
      border: 1px solid rgba(239, 68, 68, 0.35);
      background: rgba(239, 68, 68, 0.12);
      color: #f87171;
      font-size: 11px;
      cursor: pointer;
    }

    /* Frosted Sticky Footer */
    .sticky-bar {
      position: sticky;
      bottom: 8px;
      padding: 6px;
      border-radius: 13px;
      background: rgba(15, 17, 23, 0.72);
      backdrop-filter: blur(10px);
      border: 1px solid var(--border);
    }
    :root[data-theme="light"] .sticky-bar {
      background: rgba(255, 255, 255, 0.82);
    }
    .btn-save {
      width: 100%;
      padding: 10px 14px;
      border: none;
      border-radius: 9px;
      background: var(--bg3);
      color: var(--t1);
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 650;
      cursor: pointer;
      transition: all 0.15s;
    }
    .btn-save.is-dirty {
      background: linear-gradient(135deg, var(--ds-blue), #3b82f6);
      color: #fff;
      box-shadow: 0 4px 16px rgba(77, 107, 254, 0.38);
    }
    .btn-save:disabled { opacity: 0.55; cursor: not-allowed; }

    .rules-box {
      background: var(--bg2);
      border: 1px solid var(--border);
      border-radius: 11px;
      padding: 9px 12px;
      font-size: 11.5px;
    }
    .rules-box summary {
      cursor: pointer;
      color: var(--t2);
      font-weight: 550;
    }
    .rules-box pre {
      white-space: pre-wrap;
      word-break: break-word;
      margin: 8px 0 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      color: var(--t2);
    }

    /* Draggable Frosted-Glass Floating Thinking Window */
    .float-fab {
      position: fixed;
      right: 14px;
      bottom: 62px;
      z-index: 90;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 8px 13px;
      border-radius: 999px;
      border: 1px solid rgba(77, 107, 254, 0.48);
      background: rgba(22, 25, 35, 0.90);
      backdrop-filter: blur(12px);
      color: #f3f5fa;
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
      transition: transform 0.14s, border-color 0.15s;
    }
    :root[data-theme="light"] .float-fab {
      background: rgba(255, 255, 255, 0.92);
      color: #141824;
    }
    .float-fab:hover { transform: translateY(-2px); border-color: var(--ds-blue); }
    .fab-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #22c55e;
      display: inline-block;
    }
    .fab-dot.pulse {
      background: var(--ds-blue-2);
      box-shadow: 0 0 0 4px rgba(56, 189, 248, 0.25);
    }
    .fab-count {
      font-size: 10.5px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--ds-blue-soft);
      color: var(--ds-blue-2);
    }
    .float-win {
      position: fixed;
      z-index: 95;
      width: min(360px, calc(100vw - 24px));
      max-height: 360px;
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      border: 1px solid rgba(77, 107, 254, 0.42);
      background: rgba(18, 21, 30, 0.92);
      backdrop-filter: blur(16px);
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
      overflow: hidden;
    }
    :root[data-theme="light"] .float-win {
      background: rgba(255, 255, 255, 0.94);
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
    }
    .float-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 9px 11px;
      background: linear-gradient(135deg, rgba(77, 107, 254, 0.22), rgba(56, 189, 248, 0.08));
      border-bottom: 1px solid var(--border);
      cursor: move;
      user-select: none;
    }
    .float-title {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 700;
    }
    .trace-status {
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      font-weight: 600;
    }
    .st-running { background: rgba(56, 189, 248, 0.2); color: #38bdf8; }
    .st-done { background: rgba(34, 197, 94, 0.16); color: #22c55e; }
    .st-error { background: rgba(239, 68, 68, 0.16); color: #f87171; }
    .float-btns { display: flex; gap: 4px; }
    .fbtn {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--bg2);
      color: var(--t2);
      font-size: 11px;
      cursor: pointer;
    }
    .fbtn:hover { color: var(--t1); border-color: var(--ds-blue); }
    .float-bar {
      padding: 6px 10px;
      border-bottom: 1px solid var(--border);
    }
    .float-bar select {
      padding: 5px 8px;
      font-size: 11px;
    }
    .float-body {
      padding: 8px 10px 10px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex: 1;
    }
    .trace-meta {
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      color: var(--t2);
    }
    .trace-step {
      padding: 7px 9px;
      border-radius: 9px;
      background: var(--bg1);
      border: 1px solid var(--border);
    }
    .trace-step-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 4px;
      flex-wrap: wrap;
    }
    .step-num {
      font-size: 10.5px;
      font-weight: 700;
      color: var(--ds-blue-2);
    }
    .step-tools {
      display: flex;
      gap: 4px;
      flex-wrap: wrap;
    }
    .step-tools code {
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--bg3);
      color: var(--t2);
    }
    .trace-thought {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: inherit;
      font-size: 11.5px;
      line-height: 1.45;
      color: var(--t1);
    }
    .trace-empty-step, .trace-empty {
      font-size: 11.5px;
      color: var(--t2);
      line-height: 1.5;
    }
    .trace-empty { text-align: center; padding: 18px 8px; }
    .trace-err {
      font-size: 11px;
      color: #f87171;
      padding: 6px 8px;
      border-radius: 7px;
      background: rgba(239, 68, 68, 0.12);
    }
  </style>
</head>
<body>
  <div id="app"></div>
  <script>window.__DEEPSEEK_LOGO_DATA_URI__ = ${JSON.stringify(logoDataUri)};</script>
  <script>${bundle}</script>
</body>
</html>
`;

fs.writeFileSync(outPath, html, 'utf8');
console.log('Built', outPath, Buffer.byteLength(html), 'bytes');

