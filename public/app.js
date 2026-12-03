const state = {
  catalog: [],
  offers: [],
  demoOffers: [],
  status: null,
  aiSettings: null,
  aiSaving: false,
  aiTesting: false,
  offerFilter: 'all',
  lastRecommendation: null,
  saving: false,
  editingId: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const categoryLabels = {
  cpu: '处理器', motherboard: '主板', memory: '内存', gpu: '显卡',
  storage: '固态硬盘', psu: '电源', case: '机箱', cooler: '散热器'
};
const categoryMarks = {
  cpu: 'CPU', motherboard: 'MB', memory: 'RAM', gpu: 'GPU',
  storage: 'SSD', psu: 'PSU', case: 'CASE', cooler: 'FAN'
};

function validatedProductUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function formatMoney(value) {
  if (value === null || value === undefined || value === '') return '待确认';
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '待确认';
  return `¥${amount.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
}

function formatTime(value) {
  if (!value) return '演示数据';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date);
}

function createElement(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('show'), 2500);
}

async function request(path, options = {}) {
  const apiUrl = new URL(path.replace(/^\//, ''), new URL('.', window.location.href));
  const response = await fetch(apiUrl, {
    credentials: 'same-origin',
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) }
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) {
    showLogin();
    throw new Error(payload.error || '请先登录。');
  }
  if (!response.ok) {
    const error = new Error(payload.error || '请求暂时无法完成。');
    error.code = payload.code;
    throw error;
  }
  return payload;
}

function showLogin() {
  $('#aiApiKey').value = '';
  const dialog = $('#loginDialog');
  if (!dialog.open) dialog.showModal();
  $('#logoutButton').hidden = true;
}

function readPendingExtensionOffer() {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const encoded = fragment.get('import') || url.searchParams.get('import');
  if (!encoded) return;
  try {
    const data = JSON.parse(encoded);
    localStorage.setItem('pendingImportedOffer', JSON.stringify(data));
    url.searchParams.delete('import');
    url.hash = '';
    history.replaceState({}, '', url.pathname + url.search + url.hash);
  } catch {
    showToast('无法读取扩展带入的商品信息。');
  }
}

async function initialize() {
  readPendingExtensionOffer();
  try {
    const status = await request('/api/status');
    state.status = status;
    const [catalogResponse, offersResponse, aiResponse] = await Promise.all([
      request('/api/catalog'),
      request('/api/offers?includeDemo=1'),
      request('/api/ai/settings')
    ]);
    state.catalog = catalogResponse.catalog;
    state.offers = offersResponse.offers;
    state.demoOffers = offersResponse.demoOffers;
    renderAiSettings(aiResponse.settings || status.ai || {});
    $('#logoutButton').hidden = !status.authRequired;
    renderPddStatus();
    populatePartSelectors();
    renderOffers();
    updateDemoNotice();
    openPendingImportedOffer();
  } catch (error) {
    if (error.message !== '请先登录。') showToast(error.message);
  }
}

function aiIsReady() {
  const settings = state.aiSettings;
  let localEndpoint = false;
  try {
    const url = new URL(settings?.baseUrl || '');
    localEndpoint = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname.toLowerCase())
      && ['http:', 'https:'].includes(url.protocol);
  } catch {
    localEndpoint = false;
  }
  return Boolean(settings?.enabled && (settings.hasApiKey || localEndpoint) && settings.baseUrl && settings.model);
}

function updateAiControls() {
  $('#aiSaveButton').disabled = state.aiSaving || state.aiTesting;
  $('#aiTestButton').disabled = state.aiSaving || state.aiTesting || !aiIsReady();
  $('#aiBaseUrl').required = $('#aiEnabled').checked;
  $('#aiModel').required = $('#aiEnabled').checked;
}

function renderAiSettings(settings) {
  state.aiSettings = settings;
  if (state.status) state.status.ai = settings;
  $('#aiBaseUrl').value = settings.baseUrl || '';
  $('#aiModel').value = settings.model || '';
  $('#aiEnabled').checked = settings.enabled !== false;
  $('#aiTimeout').value = Number(settings.timeoutSeconds) || 60;
  $('#aiApiKey').value = '';
  $('#aiClearApiKey').checked = false;
  $('#aiApiKey').placeholder = settings.hasApiKey ? '已保存密钥；留空保持不变' : '公网服务必填；本机服务可留空';
  $('#aiKeyStatus').textContent = settings.hasApiKey ? '已安全保存，留空不修改' : '本机服务可留空 · 尚未保存密钥';
  const ready = aiIsReady();
  $('#aiStatusPill').textContent = ready ? '已配置' : settings.enabled === false ? '已停用' : '未配置';
  $('#aiStatusPill').classList.toggle('connected', ready);
  $('#aiStatusPill').classList.toggle('pending', !ready);
  $('#aiBuilderStatus').textContent = ready ? `模型：${settings.model}` : 'AI 尚未就绪';
  updateGenerationHelp();
  updateAiControls();
}

function updateGenerationHelp() {
  const mode = $('#builderForm input[name="mode"]:checked')?.value || 'ai';
  const help = $('#generationHelp');
  help.replaceChildren();
  if (mode === 'rules') {
    help.textContent = '按目录规则筛选已有报价，不调用 AI 服务。';
  } else if (aiIsReady()) {
    help.textContent = 'AI 选择部件并解释取舍，程序继续检查硬件兼容与已有报价。';
  } else {
    help.append(document.createTextNode('先在 '));
    const link = createElement('a', '', 'AI 设置');
    link.href = '#ai-settings';
    help.append(link, document.createTextNode('中填写并启用服务地址和模型；本机服务可不填 API Key。'));
  }
}

function showAiSettingsMessage(message, isError = false) {
  const box = $('#aiSettingsMessage');
  box.textContent = message;
  box.hidden = false;
  box.classList.toggle('error', isError);
}

async function saveAiSettings(event) {
  event.preventDefault();
  if (state.aiSaving || state.aiTesting) return;
  const payload = {
    enabled: $('#aiEnabled').checked,
    baseUrl: $('#aiBaseUrl').value.trim(),
    model: $('#aiModel').value.trim(),
    timeoutSeconds: Number($('#aiTimeout').value),
    clearApiKey: $('#aiClearApiKey').checked
  };
  const apiKey = $('#aiApiKey').value.trim();
  if (apiKey && payload.clearApiKey) {
    showAiSettingsMessage('填写新密钥和清除密钥只能选择一项。', true);
    return;
  }
  if (apiKey) payload.apiKey = apiKey;
  state.aiSaving = true;
  updateAiControls();
  try {
    const result = await request('/api/ai/settings', { method: 'PUT', body: JSON.stringify(payload) });
    renderAiSettings(result.settings || {});
    showAiSettingsMessage(aiIsReady() ? 'AI 设置已保存。可以测试连接或生成 AI 配置方案。' : '设置已保存，AI 尚未启用或配置还不完整。');
  } catch (error) {
    showAiSettingsMessage(error.message, true);
  } finally {
    state.aiSaving = false;
    updateAiControls();
  }
}

async function testAiConnection() {
  if (state.aiSaving || state.aiTesting) return;
  state.aiTesting = true;
  updateAiControls();
  showAiSettingsMessage('正在调用已保存的 AI 服务，请稍候…');
  try {
    const result = await request('/api/ai/test', { method: 'POST', body: '{}' });
    showAiSettingsMessage(`连接成功${result.model ? ` · ${result.model}` : ''}。${result.message || ''}`);
  } catch (error) {
    showAiSettingsMessage(error.message, true);
  } finally {
    state.aiTesting = false;
    updateAiControls();
  }
}

function renderPddStatus() {
  const connected = Boolean(state.status?.pdd?.configured);
  $('#pddStatusPill').textContent = connected ? '已配置' : '未配置';
  $('#pddStatusPill').classList.toggle('connected', connected);
  $('#pddStatusPill').classList.toggle('pending', !connected);
  $('#pddStatusText').textContent = connected ? '多多进宝接口已配置，可按需查询' : '官方接口尚未配置';
  $('#demoNotice').hidden = state.offers.length > 0;
}

function populatePartSelectors() {
  const selectIds = ['#pddPartSelect', '#offerPartId'];
  for (const selector of selectIds) {
    const select = $(selector);
    const placeholder = select.options[0];
    select.replaceChildren(placeholder);
    const grouped = new Map();
    for (const part of state.catalog) {
      if (!grouped.has(part.category)) grouped.set(part.category, []);
      grouped.get(part.category).push(part);
    }
    for (const [category, parts] of grouped) {
      const group = document.createElement('optgroup');
      group.label = categoryLabels[category] || category;
      for (const part of parts) {
        const option = document.createElement('option');
        option.value = part.id;
        option.textContent = part.name;
        group.append(option);
      }
      select.append(group);
    }
  }
}

function marketplaceName(marketplace) {
  if (marketplace === 'pdd') return '拼多多';
  if (marketplace === 'xianyu') return '闲鱼';
  if (marketplace === 'demo') return '演示';
  return '手动';
}

function marketplaceClass(marketplace) {
  return marketplace === 'pdd' ? 'pdd' : marketplace === 'demo' ? 'demo' : '';
}

function allVisibleOffers() {
  const visibleDemo = $('#includeDemo').checked ? state.demoOffers : [];
  return [...state.offers, ...visibleDemo].filter((offer) => state.offerFilter === 'all' || offer.marketplace === state.offerFilter);
}

function renderOffers() {
  const list = $('#offerList');
  const offers = allVisibleOffers();
  $('#offerCountBadge').textContent = String(state.offers.length + ($('#includeDemo').checked ? state.demoOffers.length : 0));
  list.replaceChildren();
  if (!offers.length) {
    const empty = createElement('div', 'list-empty');
    empty.append(createElement('span', '', '◌'), createElement('p', '', '报价池还空着'), createElement('small', '', '从拼多多查询商品，或录入闲鱼候选商品。'));
    list.append(empty);
    return;
  }
  $('#offerFreshness').textContent = offers.length > 50 ? '显示最近 50 条，可按来源筛选' : '手动报价保留 12 小时供配置使用';
  for (const offer of offers.slice(0, 50)) {
    const part = state.catalog.find((item) => item.id === offer.partId);
    const row = createElement('div', 'offer-row');
    const main = createElement('div', 'offer-row-main');
    const title = createElement('strong', '', offer.title);
    const productUrl = validatedProductUrl(offer.url);
    if (productUrl) {
      const link = createElement('a', 'product-link', offer.title);
      link.href = productUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      title.replaceChildren(link);
    }
    const caption = createElement('small');
    const tag = createElement('span', `market-tag ${marketplaceClass(offer.marketplace)}`, marketplaceName(offer.marketplace));
    caption.append(tag, document.createTextNode(`${part?.name || '型号待核对'} · ${offer.condition || '成色未知'} · ${formatTime(offer.checkedAt)}`));
    main.append(title, caption);
    const price = createElement('div', 'offer-row-price');
    price.append(createElement('span', '', formatMoney(Number(offer.price) + Number(offer.shipping || 0))));
    price.append(createElement('small', '', offer.isDemo ? '演示合计' : '含运费'));
    row.append(main, price);
    if (offer.isDemo) {
      row.append(createElement('span', 'offer-row-link', '·'));
    } else {
      const tools = createElement('div', 'offer-tools');
      const edit = createElement('button', 'offer-row-link', '复核');
      edit.type = 'button';
      edit.title = '重新确认报价';
      edit.addEventListener('click', () => openOfferDialog(offer));
      const remove = createElement('button', 'offer-row-link', '×');
      remove.type = 'button';
      remove.title = '删除报价';
      remove.addEventListener('click', () => deleteOffer(offer.id));
      tools.append(edit, remove);
      row.append(tools);
    }
    list.append(row);
  }
}

function updateDemoNotice() {
  const noRealOffers = state.offers.length === 0;
  $('#demoNotice').hidden = !noRealOffers;
}

function setResultStatus(label, mode = '') {
  const status = $('#resultStatus');
  status.className = `result-status ${mode}`.trim();
  status.replaceChildren(createElement('i'), document.createTextNode(label));
}

function renderError(message, notes = []) {
  const container = $('#resultContent');
  container.replaceChildren();
  const box = createElement('div', 'result-error');
  box.append(createElement('div', 'result-error-icon', '↗'), createElement('h3', '', '还需要一些报价信息'), createElement('p', '', message));
  if (notes.length) {
    const note = createElement('div', 'build-notes');
    note.textContent = notes.join(' ');
    box.append(note);
  }
  const action = createElement('button', 'button button-outline button-small', '去录入报价');
  action.type = 'button';
  action.addEventListener('click', () => openOfferDialog());
  box.append(action);
  container.append(box);
  setResultStatus('需要补充报价');
}

function renderAiError(message) {
  const container = $('#resultContent');
  container.replaceChildren();
  const box = createElement('div', 'result-error');
  box.append(createElement('div', 'result-error-icon', '↗'), createElement('h3', '', 'AI 方案尚未生成'), createElement('p', '', message));
  const actions = createElement('div', 'ai-error-actions');
  const settingsLink = createElement('a', 'button button-outline button-small', '检查 AI 设置');
  settingsLink.href = '#ai-settings';
  const rulesButton = createElement('button', 'button button-outline button-small', '切换为规则方案');
  rulesButton.type = 'button';
  rulesButton.addEventListener('click', () => {
    $('#builderForm input[name="mode"][value="rules"]').checked = true;
    updateGenerationHelp();
    showToast('已切换为规则方案，点击生成后按现有报价筛选。');
  });
  actions.append(settingsLink, rulesButton);
  box.append(actions);
  container.append(box);
  setResultStatus('AI 调用未完成');
}

function renderAiExplanation(ai) {
  const box = createElement('section', 'ai-explanation');
  box.append(createElement('div', 'ai-explanation-heading', `AI 选配说明${ai.model ? ` · ${ai.model}` : ''}`));
  if (ai.summary) box.append(createElement('p', '', ai.summary));
  if (Array.isArray(ai.tradeoffs) && ai.tradeoffs.length) {
    const list = createElement('ul');
    for (const tradeoff of ai.tradeoffs) list.append(createElement('li', '', tradeoff));
    box.append(list);
  }
  return box;
}

function aiReasonForPart(ai, partId) {
  return Array.isArray(ai?.partReasons) ? ai.partReasons.find((item) => item.partId === partId)?.reason : '';
}

function renderBuild(result, details) {
  const config = result.config;
  const container = $('#resultContent');
  container.replaceChildren();
  const wrapper = createElement('div', 'build-result');
  const topline = createElement('div', 'build-topline');
  const titleWrap = createElement('div', 'build-title-wrap');
  titleWrap.append(createElement('h3', '', `${config.use}主机 · ${config.parts.length} 件硬件`));
  titleWrap.append(createElement('p', '', `${config.scoreLabel} · 目录评分 ${config.relativeScore}`));
  const total = createElement('div', 'build-total-wrap');
  total.append(createElement('small', '', config.isDemo ? '演示配置金额' : '商品报价合计'));
  const totalText = createElement('div', 'build-total');
  totalText.append(createElement('em', '', '¥'), document.createTextNode(config.total.toLocaleString('zh-CN', { maximumFractionDigits: 2 })));
  total.append(totalText);
  topline.append(titleWrap, total);
  wrapper.append(topline);

  const badges = createElement('div', 'build-badges');
  badges.append(createElement('span', 'mini-badge', `预算 ¥${config.budget.toLocaleString('zh-CN')}`));
  badges.append(createElement('span', 'mini-badge', `余 ¥${config.remaining.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`));
  if (config.isDemo) badges.append(createElement('span', 'mini-badge demo', '含演示价 · 非实时'));
  if (result.ai) badges.append(createElement('span', 'mini-badge', 'AI 选配 · 程序校验'));
  if (config.warnings.length) badges.append(createElement('span', 'mini-badge warning', `${config.warnings.length} 项需核对`));
  wrapper.append(badges);
  if (result.ai) wrapper.append(renderAiExplanation(result.ai));

  const partList = createElement('div', 'part-list');
  for (const item of config.parts) {
    const card = createElement('div', 'part-card');
    const icon = createElement('span', 'part-icon', categoryMarks[item.category] || 'PC');
    const main = createElement('div', 'part-main');
    main.append(createElement('small', '', item.categoryLabel), createElement('strong', '', item.part.name));
    main.append(createElement('span', 'part-offer-title', item.offer.title));
    const aiReason = aiReasonForPart(result.ai, item.part.id);
    if (aiReason) main.append(createElement('p', 'part-ai-reason', aiReason));
    const price = createElement('div', 'part-price');
    price.append(createElement('strong', '', formatMoney(item.total)));
    const sourceLabel = item.offer.isDemo ? '演示数据' : `${marketplaceName(item.offer.marketplace)} · ${formatTime(item.offer.checkedAt)}`;
    price.append(createElement('small', '', sourceLabel));
    const safeLink = validatedProductUrl(item.offer.url);
    if (safeLink) {
      const link = createElement('a', 'product-link', '查看商品 ↗');
      link.href = safeLink;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      price.append(link);
    }
    card.append(icon, main, price);
    partList.append(card);
  }
  wrapper.append(partList);

  const bottom = createElement('div', 'result-bottom');
  bottom.append(createElement('div', 'budget-left', `尚余预算 `));
  bottom.firstChild.append(createElement('strong', '', `¥${config.remaining.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`));
  const actions = createElement('div', 'result-actions');
  const copyButton = createElement('button', 'button button-outline', '复制清单');
  copyButton.type = 'button';
  copyButton.addEventListener('click', () => copyBuild(config, result.ai));
  actions.append(copyButton);
  bottom.append(actions);
  wrapper.append(bottom);

  const detailsElement = document.createElement('details');
  detailsElement.className = 'check-details';
  const summary = document.createElement('summary');
  summary.textContent = `兼容性检查 · ${config.checks.filter((check) => check.result === 'PASS').length} 项通过`;
  detailsElement.append(summary);
  const checks = createElement('div', 'check-list');
  for (const check of config.checks) {
    const row = createElement('div', 'check-row');
    row.append(createElement('span', `check-mark ${check.result === 'WARN' ? 'warn' : ''}`, check.result === 'PASS' ? '✓' : '!'));
    row.append(createElement('span', '', `${check.label}：${check.detail}`));
    checks.append(row);
  }
  detailsElement.append(checks);
  wrapper.append(detailsElement);

  const sourceDetails = createElement('details', 'check-details');
  sourceDetails.append(createElement('summary', '', '部件规格来源与注意事项'));
  for (const item of config.parts) {
    const row = createElement('p', 'quote-help');
    row.append(createElement('strong', '', `${item.categoryLabel} · ${item.part.name}：`));
    row.append(document.createTextNode(item.part.sourceNote || '该项目录包含通用示例规格，需核实具体商品版本。'));
    const sourceUrl = validatedProductUrl(item.part.sourceUrl);
    if (sourceUrl) {
      const link = createElement('a', 'product-link', ' 官方规格 ↗');
      link.href = sourceUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      row.append(link);
    }
    sourceDetails.append(row);
  }
  wrapper.append(sourceDetails);

  const notices = [];
  if (config.isDemo) notices.push('此方案包含演示价，不代表当前平台报价。请切换到实时商品报价后再作购买判断。');
  if (config.requirements?.notes) notices.push(...config.requirements.notes);
  if (config.warnings.length) notices.push('存在缺失规格或余量建议，请展开兼容性检查并人工确认。');
  if (notices.length) {
    const note = createElement('div', 'build-notes');
    note.textContent = notices.join(' ');
    wrapper.append(note);
  }
  container.append(wrapper);
  setResultStatus(config.isDemo ? '演示配置' : result.ai ? 'AI 方案已生成' : '配置已生成', config.isDemo ? '' : 'ready');
}

async function copyBuild(config, ai) {
  const lines = [
    `主机配置建议（${config.use}）`,
    ...config.parts.map((item) => `${item.categoryLabel}：${item.part.name} — ${formatMoney(item.total)}（${item.offer.title}；${formatTime(item.offer.checkedAt)}）${item.offer.url ? `\n${item.offer.url}` : ''}`),
    `报价合计：${formatMoney(config.total)}`,
    `查询口径：${config.isDemo ? '包含演示价，非实时' : '用户确认的报价快照，购买前请复核页面'}`,
    ...(ai ? [`AI 模型：${ai.model || '已配置模型'}`, `选配说明：${ai.summary || ''}`, ...(ai.tradeoffs || []).map((item) => `取舍：${item}`)] : []),
    ...config.warnings.map((warning) => `待核对：${warning.label} — ${warning.detail}`)
  ];
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    showToast('配置清单已复制。');
  } catch {
    showToast('浏览器暂不允许复制，请手动选择清单。');
  }
}

function renderProposal(result) {
  const proposal = result.proposal;
  const container = $('#resultContent');
  container.replaceChildren();
  const wrapper = createElement('div', 'build-result');
  const top = createElement('div', 'build-topline');
  const title = createElement('div', 'build-title-wrap');
  title.append(createElement('h3', '', `AI 选配建议 · ${proposal.parts.length} 件硬件`), createElement('p', '', '部分商品尚待核价，当前不计算整机总价。'));
  const priceStatus = createElement('div', 'proposal-price-status', '待核价');
  top.append(title, priceStatus);
  wrapper.append(top);
  const badges = createElement('div', 'build-badges');
  badges.append(createElement('span', 'mini-badge', `目标预算 ${formatMoney(proposal.budget)}`), createElement('span', 'mini-badge warning', '报价未齐 · 预算待验证'));
  if (proposal.isDemo) badges.append(createElement('span', 'mini-badge demo', '含演示价 · 非实时'));
  wrapper.append(badges);
  if (result.ai) wrapper.append(renderAiExplanation({ ...result.ai, summary: result.ai.summary || proposal.summary }));
  else if (proposal.summary) wrapper.append(createElement('p', 'ai-explanation', proposal.summary));
  const partList = createElement('div', 'part-list');
  for (const item of proposal.parts) {
    const card = createElement('div', 'part-card');
    const main = createElement('div', 'part-main');
    main.append(createElement('small', '', item.categoryLabel || categoryLabels[item.category] || item.category), createElement('strong', '', item.name || state.catalog.find((part) => part.id === item.partId)?.name || item.partId));
    const reason = item.reason || aiReasonForPart(result.ai, item.partId);
    if (reason) main.append(createElement('p', 'part-ai-reason', reason));
    const price = createElement('div', 'part-price');
    price.append(createElement('strong', '', item.price === null || item.price === undefined ? '待核价' : formatMoney(item.price)));
    const quoteButton = createElement('button', 'part-quote-button', '录入报价');
    quoteButton.type = 'button';
    quoteButton.addEventListener('click', () => openOfferDialog({ partId: item.partId }));
    price.append(quoteButton);
    card.append(createElement('span', 'part-icon', categoryMarks[item.category] || 'PC'), main, price);
    partList.append(card);
  }
  wrapper.append(partList);
  if (Array.isArray(proposal.checks) && proposal.checks.length) {
    const checks = createElement('details', 'check-details');
    checks.append(createElement('summary', '', '查看程序兼容性检查'));
    const rows = createElement('div', 'check-list');
    for (const check of proposal.checks) {
      const row = createElement('div', 'check-row');
      row.append(createElement('span', `check-mark ${check.result === 'PASS' ? '' : 'warn'}`, check.result === 'PASS' ? '✓' : '!'), createElement('span', '', `${check.label}：${check.detail}`));
      rows.append(row);
    }
    checks.append(rows);
    wrapper.append(checks);
  }
  const warningTexts = (proposal.warnings || []).map((item) => typeof item === 'string' ? item : `${item.label || '需核对'}：${item.detail || ''}`);
  if (proposal.requirements?.notes) warningTexts.push(...proposal.requirements.notes);
  warningTexts.push('AI 选配不代表实时价格或已完成购买核验。补齐并复核报价后重新生成，才能验证整机是否在预算内。');
  wrapper.append(createElement('div', 'build-notes', warningTexts.join(' ')));
  const actions = createElement('div', 'result-bottom');
  const copyButton = createElement('button', 'button button-outline button-small', '复制待核价清单');
  copyButton.type = 'button';
  copyButton.addEventListener('click', async () => {
    const lines = ['AI 主机选配建议（待核价）', `目标预算：${formatMoney(proposal.budget)}，整机总价尚未验证`, proposal.summary || result.ai?.summary || '', ...proposal.parts.map((item) => `${item.categoryLabel || categoryLabels[item.category]}：${item.name} — ${item.price === null || item.price === undefined ? '待核价' : formatMoney(item.price)}${item.reason ? `；${item.reason}` : ''}`), ...warningTexts];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      showToast('待核价清单已复制。');
    } catch {
      showToast('浏览器暂不允许复制，请手动选择清单。');
    }
  });
  actions.append(createElement('span', 'budget-left', '补齐商品报价后再核对总预算'), copyButton);
  wrapper.append(actions);
  container.append(wrapper);
  setResultStatus('AI 建议 · 待核价');
}

async function generateBuild(event) {
  event?.preventDefault();
  const form = $('#builderForm');
  const data = new FormData(form);
  const details = String(data.get('details') || '');
  const mode = data.get('mode') || 'ai';
  if (mode === 'ai' && !aiIsReady()) {
    renderAiError('请先在 AI 设置中保存并启用有效的服务地址、模型和 API Key，再生成 AI 方案。也可以手动切换到规则方案。');
    return;
  }
  setResultStatus(mode === 'ai' ? 'AI 正在选配' : '正在筛选', 'busy');
  const submit = $('.button-generate', form);
  submit.disabled = true;
  try {
    const result = await request('/api/recommend', {
      method: 'POST',
      body: JSON.stringify({
        budget: data.get('budget'),
        mode,
        use: data.get('use'),
        preference: data.get('preference'),
        includeDemo: $('#includeDemo').checked,
        details
      })
    });
    state.lastRecommendation = result;
    if (result.config) renderBuild(result, details);
    else if (result.proposal) renderProposal(result);
    else if (mode === 'ai') renderAiError(result.error || 'AI 没有返回可用的配置方案。');
    else renderError(result.error || '当前没有找到合适配置。', result.notes || []);
  } catch (error) {
    if (mode === 'ai') renderAiError(error.message);
    else renderError(error.message);
  } finally {
    submit.disabled = false;
  }
}

function openOfferDialog(prefill = {}) {
  const form = $('#offerForm');
  form.reset();
  state.editingId = prefill.id || null;
  $('#offerError').hidden = true;
  $('#offerMarketplace').value = prefill.marketplace || 'xianyu';
  $('#offerForm [name="condition"]').value = prefill.condition || (prefill.marketplace === 'pdd' ? '全新' : '二手');
  $('#offerTitle').value = prefill.title || '';
  $('#offerPrice').value = prefill.price || '';
  $('#offerShipping').value = prefill.shipping ?? '';
  $('#offerUrl').value = prefill.url || '';
  $('#offerPartId').value = prefill.partId || '';
  $('#offerForm [name="notes"]').value = prefill.notes || '';
  $('#offerDialog').showModal();
}

async function openPendingImportedOffer() {
  const raw = localStorage.getItem('pendingImportedOffer');
  if (!raw) return;
  localStorage.removeItem('pendingImportedOffer');
  try {
    const offer = JSON.parse(raw);
    openOfferDialog({ ...offer, marketplace: 'xianyu' });
    showToast('请核对扩展带入的信息后保存。');
  } catch {
    showToast('扩展带入的信息无法读取。');
  }
}

async function saveOffer(event) {
  event.preventDefault();
  if (state.saving) return;
  const form = $('#offerForm');
  const errorBox = $('#offerError');
  const data = new FormData(form);
  const payload = Object.fromEntries(data.entries());
  payload.confirmed = data.get('confirmed') === 'on';
  payload.priceType = payload.marketplace === 'pdd' ? '用户核对的多多进宝商品价格' : '用户确认报价';
  state.saving = true;
  $('#saveOfferButton').disabled = true;
  try {
    const endpoint = state.editingId ? `/api/offers/${encodeURIComponent(state.editingId)}` : '/api/offers';
    const response = await request(endpoint, { method: state.editingId ? 'PUT' : 'POST', body: JSON.stringify(payload) });
    state.offers = [response.offer, ...state.offers.filter((offer) => offer.id !== response.offer.id)];
    $('#offerDialog').close();
    renderOffers();
    updateDemoNotice();
    showToast('报价已保存，可用于生成配置。');
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    state.saving = false;
    $('#saveOfferButton').disabled = false;
  }
}

async function deleteOffer(id) {
  if (!window.confirm('删除这条报价？')) return;
  try {
    await request(`/api/offers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.offers = state.offers.filter((offer) => offer.id !== id);
    renderOffers();
    updateDemoNotice();
    showToast('报价已删除。');
  } catch (error) {
    showToast(error.message);
  }
}

function renderPddResults(results) {
  const container = $('#pddResults');
  container.replaceChildren();
  container.hidden = false;
  if (!results.length) {
    const message = createElement('p', 'pdd-error', '没有匹配商品。可尝试精确型号或简化关键词。');
    container.append(message);
    return;
  }
  for (const item of results) {
    const row = createElement('div', 'pdd-result-row');
    const main = createElement('div');
    main.append(createElement('strong', '', item.title));
    const metadata = [item.brand, item.salesTip, item.priceType].filter(Boolean).join(' · ');
    main.append(createElement('small', '', metadata));
    const price = createElement('div', 'pdd-result-meta');
    price.append(createElement('b', '', item.price === null ? '价格未知' : formatMoney(item.price)));
    const add = createElement('button', '', '确认并录入');
    add.type = 'button';
    add.addEventListener('click', () => {
      const partId = $('#pddPartSelect').value;
      if (!partId) return showToast('先选择要关联的硬件型号。');
      openOfferDialog({
        partId,
        marketplace: 'pdd',
        title: item.title,
        price: item.price ?? '',
        shipping: '',
        url: item.productUrl || ''
      });
      $('#offerForm [name="condition"]').value = '全新';
    });
    price.append(add);
    row.append(main, price);
    container.append(row);
  }
}

async function searchPdd(event) {
  event.preventDefault();
  const keyword = $('#pddKeyword').value.trim();
  const partId = $('#pddPartSelect').value;
  if (!partId) return showToast('先选择要关联的硬件型号。');
  const results = $('#pddResults');
  results.hidden = false;
  results.replaceChildren(createElement('p', 'pdd-error', '正在查询官方多多进宝商品…'));
  try {
    const response = await request(`/api/pdd/search?keyword=${encodeURIComponent(keyword)}`);
    renderPddResults(response.results);
    if (response.results.length) showToast(`已返回 ${response.results.length} 个候选商品，请逐条核对规格。`);
  } catch (error) {
    results.replaceChildren(createElement('p', 'pdd-error', error.message));
  }
}

function bindEvents() {
  $$('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => $('#offerDialog').close()));
  $('#loginDialog').addEventListener('cancel', (event) => event.preventDefault());
  $('#builderForm').addEventListener('submit', generateBuild);
  $('#aiSettingsForm').addEventListener('submit', saveAiSettings);
  $('#aiTestButton').addEventListener('click', testAiConnection);
  $('#aiEnabled').addEventListener('change', updateAiControls);
  $$('input[name="mode"]').forEach((input) => input.addEventListener('change', updateGenerationHelp));
  $('#includeDemo').addEventListener('change', () => {
    renderOffers();
    if ($('#includeDemo').checked) $('#demoNotice').hidden = false;
  });
  $$('.budget-presets button').forEach((button) => button.addEventListener('click', () => {
    $('#budgetInput').value = button.dataset.budget;
    $$('.budget-presets button').forEach((item) => item.classList.toggle('selected', item === button));
  }));
  $$('.use-option').forEach((label) => label.addEventListener('click', () => {
    $$('.use-option').forEach((item) => item.classList.toggle('selected', item === label));
    $('input', label).checked = true;
  }));
  $$('input[name="use"]').forEach((input) => input.addEventListener('change', () => {
    $$('.use-option').forEach((label) => label.classList.toggle('selected', $('input', label).checked));
  }));
  $('#budgetInput').addEventListener('input', () => {
    $$('.budget-presets button').forEach((button) => button.classList.toggle('selected', Number(button.dataset.budget) === Number($('#budgetInput').value)));
  });
  $('#pddPartSelect').addEventListener('change', () => {
    const part = state.catalog.find((item) => item.id === $('#pddPartSelect').value);
    if (part) $('#pddKeyword').value = part.name;
  });
  $('#demoNoticeButton').addEventListener('click', () => {
    $('#builderForm input[name="mode"][value="rules"]').checked = true;
    updateGenerationHelp();
    $('#includeDemo').checked = true;
    renderOffers();
    generateBuild();
    $('#builder').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#addOfferButton').addEventListener('click', () => openOfferDialog());
  $('#xianyuManualButton').addEventListener('click', () => openOfferDialog({ marketplace: 'xianyu' }));
  $('#offerForm').addEventListener('submit', saveOffer);
  $('#pddSearchForm').addEventListener('submit', searchPdd);
  $('#logoutButton').addEventListener('click', async () => {
    await request('/api/logout', { method: 'POST', body: '{}' }).catch(() => {});
    showLogin();
  });
  $('#loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = $('#loginError');
    errorBox.hidden = true;
    try {
      await request('/api/login', { method: 'POST', body: JSON.stringify({ password: $('#loginPassword').value }) });
      $('#loginPassword').value = '';
      $('#loginDialog').close();
      await initialize();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    }
  });
  $$('.offer-filter-tabs button').forEach((button) => button.addEventListener('click', () => {
    state.offerFilter = button.dataset.filter;
    $$('.offer-filter-tabs button').forEach((item) => item.classList.toggle('active', item === button));
    renderOffers();
  }));
}

bindEvents();
initialize();
