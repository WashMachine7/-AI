const KEYWORDS = {
  office: /办公|文档|表格|网课|浏览网页|财务|\b(?:office|excel|word|powerpoint|ppt|wps|browsing)\b/iu,
  gaming: /游戏|电竞|吃鸡|原神|黑神话|\b(?:gaming|games?|esports?|valorant|cs2|pubg|fortnite|minecraft)\b/iu,
  editing: /剪辑|视频制作|视频编辑|后期|达芬奇|\b(?:video\s*edit(?:ing)?|premiere|resolve|after\s*effects)\b/iu,
  threeD: /3\s*[dｄ]|三维|建模|渲染|\b(?:blender|3ds\s*max|cinema\s*4d|maya)\b/iu,
  localAi: /本地\s*(?:ai|人工智能|大模型)|离线\s*(?:ai|大模型)|大模型推理|\b(?:local\s*(?:ai|llm)|ollama|comfyui|stable\s*diffusion)\b/iu,
  cuda: /\bcuda\b/iu,
  video4k: /4\s*k\s*(?:视频|素材|剪辑|video|footage)|(?:视频|素材|剪辑|video|footage)\s*4\s*k/iu,
  resolution: /(?:2|4)\s*k|(?:1920\s*[x×*]\s*1080|2560\s*[x×*]\s*1440|3840\s*[x×*]\s*2160)|分辨率|显示器|\b(?:1080p|1440p|2160p|qhd|uhd|monitor|resolution)\b/iu,
  highResolution: /(?:2|4)\s*k|2560\s*[x×*]\s*1440|3840\s*[x×*]\s*2160|\b(?:1440p|2160p|qhd|uhd)\b/iu
};

const USE_ALIASES = {
  office: 'office',
  办公: 'office',
  gaming: 'gaming',
  游戏: 'gaming',
  creator: 'creator',
  剪辑与创作: 'creator',
  剪辑: 'creator'
};

function textOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Convert explicit use keywords into conservative, reviewable requirements.
 * `use` remains compatible with the recommender's office/gaming/creator cases.
 * Budget changes explanations only; it never lowers the inferred requirements.
 */
export function deriveRequirements({ use, details, budget } = {}) {
  const useText = textOf(use);
  const detailsText = textOf(details);
  const text = `${useText} ${detailsText}`;
  const canonicalUse = USE_ALIASES[useText.toLowerCase()];
  const matches = Object.fromEntries(Object.entries(KEYWORDS).map(([key, pattern]) => [key, pattern.test(text)]));
  const creator = canonicalUse === 'creator' || matches.editing || matches.threeD || matches.localAi || matches.cuda || matches.video4k;
  const gaming = canonicalUse === 'gaming' || matches.gaming;
  const office = canonicalUse === 'office' || matches.office;
  const recognized = creator || gaming || office;
  const notes = [];
  let needsManualReview = false;

  // Mixed workloads use the more demanding baseline, rather than losing one use.
  const normalizedUse = creator ? 'creator' : gaming ? 'gaming' : 'office';
  const minMemoryGb = creator ? 32 : 16;
  const minStorageGb = creator ? 1024 : 512;
  const needsGpu = Boolean(creator || gaming);
  const preferNvidia = Boolean(matches.cuda || matches.localAi || matches.threeD);

  if (!recognized) {
    notes.push('未识别到支持的用途，暂用办公基础需求；请人工确认具体软件、任务和性能要求。');
    needsManualReview = true;
  }

  if (detailsText && !Object.values(KEYWORDS).some((pattern) => pattern.test(detailsText))) {
    notes.push('补充描述未匹配已支持的用途关键词，请人工核对其是否包含额外硬件要求。');
    needsManualReview = true;
  }

  if (creator) {
    notes.push('创作用途按至少 32GB 内存、1TB 存储和独立显卡筛选，实际容量仍需结合项目规模确认。');
  } else if (gaming) {
    notes.push('游戏用途按至少 16GB 内存和独立显卡筛选；具体游戏、画质和目标帧率需另行核对。');
  } else if (office) {
    notes.push('办公用途按至少 16GB 内存和 512GB 存储筛选，可优先选择带核显的处理器。');
  }

  if (matches.video4k) {
    notes.push('识别为 4K 视频工作流；请核对编码格式、素材码率和软件硬件加速支持，4K 素材不等同于 4K 游戏需求。');
    needsManualReview = true;
  }
  if (matches.threeD) {
    notes.push('识别为 3D 建模或渲染，优先评估 NVIDIA 显卡；请人工核对渲染器支持、场景规模及显存需求。');
    needsManualReview = true;
  }
  if (matches.localAi || matches.cuda) {
    notes.push(matches.cuda
      ? '识别到 CUDA 需求，优先 NVIDIA 独立显卡；请核对软件的 CUDA 支持、模型大小和显存需求。'
      : '识别到本地 AI 需求，优先评估 NVIDIA 独立显卡；请核对框架兼容性、模型大小、量化方式和显存需求。');
    needsManualReview = true;
  }

  if (matches.resolution) {
    notes.push(gaming && matches.highResolution
      ? '识别到 2K/4K 等高分辨率游戏描述；请人工确认显示器实际分辨率、游戏、画质和目标帧率，分辨率名称本身不足以保证性能。'
      : '涉及显示器或分辨率，请人工确认实际像素尺寸、接口及用途；显示器不计入本次主机预算。');
    needsManualReview = true;
  }

  const numericBudget = typeof budget === 'number' || typeof budget === 'string' ? Number(budget) : NaN;
  if (Number.isFinite(numericBudget) && numericBudget > 0) {
    notes.push(`预算 ${numericBudget.toLocaleString('zh-CN')} 元用于后续报价筛选，不改变用途最低需求，也不代表任何精确 FPS 或性能承诺。`);
  }

  return { use: normalizedUse, minMemoryGb, minStorageGb, needsGpu, preferNvidia, notes, needsManualReview };
}
