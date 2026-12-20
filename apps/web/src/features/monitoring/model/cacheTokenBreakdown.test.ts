import { describe, expect, it } from 'vitest';
import { computeCacheHitRate, computeCacheTokenBreakdown } from './monitoringCenterPageModel';

describe('cache input buckets', () => {
  it('uses server-weighted buckets when a summary mixes model families', () => {
    const summary = {
      inputTokens: 515168309,
      cachedTokens: 539256117,
      cacheReadTokens: 537480891,
      cacheCreationTokens: 1775226,
      cacheInputTokens: 546684522,
      cacheHitTokens: 537480891,
    };
    expect(computeCacheHitRate(summary)).toBeCloseTo(0.98316, 5);
    expect(computeCacheHitRate({ ...summary, cacheInputTokens: 0, cacheHitTokens: 0 })).toBeNull();
  });

  it.each([
    ['gpt-6.2-astra', 77460, 76800, 76800, 0, 77460, 76800, 660],
    ['claude-opus-5-5', 358, 156598, 155731, 867, 156956, 155731, 1225],
    ['claude-opus-5-5', 122, 95807, 0, 95807, 95929, 0, 95929],
    ['gpt-6.2-astra', 100, 80, 0, 0, 100, 80, 20],
    ['claude-opus-5-5', 10, 80, 0, 0, 90, 80, 10],
    ['gpt-6.2-astra', 0, 0, 0, 0, 0, 0, 0],
  ])(
    'handles %s input %i cached %i read %i write %i',
    (model, input, cached, read, write, total, hit, miss) => {
      const tokens = {
        model,
        inputTokens: input,
        cachedTokens: cached,
        cacheReadTokens: read,
        cacheCreationTokens: write,
      };
      expect(computeCacheTokenBreakdown(tokens)).toMatchObject({
        inputSideTokens: total,
        hitTokens: hit,
        missTokens: miss,
        writeTokens: write,
      });
      expect(computeCacheHitRate(tokens)).toBe(total ? hit / total : null);
    }
  );
});
