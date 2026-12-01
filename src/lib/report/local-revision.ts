import { z } from 'zod'
import { publicRepositoryBundleSchema, publicRepositoryRequestSchema, type PublicRepositoryBundle } from '@/lib/report/bundle-contract'

// This extension belongs only to the local report route, not the shared service contract.
export const localPublicRepositoryRequestSchema = publicRepositoryRequestSchema.safeExtend({
  commitSha: z.string().trim().regex(/^[a-fA-F0-9]{40}$/, 'Enter the full 40-character GitHub commit SHA.').transform(value => value.toLowerCase()).optional(),
}).superRefine((request, ctx) => {
  if (request.commitSha && request.branch) ctx.addIssue({ code: 'custom', message: 'Choose a branch or a commit, not both.' })
})

export const localPublicRepositoryBundleSchema = publicRepositoryBundleSchema.safeExtend({
  revisionSource: z.literal('reviewer_selected_commit').optional(),
}).superRefine((bundle, ctx) => {
  if (bundle.revisionSource && bundle.context.snapshot.kind !== 'analysis_time') {
    ctx.addIssue({ code: 'custom', message: 'A reviewer-supplied commit must have an analysis-time snapshot.' })
  }
})
export type LocalPublicRepositoryBundle = PublicRepositoryBundle & { revisionSource?: 'reviewer_selected_commit' }
