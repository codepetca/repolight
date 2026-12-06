// @vitest-environment node
import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServiceApi } from '@/lib/service/api'
import { newApiCredential } from '@/lib/service/auth'
import { digestJson } from '@/lib/service/http'
import { createServiceStore } from '@/lib/service/store'
import type { SqlExecutor } from '@/lib/service/sql-executor'
import { DEFAULT_SERVICE_LIMITS, type ApiKeyRecord, type ServiceStore, type StoredJob } from '@/lib/service/store-types'
import { skyHopInput } from '../../fixtures/reports/sky-hop'

const header = 'x-repolight-pika-classroom-quota'
const secret = Buffer.alloc(32, 0x42)
const now = Math.floor(Date.parse('2026-01-01T12:00:00Z') / 1000)
const resetsAt = '2026-01-02T00:00:00.000Z'
const idempotencyKey = 'admission-1'
const fixture = skyHopInput()
const body = {
  schemaVersion: '1.0',
  request: { repositoryUrl: fixture.repositoryUrl, period: fixture.period, scheduledProjectDates: null, exclusions: fixture.exclusions, baselineReviewed: false },
  clientBinding: { installationRef: 'pika-test', subjectRef: 'subject-1', sourceRevisionRef: 'revision-1' },
}
const workspace = {
  id: '11111111-1111-4111-8111-111111111111', ownerUserId: '22222222-2222-4222-8222-222222222222',
  customerRef: 'customer-test', createdAt: '2026-01-01T00:00:00.000Z',
}

function setup() {
  const credential = newApiCredential()
  const key: ApiKeyRecord = {
    id: credential.id, workspaceId: workspace.id, ownerUserId: workspace.ownerUserId, customerRef: workspace.customerRef,
    label: 'Synthetic Pika', scopes: ['analyses:create'], installationRef: body.clientBinding.installationRef,
    secretHash: credential.secretHash, expiresAt: null, revokedAt: null, createdAt: workspace.createdAt,
  }
  const job = {
    id: '33333333-3333-4333-8333-333333333333', status: 'queued', requestFingerprint: digestJson(body),
    clientBinding: body.clientBinding, attemptCount: 0, nextAttemptAt: null, createdAt: workspace.createdAt,
    completedAt: null, reportRef: null, errorCode: null, errorRetryable: false,
  } as StoredJob
  const enqueueAnalysis = vi.fn<ServiceStore['enqueueAnalysis']>().mockResolvedValue({ kind: 'accepted', job })
  const getAnalysisQuota = vi.fn<ServiceStore['getAnalysisQuota']>().mockImplementation(async (_workspaceId, limit) => ({ limit, remaining: limit - 1, resetsAt }))
  const replayAnalysis = vi.fn<ServiceStore['replayAnalysis']>().mockResolvedValue({ kind: 'replayed', job })
  const store = { getWorkspaceForOwner: vi.fn().mockResolvedValue(workspace), getOrCreateWorkspace: vi.fn().mockResolvedValue(workspace),
    findApiKey: vi.fn().mockResolvedValue(key), enqueueAnalysis, getAnalysisQuota, replayAnalysis } as unknown as ServiceStore
  const api = createServiceApi(store, async () => ({ id: workspace.ownerUserId }))
  function proof({ workspaceRef = workspace.customerRef, installationRef = body.clientBinding.installationRef, keyId = credential.id,
    idempotency = idempotencyKey, fingerprint = digestJson(body), expires = now + 60, signingKey = secret } = {}) {
    const payload = JSON.stringify(['pika-classroom-quota-v1', workspaceRef, installationRef, keyId, idempotency, fingerprint, expires])
    return `1.${expires}.${createHmac('sha256', signingKey).update(payload).digest('hex')}`
  }
  const authorization = `Bearer ${credential.token}`
  function createRequest(value?: string, requestBody: unknown = body, idempotency = idempotencyKey, auth = authorization) {
    return new Request('https://reports.example/api/v2/analyses', { method: 'POST', body: JSON.stringify(requestBody), headers: {
      authorization: auth, 'content-type': 'application/json', 'idempotency-key': idempotency, origin: 'https://reports.example', ...(value ? { [header]: value } : {}),
    } })
  }
  function quotaRequest(value?: string, auth = authorization) {
    return new Request('https://reports.example/api/v2/analysis-quota', { headers: { authorization: auth, ...(value ? { [header]: value } : {}) } })
  }
  const effectiveLimit = () => enqueueAnalysis.mock.lastCall?.[0].limits?.dailyAdmissions ?? DEFAULT_SERVICE_LIMITS.dailyAdmissions
  return { api, key, proof, createRequest, quotaRequest, enqueueAnalysis, replayAnalysis, getAnalysisQuota, effectiveLimit }
}

beforeEach(() => {
  vi.stubEnv('REPOLIGHT_PIKA_QUOTA_SECRET', secret.toString('base64url'))
  vi.spyOn(Date, 'now').mockReturnValue(now * 1000)
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('UTC rollover during workspace admission', () => {
  it.each([0, 3])('returns the actionable reset after the statement crosses midnight with %i slots available', async remaining => {
    const nextReset = '2026-01-03T00:00:00.000Z'
    const query = vi.fn().mockResolvedValueOnce([{
      value: { kind: 'limited', reason: 'daily_limit' }, resets_at: resetsAt, answered_at: '2026-01-02T00:00:00.001Z',
    }]).mockResolvedValueOnce([{ used: 20 - remaining, resets_at: nextReset }])
    const store = createServiceStore({ query } as SqlExecutor)
    await expect(store.enqueueAnalysis({ workspaceId: workspace.id, idempotencyKey,
      request: body.request, requestFingerprint: digestJson(body), clientBinding: body.clientBinding }))
      .resolves.toEqual({ kind: 'limited', reason: 'daily_limit', resetsAt: remaining === 0 ? nextReset : resetsAt })
    expect(query).toHaveBeenCalledTimes(2)
  })
  it('keeps a confirmed daily denial when the rollover quota read fails', async () => {
    const query = vi.fn().mockResolvedValueOnce([{
      value: { kind: 'limited', reason: 'daily_limit' }, resets_at: resetsAt, answered_at: '2026-01-02T00:00:00.001Z',
    }]).mockRejectedValueOnce(new Error('database read unavailable'))
    const store = createServiceStore({ query } as SqlExecutor)
    await expect(store.enqueueAnalysis({ workspaceId: workspace.id, idempotencyKey,
      request: body.request, requestFingerprint: digestJson(body), clientBinding: body.clientBinding }))
      .resolves.toEqual({ kind: 'limited', reason: 'daily_limit', resetsAt })
  })
})

describe('Pika classroom admission proof', () => {
  it.each([false, true])('admits at 200 for an authenticated installation-bound key (managed: %s)', async (managed) => {
    const fixture = setup()
    if (managed) fixture.key.ownerUserId = null
    expect((await fixture.api.create(fixture.createRequest(fixture.proof()))).status).toBe(202)
    expect(fixture.effectiveLimit()).toBe(200)
    expect(fixture.enqueueAnalysis.mock.lastCall?.[0].limits).toEqual({ dailyAdmissions: 200 })
  })

  it('keeps the ordinary allowance for unconfigured or invalid proofs', async () => {
    const fixture = setup()
    const proofs = [undefined, 'not-a-proof', fixture.proof({ expires: now }), fixture.proof({ expires: now + 121 }),
      fixture.proof({ workspaceRef: 'other-workspace' }), fixture.proof({ installationRef: 'other-installation' }),
      fixture.proof({ keyId: 'other-key' }), fixture.proof({ idempotency: 'other-idempotency' }),
      fixture.proof({ fingerprint: 'a'.repeat(64) }), fixture.proof({ signingKey: Buffer.alloc(32, 0x24) })]
    for (const proof of proofs) {
      expect((await fixture.api.create(fixture.createRequest(proof))).status).toBe(202)
      expect(fixture.effectiveLimit()).toBe(20)
    }
    for (const value of [undefined, secret.toString('base64url') + '=', secret.toString('base64url').slice(0, -1) + 'p']) {
      vi.stubEnv('REPOLIGHT_PIKA_QUOTA_SECRET', value)
      expect((await fixture.api.create(fixture.createRequest(fixture.proof()))).status).toBe(202)
      expect(fixture.effectiveLimit()).toBe(20)
    }
  })

  it('prevents reusing a valid proof for another operation or altered request, and permits exact replays without a proof', async () => {
    const fixture = setup()
    const proof = fixture.proof()
    expect((await fixture.api.create(fixture.createRequest(proof, body, 'admission-2'))).status).toBe(202)
    expect(fixture.effectiveLimit()).toBe(20)
    const changed = { ...body, clientBinding: { ...body.clientBinding, sourceRevisionRef: 'replacement' } }
    expect((await fixture.api.create(fixture.createRequest(proof, changed))).status).toBe(202)
    expect(fixture.effectiveLimit()).toBe(20)
    expect((await fixture.api.create(fixture.createRequest(fixture.proof({ idempotency: 'quota', fingerprint: '' })))).status).toBe(202)
    expect(fixture.effectiveLimit()).toBe(20)
    expect((await fixture.api.create(fixture.createRequest(), { allowAdmission: false })).status).toBe(202)
    expect(fixture.replayAnalysis).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey, requestFingerprint: digestJson(body) }))
  })

  it('requires a real installation-bound bearer for an elevated allowance', async () => {
    const fixture = setup()
    expect((await fixture.api.create(fixture.createRequest(fixture.proof(), body, idempotencyKey, 'Bearer wrong'))).status).toBe(401)
    expect(fixture.enqueueAnalysis).not.toHaveBeenCalled()
    const unboundBody = { schemaVersion: body.schemaVersion, request: body.request }
    const proof = fixture.proof({ installationRef: '', fingerprint: digestJson(unboundBody) })
    expect((await fixture.api.create(fixture.createRequest(proof, unboundBody, idempotencyKey, ''))).status).toBe(202)
    expect(fixture.effectiveLimit()).toBe(20)
    fixture.key.installationRef = null
    expect((await fixture.api.create(fixture.createRequest(proof, unboundBody))).status).toBe(202)
    expect(fixture.effectiveLimit()).toBe(20)
  })

  it('returns an authenticated no-store preflight and keeps queue failures distinct', async () => {
    const fixture = setup()
    const signedQuota = fixture.proof({ idempotency: 'quota', fingerprint: '' })
    const quota = await fixture.api.analysisQuota(fixture.quotaRequest(signedQuota))
    expect(quota.status).toBe(200)
    expect(quota.headers.get('cache-control')).toBe('no-store')
    expect(await quota.json()).toEqual({ limit: 200, remaining: 199, resetsAt })
    const ordinary = await fixture.api.analysisQuota(fixture.quotaRequest(fixture.proof()))
    expect(await ordinary.json()).toEqual({ limit: 20, remaining: 19, resetsAt })
    expect(fixture.getAnalysisQuota.mock.calls).toEqual([[workspace.id, 200], [workspace.id, 20]])
    expect((await fixture.api.analysisQuota(fixture.quotaRequest(signedQuota, ''))).status).toBe(401)
    fixture.key.scopes = ['analyses:read']
    expect((await fixture.api.analysisQuota(fixture.quotaRequest(signedQuota))).status).toBe(403)
    fixture.key.scopes = ['analyses:create']
    expect(fixture.enqueueAnalysis).not.toHaveBeenCalled()

    fixture.enqueueAnalysis.mockResolvedValueOnce({ kind: 'limited', reason: 'daily_limit', resetsAt })
    const daily = await fixture.api.create(fixture.createRequest())
    expect(daily.status).toBe(429)
    expect(await daily.json()).toEqual({ error: { code: 'daily_limit', resetsAt } })
    fixture.enqueueAnalysis.mockResolvedValueOnce({ kind: 'limited', reason: 'queue_limit' })
    const queued = await fixture.api.create(fixture.createRequest())
    expect(queued.status).toBe(429)
    expect(await queued.json()).toEqual({ error: { code: 'queue_limit' } })
  })
})
