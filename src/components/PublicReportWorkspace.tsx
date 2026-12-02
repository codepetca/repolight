'use client'

import { useEffect, useRef, useState, type ChangeEventHandler, type FormEvent } from 'react'
import { publicRepositoryBundleSchema, type PublicRepositoryBundle, type ReportContext, type ScopeFacts, type ScopeRuleFeedback, type PublicRepositoryRequest } from '@/lib/report/bundle-contract'
import { localPublicRepositoryBundleSchema, localPublicRepositoryRequestSchema, type LocalPublicRepositoryBundle } from '@/lib/report/local-revision'
import { periodFromDates } from '@/lib/report/public'
import { formatDayInZone } from '@/lib/engine/time'
import { ReportInterpretation, type SavedInterpretationSource } from './ReportInterpretation'
import styles from './PublicReportWorkspace.module.css'

const list = (value: string) => value.split(/[,\n]/).map(item => item.trim()).filter(Boolean)
const readable = (value: string) => value.replaceAll('_', ' ')
const dateLabel = (date: string) => date.slice(5).replace('-', '/')
type ReportView = ReportContext & ScopeFacts
type DisplayResult = { analysis: { report: ReportView; ruleFeedback: ScopeRuleFeedback }; label: string; isOverview: boolean; isUnknownAuthor: boolean }

export interface PublicReportWorkspaceProps {
  savedInterpretation?: SavedInterpretationSource
  initialBundle?: PublicRepositoryBundle
  initialTeacherEdits?: Record<string, string>
  analyzeRepository?: (request: PublicRepositoryRequest) => Promise<PublicRepositoryBundle | null>
  saveFeedback?: (scopeKey: string, text: string) => Promise<void>
}

export function PublicReportWorkspace({initialBundle, initialTeacherEdits = {}, analyzeRepository, saveFeedback, savedInterpretation}: PublicReportWorkspaceProps = {}) {
  const [bundle, setBundle] = useState<LocalPublicRepositoryBundle | null>(initialBundle || null)
  const [scope, setScope] = useState(initialBundle?.selection.status === 'matched' && initialBundle.selection.contributorId ? `contributor:${initialBundle.selection.contributorId}` : 'repository')
  const [teacherEdits, setTeacherEdits] = useState<Record<string, string>>(initialTeacherEdits)
  const [savingScope, setSavingScope] = useState<string | null>(null)
  const [saveStatuses, setSaveStatuses] = useState<Record<string, {message: string; savedText?: string}>>({})
  const selected = bundle?.contributors.find(entry => `contributor:${entry.contributor.id}` === scope)
  const activeAnalysis = selected?.analysis || bundle?.overview
  const result: DisplayResult | null = bundle && activeAnalysis ? { analysis: { report: {...bundle.context, ...activeAnalysis.facts}, ruleFeedback: activeAnalysis.ruleFeedback }, label: selected?.contributor.label || 'Repository overview', isOverview: !selected, isUnknownAuthor: selected?.contributor.kind === 'unknown_author' } : null
  const exactCommit = bundle?.revisionSource === 'reviewer_selected_commit'
  const feedback = teacherEdits[scope] ?? activeAnalysis?.ruleFeedback.feedbackDraft ?? ''
  const setFeedback = (value: string) => {setTeacherEdits(edits => ({...edits, [scope]:value})); setSaveStatuses(statuses => ({...statuses,[scope]:{message:''}}))}
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [actionStatus, setActionStatus] = useState('')
  const [view, setView] = useState<'summary' | 'evidence'>('summary')
  const [configurationOpen, setConfigurationOpen] = useState(!initialBundle)
  const [dates, setDates] = useState({startDate:'',endDate:'',timezone:'America/Toronto'})
  useEffect(() => {
    let timezone = 'America/Toronto'
    try {
      const current = Intl.DateTimeFormat().resolvedOptions().timeZone
      if (current) { new Intl.DateTimeFormat('en', {timeZone:current}); timezone = current }
    } catch { /* Toronto is the fallback, including daylight saving changes. */ }
    const endDate = formatDayInZone(new Date().toISOString(),timezone)
    const first = new Date(`${endDate}T12:00:00Z`)
    first.setUTCDate(first.getUTCDate() - 59)
    setDates({timezone,startDate:first.toISOString().slice(0,10),endDate})
  }, [])
  const resultHeading = useRef<HTMLHeadingElement>(null)
  const configurationHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (bundle) resultHeading.current?.focus() }, [bundle, scope, view])
  useEffect(() => { if (bundle && configurationOpen) configurationHeading.current?.focus() }, [configurationOpen, bundle])

  function show(analysis: LocalPublicRepositoryBundle) {
    setBundle(analysis)
    setScope(analysis.selection.status === 'matched' && analysis.selection.contributorId ? `contributor:${analysis.selection.contributorId}` : 'repository')
    setTeacherEdits({})
    setSaveStatuses({})
    setActionStatus('')
    setView('summary')
    setConfigurationOpen(false)
  }

  function selectScope(value: string) {
    setScope(value)
    setActionStatus('')
  }

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBundle(null)
    setTeacherEdits({})
    setSaveStatuses({})
    setError('')
    setActionStatus('')
    const form = new FormData(event.currentTarget)
    const field = (name: string) => String(form.get(name) || '').trim()
    try {
      const commitSha = analyzeRepository ? '' : field('commitSha')
      const branch = field('branch') || (commitSha ? '' : 'main')
      const request = localPublicRepositoryRequestSchema.parse({
        repositoryUrl: field('repositoryUrl'),
        ...(commitSha ? {commitSha} : {}),
        ...(branch ? {branch} : {}),
        ...(field('githubUsername') ? {githubUsername: field('githubUsername')} : {}),
        period: periodFromDates(field('startDate'), field('endDate'), field('timezone')),
        scheduledProjectDates: field('scheduledProjectDates') ? list(field('scheduledProjectDates')) : null,
        exclusions: { commitShas: list(field('commitShas')), pathPrefixes: list(field('pathPrefixes')), botLogins: list(field('botLogins')) },
        baselineReviewed: form.get('baselineReviewed') === 'on',
      })
      setLoading(true)
      if (analyzeRepository) {
        const analysis = await analyzeRepository(request)
        if (analysis) show(publicRepositoryBundleSchema.parse(analysis))
      } else {
        const response = await fetch('/api/reports/repository', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error || 'The repository could not be analyzed. Try again.')
        const analysis = localPublicRepositoryBundleSchema.parse(payload)
        const reportedCommit = analysis.revisionSource ? analysis.context.snapshot.sha : undefined
        if (request.commitSha !== reportedCommit) {
          throw new Error('The report does not match the selected revision. Try again.')
        }
        show(analysis)
      }
    } catch (caught) {
      const issues = caught && typeof caught === 'object' && 'issues' in caught ? (caught as { issues: Array<{ message: string }> }).issues : null
      setError(issues ? issues.map(issue => issue.message).join(' ') : caught instanceof Error ? caught.message : 'Unable to analyze this repository.')
    } finally { setLoading(false) }
  }

  async function copy() {
    try { await navigator.clipboard.writeText(feedback); setActionStatus('Feedback copied.') }
    catch { setActionStatus('Copy is unavailable. Select the feedback text and copy it manually.') }
  }

  async function save() {
    if (!saveFeedback) return
    const savedScope = scope
    setSavingScope(savedScope)
    try {
      await saveFeedback(savedScope, feedback)
      setSaveStatuses(statuses => ({...statuses,[savedScope]:{message:'Feedback saved.',savedText:feedback}}))
    } catch (caught) {
      setSaveStatuses(statuses => ({...statuses,[savedScope]:{message:caught instanceof Error ? caught.message : 'Feedback could not be saved. Your local edits are retained.'}}))
    } finally { setSavingScope(null) }
  }

  function download() {
    if (!result) return
    const content = { ...bundle, teacherEdits }
    const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'repolight-report.json'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return <main className={styles.workspace}>
    <section className={styles.panel} aria-labelledby="configure-heading" hidden={Boolean(result) && !configurationOpen}>
      <div className={styles.sectionHead}><h1 id="configure-heading" ref={configurationHeading} tabIndex={-1}>Analyze a repository</h1></div>
      <form onSubmit={analyze}>
        <fieldset disabled={loading} className={styles.fieldset}>
          <div className={styles.formGrid}>
            <Field label="Public GitHub repository" name="repositoryUrl" required placeholder="https://github.com/student/project" type="url" />
            <Field label="GitHub username (optional)" name="githubUsername" placeholder="student-login" hint="Leave blank for a repository overview. A matching username opens that contributor; ownership does not prove contribution." />
          </div>
          {!analyzeRepository && <Field label="Exact commit SHA (optional)" name="commitSha" hint="Use a full 40-character GitHub commit SHA from the repository’s default branch. Choose a different branch in Options if needed." />}
          <details className={styles.advanced}><summary>Options</summary>
            <p className={styles.muted}>Last 60 days by default. Dates select commits to review; they do not schedule a task.</p>
            <div className={styles.formGrid}>
              <Field label="Branch" name="branch" defaultValue={analyzeRepository ? 'main' : undefined} placeholder={analyzeRepository ? undefined : 'main'} />
              <Field label="Timezone" name="timezone" required value={dates.timezone} onChange={event => setDates({...dates,timezone:event.target.value})} />
              <Field label="Start date" name="startDate" required type="date" value={dates.startDate} onChange={event => setDates({...dates,startDate:event.target.value})} />
              <Field label="End date (inclusive)" name="endDate" required type="date" value={dates.endDate} onChange={event => setDates({...dates,endDate:event.target.value})} />
            </div>
            <Field label="Scheduled project dates (optional)" name="scheduledProjectDates" multiline placeholder={'2026-10-05\n2026-10-06'} hint="YYYY-MM-DD, separated by commas or newlines. Leave blank when unknown." />
            <h3>Starter history & exclusions</h3>
            <p>Review inherited starter history before attributing it to a student. Explicit exclusions are preserved in the report.</p>
            <label className={styles.checkbox}><input type="checkbox" name="baselineReviewed" /> <span>I reviewed the starter history and supplied the necessary exclusions.</span></label>
            <p className={styles.muted}>This confirmation records your review; RepoLight does not compare a starter repository automatically. Without it, counts are marked partial.</p>
            <div className={styles.formGrid}>
              <Field label="Excluded full commit SHAs" name="commitShas" multiline />
              <Field label="Excluded file or directory prefixes" name="pathPrefixes" multiline placeholder={'vendor/\ngenerated/'} />
              <Field label="Excluded bot logins" name="botLogins" multiline />
            </div>
            <p className={styles.muted}>Separate entries with commas or newlines. Editing a supplied file is included unless explicitly excluded.</p>
          </details>
          <div className={styles.actions}><button className="button" type="submit">{loading ? 'Analyzing…' : 'Analyze public repository'}</button><span className={styles.muted}>Last 60 days by default</span></div>
        </fieldset>
      </form>
      {loading && <p role="status">{analyzeRepository ? 'Submitting the analysis job…' : 'Collecting evidence for the selected revision…'}</p>}
      {error && <p className="alert" role="alert">{error}</p>}
    </section>
    {result ? <div className={styles.results}>
      <section className={styles.panel} aria-labelledby="report-heading">
        <div className={styles.sectionHead}><div><p className={styles.eyebrow}>PUBLIC REPOSITORY SNAPSHOT</p>
          <h2 ref={resultHeading} tabIndex={-1} id="report-heading">{result.analysis.report.repository.url.replace('https://github.com/', '')}</h2>
          <p>{view === 'summary' ? 'Report summary' : 'Report evidence'} · {exactCommit ? 'Reviewer-supplied commit' : result.analysis.report.repository.branch} · {result.label}</p>
          {!analyzeRepository && <p><CommitLink report={result.analysis.report} /> · {!exactCommit && 'Branch observed at analysis time · '}Submission version unverified</p>}
          <p>{localDate(result.analysis.report.period.startAt, result.analysis.report.period.timezone)} – {localDate(new Date(Date.parse(result.analysis.report.period.endAt) - 1).toISOString(), result.analysis.report.period.timezone)} · {result.analysis.report.period.timezone}</p></div>
          <div className={styles.actions}>
            <button type="button" className="button" onClick={() => setView(view === 'summary' ? 'evidence' : 'summary')}>{view === 'summary' ? 'View evidence' : 'Back to summary'}</button>
            <button type="button" className="button secondary" onClick={() => setConfigurationOpen(!configurationOpen)}>{configurationOpen ? 'Hide configuration' : 'Analyze another repository'}</button>
            <button type="button" className="button secondary" onClick={download}>Download report JSON</button>
          </div></div>
      </section>
      {bundle && <section className={styles.panel} aria-labelledby="scope-heading">
        <h2 id="scope-heading" className={styles.summaryTitle}>{result.label}</h2>
        {result.isOverview && bundle.selection.notice && <p className="notice">{bundle.selection.notice}</p>}
        <div className={styles.field}><label htmlFor="report-scope">Report view</label>
          <select id="report-scope" value={scope} onChange={event => selectScope(event.target.value)}>
            <option value="repository">Repository overview</option>
            {bundle.contributors.map(({contributor}) => <option key={contributor.id} value={`contributor:${contributor.id}`}>{contributor.label} · {contributorKind(contributor)}</option>)}
          </select>
        </div>
        <p className={styles.muted}>{result.isOverview ? 'Repository totals include all eligible contributors, including bots and unlinked authors. They do not represent one student’s work.' : result.isUnknownAuthor ? 'Metrics, evidence and feedback below apply to an unknown-author bucket that may contain multiple people. This bucket does not identify one contributor.' : 'Metrics, evidence and feedback below apply only to this contributor. Repository context remains available in the overview.'}</p>
        {result.isOverview && <ContributorBreakdown bundle={bundle} onSelect={selectScope} />}
      </section>}
      {view === 'summary' ? <>
      <Metrics report={result.analysis.report} isOverview={result.isOverview} />
      <SummaryStats result={result} />
      <div className={styles.summaryGrid}>
        <div className={styles.summaryColumn}><WorkflowFindings result={result} /><SummaryLimitations result={result} /></div>
        <section className={styles.panel} aria-labelledby="feedback-heading"><div className={styles.sectionHead}><div><h2 id="feedback-heading">Feedback draft</h2><p>Edit this rule-based draft before sharing. Your edits remain separate from the original.</p></div></div>
          <label htmlFor="teacher-feedback" className={styles.feedbackLabel}>Teacher feedback</label>
          <textarea id="teacher-feedback" className={styles.feedback} value={feedback} onChange={event => { setFeedback(event.target.value); setActionStatus('') }} />
          <div className={styles.actions}>{saveFeedback && <button className="button" type="button" disabled={savingScope !== null} onClick={save}>{savingScope === scope ? 'Saving feedback…' : 'Save feedback'}</button>}<button className="button" onClick={copy} type="button">Copy feedback</button><button className="button secondary" onClick={() => { setFeedback(result.analysis.ruleFeedback.feedbackDraft); setActionStatus('Rule draft restored.') }} type="button">Restore rule draft</button></div>
          <p className={styles.muted} role="status">{(saveStatuses[scope]?.savedText === undefined || saveStatuses[scope]?.savedText === feedback ? saveStatuses[scope]?.message : '') || actionStatus || (saveFeedback ? 'Changes stay local until you save this view. Each view has its own feedback revision.' : 'Edits stay in this page until you copy or download them.')}</p>
        </section>
      </div>
      </> : <>
      <section className={styles.panel} aria-labelledby="collection-heading"><h2 id="collection-heading">Source & collection details</h2><ReportMetadata result={result} exactCommit={exactCommit} /></section>
      <Timeline report={result.analysis.report} />
      <Heatmap key={scope} report={result.analysis.report} />
      <CommitEvidence result={result} />
      <section className={styles.panel} aria-labelledby="workflow-heading"><div className={styles.sectionHead}><div><h2 id="workflow-heading">Workflow observations</h2><p>Deterministic rules {result.analysis.ruleFeedback.rulesVersion}. These observations are prompts for teacher review.</p></div><span className="badge">Rule-based · teacher review</span></div>
        <div className={styles.observations}>{result.analysis.ruleFeedback.observations.map(observation => <article key={observation.id} className={styles.observation}>
          <span className={styles.eyebrow}>{readable(observation.kind)}</span><p>{observation.text}</p>
          <div className={styles.evidenceLinks}>{observation.evidence.map((evidence, index) => <a key={`${evidence.commitSha}-${index}`} href={`${result.analysis.report.repository.url}/commit/${evidence.commitSha}`} target="_blank" rel="noreferrer">{evidence.commitSha.slice(0, 7)}{evidence.path ? ` · ${evidence.path}` : ''} ↗</a>)}</div>
        </article>)}</div>
        {!result.analysis.ruleFeedback.observations.length && <p>No rule observations were produced for the available evidence.</p>}
      </section>
      <button type="button" className="button secondary" onClick={() => setView('summary')}>Return to summary & feedback</button>
      </>}
      {savedInterpretation && bundle && <ReportInterpretation {...savedInterpretation} bundle={bundle} scopeKey={scope} />}
    </div> : null}
  </main>
}

function localDate(instant: string, timezone: string) {
  return new Intl.DateTimeFormat('en-CA', {timeZone:timezone, dateStyle:'medium'}).format(new Date(instant))
}

function SummaryStats({result}: {result: DisplayResult}) {
  const {report, ruleFeedback: {summary, rulesVersion}} = result.analysis
  const available = report.metrics.commits.status !== 'unavailable'
  const dated = available && (report.commits.length === 0 || report.timeline.length > 0)
  const usesSubjects = rulesVersion === '1.2.0'
  const label = usesSubjects ? 'Generic subject share' : 'Generic-message share'
  const unit = usesSubjects ? 'commit subjects' : 'messages'
  const definition = usesSubjects ? 'Exact generic-label matches on commit subjects' : 'Exact generic-label rules; not a grammar score'
  return <dl className={styles.summaryStats}>
    <div><dt>Observed active days</dt><dd>{dated ? summary.activeDays : 'Unavailable'}</dd><small>{report.metrics.commits.status === 'partial' || report.activity.undatedCommitCount ? 'Partial evidence · dated commits only' : 'Local dates with included commits'}</small></div>
    <div><dt>{label}</dt><dd>{available && summary.messageCount ? `${Math.round(summary.genericMessageCount / summary.messageCount * 100)}% · ${summary.genericMessageCount} / ${summary.messageCount} ${unit}` : 'Unavailable'}</dd><small>{report.metrics.commits.status === 'partial' ? 'Partial evidence · exact generic-label rules' : definition}</small></div>
  </dl>
}

function WorkflowFindings({result}: {result: DisplayResult}) {
  const findings = result.analysis.ruleFeedback.observations.filter(item => item.kind !== 'limitation')
    .sort((a,b) => Number(a.kind === 'strength') - Number(b.kind === 'strength'))
  return <section className={styles.panel} aria-labelledby="findings-heading"><h2 id="findings-heading" className={styles.summaryTitle}>Workflow findings</h2>
    <p className={styles.muted}>Rule-based observations · teacher review</p>
    {findings.length ? <ul className={styles.findings}>{findings.slice(0,3).map(item => <li key={item.id}>{item.text}</li>)}</ul> : <p>No workflow findings can be supported by the included evidence.</p>}
    {findings.length > 3 && <p className={styles.muted}>{findings.length - 3} more findings in View evidence.</p>}
  </section>
}

function SummaryLimitations({result}: {result: DisplayResult}) {
  const {report, ruleFeedback} = result.analysis
  const limitations: string[] = []
  if (result.isUnknownAuthor) limitations.push('This unknown-author bucket may contain multiple people; its activity cannot be attributed to one identified contributor.')
  if (report.coverage.history !== 'complete') limitations.push(`History collection is ${report.coverage.history}; observed activity may be incomplete.`)
  if (report.coverage.files !== 'complete') limitations.push(`File evidence is ${report.coverage.files}; change totals and missing heatmap cells are uncertain.`)
  if (report.baseline.status !== 'applied') limitations.push('Starter history has not been reviewed; inherited changes may remain in counts.')
  if (!report.scheduledProjectDates?.length) limitations.push('Project schedule is unavailable; density and scheduled-day coverage cannot be calculated.')
  if (report.activity.undatedCommitCount) limitations.push(`${report.activity.undatedCommitCount} included commit(s) have no author date; dates and period membership are uncertain.`)
  limitations.push(...report.coverage.notes.filter(note => note.includes('merge commit(s) omitted')))
  const noCommits = ruleFeedback.observations.find(item => item.ruleId === 'no-commits')
  if (noCommits) limitations.push(noCommits.text)
  return <section className={styles.panel} aria-labelledby="limitations-heading"><h2 id="limitations-heading" className={styles.summaryTitle}>Limitations</h2>
    {limitations.length > 0 && <ul className={styles.notes}>{limitations.map((item,index) => <li key={index}>{item}</li>)}</ul>}
    <p className={styles.muted}>Commit time is not push time. Counts do not establish effort, attendance, understanding or AI authorship. Full source, exclusions and collection notes are in View evidence.</p>
  </section>
}

function Field({ label, name, hint, multiline, ...props }: { label: string; name: string; hint?: string; multiline?: boolean; required?: boolean; type?: string; placeholder?: string; defaultValue?: string; value?: string; onChange?: ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement> }) {
  return <div className={styles.field}><label htmlFor={name}>{label}</label>{multiline ? <textarea id={name} name={name} rows={3} aria-describedby={hint ? `${name}-hint` : undefined} {...props} /> : <input id={name} name={name} aria-describedby={hint ? `${name}-hint` : undefined} {...props} />}{hint && <small id={`${name}-hint`}>{hint}</small>}</div>
}

function CommitLink({ report }: { report: ReportView }) {
  return <a href={`${report.repository.url}/commit/${report.snapshot.sha}`} target="_blank" rel="noreferrer">{report.snapshot.sha.slice(0, 12)} ↗</a>
}

function ReportMetadata({ result, exactCommit }: { result: DisplayResult; exactCommit: boolean }) {
  const { report } = result.analysis
  return <><dl className={styles.metadata}>
    <div><dt>Source</dt><dd><a href={report.repository.url} target="_blank" rel="noreferrer">{report.repository.url.replace('https://github.com/', '')} ↗</a> · {exactCommit ? `Reachable from ${report.repository.branch} when analyzed` : report.repository.branch}</dd></div>
    <div><dt>Snapshot</dt><dd><CommitLink report={report} /> · {readable(report.snapshot.kind)}<br />{report.snapshot.capturedAt}</dd></div>
    <div><dt>Period [start, end)</dt><dd>{report.period.startAt} → {report.period.endAt}<br />{report.period.timezone}</dd></div>
    <div><dt>Report scope</dt><dd>{result.label} · {result.isOverview ? 'all eligible contributors' : result.isUnknownAuthor ? 'unknown-author bucket; may contain multiple people, not one identified contributor' : 'one contributor'}</dd></div>
    <div><dt>Baseline</dt><dd>{readable(report.baseline.status)}{report.baseline.reference && ` · ${report.baseline.reference}`}</dd></div>
    <div><dt>Collection coverage</dt><dd>History: {report.coverage.history} · Files: {report.coverage.files}<br />{report.scheduledProjectDates === null ? 'Project schedule unknown' : `${report.scheduledProjectDates.length} scheduled project dates`}</dd></div>
  </dl>
  <p className={styles.caveat}>Commit time is not push time. Push events are unavailable. Counts describe visible repository evidence and do not measure effort, attendance or authorship.</p>
  {report.baseline.status !== 'applied' && <p className="notice">Starter history has not been established as reviewed. Inherited work may remain in observed counts.</p>}
  {report.coverage.notes.length > 0 && <ul className={styles.notes}>{report.coverage.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
  <details className={styles.advanced}><summary>Applied exclusions</summary><p>Commit SHAs: {report.exclusions.commitShas.join(', ') || 'None'}</p><p>Path prefixes: {report.exclusions.pathPrefixes.join(', ') || 'None'}</p><p>Bot logins: {report.exclusions.botLogins.join(', ') || 'None'}</p></details></>
}

function Metrics({ report, isOverview }: { report: ReportView; isOverview: boolean }) {
  const items = [
    { label: isOverview ? 'Repository commits' : 'Contributor commits', metric: report.metrics.commits, unit: 'included commits', percent: false },
    { label: 'Commit density', metric: report.metrics.commitDensity, unit: 'commits / scheduled project day', percent: false },
    { label: 'Scheduled day coverage', metric: report.metrics.scheduledDayCoverage, unit: 'scheduled dates with commits', percent: true },
    { label: 'Busiest day share', metric: report.metrics.busiestDayShare, unit: 'of included commits', percent: true },
  ]
  return <section className={styles.metrics} aria-label="Report metrics">{items.map(({ label, metric, unit, percent }) => <article key={label} className={styles.metric}>
    <h3>{label}</h3><strong>{metric.value === null ? '—' : percent ? `${Math.round(metric.value * 100)}%` : Number(metric.value.toFixed(2)).toLocaleString('en-CA')}</strong><span>{unit}</span>
    <p className={metric.status === 'available' ? styles.available : styles.metricWarning}>{metric.status === 'available' ? 'Available' : metric.status === 'partial' ? 'Partial evidence' : 'Unavailable'}</p>
    {metric.numerator !== null && metric.denominator !== null && <small>{metric.numerator} / {metric.denominator}</small>}{metric.reason && <p className={styles.reason}>{readable(metric.reason)}</p>}
  </article>)}</section>
}

function Timeline({ report }: { report: ReportView }) {
  const localDate = (instant: number) => {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: report.period.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(instant))
    const fields = Object.fromEntries(parts.map(part => [part.type, part.value]))
    return `${fields.year}-${fields.month}-${fields.day}`
  }
  const firstDate = localDate(Date.parse(report.period.startAt))
  const lastDate = localDate(Date.parse(report.period.endAt) - 1)
  const dates: string[] = []
  for (let current = Date.parse(`${firstDate}T12:00:00Z`); current <= Date.parse(`${lastDate}T12:00:00Z`); current += 86400000) dates.push(new Date(current).toISOString().slice(0, 10))
  const observed = new Map(report.timeline.map(point => [point.date, point.commitCount]))
  const complete = report.metrics.commits.status === 'available' && report.activity.undatedCommitCount === 0
  const max = Math.max(1, ...report.timeline.map(point => point.commitCount))
  const width = Math.max(500, dates.length * (dates.length > 20 ? 42 : 64))
  const slot = width / Math.max(1, dates.length)
  return <section className={styles.panel} aria-labelledby="timeline-heading"><div className={styles.sectionHead}><div><h2 id="timeline-heading">Commit timeline</h2><p>Author dates in {report.period.timezone}. {report.activity.undatedCommitCount} commits have no known author date.</p></div><span className="badge">{report.coverage.history} history</span></div>
    <p className={styles.muted}>{complete ? 'Every calendar date is shown. Zero means no included commit on that date.' : 'Every calendar date is shown. Bars are observed counts; ? marks dates with no observed commit and incomplete evidence, not verified zeros.'}</p>
    <div className={styles.chartScroll} tabIndex={0} role="region" aria-label="Scrollable daily commit timeline"><svg className={styles.chart} style={{ minWidth: width }} viewBox={`0 0 ${width} 180`} role="img" aria-label="Observed commits by local author date, including calendar gaps. Exact counts and unknown dates are in the timeline data table.">
      {dates.map((date, index) => { const count = observed.get(date); const unknown = count === undefined && !complete; const height = (count || 0) / max * 105; const x = index * slot; return <g key={date}>
        <rect x={x + slot * .25} y={unknown ? 128 : 135 - height} width={slot * .5} height={unknown ? 7 : Math.max(height, 1)} rx="3" fill={unknown ? 'var(--surface-3)' : 'var(--accent)'} />
        <text x={x + slot / 2} y={unknown ? 119 : 125 - height} textAnchor="middle">{unknown ? '?' : count || 0}</text><text x={x + slot / 2} y="160" textAnchor="middle">{dateLabel(date)}</text></g> })}
    </svg></div><details className={styles.advanced}><summary>Timeline data table</summary><div className={styles.tableScroll}><table className={styles.table}><caption>Observed commits by local date</caption><thead><tr><th scope="col">Date</th><th scope="col">Commits</th></tr></thead><tbody>{dates.map(date => <tr key={date}><th scope="row">{date}</th><td>{observed.has(date) ? `${observed.get(date)}${complete ? '' : ' observed (partial)'}` : complete ? '0' : 'Unknown'}</td></tr>)}</tbody></table></div></details>
    <p className={styles.muted}>{report.activity.outsideScheduleCommitCount === null ? 'Schedule comparison unavailable.' : `${report.activity.outsideScheduleCommitCount} commits fall outside scheduled project dates.`}</p>
  </section>
}

function Heatmap({ report }: { report: ReportView }) {
  const [filter, setFilter] = useState('')
  const matchedFiles = report.heatmap.files.filter(path => path.toLowerCase().includes(filter.toLowerCase()))
  const visibleFiles = matchedFiles.slice(0, 50)
  const dates = Array.from(new Set([...(report.scheduledProjectDates || []), ...report.timeline.map(point => point.date)])).sort()
  const commitDates = new Map(report.timeline.flatMap(point => point.commitShas.map(sha => [sha, point.date] as const)))
  const cells = new Map<string, number>()
  for (const cell of report.heatmap.cells) { const date = commitDates.get(cell.commitSha); if (date) { const key = `${cell.path}\0${date}`; cells.set(key, (cells.get(key) || 0) + cell.additions + cell.deletions) } }
  const complete = report.heatmap.status === 'available' && report.coverage.files === 'complete' && report.coverage.history === 'complete' && report.activity.undatedCommitCount === 0
  let maximum = 1
  for (const value of cells.values()) maximum = Math.max(maximum, value)
  return <section className={styles.panel} aria-labelledby="heatmap-heading"><div className={styles.sectionHead}><div><h2 id="heatmap-heading">File activity</h2><p>Observed additions + deletions by file and local date. Change volume describes the diff, not its value.</p></div><span className="badge">{report.heatmap.status} file evidence</span></div>
    <p className={styles.muted}>{complete ? 'A dash means no included change on that date.' : 'Missing cells are unknown (?). Observed values may be incomplete; they are not verified totals.'} Undated changes cannot be assigned to a date.</p>
    <div className={styles.field}><label htmlFor="file-filter">Filter file paths</label><input id="file-filter" value={filter} onChange={event => setFilter(event.target.value)} placeholder="Find a file or directory" /></div>
    <p className={styles.muted}>Showing {visibleFiles.length} of {matchedFiles.length} matching files (up to 50 at a time). Filter to find other paths; the JSON download retains all file evidence.</p>
    {dates.length && visibleFiles.length ? <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="Scrollable file activity table"><table className={`${styles.table} ${styles.heatmap}`}><caption>Observed file changes; darker green means more observed line changes; ? means unknown</caption><thead><tr><th scope="col">File</th>{dates.map(date => <th scope="col" key={date} title={date}>{dateLabel(date)}</th>)}</tr></thead><tbody>{visibleFiles.map(path => <tr key={path}><th scope="row">{path}</th>{dates.map(date => { const value = cells.get(`${path}\0${date}`); return <td key={date} className={value !== undefined ? styles.heat : complete ? styles.noChange : styles.unknown} style={value !== undefined ? { backgroundColor: `rgba(25, 122, 101, ${.08 + value / maximum * .22})` } : undefined} title={`${path}, ${date}: ${value !== undefined ? `${value} observed line changes` : complete ? 'no included change' : 'unknown'}`}>{value ?? (complete ? '—' : '?')}</td> })}</tr>)}</tbody></table></div> : <p>No dated file cells are available for display.</p>}
  </section>
}

function CommitEvidence({ result }: { result: DisplayResult }) {
  const { report, ruleFeedback } = result.analysis
  const matchingEvidence = ruleFeedback.rulesVersion === '1.2.0' ? 'commit subjects match exact generic labels.' : 'messages match generic-message rules.'
  return <section className={styles.panel} aria-labelledby="commits-heading"><div className={styles.sectionHead}><div><h2 id="commits-heading">Commit evidence</h2><p>{ruleFeedback.summary.activeDays} observed active dates · {ruleFeedback.summary.genericMessageCount} of {ruleFeedback.summary.messageCount} {matchingEvidence}</p></div></div>
    <div className={styles.tableScroll}><table className={styles.table}><caption>Commit evidence</caption><thead><tr><th scope="col">Commit / author date</th><th scope="col">Message</th><th scope="col">Observed files</th><th scope="col">Observed + / −</th></tr></thead><tbody>{report.commits.map(commit => <tr key={commit.sha}><td><a href={commit.url} target="_blank" rel="noreferrer">{commit.sha.slice(0, 7)} ↗</a><small className={styles.block}>{commit.authoredAt ? new Intl.DateTimeFormat('en-CA', { timeZone: report.period.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(commit.authoredAt)) : 'Author date unknown'}</small></td><td className={styles.message}>{commit.message || '(empty message)'}</td><td>{commit.files.length}{report.coverage.files !== 'complete' ? ' observed' : ''}</td><td>{commit.additions ?? '?'} / {commit.deletions ?? '?'}</td></tr>)}</tbody></table></div>
    {!report.commits.length && <p>No included commits were observed.</p>}
  </section>
}

function contributorKind(contributor: PublicRepositoryBundle['contributors'][number]['contributor']) {
  if (contributor.kind === 'unlinked_email') return 'Unlinked author'
  if (contributor.kind === 'unknown_author') return 'Unknown author'
  return contributor.accountType === 'bot' ? 'Bot account' : contributor.accountType === 'user' ? 'GitHub account' : 'GitHub account · type unknown'
}

function ContributorBreakdown({bundle, onSelect}: {bundle: PublicRepositoryBundle; onSelect: (scope: string) => void}) {
  return <><h3>Contributors</h3><p className={styles.muted}>Unlinked author groups are not verified GitHub identities. Unknown authors may represent more than one person.</p>
    {bundle.contributors.length ? <ul className={styles.contributors}>{bundle.contributors.map(({contributor, analysis}) => <li key={contributor.id}>
      <button className="button secondary" type="button" onClick={() => onSelect(`contributor:${contributor.id}`)}>View {contributor.label}</button>
      <span>{contributorKind(contributor)} · {analysis.facts.metrics.commits.value === null ? 'Commit count unavailable' : `${analysis.facts.metrics.commits.value} ${analysis.facts.metrics.commits.status === 'partial' ? 'observed commits (partial)' : 'included commits'}`}</span>
    </li>)}</ul> : <p>No eligible contributors were identified in the collected evidence. Check collection coverage before concluding there was no activity.</p>}
  </>
}
