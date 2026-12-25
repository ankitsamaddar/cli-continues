const TOOLS = [
  ['Claude Code', 'claude', 'JSONL', '~/.claude/projects/', 'CLAUDE_CONFIG_DIR'],
  ['Codex CLI', 'codex', 'JSONL', '~/.codex/sessions/', 'CODEX_HOME'],
  ['GitHub Copilot CLI', 'copilot', 'YAML + JSONL', '~/.copilot/session-state/', 'COPILOT_HOME'],
  ['Gemini CLI', 'gemini', 'JSON', '~/.gemini/tmp/*/chats/', 'GEMINI_CLI_HOME'],
  ['OpenCode', 'opencode', 'SQLite + JSON', '~/.local/share/opencode/', 'OPENCODE_DB'],
  ['Factory Droid', 'droid', 'JSONL + JSON', '~/.factory/sessions/', 'FACTORY_HOME'],
  ['Cursor AI', 'cursor', 'JSONL', '~/.cursor/projects/*/agent-transcripts/', 'CURSOR_HOME'],
  ['Amp', 'amp', 'JSON', '~/.local/share/amp/threads/', 'XDG_DATA_HOME'],
  ['Kiro', 'kiro', 'JSON / ACP', 'Workspace sessions dir', 'KIRO_HOME'],
  ['Crush', 'crush', 'SQLite', '~/.crush/crush.db', 'CRUSH_DB'],
  ['Cline', 'cline', 'JSON', 'VS Code globalStorage/saoudrizwan.claude-dev/', 'CLINE_DIR'],
  ['Roo Code', 'roo-code', 'JSON', 'VS Code globalStorage/rooveterinaryinc.roo-cline/', 'ROO_CODE_STORAGE_PATH'],
  ['Kilo Code', 'kilo-code', 'JSON / SQLite', 'VS Code globalStorage/kilocode.kilo-code/', 'KILO_DB'],
  ['Antigravity', 'antigravity', 'PB + Brain + RPC', '~/.gemini/antigravity-cli/ & ~/.gemini/antigravity/', 'ANTIGRAVITY_HOME'],
  ['Kimi CLI', 'kimi', 'JSONL + JSON', '~/.kimi/sessions/', 'KIMI_SHARE_DIR'],
  ['Qwen Code', 'qwen-code', 'JSONL', '~/.qwen/projects/*/chats/', 'QWEN_HOME'],
  ['Pi Coding Agent', 'pi', 'JSONL', '~/.pi/agent/sessions/', 'PI_CODING_AGENT_SESSION_DIR'],
  ['Oh My Pi', 'omp', 'JSONL', '~/.omp/agent/sessions/', '—'],
  ['Devin CLI', 'devin', 'SQLite', '~/.local/share/devin/cli/sessions.db', 'DEVIN_CLI_HOME'],
  ['CommandCode', 'cmd', 'JSONL + meta', '~/.commandcode/projects/', 'COMMANDCODE_HOME'],
  ['Mistral Vibe', 'mistral-vibe', 'JSONL (messages + unified journal)', '~/.vibe/logs/session/', 'VIBE_HOME'],
  ['VS Code Copilot', 'vscode-copilot', 'JSON', 'VS Code workspaceStorage/*/chatSessions/', 'VSCODE_COPILOT_HOME'],
  ['JCode', 'jcode', 'JSON (sessions, todos, plans, memories)', '~/.jcode/', 'JCODE_HOME'],
  ['Freebuff', 'freebuff', 'JSON (chat-messages + run-state)', '~/.config/manicode/projects/', 'MANICODE_HOME'],
  ['Agentty / Xibe', 'agentty', 'JSONL + meta JSON + .ofs', '~/.agentty/threads/ & ~/.xibe/threads/', 'AGENTTY_HOME / XIBE_HOME'],
];

const tbody = document.getElementById('tools-tbody');
const filterInput = document.getElementById('tool-filter');

function renderTools(query = '') {
  if (!tbody) return;
  const q = query.trim().toLowerCase();
  const rows = TOOLS.filter((row) => !q || row.some((cell) => cell.toLowerCase().includes(q)));
  tbody.innerHTML = rows
    .map(
      ([name, id, fmt, path, env]) =>
        `<tr><td><strong>${name}</strong></td><td><code>${id}</code></td><td>${fmt}</td><td><code>${path}</code></td><td><code>${env}</code></td></tr>`,
    )
    .join('');
}

renderTools();
filterInput?.addEventListener('input', (e) => renderTools(e.target.value));

function setOs(os) {
  for (const tab of document.querySelectorAll('.os-tab')) {
    const active = tab.getAttribute('data-os') === os;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  for (const panel of document.querySelectorAll('.os-panel')) {
    panel.classList.toggle('active', panel.getAttribute('data-os') === os);
  }
}

const defaultOs = /win/i.test(navigator.userAgent || '') ? 'windows' : 'unix';
setOs(defaultOs);

for (const tab of document.querySelectorAll('.os-tab')) {
  tab.addEventListener('click', () => {
    const os = tab.getAttribute('data-os');
    if (os) setOs(os);
  });
}

for (const btn of document.querySelectorAll('.copy-btn')) {
  btn.addEventListener('click', async () => {
    const text = btn.getAttribute('data-copy') || '';
    try {
      await navigator.clipboard.writeText(text);
      const prev = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => {
        btn.textContent = prev;
      }, 1500);
    } catch {
      btn.textContent = 'Failed';
    }
  });
}
