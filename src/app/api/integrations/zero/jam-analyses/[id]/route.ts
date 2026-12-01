import { serviceHandle } from '@/lib/service/http'
import { serviceApi } from '@/lib/service/runtime'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return serviceHandle(async () => (await serviceApi()).readZeroJamReceipt(request, (await context.params).id))
}
