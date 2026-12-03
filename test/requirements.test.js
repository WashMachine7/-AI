import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveRequirements } from '../src/requirements.js';

test('office template and English office keywords keep an integrated-graphics baseline', () => {
  const result = deriveRequirements({ use: 'office', details: 'Excel、Word 财务表格', budget: 3000 });
  assert.equal(result.use, 'office');
  assert.equal(result.minMemoryGb, 16);
  assert.equal(result.minStorageGb, 512);
  assert.equal(result.needsGpu, false);
  assert.equal(result.preferNvidia, false);
  assert.equal(result.needsManualReview, false);
});

test('Chinese and English video-editing descriptions raise memory and storage baselines', () => {
  for (const details of ['剪辑与视频制作', 'Premiere video editing', 'DaVinci Resolve']) {
    const result = deriveRequirements({ use: 'office', details });
    assert.equal(result.use, 'creator', details);
    assert.equal(result.minMemoryGb, 32, details);
    assert.equal(result.minStorageGb, 1024, details);
    assert.equal(result.needsGpu, true, details);
  }
});

test('3D applications request a renderer and VRAM review', () => {
  for (const details of ['3D 建模', 'Blender rendering', 'Maya']) {
    const result = deriveRequirements({ details });
    assert.equal(result.use, 'creator');
    assert.equal(result.preferNvidia, true);
    assert.equal(result.needsManualReview, true);
    assert.match(result.notes.join(' '), /渲染器.*显存/);
  }
});

test('local AI and explicit CUDA select NVIDIA and require workload confirmation', () => {
  for (const details of ['本地 AI 推理', 'local LLM', 'Ollama', 'ComfyUI', 'Stable Diffusion', 'CUDA']) {
    const result = deriveRequirements({ use: 'office', details });
    assert.equal(result.use, 'creator', details);
    assert.equal(result.needsGpu, true, details);
    assert.equal(result.preferNvidia, true, details);
    assert.equal(result.needsManualReview, true, details);
    assert.match(result.notes.join(' '), /显存/);
  }
});

test('4K video is a creator workflow rather than a gaming classification', () => {
  for (const details of ['4K 视频', 'video 4k', '4k footage']) {
    const result = deriveRequirements({ details });
    assert.equal(result.use, 'creator');
    assert.equal(result.minMemoryGb, 32);
    assert.equal(result.minStorageGb, 1024);
    assert.equal(result.needsManualReview, true);
    assert.match(result.notes.join(' '), /编码格式/);
  }
});

test('2K/4K games require resolution review without inventing FPS', () => {
  for (const details of ['2K 游戏', '4K gaming', '游戏 2560×1440', 'UHD games']) {
    const result = deriveRequirements({ details });
    assert.equal(result.use, 'gaming', details);
    assert.equal(result.needsGpu, true, details);
    assert.equal(result.needsManualReview, true, details);
    assert.match(result.notes.join(' '), /实际分辨率/);
    assert.doesNotMatch(result.notes.join(' '), /\d+\s*(?:fps|帧)/i);
  }
});

test('a monitor resolution alone does not imply gaming or a dedicated GPU', () => {
  const result = deriveRequirements({ use: 'office', details: '4K 显示器' });
  assert.equal(result.use, 'office');
  assert.equal(result.needsGpu, false);
  assert.equal(result.needsManualReview, true);
  assert.match(result.notes.join(' '), /显示器不计入/);
});

test('mixed gaming and creator workloads preserve the stronger requirements', () => {
  const result = deriveRequirements({ use: 'gaming', details: '还要剪辑和本地 AI' });
  assert.equal(result.use, 'creator');
  assert.equal(result.minMemoryGb, 32);
  assert.equal(result.needsGpu, true);
  assert.equal(result.preferNvidia, true);
});

test('unknown use and unrecognized supplement require a human review', () => {
  for (const input of [{ use: 'mystery', details: '某个内部软件' }, { use: 'gaming', details: '公司专用应用' }, {}]) {
    const result = deriveRequirements(input);
    assert.equal(result.needsManualReview, true);
    assert.match(result.notes.join(' '), /人工/);
  }
});

test('changing the budget never weakens workload requirements', () => {
  const low = deriveRequirements({ details: '本地 AI CUDA', budget: 1000 });
  const high = deriveRequirements({ details: '本地 AI CUDA', budget: 10000 });
  for (const field of ['use', 'minMemoryGb', 'minStorageGb', 'needsGpu', 'preferNvidia']) {
    assert.equal(low[field], high[field]);
  }
  assert.match(low.notes.join(' '), /预算 1,000 元/);
  assert.match(high.notes.join(' '), /预算 10,000 元/);
});

test('non-string and missing input fields are handled conservatively', () => {
  const result = deriveRequirements({ use: null, details: { arbitrary: true }, budget: Infinity });
  assert.equal(result.use, 'office');
  assert.equal(result.needsManualReview, true);
  assert.doesNotMatch(result.notes.join(' '), /Infinity/);
});
