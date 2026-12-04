import { createHmac, timingSafeEqual } from 'node:crypto'
import type { ServicePrincipal } from './auth'
import { DEFAULT_SERVICE_LIMITS } from './store-types'

const PIKA_CLASSROOM_DAILY_LIMIT = 100
const proofPattern = /^1\.([1-9][0-9]{0,11})\.([0-9a-f]{64})$/

export function analysisDailyLimit(request: Request, principal: ServicePrincipal, idempotencyKey: string, requestFingerprint: string): number {
  const ordinaryLimit = DEFAULT_SERVICE_LIMITS.dailyAdmissions
  if (principal.kind !== 'key' || !principal.installationRef) return ordinaryLimit

  const header = request.headers.get('x-repolight-pika-classroom-quota')
  const proof = header && proofPattern.exec(header)
  if (!proof) return ordinaryLimit
  const expires = Number(proof[1])
  const lifetime = expires - Math.floor(Date.now() / 1000)
  if (lifetime < 1 || lifetime > 120) return ordinaryLimit

  const secret = process.env.REPOLIGHT_PIKA_QUOTA_SECRET
  if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return ordinaryLimit
  const key = Buffer.from(secret, 'base64url')
  if (key.toString('base64url') !== secret) return ordinaryLimit

  const message = JSON.stringify(['pika-classroom-quota-v1', principal.workspace.customerRef, principal.installationRef,
    principal.keyId, idempotencyKey, requestFingerprint, expires])
  const expected = createHmac('sha256', key).update(message).digest()
  return timingSafeEqual(expected, Buffer.from(proof[2], 'hex')) ? PIKA_CLASSROOM_DAILY_LIMIT : ordinaryLimit
}
