import type { ScopeRuleFeedback } from '@/lib/report/bundle-contract'
import { sampleSha } from './sky-hop'

// Recorded from version 1.1.0 at 8ddc8b0 using the fictional Sky Hop evidence.
export function legacySkyHopRuleFeedback(): ScopeRuleFeedback {
  const activity = 'The collected history contains 12 included commits across 6 dated days. This records checkpoints, not time spent.'
  const naming = '4 of 12 messages use a generic label such as “update” or “fix” (rule: at least 25%). Name the specific behavior or problem changed so the history is easier to follow.'
  return {
    rulesVersion: '1.1.0',
    observations: [
      { id: 'rule-activity', ruleId: 'activity', kind: 'strength', text: activity, evidence: [1, 2, 3, 4, 5].map(id => ({ commitSha: sampleSha(id), path: null })) },
      { id: 'rule-generic-messages', ruleId: 'generic-messages', kind: 'improvement', text: naming, evidence: [4, 7, 9, 12].map(id => ({ commitSha: sampleSha(id), path: null })) },
      { id: 'rule-push-timing', ruleId: 'push-timing', kind: 'limitation', text: 'This history shows commit author dates, not when commits were pushed. Regular pushing and work duration cannot be verified from this report.', evidence: [] },
    ],
    summary: { activeDays: 6, genericMessageCount: 4, messageCount: 12, longestScheduledGap: 1 },
    feedbackDraft: `${activity}\n\n${naming}`,
  }
}
