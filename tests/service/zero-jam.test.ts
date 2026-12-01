import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GitHubClient } from '@/lib/engine/github'
import { makeRepositoryTarget } from '@/lib/engine/repo'
import { createServiceApi } from '@/lib/service/api'
import { newApiCredential } from '@/lib/service/auth'
import type { ApiKeyRecord, EnqueueAnalysisInput, ServiceStore, StoredJob } from '@/lib/service/store-types'
import { runWorkerOnce } from '@/lib/service/worker'
import { skyHopInput } from '../../fixtures/reports/sky-hop'

const fixture = skyHopInput()
const id = '33333333-3333-4333-8333-333333333333'
const workspace = { id: '22222222-2222-4222-8222-222222222222', customerRef: 'jam-workspace', ownerUserId: '11111111-1111-4111-8111-111111111111', createdAt: '2026-10-01T00:00:00Z' }
const origin = 'https://reports.example/api/integrations/zero/jam-analyses'
const commitSha = 'a'.repeat(40)
const receipt = { eventId: 'jam-zero-' + 'a'.repeat(32), repositoryId: '12345', repositoryUrl: fixture.repositoryUrl, commitSha, pagesRunId: '999', acceptedAt: '2026-10-02T12:00:00.123Z' }
const request = { repositoryUrl: fixture.repositoryUrl, branch: 'main', period: fixture.period, scheduledProjectDates: null, exclusions: fixture.exclusions, baselineReviewed: false }
const binding = { installationRef: 'zero-jam', subjectRef: 'zero-jam-' + 'e'.repeat(64), sourceRevisionRef: 'b'.repeat(64) }
const body = { version: 1, ...binding, receipt, request }

let key: ApiKeyRecord, store: ServiceStore, authorization: string
function post(value: unknown = body, auth = authorization) {
  return new Request(origin, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(value) })
}
const job = (input: EnqueueAnalysisInput): StoredJob => ({
  ...input, id, status: 'queued', createdByKeyId: input.createdByKeyId ?? null, clientBinding: input.clientBinding ?? null,
  attemptCount: 0, maxAttempts: 3, nextAttemptAt: null, leaseToken: null, leaseGeneration: 0, leaseExpiresAt: null, snapshot: null, reportRef: null,
  errorCode: null, errorRetryable: false, createdAt: workspace.createdAt, completedAt: null, deadlineAt: new Date(Date.now() + 60_000).toISOString(),
})

beforeEach(() => {
  const credential = newApiCredential()
  key = { id: credential.id, secretHash: credential.secretHash, workspaceId: workspace.id, ownerUserId: workspace.ownerUserId, customerRef: workspace.customerRef,
    label: 'Synthetic Zero key', scopes: ['analyses:create'], installationRef: binding.installationRef, expiresAt: null, revokedAt: null, createdAt: workspace.createdAt }
  authorization = `Bearer ${credential.token}`
  vi.stubEnv('REPOLIGHT_ZERO_JAM_KEY_ID', key.id)
  vi.stubEnv('REPOLIGHT_ZERO_JAM_WORKSPACE_REF', workspace.customerRef)
  vi.stubEnv('REPOLIGHT_ZERO_JAM_INSTALLATION_REF', binding.installationRef)
  store = {
    getWorkspaceForOwner: vi.fn().mockResolvedValue(workspace), findApiKey: vi.fn().mockResolvedValue(key),
    enqueueAnalysis: vi.fn(async input => ({ kind: 'accepted', job: job(input) })),
    replayAnalysis: vi.fn(async input => ({ kind: 'replayed', job: job(input) })), getJob: vi.fn(), listJobs: vi.fn(), getResult: vi.fn(),
  } as unknown as ServiceStore
})
afterEach(() => vi.unstubAllEnvs())

describe('Zero Game Jam service boundary', () => {
  it('requires the configured create-only key and its workspace and installation bindings', async () => {
    const readSession = vi.fn().mockResolvedValue({ id: workspace.ownerUserId })
    const api = createServiceApi(store, readSession)
    expect((await api.createZeroJamAnalysis(post(body, 'Bearer bad-token'))).status).toBe(401)
    expect((await api.createZeroJamAnalysis(post(body, ''))).status).toBe(401)
    expect(readSession).not.toHaveBeenCalled()
    key.revokedAt = '2026-10-01T00:00:00Z'
    expect((await api.createZeroJamAnalysis(post())).status).toBe(401)
    key.revokedAt = null
    key.scopes = ['analyses:create', 'analyses:read']
    expect((await api.createZeroJamAnalysis(post())).status).toBe(403)
    key.scopes = ['analyses:create']
    expect((await api.createZeroJamAnalysis(post({ ...body, installationRef: 'other-installation' }))).status).toBe(403)
    vi.stubEnv('REPOLIGHT_ZERO_JAM_WORKSPACE_REF', 'other-workspace')
    expect((await api.createZeroJamAnalysis(post())).status).toBe(403)
    vi.stubEnv('REPOLIGHT_ZERO_JAM_WORKSPACE_REF', workspace.customerRef)
    vi.stubEnv('REPOLIGHT_ZERO_JAM_KEY_ID', newApiCredential().id)
    expect((await api.createZeroJamAnalysis(post())).status).toBe(403)
    expect(store.enqueueAnalysis).not.toHaveBeenCalled()
    expect(store.replayAnalysis).not.toHaveBeenCalled()
    vi.stubEnv('REPOLIGHT_ZERO_JAM_INSTALLATION_REF', '')
    expect((await api.createZeroJamAnalysis(post())).status).toBe(503)
  })

  it('accepts exact replays, schedules one wake, and separates replacement revisions', async () => {
    const api = createServiceApi(store, async () => null)
    const scheduleWake = vi.fn()
    const accepted = await api.createZeroJamAnalysis(post(), { scheduleWake })
    expect(accepted.status).toBe(202)
    expect(accepted.headers.get('cache-control')).toBe('no-store')
    expect(await accepted.json()).toEqual({ analysisId: id, sourceRevisionRef: binding.sourceRevisionRef, status: 'queued' })
    const replay = await api.createZeroJamAnalysis(post({ ...body, replayOnly: true }), { scheduleWake })
    expect(replay.status).toBe(202)
    expect(store.enqueueAnalysis).toHaveBeenCalledOnce()
    expect(store.replayAnalysis).toHaveBeenCalledWith(vi.mocked(store.enqueueAnalysis).mock.calls[0][0])
    expect(scheduleWake).toHaveBeenCalledOnce()
    vi.mocked(store.replayAnalysis).mockResolvedValueOnce({ kind: 'unavailable' })
    expect((await api.createZeroJamAnalysis(post({ ...body, replayOnly: true }))).status).toBe(404)
    vi.mocked(store.replayAnalysis).mockResolvedValueOnce({ kind: 'unavailable' })
    expect((await api.createZeroJamAnalysis(post(), { allowAdmission: false })).status).toBe(503)
    expect(store.enqueueAnalysis).toHaveBeenCalledOnce()
    await api.createZeroJamAnalysis(post({ ...body, sourceRevisionRef: 'c'.repeat(64), receipt: { ...receipt, commitSha: 'd'.repeat(40), pagesRunId: '1000' } }))
    const [first, replacement] = vi.mocked(store.enqueueAnalysis).mock.calls.map(([input]) => input)
    expect(replacement.idempotencyKey).not.toBe(first.idempotencyKey)
    expect(replacement.requestFingerprint).not.toBe(first.requestFingerprint)
    expect(first.zeroJamReceipt).toEqual(receipt)
  })

  it('rejects untrusted fields and mismatched repositories without changing v2 admission', async () => {
    const api = createServiceApi(store, async () => null)
    for (const value of [
      { ...body, sourceRevisionRef: 'short' },
      { ...body, subjectRef: 'other-integration-subject' },
      { ...body, extra: true },
      { ...body, receipt: { ...receipt, acceptedAt: '2026-10-02T12:00:00+00:00' } },
      { ...body, receipt: { ...receipt, repositoryId: '000' } },
      { ...body, receipt: { ...receipt, pagesRunId: '9'.repeat(21) } },
      { ...body, receipt: { ...receipt, commitSha: 'f'.repeat(39) } },
      { ...body, receipt: { ...receipt, repositoryUrl: 'https://github.com/other/game' } },
      { ...body, request: { ...request, branch: 'other' } },
    ]) expect((await api.createZeroJamAnalysis(post(value))).status).toBe(400)
    const forged = post({ schemaVersion: '1.0', request: { ...request, zeroJamReceipt: receipt }, clientBinding: binding })
    expect((await api.create(forged)).status).toBe(400)
    expect(store.enqueueAnalysis).not.toHaveBeenCalled()
  })

  it.each([null, binding.installationRef])('hides Jam jobs from read keys bound to %s', async installationRef => {
    const api = createServiceApi(store, async () => ({ id: workspace.ownerUserId }))
    expect((await api.createZeroJamAnalysis(post())).status).toBe(202)
    const stored = { ...job(vi.mocked(store.enqueueAnalysis).mock.calls[0][0]), status: 'succeeded' as const }
    const ordinaryId = '44444444-4444-4444-8444-444444444444'
    vi.mocked(store.getJob).mockResolvedValue(stored)
    vi.mocked(store.listJobs).mockResolvedValue([stored, { ...stored, id: ordinaryId, zeroJamReceipt: undefined }])
    key.scopes = ['analyses:read']
    key.installationRef = installationRef
    const apiRead = new Request(origin, { headers: { authorization } })
    expect((await api.status(apiRead, id)).status).toBe(404)
    expect((await api.result(apiRead, id)).status).toBe(404)
    expect(store.getResult).not.toHaveBeenCalled()
    const keyList = await (await api.list(apiRead)).json()
    expect(keyList.analyses.map((analysis: { analysisId: string }) => analysis.analysisId)).toEqual([ordinaryId])
    expect(store.listJobs).toHaveBeenLastCalledWith(workspace.id, 50, installationRef ?? undefined, true)
    const sessionRead = new Request(origin)
    expect((await api.status(sessionRead, id)).status).toBe(200)
    const ownerList = await (await api.list(sessionRead)).json()
    expect(ownerList.analyses.map((analysis: { analysisId: string }) => analysis.analysisId)).toEqual([id, ordinaryId])
  })

  it('shows a trusted receipt only through its workspace owner session', async () => {
    const api = createServiceApi(store, async () => ({ id: workspace.ownerUserId }))
    const saved = await api.createZeroJamAnalysis(post())
    expect(saved.status).toBe(202)
    const stored = job(vi.mocked(store.enqueueAnalysis).mock.calls[0][0])
    vi.mocked(store.getJob).mockResolvedValueOnce(stored)
    const response = await api.readZeroJamReceipt(new Request(`${origin}/${id}`), id)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ receipt, sourceRevisionRef: binding.sourceRevisionRef })
    expect(store.getJob).toHaveBeenCalledWith(workspace.id, id)
    vi.mocked(store.getJob).mockResolvedValueOnce({ ...stored, zeroJamReceipt: undefined })
    expect((await api.readZeroJamReceipt(new Request(`${origin}/${id}`), id)).status).toBe(404)
    vi.mocked(store.getJob).mockResolvedValueOnce(null)
    expect((await api.readZeroJamReceipt(new Request(`${origin}/${id}`), id)).status).toBe(404)
    expect((await api.readZeroJamReceipt(new Request(`${origin}/${id}`, { headers: { authorization } }), id)).status).toBe(403)
  })
})

function github(repositoryId = 12345, historySha = commitSha, isPrivate = false) {
  const fetchImpl = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input))
    if (url.pathname === '/repositories/12345') return Response.json({ id: repositoryId, private: isPrivate, default_branch: 'new-default', full_name: 'sample-student/renamed-sky-hop' })
    if (url.pathname.endsWith('/commits')) return Response.json([{ sha: historySha, parents: [], commit: { author: { date: fixture.period.startAt }, message: 'Build game' } }])
    if (url.pathname.endsWith(`/commits/${commitSha}`)) return Response.json({ sha: commitSha, files: [] })
    return new Response('', { status: 404 })
  })
  const client = new GitHubClient({ fetchImpl })
  return { client, urls: () => fetchImpl.mock.calls.map(([input]) => new URL(String(input))) }
}

describe('trusted exact revision collection', () => {
  const target = makeRepositoryTarget(receipt.repositoryUrl, 'main')!
  const trustedRevision = { repositoryId: receipt.repositoryId, sha: receipt.commitSha }
  it('collects the receipt SHA with an analysis timestamp even after the default branch and repository name change', async () => {
    const { client, urls } = github()
    const onSnapshot = vi.fn()
    const evidence = await client.collectPublicReportEvidence(target, { trustedRevision, onSnapshot })
    expect(evidence.snapshot).toMatchObject({ sha: commitSha, kind: 'analysis_time' })
    expect(evidence.snapshot.capturedAt).not.toBe(receipt.acceptedAt)
    expect(evidence.events.map(record => record.externalId)).toEqual([commitSha])
    expect(onSnapshot).toHaveBeenCalledWith({ repositoryUrl: target.repoUrl, branch: 'main', ...evidence.snapshot })
    expect(urls().filter(url => url.pathname.endsWith('/commits')).map(url => url.searchParams.get('sha'))).toEqual([commitSha])
    expect(urls().map(url => url.pathname)).toEqual([
      '/repositories/12345', '/repositories/12345/commits', `/repositories/12345/commits/${commitSha}`,
    ])
  })

  it('rejects a replaced or private repository, a mismatched first commit and a wrong pinned SHA', async () => {
    const invalidId = github()
    await expect(invalidId.client.collectPublicReportEvidence(target, { trustedRevision: { ...trustedRevision, repositoryId: '../other' } })).rejects.toMatchObject({ code: 'invalid_evidence' })
    expect(invalidId.urls()).toHaveLength(0)
    const wrongId = github(888)
    await expect(wrongId.client.collectPublicReportEvidence(target, { trustedRevision })).rejects.toMatchObject({ code: 'invalid_evidence' })
    expect(wrongId.urls()).toHaveLength(1)
    const privateRepo = github(12345, commitSha, true)
    await expect(privateRepo.client.collectPublicReportEvidence(target, { trustedRevision })).rejects.toMatchObject({ code: 'private_repository' })
    const mismatch = github(12345, 'd'.repeat(40))
    await expect(mismatch.client.collectPublicReportEvidence(target, { trustedRevision })).rejects.toMatchObject({ code: 'invalid_evidence' })
    expect(mismatch.urls().slice(1).map(url => url.searchParams.get('sha'))).toEqual([commitSha])
    await expect(github().client.collectPublicReportEvidence(target, { trustedRevision, pinnedSnapshot: { repositoryUrl: target.repoUrl, branch: 'main', kind: 'analysis_time', sha: 'd'.repeat(40), capturedAt: workspace.createdAt } })).rejects.toMatchObject({ code: 'invalid_evidence' })
  })

  it('runs the durable worker with the accepted receipt and reuses a fenced snapshot on retry', async () => {
    const api = createServiceApi(store, async () => null)
    await api.createZeroJamAnalysis(post())
    const stored = job(vi.mocked(store.enqueueAnalysis).mock.calls[0][0])
    const capturedAt = '2026-10-03T08:00:00Z'
    const pinned = { repositoryUrl: target.repoUrl, branch: 'main', kind: 'analysis_time' as const, sha: commitSha, capturedAt }
    const claim = { ...stored, status: 'running', attemptCount: 2, leaseToken: key.id, leaseGeneration: 2, snapshot: pinned }
    const workerStore = { recoverExpiredJobs: vi.fn(), claimAnalysis: vi.fn().mockResolvedValue(claim), pinSnapshot: vi.fn().mockResolvedValue(true), renewLease: vi.fn().mockResolvedValue(true), completeAnalysis: vi.fn().mockResolvedValue(true), failOrRetryAnalysis: vi.fn().mockResolvedValue(true) } as unknown as ServiceStore
    expect(await runWorkerOnce(workerStore, { client: github().client })).toBe('completed')
    expect(workerStore.pinSnapshot).toHaveBeenCalledWith({ jobId: id, leaseToken: key.id, leaseGeneration: 2 }, pinned)
    expect(vi.mocked(workerStore.completeAnalysis).mock.calls[0][1].bundle.context.snapshot).toEqual({ kind: 'analysis_time', sha: commitSha, capturedAt })
  })
})
