import { z } from 'zod'
import { makeRepositoryTarget } from '@/lib/engine/repo'
import { publicRepositoryRequestSchema } from '@/lib/report/bundle-contract'
import { analysisIdSchema, analysisStatusSchema, clientBindingSchema, digestSchema } from './contract'

const githubId = z.string().regex(/^[1-9][0-9]{0,19}$/)
const receiptTime = z.iso.datetime().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/)
export const zeroJamReceiptSchema = z.object({
  eventId: z.string().regex(/^jam-(?:[1-9][0-9]{0,19}|zero-[a-f0-9]{32})$/),
  repositoryId: githubId,
  repositoryUrl: publicRepositoryRequestSchema.shape.repositoryUrl,
  commitSha: z.string().regex(/^[a-f0-9]{40}$/),
  pagesRunId: githubId,
  acceptedAt: receiptTime,
}).strict()
export type ZeroJamReceipt = z.infer<typeof zeroJamReceiptSchema>

const repositoryKey = (url: string) => makeRepositoryTarget(url)!.repoUrl.toLowerCase()
export const zeroJamCreateRequestSchema = clientBindingSchema.extend({
  version: z.literal(1),
  subjectRef: z.string().regex(/^zero-jam-[a-f0-9]{64}$/),
  sourceRevisionRef: digestSchema,
  receipt: zeroJamReceiptSchema,
  request: publicRepositoryRequestSchema,
  replayOnly: z.boolean().optional(),
}).superRefine(({ receipt, request }, ctx) => {
  if (request.branch !== 'main' || repositoryKey(request.repositoryUrl) !== repositoryKey(receipt.repositoryUrl)) {
    ctx.addIssue({ code: 'custom', message: 'The analysis must use the receipt repository and main branch.' })
  }
})

export const storedAnalysisRequestSchema = publicRepositoryRequestSchema.safeExtend({
  zeroJamReceipt: zeroJamReceiptSchema.optional(),
}).superRefine(({ zeroJamReceipt, repositoryUrl, branch }, ctx) => {
  if (zeroJamReceipt && (branch !== 'main' || repositoryKey(repositoryUrl) !== repositoryKey(zeroJamReceipt.repositoryUrl))) {
    ctx.addIssue({ code: 'custom', message: 'The stored request does not match the Zero receipt.' })
  }
})

export const zeroJamCreateResponseSchema = z.object({
  analysisId: analysisIdSchema,
  sourceRevisionRef: digestSchema,
  status: analysisStatusSchema.shape.status,
}).strict()

export const zeroJamReceiptResponseSchema = z.object({
  receipt: zeroJamReceiptSchema,
  sourceRevisionRef: digestSchema,
}).strict()
export type ZeroJamReceiptResponse = z.infer<typeof zeroJamReceiptResponseSchema>
