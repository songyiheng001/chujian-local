import { quote, preparationProblem, visibleSetTemplates } from './sets-model.mjs';
export { visibleSetTemplates };

export const escape = value =>
  String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const paths = {
  photo: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m3 16 5-5 4 4 4-6 5 7"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  folder: '<path d="M3 7V5a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  grip: '<path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" stroke-width="2.6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8.5h.01"/>',
  alert: '<path d="M12 9v4m0 4h.01"/><path d="M10.3 3.9 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  compare: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  sliders: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="var(--bg)"/><circle cx="15" cy="12" r="2" fill="var(--bg)"/><circle cx="11" cy="18" r="2" fill="var(--bg)"/>',
  swap: '<path d="M7 16V4m0 0-3 3m3-3 3 3M17 8v12m0 0-3-3m3 3 3-3"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14"/>',
};

export const icon = name =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.photo}</svg>`;

export const button = (label, action, kind = 'secondary', off = false, attrs = '') =>
  `<button type="button" class="btn ${kind}" data-action="${action}" ${off ? 'disabled' : ''} ${attrs}>${label}</button>`;

export const templateGender = tpl => (/^male-/.test(tpl?.id || '') ? 'male' : 'female');

export const currentTemplate = state => {
  const pool = visibleSetTemplates(state.data.templates);
  const effective = pool.length ? pool : state.data.templates;
  const selected=effective.find(item => item.id === state.draft.templateId);
  if(state.home && state.scene==='profile' && (!state.trial?.previewUrl || state.trial.state==='unlocked')){
    const gender=state.genderFilter || 'all';
    const doubles=effective.filter(t=>quote(t).edit===2 && (gender==='all'||templateGender(t)===gender));
    if(doubles.length && !doubles.includes(selected)) return doubles[0];
  }
  return selected || effective[0] || null;
};

export const currentReference = state =>
  state.library.find(item => item.id === state.draft.referenceId) || null;

export const currentExtraReferences = state => {
  const mainId = state.draft?.referenceId || null;
  const ids = Array.isArray(state.draft?.extraReferenceIds) ? state.draft.extraReferenceIds : [];
  const seen = new Set(mainId ? [mainId] : []);
  const list = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    const found = state.library.find(item => item.id === id);
    if (found) {
      seen.add(id);
      list.push(found);
      if (list.length >= 2) break;
    }
  }
  return list;
};

const photo = (url, label, cls = '') =>
  `<img class="${cls}" src="${escape(url)}" alt="${escape(label)}" loading="eager">`;

const route = (label, path, cls = '') =>
  `<a class="btn ${cls}" data-route href="${path}">${label}</a>`;

export const isJobActive = job => Boolean(job && ['queued', 'running'].includes(job.state));

export const statusLabel = job =>
  ({
    queued: '排队中',
    running: '正在制作',
    completed: '已完成',
    partial: '部分完成',
    failed: '未完成',
    unknown: '结果待核实',
  }[job?.state] || '已保存');

export const statusClass = state =>
  state === 'partial' || state === 'unknown'
    ? 'warning'
    : state === 'failed'
      ? 'bad'
      : state === 'queued' || state === 'running'
        ? 'running'
        : '';

function referenceGuideCard() {
  return `
    <div class="ref-guide" aria-label="好原图与废原图参考">
      <div class="ref-guide-col is-good">
        <span class="ref-guide-badge">✓ 好原图</span>
        <p>自然光正面或微侧、双眼清晰睁开、无遮挡</p>
      </div>
      <div class="ref-guide-col is-bad">
        <span class="ref-guide-badge">✕ 废原图</span>
        <p>戴墨镜/口罩、逆光死黑、糊图或强美颜滤镜</p>
      </div>
    </div>`;
}

function referenceControl(state) {
  const item = currentReference(state);
  const extras = currentExtraReferences(state);
  if (!item) {
    return `
      <div class="source-card is-empty">
        <div class="source-empty" aria-hidden="true">${icon('user')}</div>
        <div class="source-body">
          <strong class="source-title">尚未选择本人照片</strong>
          <p class="source-desc">上传 1–3 张清晰的本人照。建议先传正脸，再补向左、向右微转头的照片，方便按镜头匹配角度。</p>
          <div class="source-btn-row">
            ${button(icon('upload') + '上传本人照片', 'upload', 'secondary compact', state.busy)}
            ${state.library.length ? button(icon('folder') + `从已存选择 (${state.library.length})`, 'materials', 'quiet compact', state.busy) : ''}
          </div>
        </div>
      </div>
      ${referenceGuideCard()}`;
  }
  const extraSlotsHtml = `
    <div class="extra-refs-box">
      <div class="extra-refs-head">
        <span>补充角度照 <small>（选填，已选 ${1 + extras.length}/3 张，建议补微侧脸照）</small></span>
      </div>
      <div class="extra-refs-row">
        ${extras.map(extra => `
          <div class="extra-ref-chip">
            <button type="button" class="extra-ref-thumb" data-action="preview-asset" data-url="${escape(extra.url)}" data-label="${escape(extra.name || '补充本人照')}" aria-label="查看补充照片">
              ${photo(extra.url, extra.name || '补充本人照')}
            </button>
            <button type="button" class="extra-ref-remove" data-action="remove-extra-ref" data-id="${escape(extra.id)}" aria-label="移除这张补充照" ${state.busy ? 'disabled' : ''}>×</button>
          </div>`).join('')}
        ${extras.length < 2 ? `<button type="button" class="extra-ref-add" data-action="upload-extra" ${state.busy ? 'disabled' : ''}>${icon('plus')}<span>补充 1 张</span></button>` : ''}
      </div>
    </div>`;
  return `
    <div class="source-card is-ready">
      <button type="button" class="source-thumb" data-action="preview-reference" aria-label="放大查看本人照片">
        ${photo(item.url, item.name)}
      </button>
      <div class="source-body">
        <strong class="source-title" title="${escape(item.name)}">${escape(item.name)}</strong>
        <span class="source-tag is-sample">本人照已就绪</span>
        <div class="source-btn-row">
          ${button('上传新图', 'upload', 'secondary compact', state.busy)}
          ${state.library.length > 1 ? button('更换', 'materials', 'quiet compact', state.busy) : ''}
        </div>
      </div>
    </div>
    ${extraSlotsHtml}
    ${referenceGuideCard()}`;
}

function guidance(t) {
  return t.description || '先看清脸，再挑一张有动作的照片。';
}
export function priceHint(t) {
  const q = quote(t);
  return `本地免费 · 生成 ${q.edit} 张`;
}

// 只登记完成公开授权且能复核原照、实际水印试看、同次完整成片的案例。未登记时不展示。
const approvedExamples = [];
function approvedCases(examples) {
  return examples.filter(c=>c?.publicConsent===true && c.verifiedOutput===true &&
    Array.isArray(c.results) && c.results.length>=1 && c.results.length<=9 &&
    [c.before,c.preview,...c.results].every(src=>typeof src==='string' && /^\/assets\/cases\/[a-z0-9-]+\.(?:jpg|webp|png)$/.test(src)));
}

export function publicCaseFiles() {
  return approvedCases(approvedExamples).flatMap(c=>[c.before,c.preview,...c.results]);
}

export function caseGallery(examples=approvedExamples) {
  const approved=approvedCases(examples);
  if (!approved.length) return '';
  return `<section class="set-cases"><h2>从本人近照到整套成片</h2>${approved.map(c=>`<article>
    ${[c.before,c.preview,...c.results].map((src,i)=>{
      const label=i===0?'本人原照':i===1?'首张试看':'AI 成片 '+(i-1);
      return `<button type="button" data-action="preview-asset" data-url="${escape(src)}" data-label="${label}">${photo(src,label)}${label}</button>`;
    }).join('')}</article>`).join('')}</section>`;
}

function trialFeedback(trial,busy) {
  if(trial.feedbackReceived) return '<p class="profile-sub" role="status">谢谢反馈，稍后仍可解锁。</p>';
  return `<details class="set-feedback"><summary>暂时不解锁？可以告诉我们原因</summary>
    <p>自愿单选，不影响试看和后续解锁。</p><div class="profile-actions">
    ${[['likeness','不像我'],['artificial','不自然'],['price','价格有点高'],['style','风格不合适'],['privacy','担心隐私'],['later','暂时不需要']]
      .map(([key,label])=>button(label,'trial-feedback','secondary compact',busy,'data-id="'+key+'"')).join('')}</div></details>`;
}

const privacyNotice=`<details class="set-privacy"><summary>照片存在哪里？怎么删除？</summary>
  <p>本程序完全运行在你的电脑本地，本人照保存在当前浏览器与本地 data 文件夹中，仅在点击生成时直接发送到你配置的生图接口，不经过任何第三方中转服务器。</p>
  <p>可随时在「作品与素材」中删除已保存的本人照或套图作品，也可直接清理程序目录下的 data 文件夹。</p></details>`;

function invitation(state, list, template) {
  if (!template || !list.length) return '';
  const group = state.genderFilter || 'all';
  const choices = list.filter(t => group === 'all' || templateGender(t) === group);
  const doubles=choices.filter(t=>quote(t).edit===2);
  const starter=state.scene==='profile' && doubles.length>0;
  const shown=starter ? doubles : choices;
  const portraits = template.shots.filter(s => s.role === 'edit');
  const double = quote(template).edit === 2;
  const eligible = !state.account.authenticated || state.trialStatus?.eligible;
  return `<section class="profile-home">
    ${state.scene==='intro' ? '<div class="profile-copy"><h1>介绍人要近照，怎么选？</h1><p>先挑一张最近的自然正脸，再补一张看得出身形的日常照。需要实拍时，直接用本人的近期原片。</p></div>' : `<div class="profile-lead"><div class="profile-copy">
      <h1>${state.scene==='feed' ? '把周末的好状态，<br>放进朋友圈。' : '让别人第一眼，<br>就看到更好的你。'}</h1>
      <p>${state.scene==='feed' ? '先选一张喜欢的近景，再放一张有动作的日常照。做好后可以预览朋友圈排列。' : '交友主页的第一张，让人看清你的脸。第二张，聊聊你平时喜欢做什么。'}</p>
      <strong>${double && state.scene==='profile' ? '交友主页双图' : escape(template.name)} · ${escape(priceHint(template))}</strong>
      <p class="profile-sub">${quote(template).edit} 张 AI 人物照${quote(template).keep ? '，另送 ' + quote(template).keep + ' 张配图' : ''}。上传 1–3 张自己的近照。${eligible ? '符合条件的新客可免费试看首张带水印结果。' : ''}</p>
      <div class="profile-actions">${button(eligible ? '选这套，试看首张' : '用这套开始制作','start-theme','primary',state.busy,'data-id="'+escape(template.id)+'"')}${button('看看其他风格','browse-themes','secondary',false)}</div>
    </div><div class="profile-pair">
      ${portraits.slice(0,2).map((s,i)=>`<button type="button" data-action="preview-template" data-id="${escape(s.id)}">${photo(s.previewUrl,s.label)}<span>${i ? '第二张 · 看日常' : '第一张 · 看清脸'}</span></button>`).join('')}
      <small>实拍模板示例，非用户成片 · ${escape(template.name)}</small>
    </div></div>`}
    ${state.scene==='intro'?'':caseGallery()}
    ${state.trialSource && state.trial?.convertedJobId && state.data.jobs.some(j=>j.id===state.trial.convertedJobId && j.state==='completed' && !j.removalPending)
      ? button('私下查看我的原照、试看与成片','my-comparison','secondary compact') : ''}
    <div class="profile-scenarios" id="profileThemes">
      <h2>这次想把照片用在哪儿？</h2>
      <div class="profile-actions">${[['profile','交友主页'],['intro','相亲选片'],['feed','朋友圈'],['all','全部风格']].map(([key,title])=>`<button type="button" data-action="scenario" data-id="${key}" aria-pressed="${key===state.scene}">${title}</button>`).join('')}</div>
      ${state.scene==='intro' ? '<p>把两张照片缩小看一遍。脸被遮挡、滤镜太重或几年前拍的照片，建议换掉。</p>' :
        `<p>${state.scene==='feed'?'按近景、动作和环境挑一组，做好后可以预览朋友圈排列。':starter?'第一次体验，先从两张人物照开始。首图看清脸，第二张换个动作或景别。':'按用途和整套实付挑选，人物主照按张计次。'}</p>
        <div class="profile-actions">${[['all','全部'],['male','男生'],['female','女生']].map(([id,title])=>`<button type="button" data-action="filter-gender" data-id="${id}" aria-pressed="${group===id}">${title}</button>`).join('')}</div>
        <div class="profile-options${starter && shown.length===5?' profile-five':''}">${shown.slice().sort((a,b)=>state.scene==='feed' ? quote(b).total-quote(a).total : Number(quote(b).edit===2)-Number(quote(a).edit===2)).map(t=>`<button type="button" data-action="choose-theme" data-id="${escape(t.id)}" aria-pressed="${t.id===template.id}">
          ${photo(t.shots.find(s=>s.role==='edit')?.previewUrl || '', t.name)}
          <strong>${escape(t.name.split(' · ')[0])}</strong><span>${escape(guidance(t))}</span><b>${quote(t).edit} 张主照 · ${escape(priceHint(t))}</b></button>`).join('')}</div>
        ${starter && choices.length>doubles.length ? button('查看全部风格（'+choices.length+' 套）','scenario','secondary compact more-themes',false,'data-id="all"') : ''}`}
    </div>
    <div class="profile-human"><div><h2>手里有照片，拿不准选哪张？</h2>
    <p>人工选片与轻修 · 试单参考价 ¥99。用 3–6 张近期本人照，选出前两张并解释顺序，轻修第一张，另给一条补拍建议。先确认名额，无需买次数。</p>
    <small>咨询时只需说用途和日期，先不用发照片。</small></div><div data-human></div></div>
    </section>`;
}

function useGuide(job) {
  const picks = job.slots.filter(s=>s.role==='edit' && s.selected && s.state==='ready');
  if (!picks.length || !['completed','partial'].includes(job.state)) return '';
  return `<section class="profile-guide"><div><h2>放到主页看看</h2>
    <p>第一张选缩小后也能看清五官的照片。${picks.length>1?'第二张换个动作或景别，让人看出兴趣。':''} 下方勾选和排序会同步到预览。</p>
    <p>发朋友圈时，建议先放清晰人像，再穿插场景和动作。使用前请核对本人特征并注明 AI 生成。</p>
    <div class="profile-actions">${button('预览朋友圈排列','preview-feed','secondary compact',false)}</div></div>
    <div class="profile-mini">${picks.slice(0,2).map((s,i)=>`<button type="button" data-action="preview-result" data-id="${escape(s.id)}">${photo(s.imageUrl,s.label)}<span>${i?'第二张':'主页首图'}</span></button>`).join('')}</div>
    <details><summary>这组照片用上了吗？（自愿反馈）</summary><div class="profile-actions">${[['profile','已换主页'],['intro','已发介绍人'],['feed','已发朋友圈'],['unused','暂未使用']].map(([id,text])=>button(text,'report-use','secondary compact',false,'data-id="'+id+'"')).join('')}</div><small>只记录使用情况，不会代发。</small></details></section>`;
}

function trialPayment(trial, balance, busy) {
  const count=trial.template?.total || trial.unlockCost;
  const missing = Math.max(0, trial.unlockCost - balance);
  const checkout = trial.checkout;
  const current = checkout?.credits === balance;
  const order = current && checkout.order;
  const offer = current && checkout.offer;
  const money = cents => `¥${(cents / 100).toFixed(2)}`;
  let note, action;
  if (!missing) {
    note = '余额充足，无需付款';
    action = button(`解锁整套高清（用 ${trial.unlockCost} 次）`, 'unlock-trial', 'primary', busy, 'id="unlockTrialSet"');
  } else if (order) {
    note = `还差 ${missing} 次 · 已有 ${order.credits} 次订单 ${money(order.priceCents)}，请先核对`;
    action = button('查看并核对原订单', 'trial-order', 'primary', busy);
  } else if (offer) {
    note = `还差 ${missing} 次 · 实付 ${money(offer.priceCents)}`;
    if (offer.saved) note += ` · 买 ${offer.credits} 次比按次补齐省 ${money(offer.saved)}，解锁后余 ${offer.credits - missing} 次`;
    action = button(`${money(offer.priceCents)} · 解锁整套 ${count} 张`, 'trial-purchase', 'primary', busy);
  } else {
    note = `还差 ${missing} 次 · ${current ? '暂时无法按差额购买，可使用兑换码' : '请刷新报价'}`;
    action = button('刷新报价', 'refresh', 'secondary', busy);
  }
  return `<p class="trial-balance" role="status">整套需 ${trial.unlockCost} 次 · 余额 ${balance} 次<br><strong>${note}</strong></p>
    <div class="trial-panel-actions">${action}${missing ? button('使用兑换码', 'trial-redeem', 'secondary', busy) : ''}</div>
    ${offer ? '<small>付款到账后回到这里确认解锁，首张不会重新生成。</small>' : ''}
    ${missing && !order ? trialFeedback(trial,busy) : ''}`;
}

export function renderCreate(state) {
  const template = currentTemplate(state);
  const q = quote(template);
  const ref = currentReference(state);
  const authenticated = true;
  const problem = preparationProblem({
    authenticated: true,
    hasReference: Boolean(ref),
    template,
    credits: 999999,
    trialEligible: false,
  });
  const activeOrUnknown = state.data.jobs.find(job => ['queued', 'running', 'unknown'].includes(job.state));

  const templateCard = template
    ? `
      <div class="chosen-template">
        <button type="button" class="chosen-template-thumb" data-action="templates" aria-label="更换套图模板">
          ${photo(template.shots[0]?.previewUrl || '', template.name)}
        </button>
        <div class="chosen-template-body">
          <strong>${escape(template.name)}</strong>
          <span class="chosen-template-meta">共 ${q.total} 张 · 可生成 ${q.edit} 张主照 · 本地免费</span>
          ${button('更换模板', 'templates', 'secondary compact', state.busy)}
        </div>
      </div>`
    : `<div class="inline-hint-box"><span>当前暂无可用套图模板，请稍后刷新重试。</span></div>`;

  const stageHeader = `
    <div class="stage-head">
      <div>
        <h1>${template ? escape(template.name) : '整套模板预览'}</h1>
        ${template ? `<p class="stage-sub">${escape(guidance(template))}</p>` : ''}
      </div>
      ${template ? `<div class="stage-pills">
        <span class="pill">共 ${q.total} 张</span>
        <span class="pill pill-edit">可生成 ${q.edit} 张主照</span>
        ${q.keep ? `<span class="pill pill-keep">${q.keep} 张保留配图</span>` : ''}
      </div>` : ''}
    </div>`;

  const stageBody = template
    ? `<div class="preview-grid ${q.total === 4 ? 'four' : ''}">${template.shots.map((shot, index) => `
        <figure class="preview-item ${shot.role === 'edit' ? 'is-edit' : 'is-keep'}">
          <button type="button" class="preview-frame" data-action="preview-template" data-id="${escape(shot.id)}" aria-label="放大查看 ${escape(shot.label)}">
            ${photo(shot.previewUrl || '', shot.label)}
          </button>
          <figcaption>
            <strong class="shot-title"><span class="number">${String(index + 1).padStart(2, '0')}</span><span>${escape(shot.label)}</span></strong>
            <span class="${shot.role === 'edit' ? 'badge-edit' : 'badge-keep'}">${shot.role === 'edit' ? '人物编辑' : '保留配图'}</span>
          </figcaption>
        </figure>`).join('')}</div>`
    : `<div class="preview-empty"><span class="empty-icon">${icon('grid')}</span><strong>暂无已上架模板</strong><p>请稍后刷新页面查看可用套图模板。</p></div>`;

  const ctaLabel = state.busy
    ? (state.checkingAngle ? '正在检查照片角度…' : '正在提交…')
    : '开始制作套图';
  const ctaAction = 'create';
  const summaryTitle = template ? `整套 ${q.total} 张 · 可生成 ${q.edit} 张主照` : '请选择套图模板';
  const trialPanel = '';
  const resumeTrial = false;
  const genderFilter = state.genderFilter || 'all';
  const baseTemplates = visibleSetTemplates(state.data.templates);
  const maleCount = baseTemplates.filter(item => templateGender(item) === 'male').length;
  const femaleCount = baseTemplates.filter(item => templateGender(item) === 'female').length;
  const visibleTemplates = baseTemplates.filter(item => genderFilter === 'all' || templateGender(item) === genderFilter);
  const quickPicker = baseTemplates.length
    ? `<section class="quick-theme-bar" aria-label="按性别快速选择套图">
        <div class="quick-theme-head">
          <div class="quick-gender-tabs" role="group" aria-label="先选性别">
            <span class="quick-gender-label">先选性别</span>
            <button type="button" class="q-gender-btn ${genderFilter === 'male' ? 'active' : ''}" data-action="filter-gender" data-id="male">我是男生 (${maleCount})</button>
            <button type="button" class="q-gender-btn ${genderFilter === 'female' ? 'active' : ''}" data-action="filter-gender" data-id="female">我是女生 (${femaleCount})</button>
            <button type="button" class="q-gender-btn ${genderFilter === 'all' ? 'active' : ''}" data-action="filter-gender" data-id="all">全部 (${baseTemplates.length})</button>
          </div>
          <span class="quick-theme-hint">点击任意主题卡片，右侧立即预览整套构图</span>
        </div>
        <div class="quick-theme-strip">
          ${visibleTemplates.map(item => {
            const iq = quote(item);
            const active = template && item.id === template.id;
            return `<button type="button" class="quick-theme-card ${active ? 'active' : ''}" data-action="quick-template" data-id="${escape(item.id)}" ${state.busy ? 'disabled' : ''}>
              <div class="qt-thumb">
                ${photo(item.shots[0]?.previewUrl || '', item.name)}
                <span class="qt-count">可生成 ${iq.edit} 张</span>
              </div>
              <div class="qt-info">
                <strong>${escape(item.name.split(' · ')[0])}</strong>
                <span>${escape(priceHint(item))}</span>
              </div>
            </button>`;
          }).join('')}
        </div>
      </section>`
    : '';

  return `
    ${activeOrUnknown ? `<div class="banner banner-info" role="status">${icon('info')}<span>你有一套作品${activeOrUnknown.state === 'unknown' ? '结果待核实' : '正在制作中'}，可随时查看进度。</span>${button('查看原任务', 'open-job', 'secondary compact', false, `data-id="${escape(activeOrUnknown.id)}"`)}</div>` : ''}
    ${state.error ? `<div class="banner banner-error" role="alert">${icon('alert')}<span>${escape(state.error)}</span></div>` : ''}
    <div class="prepare-layout" id="prepareSet">
      <aside class="preparation" aria-label="创作准备">
        <section class="step-block">
          <div class="step-head">
            <h2><span class="step-num ${ref ? 'done' : ''}">${ref ? icon('check') : '1'}</span>本人照片</h2>
            <span class="step-status ${ref ? 'done' : ''}">${ref ? '已就绪' : '待上传'}</span>
          </div>
          ${referenceControl(state)}
          ${privacyNotice}
        </section>

        <section class="step-block">
          <div class="step-head">
            <label class="step-label" for="setsGoal"><span class="step-num muted-num">2</span>想呈现的感觉 <span class="optional-tag">选填</span></label>
            <button type="button" class="btn secondary compact" data-action="random-goal" ${state.busy ? 'disabled' : ''}>随机灵感 ↻</button>
          </div>
          <textarea id="setsGoal" maxlength="500" rows="2" placeholder="例如：自然、松弛，保留自己的眼镜与发际线。">${escape(state.draft.goal)}</textarea>
          <p class="field-hint">只需制作单张并保留 1 次重抽？切到 <button type="button" class="inline-link" data-action="switch-single">单图与重抽</button>。</p>
        </section>

        <section class="step-block creation-action-card">
          <div class="action-summary-top">
            <strong>${summaryTitle}</strong>
            <span class="cost-pill">${escape(priceHint(template))}</span>
          </div>
          ${problem
            ? `<p class="preparation-message has-problem" id="preparationMessage" role="status">${escape(problem)}</p>`
            : `<p class="preparation-message is-ready" id="preparationMessage" role="status">本地免费直连生图 · 同套首张自动锁定发型、穿搭与眼镜连戏</p>`}
          ${button(ctaLabel, ctaAction, 'primary full', state.busy || Boolean(problem), 'id="createSet"')}
        </section>

      </aside>

      <section class="template-preview" aria-label="整套模板预览">
        ${stageHeader}
        ${stageBody}
      </section>
    </div>

    ${quickPicker}
  `;
}

function jobCard(state, slot, index, job) {
  const locked = state.busy || isJobActive(job);
  const ready = slot.state === 'ready';
  const isSelected = ready && slot.selected;
  const stateClass = !ready ? 'is-state' : isSelected ? 'is-selected' : 'is-unselected';

  const placeholderTitle = {
    pending: '等待处理',
    running: '正在制作人物照',
    failed: '本张未完成',
    unknown: '结果待核实',
  }[slot.state] || '等待处理';

  const placeholderDesc = slot.error
    || (slot.state === 'running'
      ? '正在结合本人照处理当前镜头…'
      : slot.state === 'unknown'
        ? '本张结果待管理员核实，未自动重试且未重复扣次。'
        : '按顺序处理中，已完成照片会自动保留。');

  const frameContent = ready
    ? `<button type="button" class="photo-open" data-action="preview-result" data-id="${escape(slot.id)}" aria-label="放大查看 ${escape(slot.label)}">
        ${photo(slot.imageUrl, slot.label)}
      </button>
      <label class="corner-select" title="${isSelected ? '取消下载此图' : '加入下载范围'}">
        <input type="checkbox" data-select="${escape(slot.id)}" ${isSelected ? 'checked' : ''} ${locked ? 'disabled' : ''} aria-label="选择 ${escape(slot.label)}">
        <span class="check-box">${icon('check')}</span>
      </label>
      ${state.sorting ? `<span class="drag-handle" aria-hidden="true">${icon('grip')}<span>拖动</span></span>` : ''}`
    : `<div class="state-placeholder ${escape(slot.state)}" role="status">
        ${['pending', 'running'].includes(slot.state) ? '<span class="spinner"></span>' : `<span class="state-icon">${icon('alert')}</span>`}
        <strong>${placeholderTitle}</strong>
        <p>${escape(placeholderDesc)}</p>
      </div>`;

  let trailing = '';
  if (state.sorting) {
    trailing = `<div class="sort-actions">
      ${button('前移', 'move', 'secondary compact', locked || index === 0, `data-id="${escape(slot.id)}" data-direction="-1" aria-label="将 ${escape(slot.label)} 前移"`)}
      ${button('后移', 'move', 'secondary compact', locked || index === job.slots.length - 1, `data-id="${escape(slot.id)}" data-direction="1" aria-label="将 ${escape(slot.label)} 后移"`)}
    </div>`;
  } else if (ready && slot.role === 'edit') {
    trailing = `<div class="card-actions">
      ${slot.sourceUrl ? button(icon('compare') + '对照模板', 'compare', 'quiet compact', false, `data-id="${escape(slot.id)}"`) : ''}
    </div>`;
  } else {
    trailing = `<span class="${slot.role === 'edit' ? 'badge-edit' : 'badge-keep'}">${slot.role === 'edit' ? '人物编辑' : '保留配图'}</span>`;
  }

  return `
    <article class="photo-card ${stateClass} ${state.sorting ? 'is-sorting' : ''}" data-slot="${escape(slot.id)}" draggable="${state.sorting && !locked}">
      <div class="photo-frame">${frameContent}</div>
      <div class="photo-caption">
        <div class="photo-caption-main">
          <strong class="shot-title"><span class="number">${String(index + 1).padStart(2, '0')}</span><span>${escape(slot.label)}</span></strong>
          ${ready && slot.role === 'edit' && !state.sorting ? '<span class="badge-edit">人物编辑</span>' : ''}
        </div>
        ${trailing}
        ${ready && !state.sorting ? button(icon('download')+'保存这张','save-photo','secondary full compact',state.downloading,`data-id="${escape(slot.id)}"`) : ''}
      </div>
    </article>`;
}

export function renderResult(state) {
  const job = state.job;
  if(job.removalPending) return button('重试删除这套作品','remove-job','secondary',state.busy);
  const active = isJobActive(job);
  const readySlots = job.slots.filter(slot => slot.state === 'ready');
  const ready = readySlots.length;
  const selected = readySlots.filter(slot => slot.selected).length;
  const edits = job.slots.filter(slot => slot.role === 'edit');
  const doneEdits = edits.filter(slot => ['ready', 'failed', 'unknown'].includes(slot.state)).length;
  const allSelected = ready > 0 && selected === ready;

  const records = `
    <details class="records">
      <summary>制作信息${icon('chevronDown')}</summary>
      <div class="records-panel">
        <h3>本次制作信息</h3>
        <dl>
          <dt>总镜头数</dt><dd>${job.slots.length} 张</dd>
          <dt>已完成</dt><dd><strong>${ready} 张</strong></dd>
        </dl>
        ${job.goal ? `<p class="records-goal">备注：${escape(job.goal)}</p>` : ''}
        <p class="records-note">AI 生成结果可能存在细节偏差，下载使用前请逐张核对本人特征与画面细节。</p>
      </div>
    </details>`;

  let statusBanner = '';
  if (active) {
    statusBanner = `<div class="generation-progress" role="status">
      <span class="spinner"></span>
      <div class="progress-copy">
        <strong>${job.state === 'queued' ? '已进入队列，即将开始处理人物照' : `正在处理人物照片 · ${doneEdits} / ${edits.length}`}</strong>
        <p>${readySlots.some(s => s.role === 'keep') ? '保留配图已就绪。' : ''}你可以随时离开，稍后在「作品与素材」取回完整结果。</p>
      </div>
      <div class="progress-track" aria-hidden="true"><span style="width:${edits.length ? (doneEdits / edits.length * 100) : 100}%"></span></div>
    </div>`;
  } else if (job.state === 'partial') {
    statusBanner = `<div class="banner banner-warn" role="status">${icon('alert')}<span>整套 ${job.slots.length} 张，已完成 ${ready} 张可下载。未完成镜头已保留空位，不会用重复照片补齐。</span></div>`;
  } else if (job.state === 'unknown') {
    statusBanner = `<div class="banner banner-warn" role="status">${icon('alert')}<span>部分镜头结果未确认，系统已停止自动重试，已完成照片仍可先下载。</span></div>`;
  } else if (job.state === 'failed') {
    statusBanner = `<div class="banner banner-error" role="status">${icon('alert')}<span>本次人物照未能完成。${job.error ? escape(job.error) : ''}</span></div>`;
  }

  const saveStatusText = state.busy
    ? '正在保存选择与顺序…'
    : state.sorting
      ? '拖动照片或点击前移、后移调整顺序'
      : '已自动保存 · 按当前顺序打包下载';

  return `
    <div class="result-head">
      <div class="result-head-main">
        <button type="button" class="icon-button back-link" data-action="go-works" aria-label="返回我的套图">${icon('back')}</button>
        <h1>${escape(job.template?.name || '套图作品')}</h1>
        <span class="status ${statusClass(job.state)}">
          ${job.state === 'completed' ? icon('check') : ''}${statusLabel(job)}
        </span>
      </div>
      <div class="result-head-actions">
        ${records}
        ${state.trialSource && state.trial?.convertedJobId===job.id && job.state==='completed' ? button('查看本人照对比','my-comparison','secondary compact') : ''}
        ${button('新建套图', 'go-create', 'secondary compact')}
      </div>
    </div>

    ${statusBanner}
    ${useGuide(job)}

    <div class="section-bar result-toolbar">
      <div class="result-toolbar-left">
        <h2>整套照片</h2>
        <span class="toolbar-meta">已就绪 ${ready} / ${job.slots.length} 张</span>
      </div>
      <div class="section-tools">
        ${button(allSelected ? '取消全选' : '全选', 'select-all', 'quiet compact', state.busy || active || !ready)}
        ${button(icon('swap') + (state.sorting ? '完成排序' : '调整顺序'), 'toggle-sort', state.sorting ? 'secondary compact is-active' : 'quiet compact', active || job.slots.length <= 1)}
      </div>
    </div>

    <section class="contact-grid" aria-label="整套照片">
      ${job.slots.map((slot, index) => jobCard(state, slot, index, job)).join('')}
    </section>

    ${ready ? '<p class="save-hint">点照片放大，手机可长按保存。也可以勾选多张打包下载。</p>' : ''}
    ${['completed','partial','failed'].includes(job.state) ? button('删除这套作品及上传的照片','remove-job','quiet compact danger-link',state.busy||state.downloading) : ''}
    <footer class="action-bar export-bar">
      <div class="action-summary">
        <div class="action-summary-top">
          <strong>已选 ${selected} / ${ready} 张</strong>
        </div>
        <p class="save-hint" role="status">${saveStatusText}</p>
      </div>
      ${button(icon('download') + (state.downloading ? '正在打包 ZIP…' : `下载已选 ${selected} 张`), 'download', 'primary', state.busy || state.downloading || active || !selected, 'id="downloadSet"')}
    </footer>
  `;
}

export function renderWorks(state) {
  const hasWorks = state.data.jobs.length > 0;
  return hasWorks
    ? `<div class="sets-works-grid">${state.data.jobs.map(job => {
        if(job.removalPending) return button('重试删除 · '+escape(job.template.name),'open-job','secondary',false,`data-id="${escape(job.id)}"`);
        const cover = job.slots.find(slot => slot.role === 'edit' && slot.state === 'ready')
          || job.slots.find(slot => slot.state === 'ready');
        const ready = job.slots.filter(slot => slot.state === 'ready').length;
        const selected = job.slots.filter(slot => slot.state === 'ready' && slot.selected).length;
        return `<button type="button" class="sets-work-card" data-action="open-job" data-id="${escape(job.id)}">
          <div class="sets-work-cover">
            ${cover ? photo(cover.imageUrl, job.template?.name || '套图作品') : `<div class="sets-work-empty"><span class="spinner"></span><span>${statusLabel(job)}</span></div>`}
          </div>
          <div class="sets-work-info">
            <div class="sets-work-info-top">
              <h2>${escape(job.template?.name || '套图作品')}</h2>
              <span class="status ${statusClass(job.state)}">${statusLabel(job)}</span>
            </div>
            <p class="sets-work-meta">共 ${job.slots.length} 张 · 已完成 ${ready} 张 · 已选 ${selected} 张</p>
          </div>
        </button>`;
      }).join('')}</div>`
    : `<div class="empty-state">
        <span class="empty-icon">${icon('photo')}</span>
        <h2>还没有套图作品</h2>
        <p>上传一张本人照，选择喜欢的套图模板，一次生成完整个人展示照。</p>
        ${button(icon('plus') + '开始制作套图', 'go-create', 'primary')}
      </div>`;
}

export function renderAssets(state) {
  const uploads = state.library;
  return `
    <div class="section-bar">
      <p class="toolbar-meta">本人照保存在当前浏览器中，方便多次复用；删除这里的素材仅清理本机记录。</p>
      ${button(icon('upload') + '上传本人照片', 'upload', 'secondary compact', state.busy)}
    </div>
    ${uploads.length
      ? `<div class="material-grid asset-grid">
          ${uploads.map(item => `
            <article class="material-card">
              <button type="button" class="material-thumb" data-action="preview-asset" data-url="${escape(item.url)}" data-label="${escape(item.name)}" aria-label="放大查看 ${escape(item.name)}">
                ${photo(item.url, item.name)}
              </button>
              <div class="material-card-body">
                <strong title="${escape(item.name)}">${escape(item.name)}</strong>
                <span class="source-tag is-sample">已保存 · 可用于套图创作</span>
                <div class="material-card-actions material-card-actions-row">
                  ${button('用于创作', 'asset-use', 'secondary compact full', state.busy, `data-id="${escape(item.id)}"`)}
                  ${button(icon('trash'), 'asset-delete', 'quiet compact', state.busy, `data-id="${escape(item.id)}" aria-label="删除 ${escape(item.name)}"`)}
                </div>
              </div>
            </article>`).join('')}
        </div>`
      : `<div class="empty-state">
          <span class="empty-icon">${icon('user')}</span>
          <h2>还没有已保存的本人照</h2>
          <p>上传清晰正面或半身本人照片后，可在这里随时复用或删除。</p>
          ${button(icon('upload') + '上传本人照片', 'upload', 'primary', state.busy)}
        </div>`}
  `;
}
