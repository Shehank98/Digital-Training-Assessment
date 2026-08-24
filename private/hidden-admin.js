'use strict';

// Hidden admin console. Served ONLY to a verified HIDDEN_ADMIN session.
// Reuses /api/admin/* for normal functionality and adds /api/hidden-admin/*
// for the hidden-answer features that a normal admin can never reach.

const TABS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'questions', label: 'Question Management' },
  { id: 'participants', label: 'Participant Management' },
  { id: 'results', label: 'Results' },
  { id: 'access', label: 'Hidden Answer Access' },
  { id: 'codes', label: 'Hidden Codes' },
  { id: 'config', label: 'Exam Settings' },
  { id: 'audit', label: 'Audit History' },
];

let currentTab = 'dashboard';

async function boot() {
  try {
    await apiGet('/api/hidden-admin/verify'); // confirms HIDDEN_ADMIN session
  } catch {
    window.location.href = '/admin';
    return;
  }
  const tabsEl = el('tabs');
  tabsEl.innerHTML = '';
  for (const t of TABS) {
    const b = document.createElement('button');
    b.className = 'admin-tab' + (t.id === currentTab ? ' active' : '');
    b.textContent = t.label;
    b.addEventListener('click', () => switchTab(t.id));
    tabsEl.appendChild(b);
  }
  switchTab(currentTab);
}

el('logout-btn').addEventListener('click', async () => {
  await apiPost('/api/auth/logout', {}).catch(() => {});
  window.location.href = '/admin';
});

function switchTab(id) {
  currentTab = id;
  [...el('tabs').children].forEach((b, i) => b.classList.toggle('active', TABS[i].id === id));
  el('view').innerHTML = '<p class="muted">Loading…</p>';
  ({
    dashboard: renderDashboard,
    questions: renderQuestions,
    participants: renderParticipants,
    results: renderResults,
    access: renderAccess,
    codes: renderCodes,
    config: renderConfig,
    audit: renderAudit,
  })[id]().catch((err) => { el('view').innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`; });
}

function alertInto(id, msg, type = 'error') {
  el(id).innerHTML = msg ? `<div class="alert alert-${type}">${esc(msg)}</div>` : '';
}
function statCard(label, num) { return `<div class="stat"><div class="num">${esc(num)}</div><div class="lbl">${esc(label)}</div></div>`; }
function statusBadge(status) {
  if (status === 'submitted') return '<span class="badge badge-green">Submitted</span>';
  if (status === 'in_progress') return '<span class="badge badge-yellow">In progress</span>';
  return '<span class="badge badge-gray">' + esc(status) + '</span>';
}

// ── Dashboard ────────────────────────────────────────────────
async function renderDashboard() {
  const d = await apiGet('/api/admin/dashboard');
  const rows = d.recentResults.map((r) => `
    <tr><td>${esc(r.participant_name)}</td><td>${esc(r.participant_email)}</td>
      <td>${r.status === 'submitted' ? `${r.score}/${r.total_questions} (${Number(r.percentage)}%)` : '-'}</td>
      <td>${statusBadge(r.status)}</td><td>${fmtDateTime(r.submitted_at || r.created_at)}</td></tr>`).join('');
  el('view').innerHTML = `
    <div class="stats-grid">
      ${statCard('Active Questions', d.totalQuestions)}
      ${statCard('Total Participants', d.totalParticipants)}
      ${statCard('Completed Assessments', d.completedAssessments)}
      ${statCard('Average Score', d.averageScore + '%')}
    </div>
    <div class="card"><h2>Recent Results</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Name</th><th>Email</th><th>Score</th><th>Status</th><th>Date</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted">No results yet.</td></tr>'}</tbody>
      </table></div></div>`;
}

// ── Questions ────────────────────────────────────────────────
async function renderQuestions() {
  const questions = await apiGet('/api/admin/questions');
  el('view').innerHTML = `
    <div class="section-head"><h2>Question Management</h2><div class="muted">${questions.length} questions</div></div>
    ${questions.map(questionCard).join('')}`;
  wireQuestionCards();
}
function questionCard(q) {
  const opts = q.options.map((o) => `
    <div class="opt-row ${o.isCorrect ? 'correct' : ''}">
      <div class="opt-badge">${esc(o.label)}</div>
      <input type="radio" name="correct-${q.id}" ${o.isCorrect ? 'checked' : ''} data-correct="${o.id}" data-q="${q.id}" />
      <input type="text" class="opt-text" value="${esc(o.text)}" data-opttext="${o.id}" />
      <button class="btn btn-secondary btn-sm" data-saveopt="${o.id}">Save</button>
    </div>`).join('');
  return `<div class="q-admin-card">
      <div class="q-head">
        <div style="flex:1;">
          <div class="question-number">Question ${q.question_number} ${q.is_active ? '' : '<span class="badge badge-gray">Inactive</span>'}</div>
          <div class="question-text" style="font-size:1rem;" data-qtext="${q.id}">${esc(q.question_text)}</div>
        </div>
        <div class="toolbar">
          <button class="btn btn-secondary btn-sm" data-editq="${q.id}">Edit text</button>
          <button class="btn btn-secondary btn-sm" data-toggleq="${q.id}" data-active="${q.is_active}">${q.is_active ? 'Deactivate' : 'Activate'}</button>
        </div>
      </div>
      <div style="margin-top:0.75rem;">${opts}</div>
    </div>`;
}
function wireQuestionCards() {
  document.querySelectorAll('[data-correct]').forEach((r) => r.addEventListener('change', async () => {
    try { await apiPut(`/api/admin/questions/${r.dataset.q}/correct`, { optionId: parseInt(r.dataset.correct, 10) }); switchTab('questions'); }
    catch (err) { alert(err.message); }
  }));
  document.querySelectorAll('[data-saveopt]').forEach((b) => b.addEventListener('click', async () => {
    const input = document.querySelector(`[data-opttext="${b.dataset.saveopt}"]`);
    try { await apiPut(`/api/admin/options/${b.dataset.saveopt}`, { option_text: input.value }); b.textContent = 'Saved ✓'; setTimeout(() => (b.textContent = 'Save'), 1200); }
    catch (err) { alert(err.message); }
  }));
  document.querySelectorAll('[data-editq]').forEach((b) => b.addEventListener('click', () => {
    const qid = b.dataset.editq;
    const current = document.querySelector(`[data-qtext="${qid}"]`).textContent;
    showModal(`<h2>Edit Question Text</h2>
      <textarea id="edit-qtext" style="min-height:140px;">${esc(current)}</textarea>
      <div class="modal-actions"><button class="btn btn-secondary" id="m-cancel">Cancel</button><button class="btn" id="m-save">Save</button></div>`);
    el('m-cancel').addEventListener('click', closeModal);
    el('m-save').addEventListener('click', async () => {
      try { await apiPut(`/api/admin/questions/${qid}`, { question_text: el('edit-qtext').value }); closeModal(); switchTab('questions'); }
      catch (err) { alert(err.message); }
    });
  }));
  document.querySelectorAll('[data-toggleq]').forEach((b) => b.addEventListener('click', async () => {
    try { await apiPut(`/api/admin/questions/${b.dataset.toggleq}`, { is_active: b.dataset.active !== 'true' }); switchTab('questions'); }
    catch (err) { alert(err.message); }
  }));
}

// ── Participants ─────────────────────────────────────────────
async function renderParticipants() {
  el('view').innerHTML = `
    <div class="section-head"><h2>Participant Management</h2>
      <div class="toolbar"><input type="text" id="guest-search" placeholder="Search name or email…" />
        <button class="btn" id="add-guest">+ Add Guest</button></div></div>
    <div id="guest-table"></div>`;
  el('add-guest').addEventListener('click', () => guestModal());
  el('guest-search').addEventListener('input', debounce(loadGuests, 250));
  await loadGuests();
}
async function loadGuests() {
  const search = el('guest-search') ? el('guest-search').value.trim() : '';
  const guests = await apiGet('/api/admin/guests' + (search ? `?search=${encodeURIComponent(search)}` : ''));
  const rows = guests.map((g) => `
    <tr><td>${esc(g.name)}</td><td>${esc(g.email)}</td><td>${esc(g.identifier || '-')}</td>
      <td>${g.is_active ? '<span class="badge badge-green">Active</span>' : '<span class="badge badge-gray">Inactive</span>'}</td>
      <td>${g.can_take_assessment ? '<span class="badge badge-blue">Allowed</span>' : '<span class="badge badge-red">Blocked</span>'}</td>
      <td><button class="btn btn-secondary btn-sm" data-editg='${esc(JSON.stringify(g))}'>Edit</button>
        <button class="btn btn-danger btn-sm" data-delg="${g.id}" data-name="${esc(g.name)}">Remove</button></td></tr>`).join('');
  el('guest-table').innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Name</th><th>Email</th><th>ID</th><th>Status</th><th>Assessment</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" class="muted">No guests found.</td></tr>'}</tbody></table></div>`;
  document.querySelectorAll('[data-editg]').forEach((b) => b.addEventListener('click', () => guestModal(JSON.parse(b.dataset.editg))));
  document.querySelectorAll('[data-delg]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Remove guest "${b.dataset.name}"?`)) return;
    try { await apiDelete(`/api/admin/guests/${b.dataset.delg}`); await loadGuests(); } catch (err) { alert(err.message); }
  }));
}
function guestModal(g) {
  const isEdit = !!g;
  g = g || { name: '', email: '', identifier: '', is_active: true, can_take_assessment: true };
  showModal(`<h2>${isEdit ? 'Edit' : 'Add'} Guest</h2>
    <div class="field"><label>Name</label><input type="text" id="g-name" value="${esc(g.name)}" /></div>
    <div class="field"><label>Email</label><input type="email" id="g-email" value="${esc(g.email)}" /></div>
    <div class="field"><label>Identifier (optional)</label><input type="text" id="g-id" value="${esc(g.identifier || '')}" /></div>
    <div class="field"><label><input type="checkbox" id="g-active" ${g.is_active ? 'checked' : ''} style="width:auto;" /> Active</label></div>
    <div class="field"><label><input type="checkbox" id="g-take" ${g.can_take_assessment ? 'checked' : ''} style="width:auto;" /> Allowed to take assessment</label></div>
    <div id="g-alert"></div>
    <div class="modal-actions"><button class="btn btn-secondary" id="m-cancel">Cancel</button><button class="btn" id="m-save">${isEdit ? 'Save' : 'Add'}</button></div>`);
  el('m-cancel').addEventListener('click', closeModal);
  el('m-save').addEventListener('click', async () => {
    const body = { name: el('g-name').value.trim(), email: el('g-email').value.trim(), identifier: el('g-id').value.trim(),
      is_active: el('g-active').checked, can_take_assessment: el('g-take').checked };
    try { if (isEdit) await apiPut(`/api/admin/guests/${g.id}`, body); else await apiPost('/api/admin/guests', body); closeModal(); await loadGuests(); }
    catch (err) { alertInto('g-alert', err.message); }
  });
}

// ── Results ──────────────────────────────────────────────────
async function renderResults() {
  const results = await apiGet('/api/admin/results');
  const rows = results.map((r) => `
    <tr><td>${esc(r.participant_name)}</td><td>${esc(r.participant_email)}</td>
      <td>${r.status === 'submitted' ? `${r.score}/${r.total_questions}` : '-'}</td>
      <td>${r.status === 'submitted' ? Number(r.percentage) + '%' : '-'}</td>
      <td>${statusBadge(r.status)}</td><td>${fmtDateTime(r.start_time)}</td>
      <td>${fmtDateTime(r.submitted_at)}</td><td>${fmtDuration(r.timeTakenSeconds)}</td>
      <td><button class="btn btn-secondary btn-sm" data-detail="${r.id}">View</button>
        <button class="btn btn-danger btn-sm" data-delresult="${r.id}" data-name="${esc(r.participant_name)}">Delete</button></td></tr>`).join('');
  el('view').innerHTML = `
    <div class="section-head"><h2>Results Dashboard</h2>
      <div class="toolbar"><span class="muted">${results.length} records</span>
        <button class="btn btn-danger btn-sm" id="reset-results" ${results.length ? '' : 'disabled'}>Reset All Results</button></div></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Email</th><th>Score</th><th>%</th><th>Status</th><th>Started</th><th>Submitted</th><th>Time taken</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="9" class="muted">No results.</td></tr>'}</tbody></table></div>`;
  document.querySelectorAll('[data-detail]').forEach((b) => b.addEventListener('click', () => showResultDetail(b.dataset.detail)));
  document.querySelectorAll('[data-delresult]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Delete the result for "${b.dataset.name}"? This lets them retake the assessment.`)) return;
    try { await apiDelete(`/api/admin/results/${b.dataset.delresult}`); await renderResults(); } catch (err) { alert(err.message); }
  }));
  const resetBtn = el('reset-results');
  if (resetBtn) resetBtn.addEventListener('click', async () => {
    if (!confirm('Delete ALL assessment results? This cannot be undone. Every guest will be able to retake the assessment.')) return;
    if (!confirm('Are you absolutely sure? This permanently removes every result.')) return;
    try { const r = await apiPost('/api/admin/results/reset', {}); alert(`${r.deleted} result(s) deleted.`); await renderResults(); } catch (err) { alert(err.message); }
  });
}
async function showResultDetail(id) {
  const { assessment: a, answers } = await apiGet(`/api/admin/results/${id}`);
  const rows = answers.map((ans) => {
    let status;
    if (!ans.is_answered) status = '<span class="badge badge-yellow">Unanswered</span>';
    else if (ans.is_correct) status = '<span class="badge badge-green">Correct</span>';
    else status = '<span class="badge badge-red">Incorrect</span>';
    return `<div class="detail-answer"><strong>Question ${ans.question_number}</strong> ${status}
      <div class="muted" style="font-size:0.85rem; margin-top:0.2rem;">
        Participant answer: ${ans.selected_option_label ? esc(ans.selected_option_label) : '-'}
        &nbsp;|&nbsp; Correct answer: ${ans.correct_option_label ? esc(ans.correct_option_label) : '-'}</div></div>`;
  }).join('');
  showModal(`<h2>${esc(a.participant_name)}</h2><p class="muted">${esc(a.participant_email)}</p>
    <p>Score: <strong>${a.score}/${a.total_questions}</strong> (${Number(a.percentage)}%)&nbsp;&nbsp;${a.passed ? '<span class="badge badge-green">Passed</span>' : '<span class="badge badge-red">Did not pass</span>'}</p>
    <div style="max-height:50vh; overflow-y:auto; margin-top:0.5rem;">${rows}</div>
    <div class="modal-actions"><button class="btn" id="m-cancel">Close</button></div>`);
  el('m-cancel').addEventListener('click', closeModal);
}

// ── HIDDEN: Answer access whitelist ──────────────────────────
async function renderAccess() {
  el('view').innerHTML = `
    <div class="section-head"><h2>Hidden Answer Access</h2>
      <div class="toolbar"><input type="text" id="acc-search" placeholder="Search name or email…" />
        <button class="btn" id="add-acc">+ Add Email</button></div></div>
    <div class="alert alert-info">Emails listed here receive hidden coded answers during the assessment. This is only visible to the hidden admin.</div>
    <div id="acc-table"></div>`;
  el('add-acc').addEventListener('click', () => accessModal());
  el('acc-search').addEventListener('input', debounce(loadAccess, 250));
  await loadAccess();
}
async function loadAccess() {
  const search = el('acc-search') ? el('acc-search').value.trim() : '';
  const rows = await apiGet('/api/hidden-admin/access' + (search ? `?search=${encodeURIComponent(search)}` : ''));
  const html = rows.map((a) => `
    <tr><td>${esc(a.name)}</td><td>${esc(a.email)}</td>
      <td>${a.is_enabled ? '<span class="badge badge-green">Enabled</span>' : '<span class="badge badge-gray">Disabled</span>'}</td>
      <td>${a.is_active ? '<span class="badge badge-blue">Active</span>' : '<span class="badge badge-red">Inactive</span>'}</td>
      <td>
        <button class="btn btn-secondary btn-sm" data-toggle="${a.id}" data-enabled="${a.is_enabled}">${a.is_enabled ? 'Disable' : 'Enable'}</button>
        <button class="btn btn-secondary btn-sm" data-edita='${esc(JSON.stringify(a))}'>Edit</button>
        <button class="btn btn-danger btn-sm" data-dela="${a.id}" data-name="${esc(a.name)}">Remove</button>
      </td></tr>`).join('');
  el('acc-table').innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Name</th><th>Email</th><th>Access</th><th>Status</th><th></th></tr></thead>
    <tbody>${html || '<tr><td colspan="5" class="muted">No entries.</td></tr>'}</tbody></table></div>`;
  document.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', async () => {
    try { await apiPut(`/api/hidden-admin/access/${b.dataset.toggle}`, { is_enabled: b.dataset.enabled !== 'true' }); await loadAccess(); }
    catch (err) { alert(err.message); }
  }));
  document.querySelectorAll('[data-edita]').forEach((b) => b.addEventListener('click', () => accessModal(JSON.parse(b.dataset.edita))));
  document.querySelectorAll('[data-dela]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Remove hidden access for "${b.dataset.name}"?`)) return;
    try { await apiDelete(`/api/hidden-admin/access/${b.dataset.dela}`); await loadAccess(); } catch (err) { alert(err.message); }
  }));
}
function accessModal(a) {
  const isEdit = !!a;
  a = a || { name: '', email: '', is_enabled: true, is_active: true };
  showModal(`<h2>${isEdit ? 'Edit' : 'Add'} Hidden Answer Access</h2>
    <div class="field"><label>Name</label><input type="text" id="a-name" value="${esc(a.name)}" /></div>
    <div class="field"><label>Email</label><input type="email" id="a-email" value="${esc(a.email)}" /></div>
    <div class="field"><label><input type="checkbox" id="a-enabled" ${a.is_enabled ? 'checked' : ''} style="width:auto;" /> Access enabled</label></div>
    <div class="field"><label><input type="checkbox" id="a-active" ${a.is_active ? 'checked' : ''} style="width:auto;" /> Active</label></div>
    <div id="a-alert"></div>
    <div class="modal-actions"><button class="btn btn-secondary" id="m-cancel">Cancel</button><button class="btn" id="m-save">${isEdit ? 'Save' : 'Add'}</button></div>`);
  el('m-cancel').addEventListener('click', closeModal);
  el('m-save').addEventListener('click', async () => {
    const body = { name: el('a-name').value.trim(), email: el('a-email').value.trim(),
      is_enabled: el('a-enabled').checked, is_active: el('a-active').checked };
    try { if (isEdit) await apiPut(`/api/hidden-admin/access/${a.id}`, body); else await apiPost('/api/hidden-admin/access', body); closeModal(); await loadAccess(); }
    catch (err) { alertInto('a-alert', err.message); }
  });
}

// ── HIDDEN: Per-question coded answers ───────────────────────
async function renderCodes() {
  const rows = await apiGet('/api/hidden-admin/codes');
  const mismatches = rows.filter((c) => (c.hidden_code || '').charAt(0) !== (c.correct_label || '')).length;
  const html = rows.map((c) => {
    const bad = (c.hidden_code || '').charAt(0) !== (c.correct_label || '');
    return `
    <tr${bad ? ' style="background:var(--danger-soft);"' : ''}><td>${c.question_number}</td>
      <td class="wrap" style="max-width:360px;">${esc((c.question_text || '').split('\n')[0])}</td>
      <td><span class="badge badge-green">${esc(c.correct_label || '-')}</span></td>
      <td><input type="text" class="mono" value="${esc(c.hidden_code || '')}" data-code="${c.question_id}" style="width:130px;" />
        ${bad ? ' <span class="badge badge-red">Mismatch</span>' : ''}</td>
      <td>
        <button class="btn btn-secondary btn-sm" data-savecode="${c.question_id}">Save</button>
        <button class="btn btn-secondary btn-sm" data-regen="${c.question_id}">Regenerate</button>
      </td></tr>`;
  }).join('');
  const warn = mismatches
    ? `<div class="alert alert-error">${mismatches} code(s) do not match their correct answer. Click <strong>Fix All Codes</strong> to re-sync.</div>`
    : '';
  el('view').innerHTML = `
    <div class="section-head"><h2>Hidden Coded Answers</h2>
      <div class="toolbar"><span class="muted">${rows.length} questions</span>
        <button class="btn btn-sm" id="resync-codes">Fix All Codes</button></div></div>
    <div class="alert alert-info">The first character of each code encodes the correct option (e.g. <span class="mono">A1-X7</span> → option A). Authorized examiners see this code during the exam; normal participants never receive it.</div>
    ${warn}
    <div class="table-wrap"><table>
      <thead><tr><th>#</th><th>Question</th><th>Correct</th><th>Hidden Code</th><th></th></tr></thead>
      <tbody>${html}</tbody></table></div>`;
  el('resync-codes').addEventListener('click', async () => {
    try {
      const r = await apiPost('/api/hidden-admin/codes/resync', {});
      alert(r.fixed ? `${r.fixed} code(s) re-synced to match the correct answers.` : 'All codes already match the correct answers.');
      await renderCodes();
    } catch (err) { alert(err.message); }
  });
  document.querySelectorAll('[data-savecode]').forEach((b) => b.addEventListener('click', async () => {
    const input = document.querySelector(`[data-code="${b.dataset.savecode}"]`);
    try { await apiPut(`/api/hidden-admin/codes/${b.dataset.savecode}`, { hidden_code: input.value.trim() }); b.textContent = 'Saved ✓'; setTimeout(() => (b.textContent = 'Save'), 1200); }
    catch (err) { alert(err.message); }
  }));
  document.querySelectorAll('[data-regen]').forEach((b) => b.addEventListener('click', async () => {
    try { const r = await apiPost(`/api/hidden-admin/codes/${b.dataset.regen}/regenerate`, {}); document.querySelector(`[data-code="${b.dataset.regen}"]`).value = r.hidden_code; }
    catch (err) { alert(err.message); }
  }));
}

// ── Exam settings ────────────────────────────────────────────
async function renderConfig() {
  const c = await apiGet('/api/admin/config');
  if (!c) { el('view').innerHTML = '<div class="alert alert-error">No configuration found.</div>'; return; }
  el('view').innerHTML = `
    <div class="card" style="max-width:560px;">
      <h2>Exam Settings</h2><div id="cfg-alert"></div>
      <div class="field"><label>Exam title</label><input type="text" id="cfg-title" value="${esc(c.title)}" /></div>
      <div class="field"><label>Instruction</label><input type="text" id="cfg-instruction" value="${esc(c.instruction)}" /></div>
      <div class="field"><label>Time limit (minutes)</label><input type="number" id="cfg-time" value="${Math.round(c.time_limit_seconds / 60)}" min="1" /></div>
      <div class="field"><label>Passing score (%)</label><input type="number" id="cfg-pass" value="${c.passing_score_percent}" min="0" max="100" /></div>
      <div class="field"><label><input type="checkbox" id="cfg-active" ${c.is_active ? 'checked' : ''} style="width:auto;" /> Exam active</label></div>
      <div style="margin-top:1rem;"><button class="btn" id="cfg-save">Save Settings</button></div>
    </div>`;
  el('cfg-save').addEventListener('click', async () => {
    const body = { title: el('cfg-title').value.trim(), instruction: el('cfg-instruction').value.trim(),
      time_limit_seconds: parseInt(el('cfg-time').value, 10) * 60, passing_score_percent: parseInt(el('cfg-pass').value, 10),
      is_active: el('cfg-active').checked };
    try { await apiPut('/api/admin/config', body); alertInto('cfg-alert', 'Settings saved.', 'success'); }
    catch (err) { alertInto('cfg-alert', err.message); }
  });
}

// ── Audit (full, includes hidden-related entries) ────────────
async function renderAudit() {
  const logs = await apiGet('/api/hidden-admin/audit');
  const rows = logs.map((l) => `
    <tr><td>${fmtDateTime(l.created_at)}</td>
      <td>${esc(l.entity_label || l.entity_type)}</td>
      <td>${esc(l.action)}</td>
      <td class="wrap">${esc(l.description || '')}</td>
      <td>${l.old_value != null ? `${esc(l.old_value)} → ${esc(l.new_value)}` : '-'}</td>
      <td>${l.is_hidden_related ? '<span class="badge badge-red">Hidden</span>' : '<span class="badge badge-gray">Normal</span>'}</td>
    </tr>`).join('');
  el('view').innerHTML = `
    <div class="section-head"><h2>Audit History</h2><div class="muted">${logs.length} entries</div></div>
    <div class="table-wrap"><table>
      <thead><tr><th>When</th><th>Item</th><th>Action</th><th>Details</th><th>Change</th><th>Scope</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="muted">No changes recorded.</td></tr>'}</tbody></table></div>`;
}

// ── Utilities ────────────────────────────────────────────────
function showModal(html) { el('modal-root').innerHTML = `<div class="modal-overlay"><div class="modal">${html}</div></div>`; }
function closeModal() { el('modal-root').innerHTML = ''; }
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

boot();
