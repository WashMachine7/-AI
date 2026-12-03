import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { recommendBuild } from '../src/recommend.js';

const catalog = JSON.parse(await fs.readFile(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const demoOffers = JSON.parse(await fs.readFile(new URL('../data/demo-offers.json', import.meta.url), 'utf8'));

function offerFor(part, overrides = {}) {
  return {
    id: `offer-${part.id}`, partId: part.id, marketplace: 'manual',
    title: `本地测试报价 ${part.name}`, price: 200, shipping: 0, condition: '全新',
    checkedAt: new Date(Date.now() - 1000).toISOString(),
    sourceMethod: 'user-confirmed', isLive: false, isDemo: false, ...overrides
  };
}

function fixture() {
  const parts = [
    {
      id: 'test-cpu', category: 'cpu', name: '测试核显 CPU', brand: 'Test', specsVerified: true,
      specs: { socket: 'AM4', memoryType: 'DDR4', tdpW: 65, integratedGraphics: true, relativeScore: 75, maxMemoryGb: 128 }
    },
    {
      id: 'test-board', category: 'motherboard', name: '测试主板', brand: 'Test', specsVerified: true,
      specs: {
        socket: 'AM4', memoryType: 'DDR4', formFactor: 'mATX', memorySlots: 4,
        maxMemoryGb: 128, storageInterfaces: ['M.2 NVMe', 'SATA'], biosSupport: { 'test-cpu': true }
      }
    },
    {
      id: 'test-memory', category: 'memory', name: '测试 32GB 内存', brand: 'Test', specsVerified: true,
      specs: { memoryType: 'DDR4', capacityGb: 32, sticks: 2 }
    },
    {
      id: 'test-gpu', category: 'gpu', name: '测试 NVIDIA 显卡', brand: 'NVIDIA', specsVerified: true,
      specs: { lengthMm: 250, powerW: 120, recommendedPsuW: 550, powerConnectors: ['8-pin PCIe'], relativeScore: 80 }
    },
    {
      id: 'test-storage', category: 'storage', name: '测试 1TB 固态', brand: 'Test', specsVerified: true,
      specs: { interface: 'M.2 NVMe', capacityGb: 1024 }
    },
    {
      id: 'test-psu', category: 'psu', name: '测试 550W 电源', brand: 'Test', specsVerified: true,
      specs: { wattageW: 550, lengthMm: 150, connectors: ['24-pin', 'CPU 8-pin', '8-pin PCIe'] }
    },
    {
      id: 'test-case', category: 'case', name: '测试机箱', brand: 'Test', specsVerified: true,
      specs: { formFactors: ['mATX', 'Mini-ITX'], maxGpuLengthMm: 320, maxCoolerHeightMm: 160, maxPsuLengthMm: 180 }
    },
    {
      id: 'test-cooler', category: 'cooler', name: '测试散热器', brand: 'Test', specsVerified: true,
      specs: { supportedSockets: ['AM4'], heightMm: 154, ratedTdpW: 180 }
    }
  ];
  return { catalog: parts, offers: parts.map((part) => offerFor(part)), budget: 5000, use: 'gaming' };
}

function partOf(input, category) {
  return input.catalog.find((part) => part.category === category);
}

function selectedPart(config, category) {
  return config.parts.find((entry) => entry.category === category)?.part;
}

function assertBuild(result) {
  assert.ok(result.config, result.error || '应生成完整配置');
  assert.ok(result.config.total <= result.config.budget);
  assert.equal(result.config.checks.some((check) => check.result === 'FAIL'), false);
  return result.config;
}

function assertNoBuild(result) {
  assert.equal(result.config, undefined);
  assert.equal(typeof result.error, 'string');
  assert.ok(result.error.length > 0);
}

test('电源尺寸、基础供电接口和未知规格分别拒绝或提示复核', () => {
  const oversized = fixture();
  partOf(oversized, 'psu').specs.lengthMm = 200;
  assertNoBuild(recommendBuild(oversized));
  const missingConnector = fixture();
  partOf(missingConnector, 'psu').specs.connectors = ['8-pin PCIe'];
  assertNoBuild(recommendBuild(missingConnector));
  const unknown = fixture();
  delete partOf(unknown, 'psu').specs.lengthMm;
  const config = assertBuild(recommendBuild(unknown));
  assert.equal(config.compatibility, 'needs-confirmation');
  assert.ok(config.warnings.some((warning) => warning.label === '电源长度'));
});

test('随附演示报价仅在主动启用后参与推荐，空报价池不会凭空产生价格', () => {
  const input = { catalog, offers: demoOffers, budget: 100000, use: 'gaming' };
  assertNoBuild(recommendBuild(input));
  assertNoBuild(recommendBuild({ ...input, includeDemo: false }));
  assertNoBuild(recommendBuild({ ...input, offers: [], includeDemo: true }));
  const config = assertBuild(recommendBuild({ ...input, includeDemo: true }));
  assert.equal(config.isDemo, true);
  assert.equal(config.parts.every((entry) => entry.offer.isDemo === true), true);
});

test('关闭演示报价时只选择有效真实报价，启用后同一型号仍优先真实报价', () => {
  const input = fixture();
  input.offers.push(...input.catalog.map((part) => offerFor(part, {
    id: `demo-${part.id}`, marketplace: 'demo', price: 1, checkedAt: null, isDemo: true
  })));
  for (const includeDemo of [false, true]) {
    const config = assertBuild(recommendBuild({ ...input, includeDemo }));
    assert.equal(config.isDemo, false);
    assert.equal(config.parts.some((entry) => entry.offer.isDemo), false);
    assert.equal(config.total, 1600);
  }
});

test('办公演示配置包含核显 CPU，不强制购买独立显卡', () => {
  const config = assertBuild(recommendBuild({ catalog, offers: demoOffers, budget: 100000, use: 'office', includeDemo: true }));
  assert.equal(selectedPart(config, 'cpu').specs.integratedGraphics, true);
  assert.equal(selectedPart(config, 'gpu'), undefined);
  assert.equal(config.parts.length, 7);
});

test('办公报价中只有无核显 CPU 时拒绝输出无显示能力的方案', () => {
  const input = fixture();
  partOf(input, 'cpu').specs.integratedGraphics = false;
  assertNoBuild(recommendBuild({ ...input, use: 'office' }));
});

test('报价与运费合计必须服从预算硬上限，恰好等于预算可以通过', () => {
  const input = fixture();
  input.offers[0].shipping = 50;
  const config = assertBuild(recommendBuild({ ...input, budget: 1650 }));
  assert.equal(config.total, 1650);
  assert.equal(config.remaining, 0);
  assertNoBuild(recommendBuild({ ...input, budget: 1649 }));
});

test('预算输入低于最低值、超过最高值或非有限数字时拒绝推荐', () => {
  const input = fixture();
  for (const budget of [999, 100001, NaN, Infinity]) {
    const result = recommendBuild({ ...input, budget });
    assertNoBuild(result);
    assert.match(result.error, /预算/);
  }
});

test('兼容基准配置通过全部硬性规则', () => {
  const config = assertBuild(recommendBuild(fixture()));
  assert.equal(config.total, 1600);
  assert.equal(config.parts.length, 8);
  assert.equal(config.compatibility, 'verified');
});

const incompatibilities = [
  ['CPU 与主板插槽不同', (input) => { partOf(input, 'motherboard').specs.socket = 'AM5'; }],
  ['内存 DDR 代际不同', (input) => { partOf(input, 'memory').specs.memoryType = 'DDR5'; }],
  ['显卡长度超过机箱限长', (input) => { partOf(input, 'gpu').specs.lengthMm = 321; }],
  ['电源缺少显卡供电接口', (input) => { partOf(input, 'psu').specs.connectors = ['24-pin', 'CPU 8-pin']; }],
  ['电源功率低于部件负载与余量', (input) => { partOf(input, 'psu').specs.wattageW = 300; }],
  ['电源满足估算负载但低于显卡厂商建议', (input) => { partOf(input, 'gpu').specs.recommendedPsuW = 650; }]
];

for (const [label, mutate] of incompatibilities) {
  test(`不兼容配置被拒绝：${label}`, () => {
    const input = fixture();
    mutate(input);
    const result = recommendBuild(input);
    assertNoBuild(result);
    assert.deepEqual(result.missingCategories, []);
  });
}

test('创作配置必须至少 32GB 内存与 1TB 存储', () => {
  const input = fixture();
  const config = assertBuild(recommendBuild({ ...input, use: 'creator' }));
  assert.ok(selectedPart(config, 'memory').specs.capacityGb >= 32);
  assert.ok(selectedPart(config, 'storage').specs.capacityGb >= 1024);
  for (const [category, capacity] of [['memory', 16], ['storage', 512]]) {
    const insufficient = fixture();
    partOf(insufficient, category).specs.capacityGb = capacity;
    assertNoBuild(recommendBuild({ ...insufficient, use: 'creator' }));
  }
});

test('办公输入中的 4K 视频描述提升为创作用途并启用独显与容量门槛', () => {
  const input = fixture();
  const config = assertBuild(recommendBuild({ ...input, use: 'office', details: '需要处理 4K 视频素材' }));
  assert.equal(config.requirements.use, 'creator');
  assert.equal(config.requirements.minMemoryGb, 32);
  assert.equal(config.requirements.minStorageGb, 1024);
  assert.equal(config.requirements.needsGpu, true);
  assert.ok(selectedPart(config, 'gpu'));
  partOf(input, 'memory').specs.capacityGb = 16;
  assertNoBuild(recommendBuild({ ...input, use: 'office', details: '需要处理 4K 视频素材' }));
});

test('明确 CUDA 需求只接受 NVIDIA，即使非 NVIDIA 显卡评分更高', () => {
  const input = fixture();
  const amd = partOf(input, 'gpu');
  amd.brand = 'AMD';
  amd.specs.relativeScore = 500;
  const details = '使用 CUDA 做本地 AI 推理';
  assertNoBuild(recommendBuild({ ...input, details }));
  const nvidia = structuredClone(amd);
  nvidia.id = 'test-nvidia-cuda';
  nvidia.brand = 'NVIDIA';
  nvidia.name = '支持 CUDA 的测试 NVIDIA 显卡';
  nvidia.specs.relativeScore = 30;
  input.catalog.push(nvidia);
  input.offers.push(offerFor(nvidia));
  const config = assertBuild(recommendBuild({ ...input, details }));
  assert.equal(selectedPart(config, 'gpu').id, nvidia.id);
  assert.equal(selectedPart(config, 'gpu').brand, 'NVIDIA');
  assert.equal(config.checks.find((check) => check.label === 'CUDA 支持')?.result, 'PASS');
});

test('过期人工报价和官方 API 报价被排除，允许使用同型号的有效新报价', () => {
  const cases = [
    { sourceMethod: 'user-confirmed', age: 13 * 60 * 60 * 1000 },
    { sourceMethod: 'official-api', age: 31 * 60 * 1000 }
  ];
  for (const { sourceMethod, age } of cases) {
    const input = fixture();
    const gpuOffer = input.offers.find((offer) => offer.partId === 'test-gpu');
    gpuOffer.checkedAt = new Date(Date.now() - age).toISOString();
    gpuOffer.sourceMethod = sourceMethod;
    gpuOffer.price = 1;
    assertNoBuild(recommendBuild(input));
    input.offers.push(offerFor(partOf(input, 'gpu'), { id: `fresh-${sourceMethod}`, price: 300 }));
    const config = assertBuild(recommendBuild(input));
    assert.equal(config.parts.find((entry) => entry.category === 'gpu').offer.id, `fresh-${sourceMethod}`);
  }
});

test('缺少时间和未来时间的人工报价不会用于购买配置', () => {
  for (const checkedAt of [null, 'not-a-date', new Date(Date.now() + 60 * 60 * 1000).toISOString()]) {
    const input = fixture();
    input.offers.find((offer) => offer.partId === 'test-gpu').checkedAt = checkedAt;
    assertNoBuild(recommendBuild(input));
  }
});

test('部分使用演示报价时整套配置仍标为演示，关闭演示后不能补齐该方案', () => {
  const input = fixture();
  const gpuOffer = input.offers.find((offer) => offer.partId === 'test-gpu');
  Object.assign(gpuOffer, { id: 'partial-demo-gpu', marketplace: 'demo', isDemo: true, checkedAt: null });
  assertNoBuild(recommendBuild({ ...input, includeDemo: false }));
  const config = assertBuild(recommendBuild({ ...input, includeDemo: true }));
  assert.equal(config.isDemo, true);
  assert.equal(config.parts.filter((entry) => entry.offer.isDemo).length, 1);
  assert.ok(config.parts.some((entry) => !entry.offer.isDemo));
});

test('人工未知成色报价被排除，已知成色报价可以补齐配置', () => {
  const input = fixture();
  input.offers.find((offer) => offer.partId === 'test-gpu').condition = '未知';
  assertNoBuild(recommendBuild(input));
  input.offers.push(offerFor(partOf(input, 'gpu'), { id: 'known-condition-gpu', condition: '二手' }));
  const config = assertBuild(recommendBuild(input));
  assert.equal(config.parts.find((entry) => entry.category === 'gpu').offer.id, 'known-condition-gpu');
});

test('NaN 和无限金额被排除，既不产生 NaN 总价也不屏蔽有效替代报价', () => {
  for (const invalid of [{ price: NaN }, { shipping: NaN }, { price: Infinity }, { shipping: Infinity }]) {
    const input = fixture();
    Object.assign(input.offers.find((offer) => offer.partId === 'test-gpu'), invalid);
    assertNoBuild(recommendBuild(input));
    input.offers.push(offerFor(partOf(input, 'gpu'), { id: 'finite-gpu-offer' }));
    const config = assertBuild(recommendBuild(input));
    assert.ok(Number.isFinite(config.total));
    assert.equal(config.parts.find((entry) => entry.category === 'gpu').offer.id, 'finite-gpu-offer');
  }
});
