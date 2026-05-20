// ── DOM refs ──────────────────────────────────────────────────────────────────

const messageList    = document.getElementById('message-list');
const msgInput       = document.getElementById('msg-input');
const btnSend        = document.getElementById('btn-send');
const btnClear       = document.getElementById('btn-clear');
const btnTraceToggle = document.getElementById('btn-trace-toggle');
const btnTraceClose  = document.getElementById('btn-trace-close');
const tracePanel     = document.getElementById('trace-panel');
const traceList      = document.getElementById('trace-list');
const modalOverlay   = document.getElementById('modal-overlay');
const modalToolName  = document.getElementById('modal-tool-name');
const modalArgs      = document.getElementById('modal-args');
const btnApprove     = document.getElementById('btn-approve');
const btnReject      = document.getElementById('btn-reject');

// ── State ────────────────────────────────────────────────────────────────────

let busy = false;  // true while waiting for agent response or approval

// ── Chat helpers ──────────────────────────────────────────────────────────────

function appendMessage(role, text, opts = {}) {
  const wrap = document.createElement('div');
  wrap.className = `message ${role}`;
  if (opts.thinking) wrap.classList.add('thinking');
  if (opts.id) wrap.id = opts.id;

  const label = document.createElement('div');
  label.className = 'message-label';
  label.textContent = role === 'user' ? 'You' : 'Claude';

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';

  if (opts.thinking) {
    bubble.innerHTML = 'Thinking<span class="dots"></span>';
  } else {
    bubble.textContent = text;
  }

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messageList.appendChild(wrap);
  messageList.scrollTop = messageList.scrollHeight;
  return wrap;
}

function removeElement(id) {
  const el = document.getElementById(id);
  if (el) el.remove();
}

// ── Trace helpers ─────────────────────────────────────────────────────────────

function formatTime(iso) {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function appendTraceRow(entry) {
  const row = document.createElement('div');
  row.className = 'trace-row';

  const header = document.createElement('div');
  header.className = 'trace-row-header';

  const dot = document.createElement('span');
  dot.className = `trace-status ${entry.status}`;

  const name = document.createElement('span');
  name.className = 'trace-tool-name';
  name.textContent = entry.tool;

  const time = document.createElement('span');
  time.className = 'trace-time';
  time.textContent = formatTime(entry.timestamp);

  header.appendChild(dot);
  header.appendChild(name);
  header.appendChild(time);

  const detail = document.createElement('div');
  detail.className = 'trace-detail';
  detail.textContent = JSON.stringify(entry.input);

  row.appendChild(header);
  row.appendChild(detail);

  // Toggle expanded result on click
  let expanded = false;
  row.addEventListener('click', () => {
    expanded = !expanded;
    if (expanded && entry.result !== undefined) {
      let existing = row.querySelector('.trace-result');
      if (!existing) {
        existing = document.createElement('pre');
        existing.className = 'trace-detail';
        existing.style.cssText = 'margin-top:4px; white-space:pre-wrap; max-height:120px; overflow-y:auto;';
        existing.textContent = typeof entry.result === 'string'
          ? entry.result.slice(0, 500)
          : JSON.stringify(entry.result, null, 2).slice(0, 500);
        row.appendChild(existing);
      } else {
        existing.remove();
      }
    }
  });

  traceList.appendChild(row);
  traceList.scrollTop = traceList.scrollHeight;
}

// ── Lock / unlock input ────────────────────────────────────────────────────────

function setLocked(locked) {
  busy = locked;
  msgInput.disabled = locked;
  btnSend.disabled = locked;
}

// ── Send message ──────────────────────────────────────────────────────────────

async function sendMessage() {
  const text = msgInput.value.trim();
  if (!text || busy) return;

  msgInput.value = '';
  msgInput.style.height = '';
  appendMessage('user', text);
  setLocked(true);

  const thinkingId = 'thinking-' + Date.now();
  appendMessage('assistant', '', { thinking: true, id: thinkingId });

  try {
    const reply = await window.api.sendMessage(text);
    removeElement(thinkingId);
    appendMessage('assistant', reply);
  } catch (err) {
    removeElement(thinkingId);
    appendMessage('assistant', `Error: ${err.message}`);
  } finally {
    setLocked(false);
    msgInput.focus();
  }
}

// ── Approval modal ────────────────────────────────────────────────────────────

window.api.onRequestApproval(({ id, toolName, toolInput }) => {
  modalToolName.textContent = toolName;
  modalArgs.textContent = JSON.stringify(toolInput, null, 2);
  modalOverlay.classList.remove('hidden');

  function respond(approved) {
    modalOverlay.classList.add('hidden');
    btnApprove.onclick = null;
    btnReject.onclick = null;
    window.api.respondApproval(id, approved);
  }

  btnApprove.onclick = () => respond(true);
  btnReject.onclick  = () => respond(false);
});

// ── Trace events ──────────────────────────────────────────────────────────────

window.api.onTraceEntry((entry) => {
  appendTraceRow(entry);
});

// ── Trace panel toggle ────────────────────────────────────────────────────────

btnTraceToggle.addEventListener('click', () => {
  tracePanel.classList.toggle('hidden');
});

btnTraceClose.addEventListener('click', () => {
  tracePanel.classList.add('hidden');
});

// ── Clear conversation ────────────────────────────────────────────────────────

btnClear.addEventListener('click', async () => {
  if (!confirm('Clear the conversation? This cannot be undone.')) return;
  await window.api.clearConversation();
  messageList.innerHTML = '';
  traceList.innerHTML = '';
});

// ── Input event wiring ────────────────────────────────────────────────────────

btnSend.addEventListener('click', sendMessage);

msgInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// Auto-grow textarea
msgInput.addEventListener('input', () => {
  msgInput.style.height = 'auto';
  msgInput.style.height = Math.min(msgInput.scrollHeight, 160) + 'px';
});

// ── Load existing trace on startup ────────────────────────────────────────────

(async () => {
  const trace = await window.api.getTrace();
  for (const entry of trace) appendTraceRow(entry);
})();
