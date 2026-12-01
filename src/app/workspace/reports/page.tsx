import { AppHeader } from '@/components/AppHeader'
import { SavedReportWorkspace } from '@/components/SavedReportWorkspace'
import { redirect } from 'next/navigation'
import { getOptionalUser } from '@/lib/auth/session'
import { savedReportId } from '@/lib/report/saved-report-link'

export const metadata = {title:'Saved reports · RepoLight'}

export default async function SavedReportsPage({searchParams}: {searchParams: Promise<{analysis?: string|string[]}>}) {
  const analysisId = savedReportId((await searchParams).analysis)
  const user = await getOptionalUser()
  if (!user) redirect(analysisId ? '/login?analysis=' + encodeURIComponent(analysisId) : '/login')
  return <div className="app-shell"><AppHeader email={user.email} /><SavedReportWorkspace key={analysisId} initialAnalysisId={analysisId} /></div>
}
