import {
  readReferenceMaterials,
  saveReferenceMaterial,
  deleteReferenceMaterial,
  blobToReferenceDataUrl,
} from './sets-materials.mjs';
import { buildSetJobRequest, quote, preparationProblem, reordered } from './sets-model.mjs';

const LOCAL_ACCOUNT = { authenticated: true, user: { id: 'local-owner', username: '本地用户' }, credits: 999999 };
const getAccount = () => LOCAL_ACCOUNT;
const refreshAccount = async () => LOCAL_ACCOUNT;
const requireAccount = () => true;
import {
  escape,
  icon,
  button,
  priceHint,
  visibleSetTemplates,
  templateGender,
  currentTemplate,
  currentReference,
  currentExtraReferences,
  isJobActive,
  renderCreate,
  renderResult,
  renderWorks,
  renderAssets,
} from './sets-ui.mjs';

const DRAFT_PREFIX = 'chujian-sets-draft-v2:';
const PENDING_PREFIX = 'chujian-sets-pending-v2:';

const accountOwnerId = account =>
  account?.authenticated ? String(account.user?.id || account.user?.username || '') : '';

const draftKeyFor = ownerId => (ownerId ? DRAFT_PREFIX + ownerId : '');
const pendingKeyFor = ownerId => (ownerId ? PENDING_PREFIX + ownerId : '');

export function createSetsStudio({
  dialog,
  photoInput,
  toast = () => {},
  onCredits = () => {},
  onSwitchToSingle = () => {},
  onOpenConfig = () => {},
  onGoCreate = () => {},
  onGoWorks = () => {},
  onOpenJob = () => {},
  onSelectTemplate = () => {},
} = {}) {
  const entry = new URL(location.href);
  const entryTemplate = entry.searchParams.get('template');
  const scene = entry.searchParams.get('scene');
  const source = entry.searchParams.get('src');
  const state = {
    home: false,
    scene: 'all',
    account: getAccount(),
    ownerId: 'local-owner',
    host: null,
    view: 'create', // 'create' | 'result' | 'works' | 'assets'
    jobId: '',
    data: { templates: [], jobs: [], credits: 999999, live: true },
    draft: { referenceId: null, extraReferenceIds: [], templateId: '', goal: '' },
    library: [],
    job: null,
    trial: null,
    trialStatus: { eligible: false, reason: '' },
    busy: false,
    downloading: false,
    sorting: false,
    error: '',
    genderFilter: 'all',
    moodIndex: 0,
    epoch: 0,
    loadedOwner: null,
  };

  let pollTimer = null;
  let pickerReferenceId = null;
  let pickerTemplateId = null;
  let preview = null;
  let dragging = null;
  let uploadFromDialog = false;
  let uploadMode = 'primary';
  let returnTrialId = new URLSearchParams(location.search).get('trial');

  let observer, visitedOwner, seenTrial;
  function track(event, extra = {}) {
    return api('/api/sets/journey', { method:'POST', keepalive:true,
      body:JSON.stringify({ event, source:/^(xhs|wx|ref|qa)(-[a-z0-9]{1,12}){0,3}$/.test(source) ? source : undefined, ...extra }) })
      .then(result => result.recorded).catch(() => false);
  }

  function watchTrial() {
    observer?.disconnect();
    const image = state.host.querySelector('.trial-preview-btn img');
    const trialId = state.trial?.id;
    if (!image || !trialId || trialId === seenTrial || !window.IntersectionObserver) return;
    const observe = () => {
      if (!image.isConnected || !image.naturalWidth) return;
      observer = new IntersectionObserver(entries => {
        if (!image.isConnected || !entries.some(e=>e.isIntersecting) || document.hidden || seenTrial === trialId) return;
        seenTrial = trialId;
        observer.disconnect();
        void track('view',{trialId}).then(ok => { if (!ok && seenTrial === trialId) seenTrial = null; });
      });
      observer.observe(image);
    };
    if (image.complete) observe();
    else image.addEventListener('load', observe, {once:true});
  }

  function focusTrial() {
    const panel = state.host?.querySelector('.trial-panel');
    if (!panel) return;
    const header = document.querySelector('.app-topbar');
    panel.style.scrollMarginTop = `${(header?.offsetHeight || 0) + 12}px`;
    panel.scrollIntoView({ block: 'start' });
    panel?.querySelector('.trial-panel-actions button')?.focus({ preventScroll: true });
  }

  const currentAccountId = () => accountOwnerId(state.account);

  function loadDraftFor(ownerId) {
    const urlTpl = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('template') : '';
    const matchedUrlTpl = urlTpl && state.data.templates.some(t => t.id === urlTpl) ? urlTpl : '';
    const preferred = visibleSetTemplates(state.data.templates).find(t => templateGender(t)==='male' && quote(t).edit===2);
    const fallbackTemplate = matchedUrlTpl || preferred?.id || state.data.templates[0]?.id || '';
    if (!ownerId) return { referenceId: null, extraReferenceIds: [], templateId: fallbackTemplate, goal: '' };
    try {
      const raw = JSON.parse(localStorage.getItem(draftKeyFor(ownerId)) || '{}') || {};
      const extraReferenceIds = Array.isArray(raw.extraReferenceIds)
        ? raw.extraReferenceIds.filter(id => typeof id === 'string').slice(0, 2)
        : [];
      return {
        referenceId: typeof raw.referenceId === 'string' ? raw.referenceId : null,
        extraReferenceIds,
        templateId: matchedUrlTpl || (typeof raw.templateId === 'string' ? raw.templateId : fallbackTemplate),
        goal: typeof raw.goal === 'string' ? raw.goal.slice(0, 500) : '',
      };
    } catch {
      return { referenceId: null, extraReferenceIds: [], templateId: fallbackTemplate, goal: '' };
    }
  }

  function persistDraft() {
    const ownerId = currentAccountId();
    if (!ownerId) return;
    try {
      localStorage.setItem(draftKeyFor(ownerId), JSON.stringify(state.draft));
    } catch {
      toast('浏览器未能保存文字草稿，请保持页面开启。');
    }
  }

  function readPending(ownerId) {
    if (!ownerId) return null;
    try {
      const raw = JSON.parse(localStorage.getItem(pendingKeyFor(ownerId)) || 'null');
      if (!raw || typeof raw !== 'object' || raw.ownerId !== ownerId || typeof raw.requestId !== 'string') {
        return null;
      }
      return raw;
    } catch {
      return null;
    }
  }

  function writePending(ownerId, record) {
    if (!ownerId) throw new Error('登录状态已失效，请重新登录。');
    const key = pendingKeyFor(ownerId);
    const serialized = JSON.stringify(record);
    localStorage.setItem(key, serialized);
    if (localStorage.getItem(key) !== serialized) {
      throw new Error('浏览器本地存储不可用，无法保存幂等请求记录。');
    }
  }

  function clearPending(ownerId, expectedRequestId) {
    if (!ownerId || !expectedRequestId) return;
    const current = readPending(ownerId);
    if (current && current.ownerId === ownerId && current.requestId === expectedRequestId) {
      try {
        localStorage.removeItem(pendingKeyFor(ownerId));
      } catch {}
    }
  }

  function revokeLibraryUrls() {
    for (const item of state.library) {
      if (item?.url) {
        try {
          URL.revokeObjectURL(item.url);
        } catch {}
      }
    }
    state.library = [];
  }

  function openDialog(title, body, footer = '', cls = '') {
    if (!dialog) return;
    dialog.querySelector('#setsDialogTitle').textContent = title;
    dialog.querySelector('#setsDialogBody').innerHTML = body;
    dialog.querySelector('#setsDialogFooter').innerHTML = footer;
    dialog.className = 'sets-dialog ' + cls;
    if (!dialog.open) dialog.showModal();
  }

  function closeDialog() {
    state.angleChoice = null;
    if (!dialog) return;
    if (dialog.open) dialog.close();
    const t = dialog.querySelector('#setsDialogTitle');
    const b = dialog.querySelector('#setsDialogBody');
    const f = dialog.querySelector('#setsDialogFooter');
    if (t) t.textContent = '';
    if (b) b.replaceChildren();
    if (f) f.replaceChildren();
    preview = null;
    uploadFromDialog = false;
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
    let value;
    try {
      value = await response.json();
    } catch {
      throw new Error('服务未返回有效结果，请稍后刷新重试。');
    }
    if (!response.ok) {
      const err = Object.assign(new Error(value.error || '请求未完成，请稍后重试。'), value, { status: response.status });
      if (response.status === 401) {
        refreshAccount().catch(() => {});
      }
      throw err;
    }
    return value;
  }

  function updateCredits(credits) {
    if (Number.isSafeInteger(credits)) {
      state.data.credits = credits;
      onCredits(credits);
    }
  }

  function updateJob(job) {
    state.job = job;
    const idx = state.data.jobs.findIndex(item => item.id === job.id);
    if (idx >= 0) state.data.jobs[idx] = job;
    else state.data.jobs.unshift(job);
  }

  function render() {
    if (!state.host) return;
    state.trialSource = '';
    if (state.trial?.id && state.ownerId) {
      try {
        const id = localStorage.getItem('chujian-trial-ref:' + state.ownerId + ':' + state.trial.id);
        state.trialSource = state.library.find(x=>x.id===id)?.url || '';
      } catch {}
    }
    state.host.innerHTML =
      (state.error && state.job
        ? `<div class="banner banner-error" role="alert">${icon('alert')}<span>${escape(state.error)}</span>${button('重新读取', 'refresh', 'secondary compact')}</div>`
        : '') +
      (state.view === 'result' && state.job
        ? renderResult(state)
        : state.view === 'works'
          ? renderWorks(state)
          : state.view === 'assets'
            ? renderAssets(state)
            : renderCreate(state));
    state.host.setAttribute('aria-busy', String(state.busy));
  }

  async function syncOwnerMaterials(ownerId, epoch) {
    revokeLibraryUrls();
    if (!ownerId) return;
    try {
      const savedMaterials = await readReferenceMaterials(ownerId);
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      for (const item of savedMaterials) {
        state.library.push({ ...item, url: URL.createObjectURL(item.blob) });
      }
      if (state.draft.referenceId && !state.library.some(item => item.id === state.draft.referenceId)) {
        state.draft.referenceId = state.library.at(-1)?.id || null;
        persistDraft();
      }
      if (Array.isArray(state.draft.extraReferenceIds) && state.draft.extraReferenceIds.length) {
        const cleaned = state.draft.extraReferenceIds
          .filter(id => id !== state.draft.referenceId && state.library.some(item => item.id === id))
          .slice(0, 2);
        if (cleaned.length !== state.draft.extraReferenceIds.length) {
          state.draft.extraReferenceIds = cleaned;
          persistDraft();
        }
      }
    } catch (error) {
      if (epoch === state.epoch) toast(error.message);
    }
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    const epoch = state.epoch;
    const ownerId = currentAccountId();
    if (!ownerId || !state.host) return;

    if (state.view === 'works' && state.data.jobs.some(isJobActive)) {
      pollTimer = setTimeout(async () => {
        try {
          const res = await api('/api/sets/jobs');
          if (epoch !== state.epoch || currentAccountId() !== ownerId || !state.host || state.view !== 'works') return;
          state.data.jobs = Array.isArray(res.jobs) ? res.jobs : [];
          updateCredits(res.credits);
          render();
          schedulePoll();
        } catch (error) {
          if (epoch === state.epoch && currentAccountId() === ownerId) toast(error.message);
        }
      }, 1500);
      return;
    }

    if (state.view === 'create' && state.trial && ['queued', 'running'].includes(state.trial.state)) {
      pollTimer = setTimeout(async () => {
        try {
          const res = await api('/api/sets/trial');
          if (epoch !== state.epoch || currentAccountId() !== ownerId || !state.host || state.view !== 'create') return;
          state.trialStatus = { eligible: Boolean(res.eligible), reason: res.reason || '' };
          state.trial = res.trial || null;
          updateCredits(res.credits);
          render();
          schedulePoll();
        } catch (error) {
          if (epoch === state.epoch && currentAccountId() === ownerId) toast(error.message);
        }
      }, 1500);
      return;
    }

    if (state.view !== 'result' || !isJobActive(state.job)) return;
    const id = state.job.id;
    pollTimer = setTimeout(async () => {
      try {
        const value = await api('/api/sets/jobs/' + encodeURIComponent(id));
        if (epoch !== state.epoch || currentAccountId() !== ownerId || !state.host || state.job?.id !== id) return;
        updateCredits(value.credits);
        const wasActive = isJobActive(state.job);
        updateJob(value.job);
        render();
        if (wasActive && !isJobActive(value.job)) {
          refreshAccount().catch(() => {});
        }
        schedulePoll();
      } catch (error) {
        if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
        state.error = error.message;
        render();
      }
    }, 1500);
  }

  async function load({ reloadMaterials = false } = {}) {
    const epoch = ++state.epoch;
    state.checkingAngle = false;
    const ownerId = currentAccountId();
    clearTimeout(pollTimer);
    try {
      const templatesRes = await api('/api/sets/templates');
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      state.data.templates = Array.isArray(templatesRes.templates) ? templatesRes.templates : [];
      state.data.live = templatesRes.live !== false;

      if (reloadMaterials || state.loadedOwner !== ownerId) {
        state.draft = loadDraftFor(ownerId);
        await syncOwnerMaterials(ownerId, epoch);
        if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
        state.loadedOwner = ownerId;
      }
      const visible = visibleSetTemplates(state.data.templates);
      if (!visible.some(t => t.id === state.draft.templateId)) {
        state.draft.templateId = visible[0]?.id || state.data.templates[0]?.id || '';
        persistDraft();
      }

      if (state.view === 'create' && visitedOwner !== ownerId) {
        visitedOwner = ownerId;
        void track(entryTemplate === state.draft.templateId ? 'select' : 'visit', {templateId:state.draft.templateId});
      }
      if (ownerId) {
        const jobsRes = await api('/api/sets/jobs');
        if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
        state.data.jobs = Array.isArray(jobsRes.jobs) ? jobsRes.jobs : [];
        state.trialStatus = { eligible: false, reason: '' };
        state.trial = null;
        updateCredits(jobsRes.credits ?? 999999);
      } else {
        state.data.jobs = [];
        state.data.credits = 999999;
        state.trial = null;
        state.trialStatus = { eligible: false, reason: '' };
      }

      const pending = readPending(ownerId);
      if (pending && ownerId) {
        const existing = state.data.jobs.find(job => job.requestId === pending.requestId);
        if (existing) {
          clearPending(ownerId, pending.requestId);
          state.view = 'result';
          state.jobId = existing.id;
          onOpenJob(existing.id, { replace: true });
        }
      }

      if (state.view === 'result' && state.jobId) {
        if (!ownerId) {
          state.job = null;
          requireAccount('/studio/v2?job=' + encodeURIComponent(state.jobId));
          return;
        }
        const found = state.data.jobs.find(job => job.id === state.jobId);
        if (found) {
          state.job = found;
        } else {
          try {
            const detail = await api('/api/sets/jobs/' + encodeURIComponent(state.jobId));
            if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
            updateJob(detail.job);
            updateCredits(detail.credits);
          } catch {
            if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
            state.job = null;
            state.jobId = '';
            state.view = 'works';
            toast('找不到这套作品，可能属于其他账户。');
            onGoWorks();
          }
        }
      } else {
        state.job = null;
      }

      render();
      schedulePoll();
    } catch (error) {
      if (epoch !== state.epoch || !state.host) return;
      state.host.setAttribute('aria-busy', 'false');
      state.host.innerHTML = `<section class="empty-state"><span class="empty-icon">${icon('alert')}</span><h2>暂时无法读取套图工作台</h2><p>${escape(error.message)}</p>${button('重新读取', 'refresh', 'primary')}</section>`;
    }
  }

  function renderMaterialPicker() {
    openDialog(
      '选择本人照片',
      `<div class="picker-toolbar">
        <p class="picker-hint">照片仅保存在当前账号的浏览器本地存储中方便复用，仅在你点击制作时提交给当前任务。</p>
        ${button(icon('upload') + '上传新照片', 'upload-in-dialog', 'secondary compact', state.busy)}
      </div>
      ${state.library.length
        ? `<div class="material-grid picker-grid">
            ${state.library.map(item => `
              <button type="button" class="material-card selectable" data-action="pick-material" data-id="${escape(item.id)}" aria-pressed="${pickerReferenceId === item.id}">
                <span class="pick-check" aria-hidden="true">${icon('check')}</span>
                <div class="material-thumb"><img src="${escape(item.url)}" alt="${escape(item.name)}"></div>
                <div class="material-card-body">
                  <strong title="${escape(item.name)}">${escape(item.name)}</strong>
                  <span class="source-tag is-sample">已保存 · 可用于创作</span>
                </div>
              </button>`).join('')}
          </div>`
        : `<div class="preview-empty"><p>还没有已保存的本人照，请点击上方按钮上传。</p></div>`}`,
      button('取消', 'close-dialog', 'secondary') + button('使用这张照片', 'use-material', 'primary', !pickerReferenceId),
      'picker-dialog'
    );
  }

  function renderTemplatePicker() {
    openDialog(
      '选择套图模板',
      `<div class="template-picker-grid">${visibleSetTemplates(state.data.templates).map(template => {
        const q = quote(template);
        return `<button type="button" class="template-option" data-action="pick-template" data-id="${escape(template.id)}" aria-pressed="${pickerTemplateId === template.id}">
          <span class="pick-check" aria-hidden="true">${icon('check')}</span>
          <div class="template-mosaic" data-count="${template.shots.length}" aria-label="${escape(template.name)}整套缩略图">
            ${template.shots.map(shot => `<img src="${escape(shot.previewUrl || '')}" alt="${escape(shot.label)}">`).join('')}
          </div>
          <div class="template-option-body">
            <strong>${escape(template.name)}</strong>
            ${template.description ? `<p class="template-option-desc">${escape(template.description)}</p>` : ''}
            <div class="template-option-tags">
              <span class="pill">共 ${q.total} 张</span><span class="pill">${escape(priceHint(template))}</span>
              <span class="pill pill-edit">可生成 ${q.edit} 张主照</span>
              ${q.keep ? `<span class="pill pill-keep">${q.keep} 张保留配图</span>` : ''}
              <span class="pill pill-cost">消耗 ${q.cost} 次</span>
            </div>
          </div>
        </button>`;
      }).join('')}</div>`,
      button('取消', 'close-dialog', 'secondary') + button('使用这套模板', 'use-template', 'primary', !pickerTemplateId),
      'template-dialog'
    );
  }

  function drawPreview() {
    const modeVal = preview.mode || 'result';
    const hasCompare = Boolean(preview.original);
    const switcher = hasCompare
      ? `<div class="viewer-switch" role="group" aria-label="原图与结果切换">
          ${button('生成结果', 'view-mode', 'source-option', false, `data-mode="result" aria-pressed="${modeVal === 'result'}"`)}
          ${button('模板底图', 'view-mode', 'source-option', false, `data-mode="original" aria-pressed="${modeVal === 'original'}"`)}
          ${button('并排对照', 'view-mode', 'source-option desktop-only', false, `data-mode="split" aria-pressed="${modeVal === 'split'}"`)}
        </div>`
      : '';

    const media = hasCompare && modeVal === 'split'
      ? `<div class="viewer-split">
          <figure><figcaption>模板底图</figcaption><img class="viewer-photo" src="${escape(preview.original)}" alt="${escape(preview.label)}参考原图"></figure>
          <figure><figcaption>生成结果</figcaption><img class="viewer-photo" src="${escape(preview.src)}" alt="${escape(preview.label)}生成结果"></figure>
        </div>`
      : `<img class="viewer-photo" src="${escape(modeVal === 'original' && hasCompare ? preview.original : preview.src)}" alt="${escape(preview.label)}${modeVal === 'original' ? '参考原图' : ''}">`;

    const footer = hasCompare
      ? `<span class="viewer-foot-note">模板底图提供构图和场景。请逐张核对生成结果。</span>${button('关闭', 'close-dialog', 'secondary compact')}`
      : `${button('关闭', 'close-dialog', 'secondary compact')}`;

    openDialog(preview.label, switcher + media, footer, 'viewer');
  }

  function angleKey(template, trial) {
    return JSON.stringify([state.epoch, currentAccountId(), template?.id, template?.version, trial,
      currentReference(state)?.id, ...currentExtraReferences(state).map(item => item.id)]);
  }

  async function allowAngles(template, references, trial, approved) {
    const key = angleKey(template, trial);
    if (approved === key) return true;
    const epoch = state.epoch;
    const visible = visibleSetTemplates(state.data.templates);
    state.checkingAngle = true;
    render();
    let warning;
    try {
      warning = await api('/api/sets/pose-check', {
        method: 'POST', signal: AbortSignal.timeout(18000),
        body: JSON.stringify({ templateId: template.id, templateVersion: template.version, references,
          alternatives: visible.filter(t => templateGender(t) === templateGender(template)).map(t => t.id) }),
      });
    } catch (error) {
      if (error.status && error.status < 500) throw error;
      warning = { unavailable: true };
    } finally {
      if (epoch === state.epoch) state.checkingAngle = false;
    }
    if (epoch !== state.epoch) return false;
    const valid = state.host?.isConnected && state.view === 'create' && key === angleKey(currentTemplate(state), trial);
    if (valid && !warning.advice && !warning.unavailable) {
      render();
      return true;
    }
    state.busy = false;
    render();
    if (!valid) return false;
    const candidates = (warning.recommendations || []).map(item =>
      visible.find(t => t.id === item.id && t.version === item.version)).filter(Boolean);
    const photos = [currentReference(state), ...currentExtraReferences(state)];
    const canAdd = photos.length < 3;
    const shot = template.shots.find(s => s.id === warning.shotId);
    const number = template.shots.filter(s => s.role === 'edit').indexOf(shot) + 1;
    const picked = photos[warning.referenceIndex];
    const details = shot && picked ? `
      <div class="pose-pair">
        <figure><img src="${escape(picked.url)}" alt=""><figcaption>本人照</figcaption></figure>
        <figure><img src="${escape(shot.previewUrl)}" alt=""><figcaption>第 ${number} 张主照</figcaption></figure>
      </div>
      <p>${trial && number > 1 ? '解锁后，这张主照也会用到现在的本人照。' : ''}建议${canAdd ? '补' : '换'}一张本人照，${escape(warning.advice)}</p>`
      : '<p>可以返回重试，也可以按当前照片继续。</p>';
    const recommendations = candidates.length ? `<p>角度更接近的套图</p><div class="pose-options">${candidates.map(t =>
      `<button data-action="pose-template" data-id="${escape(t.id)}"><img alt="" src="${escape(t.shots.find(s=>s.role==='edit').previewUrl)}"><span>${escape(t.name)}<small>本地免费 · 换这套</small></span></button>`).join('')}</div>` : '';
    state.angleChoice = { key, trial: false, candidates, canAdd };
    openDialog(warning.unavailable ? '暂时无法检查角度' : '本人照和模板的角度相差较大',
      details + recommendations + '<small>本地开源版免扣次，可直接按当前照片继续制作。</small>',
      button('仍用原照制作', 'pose-continue', 'secondary') +
      (warning.unavailable ? button('返回', 'close-dialog', 'primary') :
        button(canAdd ? '补一张本人照' : '更换本人照', 'pose-photo', 'primary')), 'pose-dialog');
    return false;
  }

  async function startCreation(approved) {
    if (state.busy) return;
    const ownerId = currentAccountId();
    if (!ownerId) {
      requireAccount(location.pathname + location.search);
      return;
    }
    const template = currentTemplate(state);
    const ref = currentReference(state);
    const problem = preparationProblem({
      authenticated: true,
      hasReference: Boolean(ref),
      template,
      credits: state.data.credits,
    });
    if (problem) {
      toast(problem);
      return;
    }

    closeDialog();
    const epoch = state.epoch;
    state.busy = true;
    state.error = '';
    render();

    let requestId = null;
    try {
      const referenceImage = await blobToReferenceDataUrl(ref.blob);
      const extraRefs = typeof currentExtraReferences === 'function' ? currentExtraReferences(state) : [];
      const extraReferenceImages = [];
      for (const extra of extraRefs) {
        extraReferenceImages.push(await blobToReferenceDataUrl(extra.blob));
      }
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;

      const fingerprint = JSON.stringify({
        referenceId: ref.id,
        ...(extraRefs.length ? { extraReferenceIds: extraRefs.map(item => item.id) } : {}),
        templateId: template.id,
        templateVersion: template.version,
        quotedCost: quote(template).cost,
        goal: state.draft.goal.trim().slice(0, 500),
      });
      const previous = readPending(ownerId);
      const samePending = previous && previous.ownerId === ownerId && previous.fingerprint === fingerprint;
      if (!samePending && !await allowAngles(template, [referenceImage, ...extraReferenceImages], false, approved)) return;
      requestId = samePending ? previous.requestId : crypto.randomUUID();

      try {
        writePending(ownerId, {
          ownerId,
          requestId,
          fingerprint,
          phase: 'submitting',
          createdAt: Date.now(),
        });
      } catch {
        throw new Error('浏览器本地存储空间不足或不可用，为避免重复扣次已暂停提交，请清理空间后重试。');
      }

      const payload = buildSetJobRequest({
        requestId,
        template,
        goal: state.draft.goal,
        referenceImage,
        extraReferenceImages,
      });
      const result = await api('/api/sets/jobs', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      clearPending(ownerId, requestId);
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;

      updateCredits(result.credits);
      state.busy = false;
      updateJob(result.job);
      state.jobId = result.job.id;
      state.view = 'result';
      state.sorting = false;
      onOpenJob(result.job.id);
      render();
      schedulePoll();
      refreshAccount().catch(() => {});
    } catch (error) {
      if (requestId && error.status && error.status < 500 && error.code !== 'active_job') {
        clearPending(ownerId, requestId);
      }
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      state.busy = false;
      state.error = error.message;
      if (error.code === 'login_required' || error.status === 401) {
        requireAccount(location.pathname + location.search);
        return;
      }
      if (error.jobId) {
        toast(error.message);
        state.jobId = error.jobId;
        state.view = 'result';
        onOpenJob(error.jobId);
        await load();
        return;
      }
      if (error.code === 'quote_changed') {
        await load();
        toast(error.message);
        return;
      }
      render();
      toast(error.message);
    }
  }

  async function startTrial(approved) {
    if (state.busy) return;
    const ownerId = currentAccountId();
    if (!ownerId) {
      requireAccount(location.pathname + location.search);
      return;
    }
    const template = currentTemplate(state);
    const ref = currentReference(state);
    if (!ref) {
      toast('请先上传或选择一张清晰的本人照片。');
      return;
    }
    if (!template) {
      toast('请先选择一套套图模板。');
      return;
    }
    closeDialog();
    const epoch = state.epoch;
    state.busy = true;
    state.error = '';
    render();
    try {
      const referenceImage = await blobToReferenceDataUrl(ref.blob);
      const extraReferenceImages = [];
      for (const extra of currentExtraReferences(state)) {
        extraReferenceImages.push(await blobToReferenceDataUrl(extra.blob));
      }
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      if (!await allowAngles(template, [referenceImage, ...extraReferenceImages], true, approved)) return;
      void track('upload');
      const payload = buildSetTrialRequest({
        requestId: crypto.randomUUID(),
        template,
        goal: state.draft.goal,
        referenceImage,
        extraReferenceImages,
      });
      const result = await api('/api/sets/trial', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      state.busy = false;
      state.trial = result.trial || null;
      if (state.trial?.id && !result.reused) {
        try { localStorage.setItem('chujian-trial-ref:' + ownerId + ':' + state.trial.id, ref.id); } catch {}
      }
      state.trialStatus = { eligible: false, reason: 'already_used' };
      updateCredits(result.credits);
      render();
      focusTrial();
      schedulePoll();
    } catch (error) {
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      state.busy = false;
      state.error = error.message;
      render();
      toast(error.message);
    }
  }

  async function unlockTrial() {
    if (state.busy || !state.trial) return;
    const ownerId = currentAccountId();
    if (!ownerId) {
      requireAccount(location.pathname + location.search);
      return;
    }
    if (state.data.credits < Number(state.trial.unlockCost || 0)) {
      await load();
      return;
    }
    const epoch = state.epoch;
    state.busy = true;
    state.error = '';
    render();
    try {
      const result = await api('/api/sets/trial/' + encodeURIComponent(state.trial.id) + '/unlock', {
        method: 'POST',
        body: JSON.stringify({ requestId: crypto.randomUUID(), confirmed: true, orderId: state.trial.checkout?.paidOrderId }),
      });
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      state.busy = false;
      updateCredits(result.credits);
      state.trial = { ...state.trial, state: 'unlocked', convertedJobId: result.job.id };
      updateJob(result.job);
      state.jobId = result.job.id;
      state.view = 'result';
      state.sorting = false;
      onOpenJob(result.job.id);
      render();
      schedulePoll();
      refreshAccount().catch(() => {});
    } catch (error) {
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      state.busy = false;
      if (error.code === 'insufficient_credits' || error.status === 402) {
        await load();
        toast(error.message);
        return;
      }
      state.error = error.message;
      render();
      toast(error.message);
    }
  }

  async function saveSelection(order, selected) {
    if (!state.job || state.busy || isJobActive(state.job)) return;
    const job = state.job;
    const epoch = state.epoch;
    const ownerId = currentAccountId();
    state.busy = true;
    render();
    try {
      const result = await api('/api/sets/jobs/' + encodeURIComponent(job.id) + '/selection', {
        method: 'PATCH',
        body: JSON.stringify({ revision: job.revision, order, selected }),
      });
      if (epoch !== state.epoch || currentAccountId() !== ownerId || state.job?.id !== job.id) return;
      updateJob(result.job);
      updateCredits(result.credits);
    } catch (error) {
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      toast(error.message);
      try {
        const latest = await api('/api/sets/jobs/' + encodeURIComponent(job.id));
        if (epoch === state.epoch && currentAccountId() === ownerId && state.job?.id === job.id) {
          updateJob(latest.job);
        }
      } catch {
        if (epoch === state.epoch && currentAccountId() === ownerId) {
          state.error = '保存结果待确认，请重新读取作品，系统不会重新扣次。';
        }
      }
    } finally {
      if (epoch === state.epoch && currentAccountId() === ownerId) {
        state.busy = false;
        render();
      }
    }
  }

  async function downloadSelected() {
    if (!state.job || state.downloading) return;
    const job = state.job;
    const epoch = state.epoch;
    const ownerId = currentAccountId();
    state.downloading = true;
    render();
    try {
      const response = await fetch('/api/sets/jobs/' + encodeURIComponent(job.id) + '/download', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) {
        let msg = '下载未完成，请稍后重试。';
        try {
          const value = await response.json();
          if (value?.error) msg = value.error;
        } catch {}
        throw new Error(msg);
      }
      const blob = await response.blob();
      if (epoch !== state.epoch || currentAccountId() !== ownerId) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${job.template?.name || '初见套图'}.zip`;
      document.body.append(link);
      link.click();
      void track('download',{jobId:job.id});
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast('ZIP 已开始下载，请查看浏览器下载列表。');
    } catch (error) {
      if (epoch === state.epoch && currentAccountId() === ownerId) toast(error.message);
    } finally {
      if (epoch === state.epoch && currentAccountId() === ownerId) {
        state.downloading = false;
        render();
      }
    }
  }

  async function savePhoto(id) {
    const job=state.job, epoch=state.epoch, owner=currentAccountId();
    const slot=job?.slots.find(s=>s.id===id && s.state==='ready');
    if(!slot || !owner || state.downloading) return;
    state.downloading=true;
    try {
      const response=await fetch(slot.imageUrl,{credentials:'same-origin',cache:'no-store'});
      if(!response.ok) throw Error('照片暂不可用，请刷新后重试。');
      const blob=await response.blob();
      const ext={'image/jpeg':'jpg','image/webp':'webp','image/png':'png'}[blob.type];
      if(!ext || !blob.size) throw Error('照片文件不完整，请刷新后再保存。');
      if(epoch!==state.epoch || owner!==currentAccountId() || state.job?.id!==job.id) return;
      const link=document.createElement('a');
      link.href=URL.createObjectURL(blob);
      link.download=(slot.label.startsWith(job.template.name) ? slot.label : job.template.name+'-'+slot.label)+'.'+ext;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
      void track('download',{jobId:job.id});
      toast('已请求下载。手机也可以点开大图后长按保存。');
    } finally { state.downloading=false; }
  }

  function showMyComparison() {
    const t=state.trial;
    const job=state.data.jobs.find(j=>j.id===t?.convertedJobId);
    if (!t?.previewUrl || !state.trialSource || job?.state!=='completed' || job.removalPending) return;
    const cards=[['本人原照',state.trialSource],['首张试看',t.previewUrl],
      ...job.slots.filter(s=>s.state==='ready').map(s=>[s.role==='keep'?'配图':s.label,s.imageUrl])];
    openDialog('我的照片对比','<div class="comparison-photos">'+cards.map(([label,url])=>
      `<figure><img src="${escape(url)}" alt="${escape(label)}"><figcaption>${escape(label)}</figcaption></figure>`
    ).join('')+'</div><p>仅当前账户可见。原照来自这个浏览器保存的本次上传。</p>',button('关闭','close-dialog'));
  }

  function confirmRemoval(kind){
    if(state.busy || state.downloading) return;
    const item=kind==='trial'?state.trial:state.job;
    if(!item?.id) return;
    const trial=kind==='trial';
    openDialog(trial?'删除本次试看照片？':'删除这套作品？',
      '<p>'+(trial?'本人照、试看和首张原图将从本站服务器删除，之后无法解锁，也不会恢复免费资格。':
        '将删除本套的服务器原照、成片和关联的试看，之后无法找回，不退回已用次数。')+
      '</p><p>订单、计次记录、独立视频和本机文件会保留。浏览器内的原照请另到「作品与素材」的「套图本人照」删除。</p>',
      button('取消','close-dialog')+button('确认删除','confirm-removal','secondary danger-link',false,
        `data-id="${escape(item.id)}" data-kind="${kind}"`));
  }

  async function removeMedia(kind,id) {
    const owner=currentAccountId(),epoch=state.epoch;
    if(!owner || state.busy || state.downloading || !id || id!==(kind==='trial'?state.trial:state.job)?.id) return;
    closeDialog();
    state.busy=true;
    render();
    try {
      await api('/api/sets/'+kind+'/'+encodeURIComponent(id)+'/remove',{method:'POST',body:JSON.stringify({confirmed:true})});
      if(epoch!==state.epoch || currentAccountId()!==owner) return;
      const trial=state.trial;
      if(trial && (kind==='trial'||trial.convertedJobId===id)) {
        try {localStorage.removeItem('chujian-trial-ref:'+owner+':'+trial.id);}catch{}
        state.trial=null;
        state.trialSource='';
      }
      state.error='';
      state.busy=false;
      if(kind==='jobs'){
        state.data.jobs=state.data.jobs.filter(j=>j.id!==id);
        state.job=null;
        state.jobId='';
        state.view='works';
        onGoWorks();
      }
      render();
      await load();
      toast('本次服务器照片已删除。浏览器素材仍可单独管理。');
    } catch(error) {
      if(epoch!==state.epoch || currentAccountId()!==owner) return;
      state.busy=false;
      await load();
      toast(error.message);
    }
  }

  async function handleAction(target) {
    const action = target.dataset.action;
    const id = target.dataset.id;
    if (action === 'close-dialog') closeDialog();
    else if (action.startsWith('pose-') && dialog?.open && state.angleChoice) {
      const { key, trial, candidates, canAdd } = state.angleChoice;
      closeDialog();
      if (state.busy || key !== angleKey(currentTemplate(state), trial)) return toast('选择已变化，请重新检查角度。');
      if (action === 'pose-continue') return trial ? startTrial(key) : startCreation(key);
      if (action === 'pose-photo') {
        uploadMode = canAdd ? 'extra' : 'primary';
        photoInput?.click();
      } else if (action === 'pose-template' && candidates.some(t => t.id === id)) {
        state.home = false;
        pickerTemplateId = id;
        await handleAction({ dataset: { action: 'use-template' } });
        window.scrollTo(0, 0);
      }
    }
    else if (action === 'save-photo') await savePhoto(id);
    else if (action === 'my-comparison') showMyComparison();
    else if (action === 'remove-trial') confirmRemoval('trial');
    else if (action === 'remove-job') confirmRemoval('jobs');
    else if (action === 'confirm-removal') await removeMedia(target.dataset.kind,id);
    else if (action === 'trial-feedback' && state.trial?.state==='ready') {
      const trial=state.trial;
      const panel=target.closest('details');
      for(const b of panel.querySelectorAll('button')) b.disabled=true;
      try {
        await api('/api/sets/trial/'+encodeURIComponent(trial.id)+'/feedback',{method:'POST',body:JSON.stringify({reason:id})});
        if (trial===state.trial) {
          trial.feedbackReceived=true;
          render();
        }
      } finally { for(const b of panel.querySelectorAll('button')) b.disabled=false; }
    }
    else if (action === 'scenario' || action === 'browse-themes' || action === 'home-themes') {
      if (action === 'scenario') state.scene = id;
      if (action === 'browse-themes') state.scene='all';
      if (state.home || action==='home-themes') {
        const url = new URL(location.href);
        url.searchParams.delete('template');
        url.searchParams.set('scene',state.scene);
        history.replaceState({},'',url);
      }
      if (action === 'home-themes') state.home = true;
      render();
      state.host.querySelector('#profileThemes')?.scrollIntoView({block:'start'});
    } else if (action === 'start-theme' || action === 'choose-theme') {
      const templateId = id || currentTemplate(state)?.id;
      if (!templateId) return;
      state.home = false;
      state.draft.templateId = templateId;
      persistDraft();
      onSelectTemplate(templateId);
      void track('select',{templateId});
      render();
      window.scrollTo(0,0);
    } else if (action === 'preview-feed' && state.job) {
      const selected = state.job.slots.filter(s=>s.selected && s.state==='ready');
      openDialog('朋友圈排列预览','<div class="profile-feed">'+selected.map(s=>'<img alt="'+escape(s.label)+'" src="'+escape(s.imageUrl)+'">').join('')+'</div><p>按当前选择顺序模拟方形缩略图，仅供参考。</p>',button('关闭','close-dialog'));
    } else if (action === 'report-use' && state.job) {
      const ok = await track('usage',{jobId:state.job.id, usage:id});
      toast(ok ? '已记录你的反馈，谢谢。' : '反馈未保存，请稍后重试。');
    }
    else if (action === 'switch-single') onSwitchToSingle();
    else if (action === 'open-config') onOpenConfig();
    else if (action === 'open-shop') onOpenConfig();
    else if (action === 'go-create') {
      state.job = null;
      state.jobId = '';
      state.view = 'create';
      onGoCreate();
      await load();
    } else if (action === 'go-works') {
      state.job = null;
      state.jobId = '';
      state.view = 'works';
      onGoWorks();
      await load();
    } else if (action === 'open-job' && id) {
      state.jobId = id;
      state.view = 'result';
      state.sorting = false;
      onOpenJob(id);
      await load();
    } else if (action === 'refresh') {
      state.error = '';
      await load();
    } else if (action === 'upload' || action === 'upload-in-dialog' || action === 'upload-extra') {
      if (!currentAccountId()) {
        requireAccount(location.pathname + location.search);
        return;
      }
      uploadFromDialog = action === 'upload-in-dialog';
      uploadMode = action === 'upload-extra' ? 'extra' : 'primary';
      photoInput?.click();
    } else if (action === 'remove-extra-ref' && id) {
      state.draft.extraReferenceIds = (state.draft.extraReferenceIds || []).filter(itemId => itemId !== id);
      persistDraft();
      render();
    } else if (action === 'materials') {
      pickerReferenceId = state.draft.referenceId || state.library[0]?.id || null;
      renderMaterialPicker();
    } else if (action === 'pick-material') {
      pickerReferenceId = id;
      renderMaterialPicker();
    } else if (action === 'use-material') {
      state.draft.referenceId = pickerReferenceId;
      void track('upload');
      state.error = '';
      persistDraft();
      closeDialog();
      render();
    } else if (action === 'asset-use') {
      state.draft.referenceId = id;
      persistDraft();
      state.view = 'create';
      state.job = null;
      state.jobId = '';
      onGoCreate();
      await load();
    } else if (action === 'asset-delete') {
      if (!state.library.some(x=>x.id===id)) return;
      openDialog('删除本机照片？','<p>只删除当前浏览器中的这张本人照。已上传的照片和作品仍会保留。</p>',
        button('取消','close-dialog')+button('确认删除','confirm-asset-delete','secondary danger-link',false,'data-id="'+escape(id)+'"'));
    } else if (action === 'confirm-asset-delete') {
      const ownerId = currentAccountId();
      if (!ownerId || ownerId!==state.ownerId || !state.library.some(x=>x.id===id)) return;
      closeDialog();
      await deleteReferenceMaterial(ownerId, id);
      if (ownerId!==currentAccountId()) return;
      const removed = state.library.find(item => item.id === id);
      if (removed?.url) URL.revokeObjectURL(removed.url);
      state.library = state.library.filter(item => item.id !== id);
      if (state.draft.referenceId === id) {
        state.draft.referenceId = state.library.at(-1)?.id || null;
        persistDraft();
      }
      if (Array.isArray(state.draft.extraReferenceIds) && state.draft.extraReferenceIds.includes(id)) {
        state.draft.extraReferenceIds = state.draft.extraReferenceIds.filter(itemId => itemId !== id);
        persistDraft();
      }
      render();
      toast('已从当前账号的浏览器素材中移除该照片。');
    } else if (action === 'preview-reference') {
      const ref = currentReference(state);
      if (ref) {
        preview = { src: ref.url, label: ref.name || '本人照片' };
        drawPreview();
      }
    } else if (action === 'preview-asset') {
      preview = { src: target.dataset.url, label: target.dataset.label || '本人照片' };
      drawPreview();
    } else if (action === 'filter-gender') {
      state.genderFilter = id || 'all';
      const matching = visibleSetTemplates(state.data.templates).filter(t => state.genderFilter === 'all' || templateGender(t) === state.genderFilter);
      if (matching.length && !matching.some(t => t.id === state.draft.templateId)) {
        state.draft.templateId = (state.home && state.scene==='profile' ? matching.find(t=>quote(t).edit===2) : null)?.id || matching[0].id;
        persistDraft();
        if (!state.home) onSelectTemplate(state.draft.templateId);
      }
      render();
      if (state.home) state.host.querySelector('#profileThemes')?.scrollIntoView({block:'start'});
    } else if (action === 'quick-template') {
      void track('select',{templateId:id});
      state.draft.templateId = id;
      state.error = '';
      persistDraft();
      onSelectTemplate(id);
      render();
    } else if (action === 'random-goal') {
      const isFemale = state.genderFilter === 'female' || (state.genderFilter === 'all' && !/^male-/.test(state.draft.templateId || ''));
      const pool = isFemale
        ? [
            '保留原本五官和自然妆感，拒绝过度磨皮和大眼瘦脸',
            '午后柔和窗光，皮肤通透但保留真实肌理，像闺蜜随手拍',
            '轻盈自然的微笑，发丝松弛有空气感，适合发朋友圈',
            '保留本人刘海与脸型特点，氛围温柔高级，不假面不变脸',
            '暖调胶片质感，光线打在脸颊一侧，眼神放松不刻意摆拍',
            '户外树影斑驳的自然光，整体清新松弛有呼吸感',
            '素颜淡妆质感，神态安静舒服，一眼认出是自己',
          ]
        : [
            '保留黑框眼镜，笑得松弛自然一点，不要过度磨皮',
            '保留原本肤质、眉毛和发际线，像朋友拿手机随手拍的质感',
            '自然侧光，眼神轻松看镜头，不要影楼摆拍感',
            '保留下颌线和自然肤色，轻微微笑，适合发相亲或朋友圈',
            '短发轮廓贴近本人，肩膀放松，整体干净利落有松弛感',
            '室内暖光环境，自然舒服不僵硬，像周末喝咖啡随手抓拍',
            '户外自然漫射光，表情淡定真实，一眼就能认出是本人',
          ];
      state.draft.goal = pool[state.moodIndex % pool.length];
      state.moodIndex += 1;
      persistDraft();
      render();
    } else if (action === 'templates') {
      pickerTemplateId = currentTemplate(state)?.id || null;
      renderTemplatePicker();
    } else if (action === 'pick-template') {
      pickerTemplateId = id;
      renderTemplatePicker();
    } else if (action === 'use-template') {
      state.draft.templateId = pickerTemplateId;
      state.error = '';
      persistDraft();
      onSelectTemplate(pickerTemplateId);
      void track('select',{templateId:pickerTemplateId});
      closeDialog();
      render();
    } else if (action === 'preview-template') {
      const shot = currentTemplate(state)?.shots.find(item => item.id === id);
      if (shot?.previewUrl) {
        preview = { src: shot.previewUrl, label: `${shot.label} · 模板原图` };
        drawPreview();
      }
    } else if (action === 'animate') {
      const slot = state.job?.slots.find(item => item.id === id && item.state === 'ready' && item.role === 'edit');
      if (slot && typeof onAnimate === 'function') {
        onAnimate({
          kind: 'set_slot',
          jobId: state.job.id,
          slotId: slot.id,
          previewUrl: slot.imageUrl,
          label: `${state.job.template?.name || '套图'} · ${slot.label}`,
        });
      }
    } else if (action === 'preview-result' || action === 'compare') {
      const slot = state.job?.slots.find(item => item.id === id && item.state === 'ready');
      if (slot) {
        preview = {
          src: slot.imageUrl,
          label: slot.label,
          original: slot.role === 'edit' ? slot.sourceUrl : null,
          mode: action === 'compare' ? (window.innerWidth > 760 ? 'split' : 'original') : 'result',
        };
        drawPreview();
      }
    } else if (action === 'view-mode' && preview) {
      preview.mode = target.dataset.mode;
      drawPreview();
    } else if (action === 'preview-trial' && state.trial?.previewUrl) {
      preview = { src: state.trial.previewUrl, label: `${state.trial.template?.name || '套图'} · 试看预览（含水印）` };
      drawPreview();
    } else if (action === 'create-trial') await startTrial();
    else if (action === 'unlock-trial') await unlockTrial();
    else if (action === 'create') await startCreation();
    else if (action === 'toggle-sort') {
      state.sorting = !state.sorting;
      render();
    } else if (action === 'move') {
      const job = state.job;
      if (!job) return;
      const ids = job.slots.map(slot => slot.id);
      const index = ids.indexOf(id);
      const targetIdx = index + Number(target.dataset.direction);
      if (targetIdx < 0 || targetIdx >= ids.length) return;
      await saveSelection(
        reordered(ids, id, ids[targetIdx]),
        job.slots.filter(slot => slot.selected && slot.state === 'ready').map(slot => slot.id)
      );
    } else if (action === 'select-all') {
      const job = state.job;
      const ready = job.slots.filter(slot => slot.state === 'ready');
      const all = ready.every(slot => slot.selected);
      await saveSelection(job.slots.map(slot => slot.id), all ? [] : ready.map(slot => slot.id));
    } else if (action === 'download') await downloadSelected();
  }

  function bindHost(host) {
    host.addEventListener('click', async event => {
      for (const detail of host.querySelectorAll('.records[open]')) {
        if (!detail.contains(event.target)) detail.open = false;
      }
      const target = event.target.closest('[data-action]');
      if (!target || target.disabled) return;
      event.stopPropagation();
      try {
        await handleAction(target);
      } catch (error) {
        toast(error.message || '操作未完成，请稍后重试。');
      }
    });

    host.addEventListener('input', event => {
      if (event.target.id === 'setsGoal') {
        state.draft.goal = event.target.value;
        persistDraft();
      }
    });

    host.addEventListener('change', async event => {
      const slotId = event.target.dataset.select;
      if (slotId && state.job) {
        const selected = new Set(state.job.slots.filter(slot => slot.state === 'ready' && slot.selected).map(slot => slot.id));
        if (event.target.checked) selected.add(slotId);
        else selected.delete(slotId);
        await saveSelection(state.job.slots.map(slot => slot.id), [...selected]);
        host.querySelector(`[data-select="${slotId}"]`)?.focus({ preventScroll: true });
      }
    });

    host.addEventListener('dragstart', event => {
      const card = event.target.closest('[data-slot]');
      if (!state.sorting || state.busy || !card) {
        event.preventDefault();
        return;
      }
      dragging = card.dataset.slot;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', dragging);
    });

    host.addEventListener('dragover', event => {
      const card = event.target.closest('[data-slot]');
      if (dragging && card) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        card.classList.add('drag-over');
      }
    });

    host.addEventListener('dragleave', event => {
      event.target.closest('[data-slot]')?.classList.remove('drag-over');
    });

    host.addEventListener('drop', async event => {
      const card = event.target.closest('[data-slot]');
      if (!dragging || !card || !state.job) return;
      event.preventDefault();
      const order = reordered(state.job.slots.map(slot => slot.id), dragging, card.dataset.slot);
      dragging = null;
      await saveSelection(
        order,
        state.job.slots.filter(slot => slot.state === 'ready' && slot.selected).map(slot => slot.id)
      );
    });

    host.addEventListener('dragend', () => {
      dragging = null;
      host.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
    });
  }

  dialog?.addEventListener('cancel', () => { state.angleChoice = null; });
  dialog?.addEventListener('click', async event => {
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        closeDialog();
      }
      return;
    }
    const target = event.target.closest('[data-action]');
    if (!target || target.disabled) return;
    event.stopPropagation();
    try {
      await handleAction(target);
    } catch (error) {
      toast(error.message || '操作未完成，请稍后重试。');
    }
  });

  photoInput?.addEventListener('change', async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const ownerId = currentAccountId();
    if (!file || !ownerId) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      toast('请选择 10MB 以内的 JPG、PNG 或 WebP 照片。');
      return;
    }
    const epoch = state.epoch;
    const objectUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = objectUrl;
      await image.decode();
      if (epoch !== state.epoch || currentAccountId() !== ownerId) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      if (Math.min(image.naturalWidth, image.naturalHeight) < 256) {
        throw new Error('照片分辨率过小，请选择短边至少 256 像素的清晰本人照。');
      }
      const record = await saveReferenceMaterial(ownerId, file);
      if (epoch !== state.epoch || currentAccountId() !== ownerId) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      state.library.push({ ...record, url: objectUrl });
      if (state.view === 'create') void track('upload');
      if (uploadMode === 'extra' && state.draft.referenceId) {
        const currentExtras = Array.isArray(state.draft.extraReferenceIds) ? state.draft.extraReferenceIds : [];
        state.draft.extraReferenceIds = [...currentExtras.filter(id => id !== record.id && id !== state.draft.referenceId), record.id].slice(0, 2);
      } else {
        state.draft.referenceId = record.id;
        state.draft.extraReferenceIds = (state.draft.extraReferenceIds || []).filter(id => id !== record.id);
      }
      uploadMode = 'primary';
      state.error = '';
      persistDraft();
      if (uploadFromDialog && dialog?.open) {
        pickerReferenceId = record.id;
        renderMaterialPicker();
      } else {
        render();
      }
      toast('本人照片已就绪。');
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      if (epoch === state.epoch && currentAccountId() === ownerId) {
        toast(error.message || '照片无法读取，请更换清晰图片重试。');
      }
    }
  });

  function clearPrivateWorkspaceState() {
    clearTimeout(pollTimer);
    state.epoch += 1;
    closeDialog();
    revokeLibraryUrls();
    state.job = null;
    state.jobId = '';
    state.trial = null;
    state.trialSource = '';
    state.trialStatus = { eligible: false, reason: '' };
    state.data.jobs = [];
    state.data.credits = 0;
    state.busy = false;
    state.checkingAngle = false;
    state.downloading = false;
    state.sorting = false;
    state.error = '';
    state.loadedOwner = null;
    state.draft = { referenceId: null, extraReferenceIds: [], templateId: state.data.templates[0]?.id || '', goal: '' };
    pickerReferenceId = null;
    pickerTemplateId = null;
    dragging = null;
    if (photoInput) photoInput.value = '';
  }

  return {
    mount(host, { view = 'create', jobId = '' } = {}) {
      state.account = getAccount();
      state.ownerId = currentAccountId();
      if (Number.isSafeInteger(state.account?.credits)) state.data.credits = state.account.credits;
      state.view = view;
      state.jobId = jobId || '';
      if (state.host !== host) {
        state.host = host;
        if (host && !host.dataset.setsBound) {
          host.dataset.setsBound = '1';
          bindHost(host);
        }
      }
      render();
      void load();
    },
    unmount() {
      observer?.disconnect();
      clearTimeout(pollTimer);
      state.host = null;
    },
    syncCredits(credits) {
      if (Number.isSafeInteger(credits)) {
        const changed = credits !== state.data.credits;
        state.data.credits = credits;
        if (changed && state.host && state.view === 'create' && !state.busy) void load();
        else if (state.host) render();
      }
    },
    reload() {
      if (state.host && !state.busy) void load();
    },
    reset() {
      observer?.disconnect();
      state.account = getAccount();
      state.ownerId = currentAccountId();
      clearPrivateWorkspaceState();
      state.host = null;
    },
  };
}
