import { boot, signOutAndReload, type User } from '../boot';
import { TEST_LENGTH } from '../config';
import { loadStatic } from '../data';
import * as drive from '../drive';
import { Engine, newId, sessionStatus } from '../engine';
import { type FileIds, openAppFolder, updateJson } from '../store';
import type { Assignment, AssignmentsFile, CurrentFile, Paper, Session, SessionsFile } from '../types';
import {
  $,
  ago,
  domainBars,
  drawPath,
  errorText,
  esc,
  fmtWhen,
  setStatus,
  setStatusPill,
  showOnly,
  withLoadingGuard
} from '../ui';

const show = (id: string) => showOnly(['signin', 'loading', 'main'], id);

let user: User;
let engine: Engine;
let papers: Map<string, Paper>;
let ids: FileIds;
let assignments: AssignmentsFile = { assignments: [] };
let sessions: Session[] = [];
let live: Session | null = null;
let liveVersion = '';

async function main(): Promise<void> {
  const staticData = loadStatic();
  user = await boot();
  show('loading');
  await withLoadingGuard(async () => {
    ({ engine, papers } = await staticData);
    ids = await openAppFolder();
    $('#meEmail').textContent = user.emailAddress;
    setupForms();
    await loadAll();
    show('main');
    setInterval(pollLive, 4000);
    setInterval(loadAll, 30_000);
  });
}

async function loadAll(): Promise<void> {
  try {
    const [a, s] = await Promise.all([
      drive.readJson<AssignmentsFile>(ids.assignments),
      drive.readJson<SessionsFile>(ids.sessions)
    ]);
    assignments = a;
    sessions = s.sessions;
    renderAssignments();
    renderHistory();
    await pollLive(true);
  } catch (e) {
    setStatus(errorText(e), 'warn');
  }
}

async function pollLive(force = false): Promise<void> {
  try {
    const meta = await drive.getMeta(ids.current);
    if (force !== true && meta.version === liveVersion) {
      renderLive();
      return;
    }
    const cur = await drive.readJson<CurrentFile>(ids.current);
    liveVersion = meta.version ?? '';
    const wasLive = live && !live.finishedAt;
    live = cur.session;
    renderLive();
    if (wasLive && !live) void loadAll();
  } catch {}
}

function renderLive(): void {
  const s = live && !live.finishedAt ? live : null;
  $('#liveEmpty').classList.toggle('hide', !!s);
  $('#liveBody').classList.toggle('hide', !s);
  const pill = $('#livePill');
  if (!s) {
    pill.className = 'pill';
    pill.textContent = '';
    return;
  }
  setStatusPill(pill, sessionStatus(s));
  const rs = s.responses;
  $('#liveTitle').textContent = `${s.title} · started ${fmtWhen(s.startedAt)}`;
  $('#liveQ').textContent = `${Math.min(rs.length + 1, s.testLength)} / ${s.testLength}`;
  $('#liveLevel').textContent = `L${s.difficulty}`;
  $('#liveScore').textContent = `${rs.filter(r => r.isCorrect).length} / ${rs.length}`;
  $('#liveLast').textContent = ago(rs.length ? s.lastActivityAt : null);
  const q = s.current ? engine.byId.get(s.current.id) : null;
  $('#liveCurrent').innerHTML = q ? `${esc(engine.domainName(q.dom))} · L${q.diff} — ${q.q}` : '—';
  $('#liveInsights').innerHTML = engine
    .computeInsights(s)
    .map(i => `<div class="insight ${i.tone}">${esc(i.text)}</div>`)
    .join('');
  drawPath($('#livePath') as unknown as SVGElement, rs);
  const stats = engine.domainStats(s);
  const breakdown: Record<string, { name: string; correct: number; total: number }> = {};
  Object.keys(stats).forEach(d => {
    if (stats[d].t) breakdown[d] = { name: engine.domainName(d), correct: stats[d].c, total: stats[d].t };
  });
  domainBars($('#liveDomains'), breakdown, engine.domains);
  ($('#liveDetail') as HTMLAnchorElement).href = detailUrl(s.id);
}

$('#endBtn').addEventListener('click', async () => {
  if (!live || !confirm(`End "${live.title}" now? A report is made from the answers so far.`)) return;
  try {
    const cur = await drive.readJson<CurrentFile>(ids.current);
    const s = cur.session;
    if (s && !s.finishedAt) {
      engine.finish(s, 'ended-in-admin');
      await updateJson<SessionsFile>(ids.sessions, f => {
        f.sessions.push(s);
      });
      await drive.writeJson(ids.current, { session: null, writerId: null } satisfies CurrentFile);
    }
    setStatus('Session ended.', 'good');
    await loadAll();
  } catch (e) {
    setStatus(errorText(e), 'warn');
  }
});

function detailUrl(sessionId: string): string {
  return `session.html?id=${encodeURIComponent(sessionId)}`;
}

function describe(a: Assignment): string {
  if (a.kind === 'adaptive') {
    const f = a.focus;
    const bits: string[] = [];
    if (f) {
      if (f.domains.length || f.tags.length)
        bits.push([...f.domains.map(d => engine.domainName(d)), ...f.tags].join(', '));
      if (f.modules.length) bits.push(`module: ${f.modules.join(', ')}`);
      if (f.lessons.length) bits.push(`lesson: ${f.lessons.join(', ')}`);
      if (f.dates.length) bits.push(`added: ${f.dates.join(', ')}`);
    }
    const focus = bits.length ? ` · focus: ${bits.join(' · ')}` : '';
    return `Adaptive · ${a.testLength} questions${focus}`;
  }
  const n = a.kind === 'custom' ? a.paper.questionIds.length : (papers.get(a.paperId)?.questionIds.length ?? 0);
  return `Paper · ${n} questions`;
}

function renderAssignments(): void {
  const box = $('#assignList');
  const done = new Set(sessions.map(s => s.assignmentId));
  const active = assignments.assignments.filter(a => !done.has(a.id));
  box.innerHTML = active.length ? '' : '<p class="fine">No active tests. Add one below.</p>';
  [...active].reverse().forEach(a => {
    const inProgress = live && !live.finishedAt && live.assignmentId === a.id;
    const row = document.createElement('div');
    row.className = 'paper-row';
    row.innerHTML = `<span class="who"><span>${esc(a.title)}</span><small>${esc(describe(a))} · added ${fmtWhen(a.assignedAt)}</small></span><span class="inline-form">${inProgress ? '<span class="pill live">In progress</span>' : ''}</span>`;
    const btn = document.createElement('button');
    btn.className = 'btn ghost small';
    btn.textContent = 'Remove';
    btn.addEventListener(
      'click',
      () =>
        void withProgress(
          btn,
          mutate(x => {
            x.assignments = x.assignments.filter(y => y.id !== a.id);
          })
        )
    );
    row.querySelector('.inline-form')!.appendChild(btn);
    box.appendChild(row);
  });
}

async function mutate(fn: (a: AssignmentsFile) => void, okMsg = ''): Promise<boolean> {
  try {
    assignments = await updateJson<AssignmentsFile>(ids.assignments, fn);
    renderAssignments();
    setStatus(okMsg, 'good');
    return true;
  } catch (e) {
    setStatus(errorText(e), 'warn');
    return false;
  }
}

function base(title: string): { id: string; title: string; assignedAt: string } {
  return { id: newId(), title, assignedAt: new Date().toISOString() };
}

function checks(boxSel: string): string[] {
  return [...document.querySelectorAll<HTMLInputElement>(`${boxSel} input:checked`)].map(i => i.value);
}

function attachAutocomplete(
  input: HTMLInputElement,
  getOptions: () => string[],
  onPick: (value: string) => void
): void {
  const wrap = document.createElement('div');
  wrap.className = 'ac-wrap';
  input.parentNode!.insertBefore(wrap, input);
  wrap.appendChild(input);
  const list = document.createElement('div');
  list.className = 'ac-list hide';
  wrap.appendChild(list);

  let items: string[] = [];
  let active = -1;

  function setActive(i: number): void {
    active = i;
    [...list.children].forEach((el, idx) => el.classList.toggle('active', idx === active));
  }

  function renderList(): void {
    const v = input.value.trim().toLowerCase();
    items = getOptions()
      .filter(o => o.toLowerCase().includes(v))
      .slice(0, 50);
    active = -1;
    if (!items.length) {
      list.innerHTML = '<div class="ac-empty">No matches</div>';
    } else {
      list.innerHTML = items.map((o, i) => `<div class="ac-item" data-i="${i}">${esc(o)}</div>`).join('');
    }
    list.classList.remove('hide');
  }

  function close(): void {
    list.classList.add('hide');
  }

  function pick(value: string): void {
    onPick(value);
    close();
  }

  input.addEventListener('input', renderList);
  input.addEventListener('focus', renderList);
  input.addEventListener('keydown', e => {
    if (list.classList.contains('hide')) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(Math.min(active + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(Math.max(active - 1, 0));
    } else if (e.key === 'Enter') {
      if (active >= 0 && items[active]) {
        e.preventDefault();
        pick(items[active]);
      }
    } else if (e.key === 'Escape') {
      close();
    }
  });
  list.addEventListener('mousedown', e => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('.ac-item');
    if (el && el.dataset.i) pick(items[Number(el.dataset.i)]);
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
}

function setupTabs(): void {
  $('#addTabs').addEventListener('click', e => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.tab-btn');
    if (!btn) return;
    const tab = btn.dataset.tab;
    document.querySelectorAll('#addTabs .tab-btn').forEach(b => b.classList.toggle('active', b === btn));
    $('#tab-paper').classList.toggle('hide', tab !== 'paper');
    $('#tab-adaptive').classList.toggle('hide', tab !== 'adaptive');
  });
}

function setupForms(): void {
  setupTabs();
  const paperList = [...papers.values()].sort((a, b) => a.title.localeCompare(b.title));
  setupPaperPicker(paperList);

  const domainChecks = Object.keys(engine.domains)
    .map(d => `<label><input type="checkbox" value="${d}" /> ${esc(engine.domainName(d))}</label>`)
    .join('');
  $('#adDomains').innerHTML = domainChecks;
  $<HTMLInputElement>('#adLength').value = String(TEST_LENGTH);
  adPickers = Object.fromEntries(AD_PICKERS.map(p => [p.key, createChipPicker(p.input, p.chips, p.options)])) as Record<
    AdFocusKey,
    ChipPicker
  >;
}

function uniqueSorted(values: (string | undefined)[]): string[] {
  return [...new Set(values.filter((v): v is string => !!v))].sort();
}

const allTags = (): string[] => uniqueSorted(engine.questions.flatMap(q => q.tags ?? []));
const allModules = (): string[] => uniqueSorted(engine.questions.map(q => q.module));
const allLessons = (): string[] => uniqueSorted(engine.questions.map(q => q.lesson));
const allDates = (): string[] => uniqueSorted(engine.questions.map(q => q.addedAt));

type AdFocusKey = 'tags' | 'modules' | 'lessons' | 'dates';
const AD_PICKERS: { key: AdFocusKey; input: string; chips: string; options: () => string[] }[] = [
  { key: 'tags', input: '#adTagsInput', chips: '#adTagChips', options: allTags },
  { key: 'modules', input: '#adModuleInput', chips: '#adModuleChips', options: allModules },
  { key: 'lessons', input: '#adLessonInput', chips: '#adLessonChips', options: allLessons },
  { key: 'dates', input: '#adDatesInput', chips: '#adDateChips', options: allDates }
];

interface ChipPicker {
  selected: Set<string>;
  render: () => void;
}

function createChipPicker(inputSel: string, chipsSel: string, getOptions: () => string[]): ChipPicker {
  const selected = new Set<string>();
  const render = () => {
    const box = $(chipsSel);
    box.innerHTML = '';
    selected.forEach(t => {
      const chip = document.createElement('span');
      chip.className = 'tag-chip';
      chip.innerHTML = `<span>${esc(t)}</span>`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.setAttribute('aria-label', `Remove ${t}`);
      rm.addEventListener('click', () => {
        selected.delete(t);
        render();
      });
      chip.appendChild(rm);
      box.appendChild(chip);
    });
  };
  const input = $<HTMLInputElement>(inputSel);
  attachAutocomplete(input, getOptions, v => {
    selected.add(v);
    input.value = '';
    render();
  });
  render();
  return { selected, render };
}

let adPickers: Record<AdFocusKey, ChipPicker>;
let ppTags: ChipPicker;
let pickedPaper: Paper | null = null;

function setupPaperPicker(paperList: Paper[]): void {
  const input = $<HTMLInputElement>('#paperPickInput');
  attachAutocomplete(
    input,
    () => paperList.map(p => p.title),
    v => {
      const match = paperList.find(p => p.title === v);
      if (!match) return;
      pickedPaper = match;
      input.value = '';
      $('#ppBaseTitle').textContent = match.title;
      $('#ppBaseCount').textContent = String(match.questionIds.length);
      $<HTMLInputElement>('#ppTitle').value = match.title;
      ppTags = createChipPicker('#ppTagsInput', '#ppTagChips', allTags);
      $('#paperPicked').classList.remove('hide');
    }
  );
}

$('#ppCancelBtn').addEventListener('click', () => {
  pickedPaper = null;
  $('#paperPicked').classList.add('hide');
});

function withProgress(btn: HTMLButtonElement, promise: Promise<boolean>): Promise<boolean> {
  btn.dataset.label = btn.dataset.label ?? btn.textContent ?? '';
  btn.disabled = true;
  const dark = btn.classList.contains('ghost') ? ' dark' : '';
  btn.innerHTML = `<span class="spinner${dark}"></span>`;
  return promise.then(ok => {
    if (!ok) {
      btn.disabled = false;
      btn.textContent = btn.dataset.label ?? '';
    }
    return ok;
  });
}

function markSuccess(btn: HTMLButtonElement, after?: () => void): void {
  $('#activeTestsSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
  const original = btn.dataset.label ?? '';
  btn.disabled = true;
  btn.textContent = '✓ Added';
  setTimeout(() => {
    btn.disabled = false;
    btn.textContent = original;
    delete btn.dataset.label;
    if (after) after();
  }, 15000);
}

$('#ppAddBtn').addEventListener('click', () => {
  if (!pickedPaper) return;
  const title = $<HTMLInputElement>('#ppTitle').value.trim() || pickedPaper.title;
  const extraTags = [...ppTags.selected];
  const baseIds = new Set(pickedPaper.questionIds);
  const extraIds = extraTags.length
    ? engine.questions.filter(q => !baseIds.has(q.id) && q.tags?.some(t => extraTags.includes(t))).map(q => q.id)
    : [];
  const go = extraIds.length
    ? mutate(
        a => {
          const paper: Paper = {
            id: newId(),
            title,
            createdAt: new Date().toISOString(),
            questionIds: [...pickedPaper!.questionIds, ...extraIds]
          };
          a.assignments.push({ ...base(title), kind: 'custom', paper });
        },
        `Added "${title}" with ${pickedPaper.questionIds.length + extraIds.length} questions.`
      )
    : mutate(a => {
        a.assignments.push({ ...base(title), kind: 'paper', paperId: pickedPaper!.id });
      }, `Added "${title}".`);
  const btn = $<HTMLButtonElement>('#ppAddBtn');
  void withProgress(btn, go).then(ok => {
    if (ok) {
      markSuccess(btn, () => {
        pickedPaper = null;
        $('#paperPicked').classList.add('hide');
      });
    }
  });
});

$('#adAssignBtn').addEventListener('click', () => {
  const title = $<HTMLInputElement>('#adTitle').value.trim() || 'Adaptive practice';
  const len = Math.max(5, Math.min(100, Number($<HTMLInputElement>('#adLength').value) || TEST_LENGTH));
  const domains = checks('#adDomains'),
    tags = [...adPickers.tags.selected],
    modules = [...adPickers.modules.selected],
    lessons = [...adPickers.lessons.selected],
    dates = [...adPickers.dates.selected];
  const focus =
    domains.length || tags.length || modules.length || lessons.length || dates.length
      ? { domains, tags, modules, lessons, dates, note: '' }
      : null;
  const adBtn = $<HTMLButtonElement>('#adAssignBtn');
  const adGo = mutate(a => {
    a.assignments.push({ ...base(title), kind: 'adaptive', focus, testLength: len });
  }, `Added "${title}".`);
  void withProgress(adBtn, adGo).then(ok => {
    if (ok) {
      $<HTMLInputElement>('#adTitle').value = '';
      Object.values(adPickers).forEach(p => {
        p.selected.clear();
        p.render();
      });
      markSuccess(adBtn);
    }
  });
});

function renderHistory(): void {
  const box = $('#historyList');
  box.innerHTML = sessions.length ? '' : '<p class="fine">No finished sessions yet.</p>';
  [...sessions].reverse().forEach(s => {
    const sum = s.summary ?? engine.buildSummary(s);
    const a = document.createElement('a');
    a.className = 'sess-row';
    a.href = detailUrl(s.id);
    a.innerHTML = `<span class="who"><span>${esc(s.title)}</span><small>${fmtWhen(s.startedAt)}${s.endedReason === 'ended-in-admin' ? ' · ended early' : ''}</small></span><span><span class="pill done">${sum.percent}%</span> <span class="fine">${sum.correct}/${sum.total}</span></span>`;
    box.appendChild(a);
  });
}

$('#signOutBtn').addEventListener('click', e => {
  e.preventDefault();
  signOutAndReload();
});

void main();
