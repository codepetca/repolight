import { after } from 'next/server'
import { serviceHandle } from '@/lib/service/http'
import { serviceApi } from '@/lib/service/runtime'
import { analysisWakeEnabled, isHostedAnalysisDeployment, publishAnalysisWake } from '@/lib/service/vercel-analysis-wake'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  return serviceHandle(async () => {
    const enabled = analysisWakeEnabled()
    const scheduleWake = enabled ? () => after(async () => {
      try { await publishAnalysisWake() }
      catch { console.warn('Analysis was queued but its immediate worker wake was unavailable.') }
    }) : undefined
    return (await serviceApi()).createZeroJamAnalysis(request, { allowAdmission: enabled || !isHostedAnalysisDeployment(), scheduleWake })
  })
}
