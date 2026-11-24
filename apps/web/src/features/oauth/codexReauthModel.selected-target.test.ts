import { describe, expect, it } from 'vitest';
import type { AuthFileItem } from '@/types';
import { findCodexReauthTargetForInspection } from './codexReauthModel';

const credential = (name: string, accountId: string, provider = 'codex'): AuthFileItem => ({
  name,
  type: provider,
  provider,
  account_id: accountId,
  email: 'fixture@example.invalid',
});

describe('Codex selected target from inspection', () => {
  it('uses the current filename when a uniquely matched account was renamed', () => {
    const facts = { accountId: 'selected-account', runtimeId: 'old-name.json' };
    const result = findCodexReauthTargetForInspection(facts, [
      credential('old-name.json', 'different-account'),
      credential('new-name.json', 'selected-account'),
    ]);
    expect(result?.fileName).toBe('new-name.json');
  });

  it('does not pick a similarly named, missing, ambiguous, or non-Codex account', () => {
    const facts = { accountId: 'selected-account', runtimeId: 'old-name.json' };
    expect(findCodexReauthTargetForInspection(facts, [credential('old-name.json', 'different-account')])).toBeNull();
    expect(findCodexReauthTargetForInspection(facts, [credential('new-name.json', 'selected-account', 'claude')])).toBeNull();
    expect(findCodexReauthTargetForInspection(facts, [
      credential('first-copy.json', 'selected-account'), credential('second-copy.json', 'selected-account'),
    ])).toBeNull();
  });
});
