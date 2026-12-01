import { afterEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/reports/repository/route'
import { GitHubClient } from '@/lib/engine/github'
import { analyzePublicRepositoryBundle } from '@/lib/report/bundle-analyze'
import { publicRepositoryBundleSchema, publicRepositoryRequestSchema } from '@/lib/report/bundle-contract'
import { localPublicRepositoryBundleSchema, localPublicRepositoryRequestSchema } from '@/lib/report/local-revision'

// Fictional Zero Game Jam project and reviewer receipt; no submission authority is implied.
const a = 'a'.repeat(40), b = 'b'.repeat(40)
const forkOnly = 'c'.repeat(40)
const exampleReceipt = { sourceCommit: a, acceptedAt: '2026-10-02T16:00:00Z' }
const request = { repositoryUrl: 'https://github.com/student/coin-dash', period: { startAt: '2026-10-01T00:00:00Z', endAt: '2026-10-03T00:00:00Z', timezone: 'UTC' }, scheduledProjectDates: ['2026-10-01'], exclusions: { commitShas: [], pathPrefixes: [], botLogins: [] }, baselineReviewed: true }
const commit = (sha: string) => ({ sha, commit: { author: { date: '2026-10-01T12:00:00Z', email: 'student@example.test' }, message: `Build ${sha === a ? 'game' : 'later change'}` }, author: { login: 'student', type: 'User' }, parents: sha === b ? [{ sha: a }] : [] })
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
function fixture(mode: 'normal' | 'missing' | 'mismatch' = 'normal') {
  const fetchImpl = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input))
    if (url.pathname === '/repos/student/coin-dash') return json({ private: false, default_branch: 'main' })
    if (url.pathname.endsWith('/branches/main') || url.pathname.endsWith('/branches/jam%2Freview')) return json({ commit: { sha: b } })
    if (url.pathname.endsWith(`/compare/${a}...${b}`)) return json({ status: 'ahead', base_commit: { sha: a }, merge_base_commit: { sha: a } })
    if (url.pathname.endsWith(`/compare/${forkOnly}...${b}`)) return json({ status: 'diverged', base_commit: { sha: forkOnly }, merge_base_commit: { sha: a } })
    if (url.pathname.endsWith('/commits')) {
      if (mode === 'missing') return json({ message: 'Not found' }, 404)
      const selected = url.searchParams.get('sha')
      return json(mode === 'mismatch' ? [commit(b)] : selected === a ? [commit(a)] : [commit(selected === forkOnly ? forkOnly : b), commit(a)])
    }
    return json({ ...commit(url.pathname.split('/').at(-1)!), files: [{ filename: 'src/Game.java', additions: 2, deletions: 0, status: 'modified' }] })
  }) as unknown as typeof fetch
  return { client: new GitHubClient({ fetchImpl }), fetchImpl: vi.mocked(fetchImpl) }
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('local reviewer-selected revision', () => {
  it('collects receipt A rather than later head B, even when both author dates are in the period', async () => {
    const { client, fetchImpl } = fixture()
    const exact = await analyzePublicRepositoryBundle({ ...request, commitSha: ` ${exampleReceipt.sourceCommit.toUpperCase()} ` }, client)
    expect(exact.revisionSource).toBe('reviewer_selected_commit')
    expect(exact.context.repository.branch).toBe('main')
    expect(exact.context.snapshot).toMatchObject({ sha: a, kind: 'analysis_time' })
    expect(Number.isFinite(Date.parse(exact.context.snapshot.capturedAt))).toBe(true)
    expect(exact.context.snapshot.capturedAt).not.toBe(exampleReceipt.acceptedAt)
    expect(exact.overview.facts.commits.map(c => c.sha)).toEqual([a])
    expect(exact.overview.facts.metrics.commits.value).toBe(1)
    expect(exact.contributors[0].analysis.facts.commits.map(c => c.sha)).toEqual([a])
    expect(exact.overview.ruleFeedback.observations.flatMap(item => item.evidence).every(item => item.commitSha === a)).toBe(true)
    const paths = fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname)
    expect(paths.slice(1, 4)).toEqual([
      '/repos/student/coin-dash/branches/main',
      `/repos/student/coin-dash/compare/${a}...${b}`,
      '/repos/student/coin-dash/commits',
    ])
    expect(localPublicRepositoryBundleSchema.safeParse(exact).success).toBe(true)
    expect(publicRepositoryBundleSchema.safeParse(exact).success).toBe(false)
    const branch = await analyzePublicRepositoryBundle(request, client)
    expect(branch).not.toHaveProperty('revisionSource')
    expect(branch.context.snapshot.sha).toBe(b)
    expect(branch.overview.facts.commits.map(c => c.sha)).toEqual(expect.arrayContaining([a, b]))
    expect(publicRepositoryBundleSchema.safeParse(branch).success).toBe(true)
  })

  it('returns the selected revision through the real loopback route with separate provenance', async () => {
    const { fetchImpl } = fixture()
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubGlobal('fetch', fetchImpl)
    const result = await POST(new Request('http://127.0.0.1:3147/api/reports/repository', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...request, commitSha: a }),
    }))
    expect(result.status).toBe(200)
    expect(result.headers.get('cache-control')).toBe('no-store')
    const bundle = localPublicRepositoryBundleSchema.parse(await result.json())
    expect(bundle.context.snapshot).toMatchObject({ sha: a, kind: 'analysis_time' })
    bundle.context.snapshot.kind = 'submission_time'
    expect(localPublicRepositoryBundleSchema.safeParse(bundle).success).toBe(false)
  })

  it('rejects malformed and forged fields while preserving the shared strict request', () => {
    for (const commitSha of ['', 'abc', 'g'.repeat(40), 'a'.repeat(41)]) expect(localPublicRepositoryRequestSchema.safeParse({ ...request, commitSha }).success).toBe(false)
    expect(localPublicRepositoryRequestSchema.safeParse({ ...request, commitSha: a, revisionSource: 'verified_submission' }).success).toBe(false)
    expect(publicRepositoryRequestSchema.safeParse({ ...request, commitSha: a }).success).toBe(false)
  })

  it.each(['missing', 'mismatch'] as const)('fails closed for %s history without branch fallback', async mode => {
    const { client, fetchImpl } = fixture(mode)
    await expect(analyzePublicRepositoryBundle({ ...request, commitSha: a }, client)).rejects.toThrow()
    const histories = fetchImpl.mock.calls.map(([url]) => new URL(String(url))).filter(url => url.pathname.endsWith('/commits'))
    expect(histories.map(url => url.searchParams.get('sha'))).toEqual([a])
  })

  it('rejects a fork-only SHA before collecting history, even when GitHub would return it under this repo URL', async () => {
    const { client, fetchImpl } = fixture()
    await expect(analyzePublicRepositoryBundle({ ...request, commitSha: forkOnly }, client)).rejects.toThrow('could not be verified on this branch')
    expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/repos/student/coin-dash',
      '/repos/student/coin-dash/branches/main',
      `/repos/student/coin-dash/compare/${forkOnly}...${b}`,
    ])
  })

  it('accepts an explicitly selected branch and needs no comparison for its exact head', async () => {
    const { client, fetchImpl } = fixture()
    const report = await analyzePublicRepositoryBundle({ ...request, branch: 'jam/review', commitSha: b }, client)
    expect(report.context.repository.branch).toBe('jam/review')
    expect(report.context.snapshot.sha).toBe(b)
    expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname)).toContain('/repos/student/coin-dash/branches/jam%2Freview')
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('/compare/'))).toBe(false)
  })

  it('requires a public repository and keeps selected commits separate from durable snapshot callbacks', async () => {
    const privateClient = new GitHubClient({ fetchImpl: vi.fn(async () => json({ private: true, default_branch: 'main' })) as unknown as typeof fetch })
    await expect(analyzePublicRepositoryBundle({ ...request, commitSha: a }, privateClient)).rejects.toThrow('verified public')
    const { client } = fixture()
    const target = { key: 'student/coin-dash#main', provider: 'github' as const, owner: 'student', name: 'coin-dash', branch: 'main', repoUrl: request.repositoryUrl }
    await expect(client.collectPublicReportEvidence(target, { selectedCommitSha: a, onSnapshot: async () => {} })).rejects.toThrow('Invalid selected commit')
    await expect(client.collectPublicReportEvidence(target, { selectedCommitSha: a, pinnedSnapshot: { repositoryUrl: request.repositoryUrl, branch: 'main', sha: b, capturedAt: new Date().toISOString(), kind: 'analysis_time' } })).rejects.toThrow('Invalid selected commit')
  })
})
