const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/

export function savedReportId(value: unknown) {
  return typeof value === 'string' && idPattern.test(value) ? value : undefined
}

export function savedReportPath(id: string) {
  return '/workspace/reports?analysis=' + encodeURIComponent(id)
}
