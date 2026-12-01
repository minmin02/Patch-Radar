// 스택 분석 보고서 화면(contracts/domain.md "보고서", ADR-010). 계산은 engine/report.ts가 하고 여기서는 보여 주기만 한다.
// Markdown 내보내기는 브라우저 다운로드만(서버 업로드·URL·클립보드 없음). LLM 설명은 버튼으로만, 보고서에는 넣지 않는다.
import { useMemo, useState, type ReactNode } from 'react'
import { ApiError, createExplanation, type ExplainKey, type Explanation } from './api'
import {
  IMPACT_KO, REASON_KO, UPGRADE_NOTE, VERDICT_KO, actionText, diffLines, reportFileName, toMarkdown, toolName,
  type Item, type Report, type ToolDetail,
} from './engine/report.ts'
import { md } from './markdown'
import { retryWaking } from './monitor.ts'

const isHttp = (u: string) => /^https?:\/\//i.test(u)
const Sev = ({ s }: { s: string | null }) => (s ? <span className={`sev sev-${s}`}>{s}</span> : null)
const Verdict = ({ v }: { v: ToolDetail['verdict'] }) => <span className={`verdict v-${v}`}>{VERDICT_KO[v]}</span>

/** 긴 목록(수백 건)이 화면을 덮지 않게 앞 n개만 보이고 나머지는 버튼으로 편다 */
function Capped<T>({ items, n = 10, render, className }: { items: T[]; n?: number; render: (x: T, i: number) => ReactNode; className?: string }) {
  const [all, setAll] = useState(false)
  if (items.length === 0) return <p className="msg">없음</p>
  return (
    <>
      <ul className={className}>{(all ? items : items.slice(0, n)).map(render)}</ul>
      {items.length > n && <button type="button" onClick={() => setAll(!all)}>{all ? '접기' : `나머지 ${items.length - n}건 보기`}</button>}
    </>
  )
}

export default function ReportView({ report, integratesOf }: { report: Report; integratesOf: (tool: string) => string[] }) {
  const download = () => {
    const url = URL.createObjectURL(new Blob([toMarkdown(report)], { type: 'text/markdown' }))
    Object.assign(document.createElement('a'), { href: url, download: reportFileName(new Date()) }).click()
    URL.revokeObjectURL(url)
  }
  return (
    <>
      <section className="panel" aria-label="보고서">
        <h2>스택 분석 보고서</h2>
        <p className="msg">데이터 기준 {report.dataAsOf} · 공개 공지의 영향 범위로 브라우저에서 계산했습니다. 오염 경로는 연동 설정에 따라 달라지는 가능성입니다.</p>
        <div className="actions">
          <button type="button" onClick={download}>Markdown 내보내기</button>
          <span className="msg">파일에 사용 버전과 미적용 취약점이 들어 있습니다. 공개 저장소·외부 채널에 올리지 마세요.</span>
        </div>
        <SummaryTable tools={report.tools} />
      </section>

      <section className="panel" aria-label="우선 조치">
        <h2>① 우선 조치</h2>
        <Capped items={report.actions} render={(a) => {
          const { head, tail } = actionText(a)
          return <li key={a.tool}><b>{head}</b>{tail}{a.target && a.blockedBy.length > 0 && <span className="msg"> · 호환 제약으로 건너뛴 도구: {a.blockedBy.map(toolName).join(', ')}</span>}</li>
        }} />
      </section>

      <section className="panel" aria-label="오염 경로">
        <h2>② 오염 경로 <small className="msg">{UPGRADE_NOTE.tentative}</small></h2>
        <Capped items={report.paths} className="paths" render={(p, i) => (
          <li key={i}>
            <b>{toolName(p.from)} → {toolName(p.to)}</b> <span className="rel">{p.mechanism} · {p.direction === 'holder' ? '자격증명 보관' : '신뢰 제공'}</span>{' '}
            <Sev s={p.advisory.severity} /> <span className="fork">확정 아님</span>
            <ol>{p.steps.map((s, j) => <li key={j}>{s}</li>)}</ol>
            {p.more > 0 && <div className="msg">같은 묶음 공지 {p.more}건 더</div>}
            <div className="msg">근거: {p.evidence.filter(isHttp).map((u, j) => <a key={j} href={u} target="_blank" rel="noopener noreferrer">[{j + 1}]</a>)}</div>
          </li>
        )} />
      </section>

      <section className="panel" aria-label="도구별 상세">
        <h2>③ 도구별 상세</h2>
        {report.tools.map((t) => <ToolDetailBox key={t.tool} t={t} targets={integratesOf(t.tool)} />)}
      </section>

      <section className="panel" aria-label="판정 불가">
        <h2>④ 판정 불가</h2>
        <p className="msg">판정 불가는 안전하다는 뜻이 아닙니다.</p>
        <Capped items={report.unknowns} render={(u, i) => (
          <li key={i}><span className="verdict v-UNKNOWN">판정 불가</span> {toolName(u.tool)} / {u.subject}: {REASON_KO[u.reason]}
            {u.advisoryIds.length > 0 && <span className="msg"> ({u.advisoryIds.length}건: {u.advisoryIds.slice(0, 5).join(', ')}{u.advisoryIds.length > 5 ? ' …' : ''})</span>}</li>
        )} />
      </section>

      <section className="panel" aria-label="지난 분석 대비 변화">
        <h2>⑤ 지난 분석 대비 변화</h2>
        {report.diff === null ? <p className="msg">비교할 지난 분석 없음</p>
          : <Capped items={diffLines(report.diff)} render={(l, i) => <li key={i}>{l}</li>} />}
      </section>
    </>
  )
}

function SummaryTable({ tools }: { tools: ToolDetail[] }) {
  return (
    <table className="rows">
      <thead><tr><th>도구</th><th>버전</th><th>판정</th><th>영향 공지</th><th>판정 불가</th></tr></thead>
      <tbody>{tools.map((t) => (
        <tr key={t.tool}><td>{toolName(t.tool)}</td><td>{t.version}</td><td><Verdict v={t.verdict} /></td>
          <td>{t.items.filter((i) => i.verdict === 'AFFECTED').length}</td><td>{t.unknown}</td></tr>
      ))}</tbody>
    </table>
  )
}

function ToolDetailBox({ t, targets }: { t: ToolDetail; targets: string[] }) {
  return (
    <details className="card">
      <summary><b>{toolName(t.tool)}</b> {t.version} <Verdict v={t.verdict} /> <span className="msg">공지 {t.items.length}건{t.notAffected > 0 && ` · 영향 없음 ${t.notAffected}건`}</span></summary>
      <Capped items={t.items} n={20} className="checks" render={(i) => <ItemRow key={`${i.subject}|${i.advisoryId}`} i={i} tool={t.tool} targets={targets} />} />
    </details>
  )
}

function ItemRow({ i, tool, targets }: { i: Item; tool: string; targets: string[] }) {
  return (
    <li>
      <div>
        <Verdict v={i.verdict} /> <Sev s={i.severity} />{' '}
        {isHttp(i.url) ? <a href={i.url} target="_blank" rel="noopener noreferrer">{i.advisoryId}</a> : i.advisoryId}{' '}
        {i.summary} <span className="rel">({IMPACT_KO[i.impact]})</span>
      </div>
      <div className="msg">영향 경로: {i.route}</div>
      <div className="msg">{i.verdict === 'UNKNOWN' ? '판정 불가 사유' : '확인할 점'}: {i.checks.join(' / ')}</div>
      {/* 설명 버튼은 판정과 무관하게 모든 공지 항목에 같은 모양으로(ADR-009) */}
      <div className="explain">
        <Explain k={{ subject: i.subject, advisoryId: i.advisoryId, relation: i.relation, tool, target: i.relation === 'direct' ? tool : i.subject }} label="설명" />
        {targets.map((x) => <Explain key={x} k={{ subject: i.subject, advisoryId: i.advisoryId, relation: 'integrates', tool, target: x }} label={`${x} 연동 설명`} />)}
      </div>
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
