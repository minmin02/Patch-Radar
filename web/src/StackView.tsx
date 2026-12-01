// 스택 분석 + 모니터링 화면(ADR-007·008·009).
// 스택·버전·스냅샷은 localStorage와 사용자가 내보낸 파일에만 둔다. 서버에는 버전 없이 대상·도구 id만 보낸다.
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError, createExplanation, getCoverage, listRelations, listReleaseVersions, listVulns,
  type Advisory, type ExplainKey, type Explanation, type Relation,
} from './api'
import { analyzeStack, type Check, type StackData, type StackEntry, type StackResult } from './engine/stack.ts'
import { md } from './markdown'
import {
  COMPONENTS, REASON_KO, TOOLS, VERDICT_KO, monitor, parseSnapshot, parseStackRows, retryWaking, stackFile, toEngineStack,
  type Monitor, type StackRow,
} from './monitor.ts'

const STACK_KEY = 'patchradar.stack'
const SNAP_KEY = 'patchradar.snapshot'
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
  results: StackResult[]
  advisories: Map<string, Advisory>
  integrates: Relation[]
  releasesFailed: boolean
  mon: Monitor
  snapSaved: boolean
}

const advKey = (subject: string, id: string) => `${subject}|${id}`

async function loadData(stack: StackEntry[], onWaking: () => void): Promise<{ data: StackData; advisories: Advisory[]; releasesFailed: boolean }> {
  const w = <T,>(f: () => Promise<T>) => retryWaking(f, onWaking)
  const tools = [...new Set(stack.map((e) => e.tool).filter((t) => TOOLS.includes(t)))]
  const [relations, coverage] = await Promise.all([w(() => listRelations(tools)), w(getCoverage)])
  const subjects = [...new Set([...stack.map((e) => e.tool), ...relations.filter((r) => r.relation === 'embeds').map((r) => r.target)])]
  let releasesFailed = false
  const [advisories, releases] = await Promise.all([
    w(() => listVulns(subjects)),
    w(() => listReleaseVersions(tools)).catch(() => { releasesFailed = true; return undefined }),
  ])
  return { data: { advisories, coverage, relations, releases }, advisories, releasesFailed }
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
      const { data, advisories, releasesFailed } = await loadData(current, () => setWaking(true))
      if (id !== run.current) return
      const results = analyzeStack(current, data)
      const byKey = new Map(advisories.map((a) => [advKey(a.subject, a.advisoryId), a]))
      const mon = monitor(results, (s, a) => byKey.get(advKey(s, a))?.severity ?? null, parseSnapshot(readJson(SNAP_KEY)), new Date())
      const snapSaved = writeJson(SNAP_KEY, mon.next)
      setAnalysis({ results, advisories: byKey, integrates: data.relations.filter((r) => r.relation === 'integrates') as Relation[], releasesFailed, mon, snapSaved })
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
        <h3>지난 분석 이후 새로 영향받는 항목</h3>
        {mon.prevAt === null ? <p className="msg">첫 분석입니다. 다음 분석부터 비교합니다.</p>
          : mon.newlyAffected.length === 0 && mon.newlyAffectedTools.length === 0
            ? <p className="msg">{fmt(mon.prevAt)} 분석 이후 새로 영향받는 항목이 없습니다.</p>
            : (
              <ul>
                {mon.newlyAffectedTools.map((t) => <li key={t}><b>{t}</b>: 영향 있음으로 바뀜</li>)}
                {mon.newlyAffected.map((i) => <li key={i.key}>{i.tool} ← {i.subject} {i.advisoryId} {i.severity && <Sev s={i.severity} />}</li>)}
              </ul>
            )}
        <h3>미해결 Critical/High</h3>
        {mon.openSevere.length === 0 ? <p className="msg">없음</p> : (
          <ul>{mon.openSevere.map((i) => <li key={i.key}><Sev s={i.severity} /> {i.tool} ← {i.subject} {i.advisoryId}: 처음 발견 후 {i.days}일</li>)}</ul>
        )}
        {!a.snapSaved && <p className="msg error" role="alert">이번 분석 기록을 저장하지 못해 다음 비교에 쓰이지 않습니다(현재 결과는 정상).</p>}
        {a.releasesFailed && <p className="msg error">릴리스 목록을 불러오지 못해 최소 업그레이드 후보는 계산하지 않았습니다.</p>}
      </section>
      {a.results.map((r) => <ToolCard key={`${r.tool}|${r.version}`} r={r} a={a} />)}
    </>
  )
}

const fmt = (iso: string) => new Date(iso).toLocaleString('ko-KR')
const Sev = ({ s }: { s: string | null }) => (s ? <span className={`sev sev-${s}`}>{s}</span> : null)
const Verdict = ({ v }: { v: StackResult['verdict'] }) => <span className={`verdict v-${v}`}>{VERDICT_KO[v]}</span>

function ToolCard({ r, a }: { r: StackResult; a: Analysis }) {
  const shown = r.checks.filter((c) => c.verdict !== 'NOT_AFFECTED')
  const quiet = r.checks.filter((c) => c.verdict === 'NOT_AFFECTED')
  // 연동 설명 버튼은 판정과 무관하게 이 도구의 모든 공지 항목에 같은 모양으로 둔다(ADR-009)
  const targets = [...new Set(a.integrates.filter((x) => x.tool === r.tool).map((x) => x.target))]
  const row = (c: Check, i: number) => <CheckRow key={i} c={c} tool={r.tool} adv={c.advisoryId ? a.advisories.get(advKey(c.subject, c.advisoryId)) : undefined} targets={targets} />
  return (
    <section className="panel card" aria-label={`${r.tool} 분석 결과`}>
      <h2>{r.tool} <small>{r.version}</small> <Verdict v={r.verdict} /></h2>
      {r.spread.map((s) => (
        <p key={s.from} className="warn">연동 경로로 영향 확장 가능: <b>{s.from}</b>이(가) 영향 있음
          {s.mechanism.length > 0 && ` · 방식 ${s.mechanism.join(', ')}`}{s.blastRadius.length > 0 && ` · 확장 ${s.blastRadius.join(', ')}`}{s.note && ` · ${s.note}`}</p>
      ))}
      {r.compat.filter((c) => c.compatible !== true).map((c) => (
        <p key={c.target} className="warn">{c.compatible === false ? `호환 경고: 스택의 ${c.target} 버전이 지원 범위 밖입니다` : `호환 확인 불가: ${c.target} 지원 범위를 해석할 수 없습니다`}</p>
      ))}
      {r.upgrade && <UpgradeBox u={r.upgrade} />}
      <ul className="checks">{shown.map(row)}</ul>
      {quiet.length > 0 && (
        <details><summary>영향 없음 {quiet.length}건</summary><ul className="checks">{quiet.map(row)}</ul></details>
      )}
    </section>
  )
}

function UpgradeBox({ u }: { u: NonNullable<StackResult['upgrade']> }) {
  return (
    <div className="upgrade">
      <b>최소 업그레이드: </b>
      {u.candidate ? <span>{u.candidate}</span> : <span>릴리스 목록에서 조건을 만족하는 버전을 찾지 못했습니다</span>}
      {u.fixes.length > 0 && (
        <ul>{u.fixes.map((f) => <li key={f.subject + f.advisoryId}>{f.subject} {f.advisoryId}: {f.minFixed ?? '이 계열에 수정 없음(다음 주 버전 필요)'}</li>)}</ul>
      )}
      {u.skipped.length > 0 && (
        <details><summary>건너뛴 후보 {u.skipped.length}개</summary>
          <ul>{u.skipped.map((s) => (
            <li key={s.version}>{s.version}: {[...s.reasons.map((x) => REASON_KO[x]), ...s.incompatibleWith.map((t) => `${t}와 호환 불가`)].join(', ') || '판정 불가'}</li>
          ))}</ul>
        </details>
      )}
    </div>
  )
}

function CheckRow({ c, tool, adv, targets }: { c: Check; tool: string; adv?: Advisory; targets: string[] }) {
  return (
    <li>
      <div>
        <Verdict v={c.verdict} />{' '}
        <span className="rel">{c.relation === 'direct' ? '직접' : `내장 ${c.subject}${c.subjectVersion ? ` ${c.subjectVersion}` : ''}`}</span>{' '}
        {c.isFork && <span className="fork" title="포크·패치 빌드라 upstream 기준 판정은 과대 탐지일 수 있습니다">포크: upstream 기준 판정(백포트로 과대 탐지 가능)</span>}{' '}
        {c.advisoryId
          ? <>{adv?.url ? <a href={adv.url} target="_blank" rel="noopener noreferrer">{c.advisoryId}</a> : c.advisoryId} <Sev s={adv?.severity ?? null} /> {adv?.summary}</>
          : <span className="msg">{c.verdict === 'NOT_AFFECTED' ? '알려진 공지 없음' : ''}</span>}
      </div>
      {c.reasons.length > 0 && <div className="msg">사유: {c.reasons.map((x) => REASON_KO[x]).join(' / ')}</div>}
      {c.note && <div className="msg">{c.note}</div>}
      {c.advisoryId && (
        <div className="explain">
          <Explain k={{ subject: c.subject, advisoryId: c.advisoryId, relation: c.relation, tool, target: c.relation === 'direct' ? tool : c.subject }} label="설명" />
          {targets.map((t) => (
            <Explain key={t} k={{ subject: c.subject, advisoryId: c.advisoryId!, relation: 'integrates', tool, target: t }} label={`${t} 연동 설명`} />
          ))}
        </div>
      )}
    </li>
  )
}

function explainError(e: unknown) {
  if (!(e instanceof ApiError)) return '서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요'
  if (e.status === 429) return `요청이 많습니다. ${e.retryAfter ?? 60}초 후 다시 시도하세요`
  if (e.status === 503) return '설명 기능이 설정되지 않았습니다'
  if (e.status === 404) return '공지나 관계 데이터를 찾지 못했습니다'
  if (e.status === 502) return '설명 생성에 실패했습니다. 잠시 후 다시 시도하세요'
  return `설명을 불러오지 못했습니다 (HTTP ${e.status})`
}

// 클릭했을 때만 요청한다. 판정에 따른 자동 요청·프리페치 없음(ADR-009)
function Explain({ k, label }: { k: ExplainKey; label: string }) {
  const [ex, setEx] = useState<Explanation | null>(null)
  const [busy, setBusy] = useState(false)
  const [waking, setWaking] = useState(false)
  const [err, setErr] = useState('')
  const html = useMemo(() => (ex ? md(ex.explanation) : ''), [ex])
  const go = () => {
    setBusy(true); setErr('')
    retryWaking(() => createExplanation(k), () => setWaking(true))
      .then(setEx, (e: unknown) => setErr(explainError(e)))
      .finally(() => { setBusy(false); setWaking(false) })
  }
  if (ex) return (
    <div className="summary">
      <div className="body" dangerouslySetInnerHTML={{ __html: html }} />
      <small>AI({ex.model})로 생성 · 버전과 무관한 일반 설명이며 틀릴 수 있습니다 · 판정은 위 결과를 보세요</small>
    </div>
  )
  return (
    <span>
      <button type="button" disabled={busy} onClick={go}>{busy ? '생성 중…' : label}</button>
      {waking && <span className="msg" role="status"> 서버를 깨우는 중(최대 1~2분)…</span>}
      {err && <span className="msg error" role="alert"> {err}</span>}
    </span>
  )
}
