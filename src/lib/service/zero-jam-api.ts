import { z } from 'zod'
import { makeRepositoryTarget } from '@/lib/engine/repo'
import { authenticateService, type ReadSession } from './auth'
import { analysisIdSchema, serviceRefSchema } from './contract'
import { digestJson, readServiceJson, serviceHandle, serviceJson, ServiceHttpError } from './http'
import type { ServiceStore } from './store-types'
import { zeroJamCreateRequestSchema, zeroJamCreateResponseSchema, zeroJamReceiptResponseSchema } from './zero-jam-contract'

const zeroJamConfigSchema = z.object({ keyId: analysisIdSchema, workspaceRef: serviceRefSchema, installationRef: serviceRefSchema })

export function createZeroJamApi(store: ServiceStore, readSession: ReadSession) {
  return {
    createZeroJamAnalysis: (request: Request, options: { allowAdmission?: boolean; scheduleWake?: () => void } = {}) => serviceHandle(async () => {
      const config = zeroJamConfigSchema.safeParse({ keyId: process.env.REPOLIGHT_ZERO_JAM_KEY_ID,
        workspaceRef: process.env.REPOLIGHT_ZERO_JAM_WORKSPACE_REF, installationRef: process.env.REPOLIGHT_ZERO_JAM_INSTALLATION_REF })
      if (!config.success) throw new ServiceHttpError('service_not_configured', 503)
      const principal = await authenticateService(request, store, async () => null, { scope: 'analyses:create' })
      if (principal.kind !== 'key' || principal.keyId !== config.data.keyId || principal.workspace.customerRef !== config.data.workspaceRef ||
          principal.workspace.ownerUserId === null || principal.installationRef !== config.data.installationRef || principal.scopes.length !== 1) {
        throw new ServiceHttpError('forbidden', 403)
      }
      const { version, installationRef, subjectRef, sourceRevisionRef, receipt, request: reportRequest, replayOnly } = zeroJamCreateRequestSchema.parse(await readServiceJson(request))
      if (installationRef !== principal.installationRef) throw new ServiceHttpError('installation_binding_mismatch', 403)
      const repositoryUrl = makeRepositoryTarget(receipt.repositoryUrl)!.repoUrl.toLowerCase()
      const normalizedReceipt = { ...receipt, repositoryUrl }
      const clientBinding = { installationRef, subjectRef, sourceRevisionRef }
      const normalizedRequest = { ...reportRequest, repositoryUrl }
      const input = { workspaceId: principal.workspace.id, createdByKeyId: principal.keyId,
        idempotencyKey: `zero-jam-${digestJson([principal.workspace.customerRef, clientBinding])}`,
        request: normalizedRequest, zeroJamReceipt: normalizedReceipt, clientBinding,
        requestFingerprint: digestJson({ version, clientBinding, receipt: normalizedReceipt, request: normalizedRequest }),
      }
      const result = replayOnly || options.allowAdmission === false ? await store.replayAnalysis(input) : await store.enqueueAnalysis(input)
      if (result.kind === 'unavailable') throw new ServiceHttpError(replayOnly ? 'not_found' : 'service_not_configured', replayOnly ? 404 : 503)
      if (result.kind === 'subject_erased') throw new ServiceHttpError('subject_erased', 410)
      if (result.kind === 'conflict') throw new ServiceHttpError('idempotency_conflict', 409)
      if (result.kind === 'unauthorized') throw new ServiceHttpError('unauthorized', 401)
      if (result.kind === 'limited') throw new ServiceHttpError(result.reason, 429)
      if (result.kind === 'accepted' && options.scheduleWake) {
        try { options.scheduleWake() }
        catch { console.warn('Analysis was queued but its immediate worker wake could not be scheduled.') }
      }
      return serviceJson(zeroJamCreateResponseSchema.parse({ analysisId: result.job.id, sourceRevisionRef: result.job.clientBinding?.sourceRevisionRef, status: result.job.status }), 202)
    }),
    readZeroJamReceipt: (request: Request, id: string) => serviceHandle(async () => {
      const principal = await authenticateService(request, store, readSession, { sessionOnly: true, notFoundWithoutWorkspace: true })
      if (!analysisIdSchema.safeParse(id).success) throw new ServiceHttpError('not_found', 404)
      const job = await store.getJob(principal.workspace.id, id)
      if (!job?.zeroJamReceipt || !job.clientBinding || !job.createdByKeyId) throw new ServiceHttpError('not_found', 404)
      return serviceJson(zeroJamReceiptResponseSchema.parse({ receipt: job.zeroJamReceipt, sourceRevisionRef: job.clientBinding.sourceRevisionRef }))
    }),
  }
}
