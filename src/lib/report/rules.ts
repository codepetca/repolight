import type { RepositoryReport } from '@/lib/report/contract'
import type { ReportContext, ScopeFacts, ScopeRuleFeedback } from '@/lib/report/bundle-contract'
import type { RuleFeedback, RuleObservation } from '@/lib/report/public'

export const RULE_THRESHOLDS = { genericMessageShare: 0.25, concentratedDayShare: 0.5, largeChangeLines: 200, largeChangeShare: 0.5, scheduledGap: 3 } as const
const genericMessage = /^(?:update(?:s| files?)?|fix(?:es| bugs?)?|changes?|work|wip|progress|done|final|polish|stuff|test|initial commit)[.!\s]*$/i
const scopeThresholds = {
  genericSubjects: 2, genericShare: 0.25,
  plannedDates: 5, missedDates: 2, missedShare: 0.25, strongMissedShare: 0.5,
  timingCommits: 4, finalQuarterShare: 0.5, strongFinalQuarterShare: 0.75,
  sourceLines: 40, sourceCheckpoints: 2, linesPerCheckpoint: 5, dominantSourceShare: 0.5,
} as const

const generatedDirectory = /(?:^|\/)(?:build|dist|coverage|generated|node_modules|vendor|target|out|bin|obj|\.next|\.nuxt|\.svelte-kit|\.venv|site-packages|library\/packagecache)\//i
const generatedFile = /(?:\.min\.(?:js|mjs|cjs|css)|(?:^|[._/])generated\.[^/]+|\.g\.(?:cs|dart)|\.designer\.cs)$/i
const sourceExtensions = new Set([
  'java', 'kt', 'kts', 'scala', 'groovy', 'clj', 'cljs', 'cljc', 'cs', 'fs', 'fsx', 'vb',
  'swift', 'm', 'mm', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hxx', 'rs', 'go', 'zig', 'nim',
  'py', 'pyw', 'rb', 'php', 'lua', 'r', 'jl', 'ex', 'exs', 'erl', 'hrl', 'hs', 'lhs', 'elm', 'dart',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'vue', 'svelte', 'astro', 'htm', 'html', 'fxml',
  'css', 'scss', 'sass', 'less', 'gd', 'gdshader', 'shader', 'hlsl', 'glsl', 'vert', 'frag',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql',
])

/** Transparent rules describe visible evidence, never effort, achievement or code authorship. */
type RuleFacts = Pick<RepositoryReport, 'commits' | 'coverage' | 'baseline' | 'activity' | 'timeline' | 'scheduledProjectDates' | 'heatmap'> & { metrics: Pick<RepositoryReport['metrics'], 'busiestDayShare'> }
type RuleDraft = Omit<RuleFeedback, 'rulesVersion'>
type ReportCommit = RepositoryReport['commits'][number]
type AddObservation = (ruleId: string, kind: RuleObservation['kind'], text: string, evidence?: RuleObservation['evidence']) => void
const commitEvidence = (commits: ReportCommit[]) => commits.slice(0, 5).map(commit => ({ commitSha: commit.sha, path: null }))

export function buildRuleFeedback(report: RepositoryReport): RuleFeedback {
  return { rulesVersion: '1.0.0', ...calculateRuleFeedback(report, report.attribution.status === 'matched') }
}

export function buildScopeRuleFeedback(context: ReportContext, facts: ScopeFacts): ScopeRuleFeedback {
  return { rulesVersion: '1.2.0', ...calculateRuleFeedback({ ...context, ...facts }, true, context) }
}

function calculateRuleFeedback(report: RuleFacts, identityAvailable: boolean, context?: ReportContext): RuleDraft {
  const observations: RuleObservation[] = []
  const add: AddObservation = (ruleId, kind, text, evidence = []) => {
    observations.push({ id: `rule-${ruleId}`, ruleId, kind, text, evidence })
  }
  const n = report.commits.length
  const generic = report.commits.filter(commit => genericMessage.test((context ? commit.message.split('\n', 1)[0] : commit.message).trim()))
  const datedComplete = report.coverage.history === 'complete' && identityAvailable && report.activity.undatedCommitCount === 0
  const active = new Set(report.timeline.map(point => point.date))
  if (report.coverage.history !== 'complete' || report.coverage.files !== 'complete' || report.baseline.status !== 'applied' || report.activity.undatedCommitCount) {
    add('coverage', 'limitation', 'This report describes collected, attributable evidence. Incomplete collection, missing dates or unreviewed starter history limit conclusions; partial values are not exact totals.')
  }
  if (!n) add('no-commits', 'limitation', context ? 'No included commits were observed in this scope and period. Check dates, exclusions and collection status before drawing conclusions.' : 'No included commits matched the configured identity and period. Check the login, dates, exclusions and collection status before drawing conclusions.')
  if (n) add('activity', 'strength', `The collected history contains ${n} included commit${n === 1 ? '' : 's'} across ${active.size} dated day${active.size === 1 ? '' : 's'}. This records checkpoints, not time spent.`, commitEvidence(report.commits))

  if (context) {
    if (generic.length >= scopeThresholds.genericSubjects && generic.length / n >= scopeThresholds.genericShare) {
      add('generic-messages', 'improvement', `${generic.length} of ${n} included commits use a generic subject such as “update” or “fix”. Name the specific behavior or problem changed so the history is easier to follow.`, commitEvidence(generic))
    }
  } else if (n && generic.length / n >= RULE_THRESHOLDS.genericMessageShare) {
    add('generic-messages', 'improvement', `${generic.length} of ${n} messages use a generic label such as “update” or “fix” (rule: at least 25%). Name the specific behavior or problem changed so the history is easier to follow.`, commitEvidence(generic))
  }
  const { longestScheduledGap, skipDraftRule } = context
    ? addScopedReviewQuestions(report, context, datedComplete, add)
    : { longestScheduledGap: addLegacyReviewQuestions(report, datedComplete ? report.scheduledProjectDates : null, active, add), skipDraftRule: null }
  add('push-timing', 'limitation', 'This history shows commit author dates, not when commits were pushed. Regular pushing and work duration cannot be verified from this report.')
  const feedback = observations.filter(item => item.kind !== 'limitation' && item.ruleId !== skipDraftRule).map(item => item.text)
  if (!feedback.length) feedback.push('There is not enough attributable history to draft workflow feedback. Check the report limitations and configuration.')
  if (observations.some(item => item.ruleId === 'coverage')) feedback.unshift('Some evidence is incomplete or starter history has not been reviewed; treat these observations as provisional.')
  return { observations, summary: { activeDays: active.size, genericMessageCount: generic.length, messageCount: n, longestScheduledGap }, feedbackDraft: feedback.join('\n\n') }
}

function addScopedReviewQuestions(report: RuleFacts, context: ReportContext, datedComplete: boolean, add: AddObservation) {
  const start = Date.parse(context.period.startAt)
  const end = Date.parse(context.period.endAt)
  const eligibilityComplete = !context.exclusions.pathPrefixes.length || report.coverage.files === 'complete'
  const reviewedBaseline = report.baseline.status === 'applied'
  const closedPeriod = datedComplete && reviewedBaseline && eligibilityComplete && Date.parse(context.snapshot.capturedAt) >= end
  let longestScheduledGap = null
  let qualifyingGapShare = null
  let qualifyingLateShare = null
  const schedule = context.scheduledProjectDates
  if (closedPeriod && schedule && schedule.length >= scopeThresholds.plannedDates && report.timeline.length >= 2) {
    let longest = { count: 0, before: report.timeline[0], after: report.timeline[1] }
    for (let index = 1; index < report.timeline.length; index++) {
      const before = report.timeline[index - 1], after = report.timeline[index]
      const count = schedule.filter(date => date > before.date && date < after.date).length
      if (count > longest.count) longest = { count, before, after }
    }
    longestScheduledGap = longest.count
    const gapShare = longest.count / schedule.length
    if (longest.count >= scopeThresholds.missedDates && gapShare >= scopeThresholds.missedShare) {
      qualifyingGapShare = gapShare
      const bracket = [longest.before.commitShas.at(-1)!, longest.after.commitShas[0]]
      add('scheduled-gap', 'review_question', `Between dated checkpoints on ${longest.before.date} and ${longest.after.date}, ${longest.count} consecutive planned project dates had no included commit (${longest.count} of ${schedule.length} confirmed dates in the period). For a future project, try recording a checkpoint when a specific change is ready.`, bracket.map(commitSha => ({ commitSha, path: null })))
    }
  }

  if (closedPeriod && report.commits.length >= scopeThresholds.timingCommits) {
    const finalQuarter = report.commits.filter(commit => commit.authoredAt !== null && (Date.parse(commit.authoredAt) - start) * 4 >= (end - start) * 3)
    const lateShare = finalQuarter.length / report.commits.length
    if (lateShare > scopeThresholds.finalQuarterShare) {
      qualifyingLateShare = lateShare
      add('concentration', 'review_question', `${finalQuarter.length} of ${report.commits.length} included commits have author dates in the final quarter of the selected period. For a future project, try recording checkpoints as changes become ready.`, commitEvidence(finalQuarter))
    }
  }

  if (datedComplete && reviewedBaseline && report.coverage.files === 'complete') {
    const changes = report.commits.map(commit => {
      const files = commit.files.filter(file => {
        const extension = /\.([^./]+)$/.exec(file.path)?.[1].toLowerCase()
        return file.additions + file.deletions > 0 && extension !== undefined && sourceExtensions.has(extension) && !generatedDirectory.test(file.path) && !generatedFile.test(file.path)
      })
      const lines = files.reduce((sum, file) => sum + file.additions + file.deletions, 0)
      return { sha: commit.sha, files, lines }
    })
    const total = changes.reduce((sum, change) => sum + change.lines, 0)
    const checkpoints = changes.filter(change => change.lines >= scopeThresholds.linesPerCheckpoint).length
    if (total >= scopeThresholds.sourceLines && checkpoints >= scopeThresholds.sourceCheckpoints) {
      const dominant = changes.find(change => change.lines / total > scopeThresholds.dominantSourceShare)
      if (dominant) {
        const evidence = dominant.files.slice(0, 5).map(file => ({ commitSha: dominant.sha, path: file.path }))
        add('large-change', 'review_question', `One commit accounts for ${dominant.lines} of ${total} observed added or deleted source lines. Consider splitting a future change into smaller checkpoints when the pieces can stand on their own.`, evidence)
      }
    }
  }
  let skipDraftRule: 'scheduled-gap' | 'concentration' | null = null
  if (qualifyingGapShare !== null && qualifyingLateShare !== null) {
    const preferGap = qualifyingGapShare >= scopeThresholds.strongMissedShare && qualifyingLateShare < scopeThresholds.strongFinalQuarterShare
    skipDraftRule = preferGap ? 'concentration' : 'scheduled-gap'
  }
  return { longestScheduledGap, skipDraftRule }
}

function addLegacyReviewQuestions(report: RuleFacts, schedule: string[] | null, active: Set<string>, add: AddObservation): number | null {
  let longestScheduledGap: number | null = null
  if (schedule?.length) {
    longestScheduledGap = 0
    let current = 0
    for (const date of schedule) {
      current = active.has(date) ? 0 : current + 1
      longestScheduledGap = Math.max(longestScheduledGap, current)
    }
  }
  if (report.commits.length && longestScheduledGap !== null && longestScheduledGap >= RULE_THRESHOLDS.scheduledGap) {
    add('scheduled-gap', 'review_question', `There is a gap of ${longestScheduledGap} consecutive scheduled project dates with no included dated commit (rule: at least 3). Describe how you recorded your work during that gap. Commit gaps do not establish absence or lack of effort.`, commitEvidence(report.commits))
  }
  if (report.commits.length >= 4 && report.metrics.busiestDayShare.value !== null && report.metrics.busiestDayShare.value >= RULE_THRESHOLDS.concentratedDayShare) {
    const busiest = [...report.timeline].sort((a, b) => b.commitCount - a.commitCount)[0]
    add('concentration', 'review_question', `${Math.round(report.metrics.busiestDayShare.value * 100)}% of included commits fall on ${busiest.date} (rule: at least 50%, with 4 or more commits). Explain which changes were recorded together and how you developed them.`, commitEvidence(report.commits.filter(commit => busiest.commitShas.includes(commit.sha))))
  }
  const totalChurn = report.commits.reduce((sum, commit) => sum + (commit.additions || 0) + (commit.deletions || 0), 0)
  if (report.heatmap.status === 'available' && totalChurn) {
    const large = report.commits.filter(commit => (commit.additions || 0) + (commit.deletions || 0) >= RULE_THRESHOLDS.largeChangeLines && ((commit.additions || 0) + (commit.deletions || 0)) / totalChurn >= RULE_THRESHOLDS.largeChangeShare)
    if (large.length) add('large-change', 'review_question', 'A single commit contains at least 200 added/deleted lines and at least 50% of observed changed lines. Walk through that change and demonstrate a small modification. A large change does not establish copying or AI use; changed lines can include formatting and repeated edits.', commitEvidence(large))
  }
  return longestScheduledGap
}
