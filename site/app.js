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

function detectOs() {
  const hint = [
    navigator.userAgentData?.platform || '',
    navigator.platform || '',
    navigator.userAgent || '',
  ].join(' ');
  return /win/i.test(hint) ? 'windows' : 'unix';
}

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

const detectedOs = detectOs();
for (const tab of document.querySelectorAll(`.os-tab[data-os="${detectedOs}"]`)) {
  const badge = document.createElement('span');
  badge.className = 'os-badge';
  badge.textContent = 'detected';
  tab.appendChild(badge);
}
setOs(detectedOs);

document.addEventListener('click', (e) => {
  const target = e.target;
  if (!(target instanceof Element)) return;
  const tab = target.closest('.os-tab');
  if (tab) {
    const os = tab.getAttribute('data-os');
    if (os) setOs(os);
  }
});

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(ta);
  if (!ok) throw new Error('copy failed');
}

for (const btn of document.querySelectorAll('.copy-btn')) {
  btn.addEventListener('click', async () => {
    const text = btn.getAttribute('data-copy') || '';
    const prev = btn.textContent;
    try {
      await copyText(text);
      btn.textContent = 'Copied';
    } catch {
      btn.textContent = 'Failed';
    }
    setTimeout(() => {
      btn.textContent = prev;
    }, 1500);
  });
}

// Keep topbar height synced for sticky sidebar max-height
const topbar = document.querySelector('.topbar');
function syncTopbarHeight() {
  if (!topbar) return;
  document.documentElement.style.setProperty('--topbar-h', `${Math.ceil(topbar.getBoundingClientRect().height)}px`);
}
syncTopbarHeight();
window.addEventListener('resize', syncTopbarHeight);

// Highlight active section in the sidebar
const sidebarLinks = [...document.querySelectorAll('.sidebar a[href^="#"]')];
const sections = sidebarLinks
  .map((a) => document.querySelector(a.getAttribute('href')))
  .filter((el) => el !== null);

if (sections.length > 0 && 'IntersectionObserver' in window) {
  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (visible.length === 0) return;
      const id = `#${visible[0].target.id}`;
      for (const a of sidebarLinks) {
        a.classList.toggle('active', a.getAttribute('href') === id);
      }
    },
    { rootMargin: '-15% 0px -70% 0px', threshold: 0 },
  );
  for (const s of sections) observer.observe(s);
}
