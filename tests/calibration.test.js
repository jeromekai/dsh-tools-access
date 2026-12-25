import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrateTurnBudget, percentile90, primaryTaskType, routeParts, calibrationKey } from '../lib/calibration.js';

function sample(i) {
  return { model: 'deepseek-chat', effort: 'high', taskType: 'coding', actualTokens: 1000 * i, toolCalls: 10 * i };
}

test('p90 校准：冷启动用保守底档，样本达标后按模型×思考强度×任务类型放大并封顶', () => {
  const base = { maxCalls: 20, maxTokens: 20000, warnRatio: 0.8 };
  const cold = calibrateTurnBudget(base, [sample(1), sample(2)], {
    modelSelection: { model: 'deepseek-chat', reasoningEffort: 'high' }, taskType: 'coding',
    options: { minSamples: 5, safetyFactor: 1.2, maxMultiplier: 4 },
  });
  assert.equal(cold.maxCalls, 20);
  assert.equal(cold.calibration.applied, false);
  assert.equal(cold.calibration.reason, 'cold_start');

  const samples = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(sample);
  const calibrated = calibrateTurnBudget(base, samples, {
    modelSelection: { model: 'deepseek-chat', reasoningEffort: 'high' }, taskType: 'coding',
    options: { minSamples: 5, safetyFactor: 1.2, maxMultiplier: 4 },
  });
  assert.equal(calibrated.calibration.applied, true);
  assert.equal(calibrated.calibration.samples, 10);
  assert.equal(calibrated.calibration.p90Calls, Math.ceil(percentile90([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) * 1.2));
  assert.equal(calibrated.calibration.p90Calls, 110, 'p90 调用数 × 安全系数');
  assert.equal(calibrated.maxCalls, 80, '不超过 maxMultiplier（20 × 4）');
  assert.equal(calibrated.calibration.p90Tokens, 10920, 'p90 token × 安全系数');
  assert.equal(calibrated.maxTokens, 20000, '低于配置底档时保持保守底档');
});

test('p90 校准：按模型/思考强度/任务类型分组，缺样本组不受他组影响', () => {
  const base = { maxCalls: 20, maxTokens: 20000, warnRatio: 0.8 };
  const samples = Array.from({ length: 10 }, (_, i) => sample(i + 1));
  const other = calibrateTurnBudget(base, samples, {
    modelSelection: { model: 'deepseek-chat', reasoningEffort: 'low' }, taskType: 'coding',
    options: { minSamples: 5 },
  });
  assert.equal(other.calibration.applied, false);
  assert.equal(primaryTaskType(['simple_qa', 'coding']), 'coding');
  assert.deepEqual(routeParts({ model: 'm', reasoningEffort: 'high' }), { model: 'm', effort: 'high' });
  assert.equal(calibrationKey({ model: 'm', effort: 'high', taskType: 'coding' }), 'm|high|coding');
});
