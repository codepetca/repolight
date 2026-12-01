import { GitHubClient, getGitHubToken } from '@/lib/engine/github'
import { makeRepositoryTarget } from '@/lib/engine/repo'
import { buildPublicRepositoryBundle } from '@/lib/report/bundle-build'
import { localPublicRepositoryRequestSchema, type LocalPublicRepositoryBundle } from '@/lib/report/local-revision'

export async function analyzePublicRepositoryBundle(raw: unknown, client = new GitHubClient({ token: getGitHubToken() })): Promise<LocalPublicRepositoryBundle> {
  const { commitSha, ...settings } = localPublicRepositoryRequestSchema.parse(raw)
  const target = makeRepositoryTarget(settings.repositoryUrl, settings.branch)!
  if (!settings.branch) target.branch = ''
  const evidence = await client.collectPublicReportEvidence(target, commitSha ? { selectedCommitSha: commitSha } : {})
  const bundle = buildPublicRepositoryBundle({ bundleRef: `public-${evidence.snapshot.sha.slice(0, 12)}-${Date.now()}`, settings, evidence })
  return commitSha ? { ...bundle, revisionSource: 'reviewer_selected_commit' } : bundle
}
