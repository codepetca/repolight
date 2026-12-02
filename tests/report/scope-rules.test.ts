import { describe, expect, it } from 'vitest'
import { makeRepositoryTarget } from '@/lib/engine/repo'
import type { AnalysisEvent } from '@/lib/engine/types'
import { buildPublicRepositoryBundle, type PublicRepositoryBuildInput } from '@/lib/report/bundle-build'
import { publicRepositoryBundleSchema } from '@/lib/report/bundle-contract'
import { periodFromDates } from '@/lib/report/public'
import { sampleSha, skyHopInput } from '../../fixtures/reports/sky-hop'

const fixture = skyHopInput()
const period = periodFromDates('2026-01-01', '2026-01-21', 'UTC')
const date = (day: number) => `2026-01-${String(day).padStart(2, '0')}`
const schedule = [1, 3, 6, 8, 13, 15, 17, 21].map(date)
const file = (filename: string, additions: number, deletions = 0) => ({ filename, additions, deletions, status: 'modified' })
const event = (id: number, day: number | string, title = `Describe change ${id}`, files: AnalysisEvent['files'] = [file('src/Main.java', 6)]): AnalysisEvent => ({
  ...fixture.events[0], externalId: sampleSha(id), title, authoredAt: typeof day === 'number' ? `${date(day)}T10:00:00Z` : day, files,
})

function input(events: AnalysisEvent[]): PublicRepositoryBuildInput {
  return {
    bundleRef: 'scope-rules-fixture',
    settings: { repositoryUrl: fixture.repositoryUrl, period, scheduledProjectDates: null, exclusions: fixture.exclusions, baselineReviewed: true },
    evidence: {
      target: makeRepositoryTarget(fixture.repositoryUrl, fixture.branch)!,
      snapshot: { ...fixture.snapshot, capturedAt: period.endAt }, events, coverage: fixture.coverage,
    },
  }
}

function observation(value: PublicRepositoryBuildInput, ruleId: string) {
  return buildPublicRepositoryBundle(value).overview.ruleFeedback.observations.find(item => item.ruleId === ruleId)
}

describe('scoped ratio-based workflow rules', () => {
  it('uses a ratio of generic subjects with at least two examples in each scope', () => {
    const events = Array.from({ length: 8 }, (_, index) => event(index + 1, 2, index === 0 ? 'Update\n\nAdd a longer description.' : index === 1 ? 'fix!' : `Update the score display (${index})`))
    events[1].githubLogin = 'another-contributor'
    const value = input(events)
    const bundle = buildPublicRepositoryBundle(value)
    const naming = bundle.overview.ruleFeedback.observations.find(item => item.ruleId === 'generic-messages')
    expect(naming).toMatchObject({ id: 'rule-generic-messages', text: expect.stringContaining('2 of 8'), evidence: [{ commitSha: sampleSha(1), path: null }, { commitSha: sampleSha(2), path: null }] })
    expect(bundle.contributors.every(entry => !entry.analysis.ruleFeedback.observations.some(item => item.ruleId === 'generic-messages'))).toBe(true)
    expect(observation(input(events.slice(0, 1)), 'generic-messages')).toBeUndefined()
    expect(observation(input([...events, event(9, 2)]), 'generic-messages')).toBeUndefined()
    expect(observation({ ...value, settings: { ...value.settings, baselineReviewed: false } }, 'generic-messages')).toBeDefined()
    expect(bundle.overview.ruleFeedback.rulesVersion).toBe('1.2.0')
    expect(publicRepositoryBundleSchema.parse(JSON.parse(JSON.stringify(bundle)))).toEqual(bundle)
    expect(publicRepositoryBundleSchema.safeParse({ ...bundle, overview: { ...bundle.overview, ruleFeedback: { ...bundle.overview.ruleFeedback, rulesVersion: '1.3.0' } } }).success).toBe(false)
  })

  it('uses confirmed planned dates for the ratio and cites the commits that bracket a multi-week gap', () => {
    const value = input([event(1, 6), event(2, 15)])
    value.settings.scheduledProjectDates = [...schedule].reverse().concat(schedule[3])
    expect(observation(value, 'scheduled-gap')).toMatchObject({ id: 'rule-scheduled-gap', text: expect.stringContaining('2 of 8'), evidence: [{ commitSha: sampleSha(1), path: null }, { commitSha: sampleSha(2), path: null }] })
    expect(buildPublicRepositoryBundle(value).overview.ruleFeedback.summary.longestScheduledGap).toBe(2)
    value.settings.scheduledProjectDates.push(date(20))
    expect(observation(value, 'scheduled-gap')).toBeUndefined()
    value.evidence.events = [event(1, 3), event(2, 17)]
    expect(observation(value, 'scheduled-gap')?.text).toContain('4 of 9')
  })

  it('ignores leading and trailing inactivity and treats off-schedule activity as a checkpoint', () => {
    const value = input([event(1, 6), event(2, 15), event(3, 10)])
    value.settings.scheduledProjectDates = schedule
    expect(observation(value, 'scheduled-gap')).toBeUndefined()
    expect(buildPublicRepositoryBundle(value).overview.ruleFeedback.summary.longestScheduledGap).toBe(1)
    value.evidence.events = [event(1, 13), event(2, 15)]
    expect(buildPublicRepositoryBundle(value).overview.ruleFeedback.summary.longestScheduledGap).toBe(0)
  })

  it.each([[null], [[]], [[3, 8, 13, 15].map(date)]])('withholds gap feedback and the gap summary for an unknown or small schedule (%j)', dates => {
    const value = input([event(1, 3), event(2, 15)])
    value.settings.scheduledProjectDates = dates
    const { summary, observations } = buildPublicRepositoryBundle(value).overview.ruleFeedback
    expect(summary.longestScheduledGap).toBeNull()
    expect(observations.some(item => item.ruleId === 'scheduled-gap')).toBe(false)
  })

  it('requires a reviewed baseline, fully dated history and a captured period end for retrospective timing questions', () => {
    const value = input([event(1, 3), event(2, 18), event(3, 19), event(4, 20)])
    value.settings.scheduledProjectDates = schedule
    expect(observation(value, 'scheduled-gap')).toBeDefined()
    expect(observation(value, 'concentration')).toBeDefined()
    const unreviewed = buildPublicRepositoryBundle({ ...value, settings: { ...value.settings, baselineReviewed: false } }).overview.ruleFeedback
    expect(unreviewed.summary.longestScheduledGap).toBeNull()
    expect(unreviewed.observations.some(item => ['scheduled-gap', 'concentration'].includes(item.ruleId))).toBe(false)
    for (const evidence of [
      { ...value.evidence, snapshot: { ...value.evidence.snapshot, capturedAt: '2026-01-21T23:59:59.999Z' } },
      { ...value.evidence, coverage: { ...value.evidence.coverage, history: 'partial' as const } },
      { ...value.evidence, events: [{ ...value.evidence.events[0], authoredAt: undefined }, ...value.evidence.events.slice(1)] },
      { ...value.evidence, events: value.evidence.events.slice(1) },
    ]) {
      const { observations } = buildPublicRepositoryBundle({ ...value, evidence }).overview.ruleFeedback
      expect(observations.some(item => ['scheduled-gap', 'concentration'].includes(item.ruleId))).toBe(false)
    }
  })

  it('uses the exact elapsed final quarter on a short jam across daylight saving time', () => {
    const jam = periodFromDates('2026-03-08', '2026-03-08', 'America/Toronto')
    const value = input([
      event(1, '2026-03-08T22:14:59.999Z'), event(2, '2026-03-08T22:15:00Z'),
      event(3, '2026-03-08T22:16:00Z'), event(4, '2026-03-09T03:59:59.999Z'), event(5, jam.endAt),
    ])
    value.settings.period = jam
    value.settings.scheduledProjectDates = ['2026-03-08']
    value.evidence.snapshot = { ...value.evidence.snapshot, capturedAt: jam.endAt, kind: 'submission_time' }
    const bundle = buildPublicRepositoryBundle(value)
    expect(bundle.overview.facts.metrics.busiestDayShare.value).toBe(1)
    expect(bundle.overview.ruleFeedback.observations.find(item => item.ruleId === 'concentration')).toMatchObject({
      id: 'rule-concentration', text: expect.stringContaining('3 of 4'),
      evidence: [2, 3, 4].map(id => ({ commitSha: sampleSha(id), path: null })),
    })
    expect(bundle.overview.ruleFeedback.observations.some(item => item.ruleId === 'scheduled-gap')).toBe(false)
    value.evidence.events[1].authoredAt = value.evidence.events[0].authoredAt
    expect(observation(value, 'concentration')).toBeUndefined()
  })

  it.each([
    { activeDates: [3, 18, 19, 20], includedRule: 'concentration', omittedRule: 'scheduled-gap' },
    { activeDates: [6, 6, 18, 19, 20, 21], includedRule: 'scheduled-gap', omittedRule: 'concentration' },
    { activeDates: [13, 13, 19, 20, 21, 21], includedRule: 'concentration', omittedRule: 'scheduled-gap' },
  ])('keeps both timing observations but drafts one recommendation ($includedRule)', ({ activeDates, includedRule, omittedRule }) => {
    const value = input(activeDates.map((day, index) => event(index + 1, day)))
    value.settings.scheduledProjectDates = schedule
    const { observations, feedbackDraft } = buildPublicRepositoryBundle(value).overview.ruleFeedback
    const included = observations.find(item => item.ruleId === includedRule)!
    const omitted = observations.find(item => item.ruleId === omittedRule)!
    expect(included.evidence.length).toBeGreaterThan(0)
    expect(omitted.evidence.length).toBeGreaterThan(0)
    expect(feedbackDraft).toContain(included.text)
    expect(feedbackDraft).not.toContain(omitted.text)
  })

  it('measures dominant changes from the same eligible source lines in both parts of the ratio', () => {
    const value = input([
      event(1, 2, 'Add jump movement', [file('src/Main.java', 25, 5), file('build/Main.java', 5_000), file('packages/jam/dist/bundle.js', 5_000), file('src/Slider.generated.ts', 1_000), file('client.min.css', 1_000), file('assets/logo.svg', 1_000), file('yarn.lock', 1_000)]),
      event(2, 3, 'Add landing checks', [file('test/PlayerTest.java', 8, 4), file('README.md', 1_000), file('assets/map.png', 1_000), file('old-starter/Main.java', 1_000)]),
      event(3, 4, 'Refresh the export', [file('dist/player.js', 10_000), file('packages/jam/build/player.js', 10_000), file('node_modules/lib/src/File.ts', 10_000), file('package-lock.json', 10_000)]),
      event(4, 5, 'Remove unused starter content', [file('include/Starter.java', 10_000)]),
    ])
    value.settings.exclusions = { ...value.settings.exclusions, pathPrefixes: ['old-starter/'], commitShas: [sampleSha(4)] }
    expect(observation(value, 'large-change')).toMatchObject({ id: 'rule-large-change', text: expect.stringContaining('30 of 42'), evidence: [{ commitSha: sampleSha(1), path: 'src/Main.java' }] })
    expect(buildPublicRepositoryBundle(value).overview.facts.commits).toHaveLength(3)
  })

  it('recognizes project source while skipping nested Python environments and Unity package caches', () => {
    const value = input([
      event(1, 2, 'Add movement controller', [file('Assets/Movement.cs', 35)]),
      event(2, 3, 'Add a replay analysis script', [
        file('tools/replay.py', 20),
        file('tools/.venv/lib/python3.14/collections.py', 500),
        file('tools/runtime/lib/python/site-packages/requests/api.py', 2_000),
        file('game/Library/PackageCache/com.unity.inputsystem/Runtime/Device.cs', 5_000),
      ]),
    ])
    expect(observation(value, 'large-change')).toMatchObject({
      text: expect.stringContaining('35 of 55'), evidence: [{ commitSha: sampleSha(1), path: 'Assets/Movement.cs' }],
    })
  })

  it.each([[100, 0], [100, 4], [21, 18], [20, 20]])('withholds dominant-change feedback for source changes of %i and %i', (first, second) => {
    const value = input([event(1, 2, 'Add jump movement', [file('Main.java', first)]), event(2, 3, 'Update binary asset', [file('Other.java', second), file('assets/logo.svg', 10_000)])])
    expect(observation(value, 'large-change')).toBeUndefined()
  })

  it('requires complete source evidence and a reviewed baseline even when the line thresholds are met', () => {
    const value = input([event(1, 2, 'Add jump movement', [file('Main.java', 22)]), event(2, 3, 'Add landing checks', [file('Other.java', 18)])])
    expect(observation(value, 'large-change')?.text).toContain('22 of 40')
    expect(observation({ ...value, settings: { ...value.settings, baselineReviewed: false } }, 'large-change')).toBeUndefined()
    expect(observation({ ...value, evidence: { ...value.evidence, coverage: { ...value.evidence.coverage, files: 'partial' } } }, 'large-change')).toBeUndefined()
    value.evidence.events[1].files = undefined
    expect(observation(value, 'large-change')).toBeUndefined()
  })
})
