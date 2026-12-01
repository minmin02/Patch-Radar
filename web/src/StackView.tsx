// 스택 분석 + 모니터링 화면(ADR-007·008·009).
// 스택·버전·스냅샷은 localStorage와 사용자가 내보낸 파일에만 둔다. 서버에는 버전 없이 대상·도구 id만 보낸다.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, getCoverage, listRelations, listReleaseVersions, listVulns, type Advisory, type Relation } from './api'
import { buildReport, nextSnapshots, parseSnapshots, snapshotOf, type Report } from './engine/report.ts'
import { analyzeStack, type StackData, type StackEntry } from './engine/stack.ts'
import {
  COMPONENTS, TOOLS, monitor, parseSnapshot, parseStackRows, retryWaking, stackFile, toEngineStack,
  type Monitor, type StackRow,
} from './monitor.ts'
import ReportView from './ReportView'

const STACK_KEY = 'patchradar.stack'
const SNAP_KEY = 'patchradar.snapshot'
const REPORT_KEY = 'patchradar.report.snapshots' // [previous, last] (domain.md "지난 분석 대비 변화")
const SLOW_MS = 5000

function readJson(key: string): unknown {
  try {
    const s = localStorage.getItem(key)
    return s ? JSON.parse(s) : null
  } catch {
    return null
  }
}
function writeJson(key: string, v: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(v))
    return true
  } catch {
    return false
  }
}

interface Analysis {
  report: Report
  integrates: Relation[]
  releasesFailed: boolean
  mon: Monitor
  snapSaved: boolean
}

const advKey = (subject: string, id: string) => `${subject}|${id}`

async function loadData(stack: StackEntry[], onWaking: () => void): Promise<{ data: StackData; advisories: Advisory[]; dataAsOf: string; releasesFailed: boolean }> {
  const w = <T,>(f: () => Promise<T>) => retryWaking(f, onWaking)
  const tools = [...new Set(stack.map((e) => e.tool).filter((t) => TOOLS.includes(t)))]
  const [relations, coverage] = await Promise.all([w(() => listRelations(tools)), w(getCoverage)])
  const subjects = [...new Set([...stack.map((e) => e.tool), ...relations.filter((r) => r.relation === 'embeds').map((r) => r.target)])]
  let releasesFailed = false
  const [vulns, releases] = await Promise.all([
    w(() => listVulns(subjects)),
    w(() => listReleaseVersions(tools)).catch(() => { releasesFailed = true; return undefined }),
  ])
  return { data: { advisories: vulns.items, coverage, relations, releases }, advisories: vulns.items, dataAsOf: vulns.generatedAt, releasesFailed }
}

function loadError(e: unknown) {
  if (e instanceof ApiError) return `HTTP ${e.status}${e.code ? ` ${e.code}` : ''}: ${e.message}`
  return e instanceof Error ? e.message : String(e)
}

export default function StackView() {
  const [rows, setRows] = useState<StackRow[]>(() => parseStackRows(readJson(STACK_KEY)) ?? [])
  const [fileMsg, setFileMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [waking, setWaking] = useState(false)
  const [error, setError] = useState('')
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const run = useRef(0)

  // 쓰기는 멱등이라 렌더 중 메모로 둔다(저장 실패 여부를 바로 표시)
  const saved = useMemo(() => writeJson(STACK_KEY, rows), [rows])

  const stack = useMemo(() => toEngineStack(rows), [rows])

  const analyze = async () => {
    const id = ++run.current
    const current = stack
    setBusy(true); setWaking(false); setError('')
    const slow = setTimeout(() => setWaking(true), SLOW_MS)
    try {
      const { data, advisories, dataAsOf, releasesFailed } = await loadData(current, () => setWaking(true))
      if (id !== run.current) return
      const results = analyzeStack(current, data)
      const byKey = new Map(advisories.map((a) => [advKey(a.subject, a.advisoryId), a]))
      const now = new Date()
      const mon = monitor(results, (s, a) => byKey.get(advKey(s, a))?.severity ?? null, parseSnapshot(readJson(SNAP_KEY)), now)
      const snaps = nextSnapshots(parseSnapshots(readJson(REPORT_KEY)), snapshotOf(results, now.toISOString(), dataAsOf))
      const snapSaved = writeJson(SNAP_KEY, mon.next) && writeJson(REPORT_KEY, snaps.store)
      const relations = data.relations as Relation[]
      const report = buildReport({ results, advisories, relations, releases: data.releases, generatedAt: now.toISOString(), dataAsOf }, snaps.diff)
      setAnalysis({ report, integrates: relations.filter((r) => r.relation === 'integrates'), releasesFailed, mon, snapSaved })
    } catch (e) {
      if (id === run.current) setError(loadError(e))
    } finally {
      clearTimeout(slow)
      if (id === run.current) { setBusy(false); setWaking(false) }
    }
  }

  // 저장된 스택이 있으면 화면을 열 때 한 번 분석한다
  const auto = useRef(false)
  useEffect(() => {
    if (auto.current || stack.length === 0) return
    auto.current = true
    void analyze()
  })

  const update = (i: number, patch: Partial<StackRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  const exportFile = () => {
    const url = URL.createObjectURL(new Blob([stackFile(rows)], { type: 'application/json' }))
    const a = Object.assign(document.createElement('a'), { href: url, download: 'patch-radar-stack.json' })
    a.click()
    URL.revokeObjectURL(url)
  }
  const importFile = async (f: File | undefined) => {
    if (!f) return
    try {
      const parsed = parseStackRows(JSON.parse(await f.text()))
      if (!parsed) throw new Error('형식')
      setRows(parsed)
      setFileMsg(`${parsed.length}개 항목을 불러왔습니다.`)
    } catch {
      setFileMsg('스택 파일 형식이 아닙니다.')
    }
  }

  return (
    <div className="stack">
      <section className="panel" aria-label="내 스택">
        <h2>내 스택</h2>
        <p className="msg">버전은 이 브라우저에만 저장되고 서버로 보내지 않습니다. 서버에서는 공개 공지·관계를 통째로 받아 브라우저에서 판정합니다.</p>
        <datalist id="subjects">{[...TOOLS, ...COMPONENTS].map((s) => <option key={s} value={s} />)}</datalist>
        <table className="rows">
          <thead><tr><th>도구·구성요소</th><th>버전</th><th>에디션</th><th /></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td><input list="subjects" aria-label="도구·구성요소" value={r.subject} maxLength={64} pattern="[a-z0-9][a-z0-9\-]*"
                  onChange={(e) => update(i, { subject: e.target.value.trim().toLowerCase() })} /></td>
                <td><input aria-label="버전" value={r.version} maxLength={64} placeholder="예: 3.6.1" onChange={(e) => update(i, { version: e.target.value })} /></td>
                <td>{r.subject === 'gitlab' && (
                  <select aria-label="GitLab 에디션" value={r.edition ?? ''} onChange={(e) => update(i, { edition: (e.target.value || undefined) as StackRow['edition'] })}>
                    <option value="">미입력(판정 불가 가능)</option><option value="ee">EE</option><option value="ce">CE</option>
                  </select>
                )}</td>
                <td><button type="button" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>삭제</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="actions">
          <button type="button" onClick={() => setRows((rs) => [...rs, { subject: '', version: '' }])}>항목 추가</button>
          <button type="button" className="primary" disabled={busy || stack.length === 0} onClick={analyze}>{busy ? '분석 중…' : '분석'}</button>
          <button type="button" disabled={rows.length === 0} onClick={exportFile}>JSON 내보내기</button>
          <label className="file">JSON 불러오기<input type="file" accept="application/json,.json" onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = '' }} /></label>
        </div>
        <p className="msg">내보낸 파일에는 사용 버전이 들어 있습니다. 팀 내부에서만 공유하세요.</p>
        {fileMsg && <p className="msg" role="status">{fileMsg}</p>}
        {!saved && <p className="msg error" role="alert">브라우저 저장소를 쓸 수 없어 스택이 저장되지 않습니다(화면은 그대로 동작). 필요하면 JSON으로 내보내세요.</p>}
      </section>

      {waking && <p className="msg wake" role="status">서버를 깨우는 중입니다(최대 1~2분). 자동으로 다시 시도합니다…</p>}
      {error && <p className="msg error" role="alert">분석 데이터를 불러오지 못했습니다. 잠시 후 다시 분석하세요. ({error})</p>}
      {analysis && <Dashboard a={analysis} />}
    </div>
  )
}

function Dashboard({ a }: { a: Analysis }) {
  const { mon } = a
  const s = mon.summary
  return (
    <>
      <section className="panel" aria-label="모니터링">
        <h2>위험 요약</h2>
        <ul className="tiles">
          <li className="v-AFFECTED"><b>{s.tools.AFFECTED}</b>영향 있음</li>
          <li className="v-UNKNOWN"><b>{s.tools.UNKNOWN}</b>판정 불가</li>
          <li className="v-NOT_AFFECTED"><b>{s.tools.NOT_AFFECTED}</b>영향 없음</li>
          <li><b>{s.advisories.critical}</b>Critical 공지</li>
          <li><b>{s.advisories.high}</b>High 공지</li>
          <li><b>{s.advisories.medium + s.advisories.low + s.advisories.unknown}</b>그 밖 공지</li>
        </ul>
        <h3>미해결 Critical/High</h3>
        {mon.openSevere.length === 0 ? <p className="msg">없음</p> : (
          <ul>{mon.openSevere.map((i) => <li key={i.key}><Sev s={i.severity} /> {i.tool} ← {i.subject} {i.advisoryId}: 처음 발견 후 {i.days}일</li>)}</ul>
        )}
        {!a.snapSaved && <p className="msg error" role="alert">이번 분석 기록을 저장하지 못해 다음 비교에 쓰이지 않습니다(현재 결과는 정상).</p>}
        {a.releasesFailed && <p className="msg error">릴리스 목록을 불러오지 못해 최소 업그레이드 후보는 계산하지 않았습니다.</p>}
      </section>
      <ReportView report={a.report} integratesOf={(t) => [...new Set(a.integrates.filter((x) => x.tool === t).map((x) => x.target))]} />
    </>
  )
}

const Sev = ({ s }: { s: string | null }) => (s ? <span className={`sev sev-${s}`}>{s}</span> : null)
