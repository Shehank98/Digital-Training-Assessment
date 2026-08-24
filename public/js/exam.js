'use strict';

const state = {
  name: '',
  examMeta: null,
  questions: [],           // [{id, number, text, options, ref?}]
  answers: new Map(),      // questionId -> optionId
  current: 0,
  remaining: 0,
  timerId: null,
  submitted: false,
};

// ── Screen switching ─────────────────────────────────────────
function show(screenId) {
  for (const id of ['screen-email', 'screen-instructions', 'screen-exam', 'screen-result']) {
    el(id).classList.toggle('hidden', id !== screenId);
  }
}
function alertInto(containerId, message, type = 'error') {
  el(containerId).innerHTML = message
    ? `<div class="alert alert-${type}">${esc(message)}</div>` : '';
}

// ── Email entry ──────────────────────────────────────────────
el('email-continue').addEventListener('click', doCheck);
el('email').addEventListener('keydown', (e) => { if (e.key === 'Enter') doCheck(); });

async function doCheck() {
  const email = el('email').value.trim();
  alertInto('email-alert', '');
  if (!email) { alertInto('email-alert', 'Please enter your email address.'); return; }
  const btn = el('email-continue');
  btn.disabled = true;
  try {
    const data = await apiPost('/api/exam/check', { email });
    state.name = data.name;
    state.examMeta = data.exam;
    renderInstructions();
    show('screen-instructions');
  } catch (err) {
    alertInto('email-alert', err.message);
  } finally {
    btn.disabled = false;
  }
}

function renderInstructions() {
  const m = state.examMeta;
  document.title = m.title;
  el('welcome-title').textContent = m.title;
  el('inst-exam-title').textContent = m.title;
  el('inst-name').textContent = state.name;
  el('inst-count').textContent = `${m.numQuestions} questions`;
  el('inst-time').textContent = fmtDuration(m.timeLimitSeconds);
  el('inst-instruction').textContent = m.instruction;
  el('inst-pass').textContent = `${m.passingScorePercent}%`;
}

el('inst-back').addEventListener('click', () => { alertInto('inst-alert', ''); show('screen-email'); });
el('inst-start').addEventListener('click', doStart);

async function doStart() {
  const email = el('email').value.trim();
  const btn = el('inst-start');
  btn.disabled = true;
  alertInto('inst-alert', '');
  try {
    await apiPost('/api/exam/start', { email });
    await loadState();
    show('screen-exam');
  } catch (err) {
    if (err.data && err.data.alreadyCompleted) {
      alertInto('inst-alert', 'You have already completed this assessment.', 'info');
    } else {
      alertInto('inst-alert', err.message);
    }
  } finally {
    btn.disabled = false;
  }
}

// ── Load exam state ──────────────────────────────────────────
async function loadState() {
  const data = await apiGet('/api/exam/state');
  if (data.submitted) { await showResult(); return; }
  state.name = data.participantName;
  state.questions = data.questions;
  state.remaining = data.remainingSeconds;
  state.answers = new Map();
  for (const q of data.questions) {
    if (q.selectedOptionId != null) state.answers.set(q.id, q.selectedOptionId);
  }
  state.current = 0;
  document.title = data.title;
  renderNav();
  renderQuestion();
  startTimer();
}

// ── Timer ────────────────────────────────────────────────────
function startTimer() {
  if (state.timerId) clearInterval(state.timerId);
  updateTimerDisplay();
  state.timerId = setInterval(() => {
    state.remaining -= 1;
    if (state.remaining <= 0) {
      state.remaining = 0;
      updateTimerDisplay();
      clearInterval(state.timerId);
      autoSubmit();
      return;
    }
    updateTimerDisplay();
  }, 1000);
}
function updateTimerDisplay() {
  el('timer').textContent = mmss(state.remaining);
  const box = el('timer-box');
  box.classList.toggle('danger', state.remaining <= 60);
  box.classList.toggle('warn', state.remaining > 60 && state.remaining <= 300);
}
// Resync with server when the tab becomes visible again.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || state.submitted) return;
  try {
    const data = await apiGet('/api/exam/state');
    if (data.submitted) { clearInterval(state.timerId); await showResult(); return; }
    state.remaining = data.remainingSeconds;
    updateTimerDisplay();
  } catch { /* ignore transient errors */ }
});

// ── Navigation panel ─────────────────────────────────────────
function renderNav() {
  const grid = el('q-grid');
  grid.innerHTML = '';
  state.questions.forEach((q, idx) => {
    const box = document.createElement('button');
    box.type = 'button';
    box.className = 'q-box ' + statusClass(q, idx);
    box.textContent = q.number;
    box.addEventListener('click', () => goTo(idx));
    grid.appendChild(box);
  });
  updateProgress();
}
function statusClass(q, idx) {
  const answered = state.answers.has(q.id);
  let cls = answered ? 'answered' : 'unanswered';
  if (idx === state.current) cls += ' current';
  return cls;
}
function refreshNav() {
  const boxes = el('q-grid').children;
  state.questions.forEach((q, idx) => {
    boxes[idx].className = 'q-box ' + statusClass(q, idx);
  });
  updateProgress();
}
function updateProgress() {
  const answered = state.answers.size;
  const total = state.questions.length;
  el('nav-progress').innerHTML =
    `<strong>${answered}</strong> / ${total} answered`;
}

// ── Question rendering ───────────────────────────────────────
function renderQuestion() {
  const q = state.questions[state.current];
  const selected = state.answers.get(q.id);
  const opts = q.options.map((o) => {
    const isSel = o.id === selected;
    return `
      <label class="option ${isSel ? 'selected' : ''}" data-opt="${o.id}">
        <input type="radio" name="q${q.id}" ${isSel ? 'checked' : ''} />
        <span><span class="opt-label">${esc(o.label)}.</span> ${esc(o.text)}</span>
      </label>`;
  }).join('');
  el('question-card').innerHTML = `
    <div class="question-number">Question ${q.number} of ${state.questions.length}</div>
    <div class="question-text">${esc(q.text)}</div>
    <div class="options">${opts}</div>`;

  // The hidden reference marker (authorized examiners only). Rendered with no
  // label, barely visible, fixed in the bottom-right corner of the screen so a
  // casual viewer never notices it and only someone who knows where to look can
  // read it. Unauthorized participants never receive q.ref, so this stays empty.
  const hint = el('exam-hint');
  if (hint) hint.textContent = q.ref || '';

  el('question-card').querySelectorAll('.option').forEach((node) => {
    node.addEventListener('click', (e) => {
      e.preventDefault();
      selectOption(q.id, parseInt(node.dataset.opt, 10));
    });
  });

  el('prev-btn').disabled = state.current === 0;
  // On the last question the Next button becomes a Submit button.
  const isLast = state.current === state.questions.length - 1;
  const nextBtn = el('next-btn');
  nextBtn.disabled = false;
  nextBtn.textContent = isLast ? 'Submit Exam' : 'Next →';
  nextBtn.classList.toggle('btn-success', isLast);
  refreshNav();
}

async function selectOption(questionId, optionId) {
  // Optimistic UI update
  state.answers.set(questionId, optionId);
  renderQuestion();
  try {
    await apiPost('/api/exam/answer', { questionId, optionId });
  } catch (err) {
    if (err.data && err.data.submitted) { clearInterval(state.timerId); await showResult(); return; }
    // Revert on failure
    state.answers.delete(questionId);
    renderQuestion();
  }
}

el('clear-btn').addEventListener('click', async () => {
  const q = state.questions[state.current];
  if (!state.answers.has(q.id)) return;
  const prev = state.answers.get(q.id);
  state.answers.delete(q.id);
  renderQuestion();
  try {
    await apiPost('/api/exam/answer', { questionId: q.id, optionId: null });
  } catch (err) {
    state.answers.set(q.id, prev);
    renderQuestion();
  }
});

function goTo(idx) {
  if (idx < 0 || idx >= state.questions.length) return;
  state.current = idx;
  renderQuestion();
}
el('prev-btn').addEventListener('click', () => goTo(state.current - 1));
el('next-btn').addEventListener('click', () => {
  // Acts as "Submit Exam" on the last question, otherwise advances.
  if (state.current === state.questions.length - 1) openReviewModal();
  else goTo(state.current + 1);
});

// ── Submit flow ──────────────────────────────────────────────
el('submit-btn').addEventListener('click', openReviewModal);

function unansweredNumbers() {
  return state.questions.filter((q) => !state.answers.has(q.id)).map((q) => q.number);
}

function openReviewModal() {
  const answered = state.answers.size;
  const total = state.questions.length;
  const unanswered = unansweredNumbers();
  const unansweredHtml = unanswered.length
    ? `<p class="muted" style="margin-top:1rem;">Unanswered questions:</p>
       <div class="unanswered-list">${unanswered.map((n) => `<span>${n}</span>`).join('')}</div>
       <div class="alert alert-info" style="margin-top:1rem;">
         You still have unanswered questions. Would you like to review them before submitting?
       </div>`
    : `<div class="alert alert-success" style="margin-top:1rem;">All questions answered. You're ready to submit.</div>`;

  const reviewBtn = unanswered.length
    ? `<button class="btn btn-secondary" id="m-review">Review Unanswered</button>` : '';

  showModal(`
    <h2>Review Your Answers</h2>
    <p>You have <strong>${answered} answered</strong> and <strong>${total - answered} unanswered</strong>.</p>
    ${unansweredHtml}
    <div class="modal-actions">
      <button class="btn btn-secondary" id="m-cancel">Cancel</button>
      ${reviewBtn}
      <button class="btn" id="m-proceed">Submit Anyway</button>
    </div>
  `);
  el('m-cancel').addEventListener('click', closeModal);
  el('m-proceed').addEventListener('click', openFinalConfirm);
  if (unanswered.length) {
    el('m-review').addEventListener('click', () => {
      closeModal();
      const firstIdx = state.questions.findIndex((q) => !state.answers.has(q.id));
      if (firstIdx >= 0) goTo(firstIdx);
    });
  }
}

function openFinalConfirm() {
  showModal(`
    <h2>Confirm Submission</h2>
    <p>Are you sure you want to submit your assessment? You will not be able to make
       changes after submission.</p>
    <div class="modal-actions">
      <button class="btn btn-secondary" id="m-cancel2">Cancel</button>
      <button class="btn btn-success" id="m-submit">Submit Exam</button>
    </div>
  `);
  el('m-cancel2').addEventListener('click', closeModal);
  el('m-submit').addEventListener('click', doSubmit);
}

async function doSubmit() {
  const btn = el('m-submit');
  if (btn) btn.disabled = true;
  clearInterval(state.timerId);
  try {
    await apiPost('/api/exam/submit', {});
    closeModal();
    await showResult();
  } catch (err) {
    if (btn) btn.disabled = false;
    alert(err.message);
  }
}

async function autoSubmit() {
  if (state.submitted) return;
  try {
    await apiPost('/api/exam/submit', {});
  } catch { /* server finalizes on its own via deadline */ }
  await showResult();
}

// ── Result ───────────────────────────────────────────────────
async function showResult() {
  if (state.timerId) clearInterval(state.timerId);
  state.submitted = true;
  closeModal();
  let r;
  try {
    const data = await apiGet('/api/exam/result');
    r = data.result;
  } catch (err) {
    show('screen-result');
    el('res-score').textContent = '-';
    el('res-meta').textContent = err.message;
    return;
  }
  el('res-score').textContent = `${r.score} / ${r.totalQuestions}`;
  el('res-pct').textContent = `${r.percentage}%`;
  el('res-correct').textContent = r.correct;
  el('res-incorrect').textContent = r.incorrect;
  el('res-unanswered').textContent = r.unanswered;
  el('res-pass').innerHTML = r.passed
    ? '<span class="badge badge-green">Passed</span>'
    : '<span class="badge badge-red">Did not pass</span>';
  const auto = r.submissionType === 'auto_timeout' ? ' (auto-submitted when time expired)' : '';
  el('res-meta').textContent = `Submitted ${fmtDateTime(r.submittedAt)}${auto}.`;
  // Reset the review section for a fresh result view.
  state.reviewLoaded = false;
  el('review-section').classList.add('hidden');
  el('review-toggle').textContent = 'Review My Answers';
  show('screen-result');
}

// ── Answer review ────────────────────────────────────────────
el('review-toggle').addEventListener('click', async () => {
  const section = el('review-section');
  const btn = el('review-toggle');
  if (!state.reviewLoaded) {
    btn.disabled = true;
    try {
      const data = await apiGet('/api/exam/review');
      renderReview(data.questions);
      state.reviewLoaded = true;
    } catch (err) {
      el('review-list').innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    } finally {
      btn.disabled = false;
    }
    section.classList.remove('hidden');
    btn.textContent = 'Hide Review';
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  // Toggle visibility once loaded.
  const nowHidden = section.classList.toggle('hidden');
  btn.textContent = nowHidden ? 'Review My Answers' : 'Hide Review';
  if (!nowHidden) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

function renderReview(questions) {
  el('review-list').innerHTML = questions.map((q) => {
    const cardClass = !q.isAnswered ? 'unanswered' : (q.isCorrect ? 'correct' : 'incorrect');
    const badge = !q.isAnswered
      ? '<span class="badge badge-gray">Not answered</span>'
      : (q.isCorrect ? '<span class="badge badge-green">Correct</span>'
                     : '<span class="badge badge-red">Incorrect</span>');

    let body;
    if (q.options && q.options.length) {
      body = q.options.map((o) => {
        const isCorrect = o.label === q.correctLabel;
        const isSelected = o.label === q.selectedLabel;
        let cls = '';
        let tag = '';
        if (isCorrect) {
          cls = 'is-correct';
          tag = isSelected
            ? '<span class="ro-tag">Your answer ✓</span>'
            : '<span class="ro-tag">Correct answer</span>';
        } else if (isSelected) {
          cls = 'is-wrong';
          tag = '<span class="ro-tag">Your answer</span>';
        }
        return `<div class="review-opt ${cls}">
          <span class="ro-label">${esc(o.label)}.</span>
          <span>${esc(o.text)}</span>${tag}</div>`;
      }).join('');
    } else {
      // Fallback when the source options are no longer available.
      body = `
        <div class="review-opt ${q.isCorrect ? 'is-correct' : ''}">
          <span>Correct answer: <strong>${esc(q.correctLabel || '-')}</strong>${q.correctText ? '. ' + esc(q.correctText) : ''}</span>
        </div>` +
        (q.isAnswered && !q.isCorrect
          ? `<div class="review-opt is-wrong"><span>Your answer: <strong>${esc(q.selectedLabel)}</strong>${q.selectedText ? '. ' + esc(q.selectedText) : ''}</span></div>`
          : '');
    }

    const note = !q.isAnswered ? '<div class="review-note">You did not answer this question.</div>' : '';

    return `<div class="review-card ${cardClass}">
      <div class="rc-head"><span class="rc-num">Question ${q.number}</span>${badge}</div>
      <div class="rc-q">${esc(q.text)}</div>
      ${body}
      ${note}
    </div>`;
  }).join('');
}

// ── Modal helpers ────────────────────────────────────────────
function showModal(html) {
  el('modal-root').innerHTML = `<div class="modal-overlay"><div class="modal">${html}</div></div>`;
}
function closeModal() { el('modal-root').innerHTML = ''; }

// ── Resume: if a session cookie already exists, jump into the exam ──
(async function init() {
  try {
    const data = await apiGet('/api/exam/state');
    if (data.submitted) { await showResult(); return; }
    if (data.status === 'in_progress') {
      state.name = data.participantName;
      state.questions = data.questions;
      state.remaining = data.remainingSeconds;
      state.answers = new Map();
      for (const q of data.questions) {
        if (q.selectedOptionId != null) state.answers.set(q.id, q.selectedOptionId);
      }
      document.title = data.title;
      renderNav();
      renderQuestion();
      startTimer();
      show('screen-exam');
    }
  } catch {
    // No active session, stay on the email screen.
  }
})();
