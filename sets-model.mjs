// 展示顺序与底图编号共用同一份清单。单图取每套第一个人物镜头。
export const FEATURED_SETS = Object.freeze([
  { id: 'male-corner-coffee', name: '街角咖啡', description: '在咖啡馆门前坐一会儿，再起身拍一张日常穿搭。', labels: ['街边小坐', '店前站姿'] },
  { id: 'female-shopfront', name: '小店门口', description: '从翻菜单到举杯眨眼，留住逛小店时的三种表情。', labels: ['回头看菜单', '举杯眨眼', '门前微笑'] },
  { id: 'male-window-study', name: '窗边自习', description: '一张近景，一张横构图，拍下喝饮料和用电脑的片刻。', labels: ['窗边近景', '电脑前侧影'] },
  { id: 'female-ferris-dinner', name: '摩天轮晚餐', description: '一张夜景近照，一张生日举杯，适合记录庆祝时刻。', labels: ['夜景近照', '生日举杯'] },
  { id: 'male-tennis-practice', name: '网球练习', description: '从发球到网前截击，用四个动作记录一场训练。', labels: ['持球热身', '侧身引拍', '跨步救球', '网前截击'] },
  { id: 'female-badminton', name: '户外羽毛球', description: '在球场上挥拍，再坐下来拍一张休息时的笑脸。', labels: ['球场持拍', '坐姿休息'] },
]);

export const SINGLE_TEMPLATES = FEATURED_SETS.map(({ id, name }) => {
  const gender = id.startsWith('male-') ? 'male' : 'female';
  return { id: id + '-1', name, gender, tag: gender === 'male' ? '男生' : '女生', url: '/assets/sets-showcase/' + id + '-1.webp' };
});

export function visibleSetTemplates(list = []) {
  const byId = new Map(list.map(t => [t.id, t]));
  return FEATURED_SETS.map(t => byId.get(t.id)).filter(t => t && t.published !== false);
}

export function quote(template) {
  if (template?.quote && Number.isInteger(template.quote.total)) {
    return {
      total: template.quote.total,
      edit: template.quote.edit,
      keep: template.quote.keep,
      cost: template.quote.cost,
    };
  }
  const total = template?.shots?.length || 0;
  const edit = template?.shots?.filter(shot => shot.role === 'edit').length || 0;
  return { total, edit, keep: total - edit, cost: edit };
}

export function preparationProblem({ authenticated = false, hasReference = false, template = null, credits = 0, trialEligible = false } = {}) {
  if (!hasReference) return '请先上传或选择一张清晰的本人照片。';
  if (!template) return '请先选择一套套图模板。';
  const cost = quote(template).cost;
  if (authenticated && credits < cost && !trialEligible) {
    return `创作次数不足：本次需要 ${cost} 次，当前剩余 ${credits} 次。`;
  }
  return '';
}

export function buildSetTrialRequest({ requestId, template, goal = '', referenceImage, extraReferenceImages = [] }) {
  if (!requestId || typeof requestId !== 'string') {
    throw new Error('请求编号无效，请刷新页面后重试。');
  }
  if (!template) {
    throw new Error('请先选择一套套图模板。');
  }
  if (typeof referenceImage !== 'string' || !referenceImage.startsWith('data:image/')) {
    throw new Error('请先选择有效的本人照片。');
  }
  if (!Array.isArray(extraReferenceImages) || extraReferenceImages.length > 2 || extraReferenceImages.some(item => typeof item !== 'string' || !item.startsWith('data:image/'))) {
    throw new Error('补充本人照片最多 2 张，且必须为有效图片。');
  }
  return {
    requestId,
    templateId: template.id,
    templateVersion: template.version,
    goal: String(goal || '').trim().slice(0, 500),
    referenceImage,
    ...(extraReferenceImages.length ? { extraReferenceImages } : {}),
  };
}

export function buildSetJobRequest({ requestId, template, goal = '', referenceImage, extraReferenceImages = [] }) {
  if (!requestId || typeof requestId !== 'string') {
    throw new Error('请求编号无效，请刷新页面后重试。');
  }
  if (!template) {
    throw new Error('请先选择一套套图模板。');
  }
  if (typeof referenceImage !== 'string' || !referenceImage.startsWith('data:image/')) {
    throw new Error('请先选择有效的本人照片。');
  }
  const extras = extraReferenceImages;
  if (!Array.isArray(extras) || extras.length > 2 || extras.some(item => typeof item !== 'string' || !item.startsWith('data:image/'))) {
    throw new Error('补充本人照片最多 2 张，且必须为有效图片。');
  }
  return {
    requestId,
    templateId: template.id,
    templateVersion: template.version,
    quotedCost: quote(template).cost,
    confirmed: true,
    goal: String(goal || '').trim().slice(0, 500),
    referenceImage,
    ...(extras.length ? { extraReferenceImages: extras } : {}),
  };
}

export function reordered(ids, fromId, toId) {
  const next = [...ids];
  const from = next.indexOf(fromId);
  const to = next.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return next;
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
}
