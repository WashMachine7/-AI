import { deriveRequirements } from './requirements.js';

const CATEGORY_ORDER = ['cpu', 'motherboard', 'memory', 'gpu', 'storage', 'psu', 'case', 'cooler'];
const CATEGORY_LABELS = {
  cpu: '处理器',
  motherboard: '主板',
  memory: '内存',
  gpu: '显卡',
  storage: '固态硬盘',
  psu: '电源',
  case: '机箱',
  cooler: '散热器'
};

const USE_CASES = {
  gaming: { label: '游戏', needsGpu: true, minMemoryGb: 16, minStorageGb: 512, cpuWeight: 0.32, gpuWeight: 0.68 },
  office: { label: '办公', needsGpu: false, minMemoryGb: 16, minStorageGb: 512, cpuWeight: 0.78, gpuWeight: 0.22 },
  creator: { label: '剪辑与创作', needsGpu: true, minMemoryGb: 32, minStorageGb: 1024, cpuWeight: 0.55, gpuWeight: 0.45 }
};

function valueOf(value) {
  return value === undefined || value === null ? null : Number(value);
}

function isFresh(offer, now) {
  if (offer.isDemo) return true;
  if (!offer.checkedAt) return false;
  const age = now - new Date(offer.checkedAt).getTime();
  if (!Number.isFinite(age) || age < 0) return false;
  const maxAge = offer.sourceMethod === 'official-api' ? 30 * 60 * 1000 : 12 * 60 * 60 * 1000;
  return age <= maxAge;
}

function sourceAllowed(offer, preference) {
  if (offer.isDemo) return true;
  // Preferences influence ranking; unknown-condition quotes never enter a purchase plan.
  return ['pdd', 'xianyu', 'manual'].includes(offer.marketplace) && ['全新', '二手'].includes(offer.condition);
}

function offerTotal(offer) {
  const price = valueOf(offer.price);
  const shipping = valueOf(offer.shipping);
  if (price === null || shipping === null || !Number.isFinite(price) || !Number.isFinite(shipping) || price <= 0 || shipping < 0) return null;
  return price + shipping;
}

function offersForPart(part, offers, preference, allowDemo, now) {
  const candidates = offers
    .filter((offer) => offer.partId === part.id)
    .filter((offer) => allowDemo || !offer.isDemo)
    .filter((offer) => sourceAllowed(offer, preference))
    .filter((offer) => offer.isDemo || isFresh(offer, now))
    .filter((offer) => offerTotal(offer) !== null)
    .sort((a, b) => Number(a.isDemo === true) - Number(b.isDemo === true) || offerTotal(a) - offerTotal(b));
  const realCandidates = candidates.filter((offer) => !offer.isDemo);
  const selected = realCandidates.length ? realCandidates : candidates;
  if (!selected.length) return [];
  const preferredCondition = preference === 'new' ? '全新' : preference === 'used' ? '二手' : null;
  const cheapest = selected[0];
  const preferred = preferredCondition ? selected.find((offer) => offer.condition === preferredCondition) : null;
  return preferred && preferred.id !== cheapest.id ? [cheapest, preferred] : [cheapest];
}

function evaluateCompatibility(parts, useCase) {
  const byCategory = Object.fromEntries(parts.map((part) => [part.category, part]));
  const cpu = byCategory.cpu?.specs || {};
  const board = byCategory.motherboard?.specs || {};
  const memory = byCategory.memory?.specs || {};
  const gpu = byCategory.gpu?.specs || null;
  const storage = byCategory.storage?.specs || {};
  const psu = byCategory.psu?.specs || {};
  const pcCase = byCategory.case?.specs || {};
  const cooler = byCategory.cooler?.specs || {};
  const checks = [];
  const missing = (name, ...values) => values.some((value) => value === undefined || value === null || value === '');
  const check = (label, result, detail) => checks.push({ label, result, detail });
  const unverifiedParts = parts.filter((part) => part.specsVerified !== true);
  if (unverifiedParts.length) {
    check('目录规格核验', 'WARN', `${unverifiedParts.map((part) => part.name).join('、')} 仍包含示例或未核验规格，请核对具体商品版本。`);
  }

  check('处理器插槽', missing('socket', cpu.socket, board.socket) ? 'WARN' : cpu.socket === board.socket ? 'PASS' : 'FAIL', missing('socket', cpu.socket, board.socket) ? '目录缺少插槽信息，需人工确认。' : `${cpu.socket} / ${board.socket}`);
  const biosState = board.biosSupport?.[byCategory.cpu?.id];
  check('BIOS 支持', biosState === true ? 'PASS' : biosState === false ? 'FAIL' : 'WARN', biosState === true ? '目录已确认此 CPU 型号。' : biosState === false ? '目录标记此主板版本不支持该 CPU。' : '主板 BIOS 版本信息未录入，请购买前核对。');
  check('内存代际', missing('memoryType', cpu.memoryType, board.memoryType, memory.memoryType) ? 'WARN' : cpu.memoryType === board.memoryType && board.memoryType === memory.memoryType ? 'PASS' : 'FAIL', missing('memoryType', cpu.memoryType, board.memoryType, memory.memoryType) ? '目录缺少内存代际信息。' : `${cpu.memoryType} / ${board.memoryType} / ${memory.memoryType}`);

  if (valueOf(memory.capacityGb) !== null && valueOf(board.maxMemoryGb) !== null) {
    check('内存容量', memory.capacityGb <= board.maxMemoryGb ? 'PASS' : 'FAIL', `${memory.capacityGb}GB / 主板上限 ${board.maxMemoryGb}GB`);
  } else {
    check('内存容量', 'WARN', '目录缺少内存容量或主板上限。');
  }
  if (valueOf(memory.capacityGb) !== null && valueOf(cpu.maxMemoryGb) !== null) {
    check('CPU 内存上限', memory.capacityGb <= cpu.maxMemoryGb ? 'PASS' : 'FAIL', `${memory.capacityGb}GB / CPU 上限 ${cpu.maxMemoryGb}GB`);
  } else {
    check('CPU 内存上限', 'WARN', '目录缺少 CPU 内存容量上限。');
  }
  if (valueOf(memory.sticks) !== null && valueOf(board.memorySlots) !== null) {
    check('内存插槽数', memory.sticks <= board.memorySlots ? 'PASS' : 'FAIL', `${memory.sticks} 条 / 主板 ${board.memorySlots} 槽`);
  } else {
    check('内存插槽数', 'WARN', '目录缺少内存条数或主板插槽数。');
  }
  if (byCategory.cpu?.brand === 'AMD' && String(memory.profile || '').includes('XMP')) {
    check('内存运行档位', 'WARN', `此套装为 XMP 版；在 AM5 上按默认 SPD ${memory.spdSpeedMhz || '待核对'} 运行，超频档位与主板 QVL 需人工确认。`);
  }
  check('主板与机箱', missing('formFactor', board.formFactor, pcCase.formFactors) ? 'WARN' : pcCase.formFactors.includes(board.formFactor) ? 'PASS' : 'FAIL', missing('formFactor', board.formFactor, pcCase.formFactors) ? '目录缺少板型信息。' : `${board.formFactor} 主板 / ${pcCase.formFactors.join('、')} 机箱`);
  if (valueOf(psu.lengthMm) !== null && valueOf(pcCase.maxPsuLengthMm) !== null) {
    check('电源长度', psu.lengthMm <= pcCase.maxPsuLengthMm ? 'PASS' : 'FAIL', `${psu.lengthMm}mm / 机箱上限 ${pcCase.maxPsuLengthMm}mm`);
  } else {
    check('电源长度', 'WARN', '电源长度或机箱电源空间未知，需要核对。');
  }
  const mainPowerConnectors = ['24-pin', 'CPU 8-pin'];
  check('主板基础供电接口', mainPowerConnectors.every((connector) => psu.connectors?.includes(connector)) ? 'PASS' : 'FAIL', '要求电源具备主板 24-pin 与 CPU 8-pin；额外供电需求请参照主板说明书。');

  if (gpu) {
    if (valueOf(gpu.lengthMm) !== null && valueOf(pcCase.maxGpuLengthMm) !== null) {
      check('显卡长度', gpu.lengthMm <= pcCase.maxGpuLengthMm ? 'PASS' : 'FAIL', `${gpu.lengthMm}mm / 机箱上限 ${pcCase.maxGpuLengthMm}mm`);
    } else {
      check('显卡长度', 'WARN', '目录缺少显卡长度或机箱限长。');
    }
  }

  if (valueOf(cooler.heightMm) !== null && valueOf(pcCase.maxCoolerHeightMm) !== null) {
    check('散热器高度', cooler.heightMm <= pcCase.maxCoolerHeightMm ? 'PASS' : 'FAIL', `${cooler.heightMm}mm / 机箱上限 ${pcCase.maxCoolerHeightMm}mm`);
  } else {
    check('散热器高度', 'WARN', '目录缺少散热器高度或机箱限高。');
  }
  if (Array.isArray(cooler.supportedSockets) && cpu.socket) {
    check('散热器插槽', cooler.supportedSockets.includes(cpu.socket) ? 'PASS' : 'FAIL', `${cpu.socket} / 支持 ${cooler.supportedSockets.join('、')}`);
  } else {
    check('散热器插槽', 'WARN', '目录缺少散热器支持插槽信息。');
  }
  if (valueOf(cooler.ratedTdpW) !== null && valueOf(cpu.tdpW) !== null) {
    check('散热能力', cooler.ratedTdpW >= cpu.tdpW ? 'PASS' : 'WARN', `散热标称 ${cooler.ratedTdpW}W / CPU ${cpu.tdpW}W`);
  } else {
    check('散热能力', 'WARN', '目录缺少散热能力或 CPU 功耗信息。');
  }

  const estimatedLoad = (valueOf(cpu.tdpW) || 0) + (gpu ? valueOf(gpu.powerW) || 0 : 0) + 150;
  if (valueOf(psu.wattageW) !== null && estimatedLoad > 150) {
    check('电源功率', psu.wattageW >= estimatedLoad ? 'PASS' : 'FAIL', `建议余量估算 ${estimatedLoad}W / 电源 ${psu.wattageW}W`);
  } else {
    check('电源功率', 'WARN', '目录缺少 CPU、显卡或电源功率信息。');
  }
  if (gpu) {
    const required = gpu.powerConnectors || [];
    const supported = psu.connectors || [];
    const allPresent = required.every((connector) => supported.includes(connector));
    check('显卡供电接口', required.length ? (allPresent ? 'PASS' : 'FAIL') : 'WARN', required.length ? `${required.join('、')}` : '目录未记录显卡供电接口。');
  }
  const supportedStorage = board.storageInterfaces || [];
  if (storage.interface) {
    check('存储接口', supportedStorage.includes(storage.interface) ? 'PASS' : 'FAIL', `${storage.interface} / 主板支持 ${supportedStorage.join('、') || '未知'}`);
  } else {
    check('存储接口', 'WARN', '目录缺少存储接口信息。');
  }

  const memoryGb = valueOf(memory.capacityGb) || 0;
  check('用途内存需求', memoryGb >= useCase.minMemoryGb ? 'PASS' : 'FAIL', `${memoryGb}GB / 用途最低 ${useCase.minMemoryGb}GB`);
  const storageGb = valueOf(storage.capacityGb) || 0;
  check('用途存储需求', storageGb >= useCase.minStorageGb ? 'PASS' : 'FAIL', `${storageGb}GB / 用途最低 ${useCase.minStorageGb}GB`);
  if (gpu?.recommendedPsuW) {
    check('显卡厂商电源建议', psu.wattageW >= gpu.recommendedPsuW ? 'PASS' : 'FAIL', `电源 ${psu.wattageW}W / 显卡厂商建议至少 ${gpu.recommendedPsuW}W`);
  }
  if (useCase.requiresNvidia) {
    check('CUDA 支持', byCategory.gpu?.brand === 'NVIDIA' ? 'PASS' : 'FAIL', '明确的 CUDA 需求要求支持 CUDA 的 NVIDIA 独立显卡；具体版本与显存需另行核对。');
  }

  return checks;
}

function productOptions(parts, offers, preference, allowDemo, now) {
  return Object.fromEntries(CATEGORY_ORDER.map((category) => [
    category,
    parts.filter((part) => part.category === category).flatMap((part) =>
      offersForPart(part, offers, preference, allowDemo, now).map((offer) => ({ part, offer }))
    )
  ]));
}

function qualityScore(parts, useCase) {
  const byCategory = Object.fromEntries(parts.map((part) => [part.category, part]));
  const cpuScore = valueOf(byCategory.cpu?.specs?.relativeScore) || 25;
  const gpuScore = valueOf(byCategory.gpu?.specs?.relativeScore) || 0;
  const memoryGb = valueOf(byCategory.memory?.specs?.capacityGb) || 0;
  const storageGb = valueOf(byCategory.storage?.specs?.capacityGb) || 0;
  const memoryScore = Math.min(memoryGb / useCase.minMemoryGb, 1.5) * 8;
  const storageScore = Math.min(storageGb / useCase.minStorageGb, 1.5) * 5;
  const preferenceBonus = useCase.preferNvidia && byCategory.gpu?.brand === 'NVIDIA' ? 20 : 0;
  return cpuScore * useCase.cpuWeight + gpuScore * useCase.gpuWeight + memoryScore + storageScore + preferenceBonus;
}

function enumerateBuilds(options, useCase, budget, now) {
  const categories = ['cpu', 'motherboard', 'memory', 'storage', 'psu', 'case', 'cooler'];
  if (useCase.needsGpu) categories.splice(3, 0, 'gpu');
  const missingCategories = categories.filter((category) => !options[category]?.length);
  if (missingCategories.length) return { builds: [], missingCategories };

  const builds = [];
  const selected = [];
  const visit = (index) => {
    if (index === categories.length) {
      const byCategory = Object.fromEntries(selected.map((entry) => [entry.part.category, entry]));
      if (!useCase.needsGpu && !byCategory.cpu.part.specs.integratedGraphics) return;
      const parts = selected.map((entry) => entry.part);
      const checks = evaluateCompatibility(parts, useCase);
      if (checks.some((item) => item.result === 'FAIL')) return;
      const entries = selected.map((entry) => ({
        ...entry,
        total: offerTotal(entry.offer)
      }));
      const total = entries.reduce((sum, entry) => sum + entry.total, 0);
      if (total > budget) return;
      const quality = qualityScore(parts, useCase);
      const budgetUse = total / budget;
      const preferredCondition = useCase.preference === 'new' ? '全新' : useCase.preference === 'used' ? '二手' : null;
      const conditionBonus = preferredCondition ? entries.filter((entry) => !entry.offer.isDemo && entry.offer.condition === preferredCondition).length * 2 : 0;
      const rating = quality * 0.76 + budgetUse * 24 + conditionBonus;
      builds.push({ entries, total, checks, quality, rating, isDemo: entries.some((entry) => entry.offer.isDemo) });
      return;
    }

    const category = categories[index];
    for (const option of options[category] || []) {
      const subtotal = selected.reduce((sum, entry) => sum + offerTotal(entry.offer), 0);
      if (subtotal + offerTotal(option.offer) > budget) continue;
      const selectedCpu = selected.find((entry) => entry.part.category === 'cpu');
      if (category === 'motherboard' && selectedCpu?.part.specs.socket !== option.part.specs.socket) continue;
      selected.push(option);
      visit(index + 1);
      selected.pop();
    }
  };
  visit(0);
  builds.sort((a, b) => b.rating - a.rating || a.total - b.total);
  return { builds, missingCategories: [] };
}

export function recommendBuild({ catalog, offers, budget, use = 'gaming', preference = 'mixed', includeDemo = false, details = '' }) {
  const numericBudget = Number(budget);
  if (!Number.isFinite(numericBudget) || numericBudget < 1000 || numericBudget > 100000) {
    return { error: '预算请填写 1,000 到 100,000 元之间的金额。' };
  }
  if (!USE_CASES[use]) return { error: '请选择支持的用途场景。' };
  if (!['new', 'mixed', 'used'].includes(preference)) return { error: '请选择支持的价格偏好。' };
  const requirements = deriveRequirements({ use, details, budget: numericBudget });
  const useCase = { ...USE_CASES[requirements.use], ...requirements, preference, requiresNvidia: /\bcuda\b/i.test(details) };

  const now = Date.now();
  const availableOffers = [...(offers || [])].filter((offer) => offerTotal(offer) !== null);
  const options = productOptions(catalog || [], availableOffers, preference, Boolean(includeDemo), now);
  const { builds, missingCategories } = enumerateBuilds(options, useCase, numericBudget, now);
  if (!builds.length) {
    return {
      error: missingCategories.length
        ? `报价池里还缺少：${missingCategories.map((category) => CATEGORY_LABELS[category]).join('、')}。`
        : '当前预算内没有找到通过兼容规则的完整配置。可以补充商品报价、提高预算，或尝试混合新旧渠道。',
      missingCategories,
      notes: includeDemo ? ['演示报价不是实时价格，仅用于体验配置流程。'] : []
    };
  }

  const build = builds[0];
  const activeParts = build.entries.map((entry) => entry.part);
  const checks = evaluateCompatibility(activeParts, useCase);
  const config = {
    use: useCase.label,
    budget: numericBudget,
    total: Math.round(build.total * 100) / 100,
    remaining: Math.round((numericBudget - build.total) * 100) / 100,
    relativeScore: Math.round(build.quality * 10) / 10,
    scoreLabel: '目录内相对评分，不代表实测跑分',
    isDemo: build.isDemo,
    parts: build.entries.map(({ part, offer, total }) => ({
      category: part.category,
      categoryLabel: CATEGORY_LABELS[part.category],
      part,
      offer,
      total
    })),
    checks,
    warnings: checks.filter((item) => item.result === 'WARN'),
    requirements,
    compatibility: checks.every((item) => item.result === 'PASS') ? 'verified' : 'needs-confirmation'
  };
  return { config, alternatives: builds.slice(1, 4).map((item) => ({ total: Math.round(item.total * 100) / 100, relativeScore: Math.round(item.quality * 10) / 10, isDemo: item.isDemo })) };
}

export { CATEGORY_LABELS, CATEGORY_ORDER, USE_CASES, evaluateCompatibility, offersForPart, qualityScore };

