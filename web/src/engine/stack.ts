// 스택 판정(ADR-008): direct·embeds 판정, integrates 영향 확장 표시, supports 호환 확인, 최소 업그레이드.
// 입력은 vuln-api·relation-api·release-api 응답 그대로. 순수 함수만 둔다(ADR-007: 버전은 브라우저 밖으로 나가지 않는다).
import { compare, inRange, judge, minFixed, parseRange, parseVersion, type Interval, type Reason, type Verdict } from './version.ts'

export interface StackEntry { tool: string; version: string }

// contracts/openapi/vuln-api.yaml (판정에 쓰는 필드만)
export interface Advisory { subject: string; advisoryId: string; intervals: Interval[] }
export interface Coverage { subject: string; status: 'COVERED' | 'NO_SOURCE' }
// contracts/openapi/relation-api.yaml (판정에 쓰는 필드만)
export interface Relation {
  tool: string
  version: string
  relation: 'embeds' | 'supports' | 'integrates'
  target: string
  targetVersion: string | null
  isFork: boolean
  mechanism: string[]
  blastRadius: string[]
  note: string | null
}

export interface StackData {
  advisories: Advisory[]
  coverage: Coverage[]
  relations: Relation[]
  /** release-api 릴리스 목록(version만 쓴다). 없으면 업그레이드를 계산하지 않는다. */
  releases?: { tool: string; version: string | null }[]
}

export interface Check {
  relation: 'direct' | 'embeds'
  subject: string
  subjectVersion: string | null
  advisoryId: string | null // null = 공지 단위가 아닌 판정(NO_SOURCE, 공지 0건, RELATION_UNKNOWN)
  verdict: Verdict
  reasons: Reason[]
  isFork: boolean // true면 "upstream 기준 판정(백포트로 과대 탐지 가능)" 표시
  note: string | null
}

export interface Compat { target: string; compatible: boolean | null } // null = 범위 파싱 불가
export interface Spread { from: string; mechanism: string[]; blastRadius: string[]; note: string | null }

export interface Upgrade {
  /** AFFECTED 공지마다 같은 계열의 최소 수정 버전. null = 이 계열에 수정 없음(다음 주 버전 필요) */
  fixes: { subject: string; advisoryId: string; minFixed: string | null }[]
  /** 릴리스 중 사용자 버전보다 크고 direct·embeds 모두 NOT_AFFECTED, supports 제약을 만족하는 가장 작은 버전 */
  candidate: string | null
  /** candidate보다 작아 검토했지만 고르지 않은 버전(UNKNOWN 또는 호환 불가)과 사유 */
  skipped: { version: string; reasons: Reason[]; incompatibleWith: string[] }[]
}

export interface StackResult {
  tool: string
  version: string
  verdict: Verdict
  checks: Check[]
  compat: Compat[]
  spread: Spread[] // "연동 경로로 영향 확장 가능": 연동한 도구(from)가 AFFECTED
  upgrade: Upgrade | null // verdict가 NOT_AFFECTED가 아니고 releases가 있을 때
}

const RANK: Record<Verdict, number> = { NOT_AFFECTED: 0, UNKNOWN: 1, AFFECTED: 2 }
const worst = (vs: Verdict[]): Verdict => vs.reduce<Verdict>((a, b) => (RANK[b] > RANK[a] ? b : a), 'NOT_AFFECTED')

function sameRelease(tool: string, a: string, b: string): boolean {
  const x = parseVersion(tool, a), y = parseVersion(tool, b)
  return !!x && !!y && compare(x, y) === 0 && x.rev === y.rev
}

function subjectChecks(d: StackData, relation: Check['relation'], subject: string, version: string, isFork: boolean): Check[] {
  const base = { relation, subject, subjectVersion: version, isFork, note: null }
  if (d.coverage.find((c) => c.subject === subject)?.status !== 'COVERED')
    return [{ ...base, advisoryId: null, verdict: 'UNKNOWN', reasons: ['NO_SOURCE'] }]
  const advs = d.advisories.filter((a) => a.subject === subject)
  if (advs.length === 0) return [{ ...base, advisoryId: null, verdict: 'NOT_AFFECTED', reasons: [] }] // 알려진 공지 없음
  return advs.map((a) => ({ ...base, advisoryId: a.advisoryId, ...judge(subject, version, a.intervals) }))
}

function checksFor(d: StackData, e: StackEntry): Check[] {
  const checks = subjectChecks(d, 'direct', e.tool, e.version, false)
  const rows = d.relations.filter((r) => r.relation === 'embeds' && r.tool === e.tool)
  const exact = rows.filter((r) => sameRelease(e.tool, r.version, e.version))
  if (rows.length > 0 && exact.length === 0) {
    // 이 도구는 구성요소를 내장하지만 이 릴리스의 기록이 없다: 다른 릴리스에서 본 구성요소마다 판정 불가
    for (const target of new Set(rows.map((r) => r.target)))
      checks.push({ relation: 'embeds', subject: target, subjectVersion: null, advisoryId: null, verdict: 'UNKNOWN', reasons: ['RELATION_UNKNOWN'], isFork: false, note: null })
  }
  for (const r of exact) {
    if (r.targetVersion === null)
      checks.push({ relation: 'embeds', subject: r.target, subjectVersion: null, advisoryId: null, verdict: 'UNKNOWN', reasons: ['RELATION_UNKNOWN'], isFork: r.isFork, note: r.note })
    else checks.push(...subjectChecks(d, 'embeds', r.target, r.targetVersion, r.isFork))
  }
  return checks
}

/** e의 supports 행 중 e 버전에 적용되는 것으로 스택 안 다른 도구의 호환을 본다. 적용 행이 없으면 항목 없음. */
function compatFor(d: StackData, e: StackEntry, stack: StackEntry[]): Compat[] {
  const out: Compat[] = []
  for (const other of stack) {
    if (other.tool === e.tool) continue
    const rows = d.relations.filter((r) => r.relation === 'supports' && r.tool === e.tool && r.target === other.tool &&
      inRange(e.tool, e.version, parseRange(r.version) ?? []) === true)
    if (rows.length === 0) continue
    const res = rows.map((r) => (r.targetVersion === null ? null : inRange(other.tool, other.version, parseRange(r.targetVersion) ?? [])))
    out.push({ target: other.tool, compatible: res.includes(true) ? true : res.includes(null) ? null : false })
  }
  return out
}

function upgradeFor(d: StackData, e: StackEntry, stack: StackEntry[], checks: Check[]): Upgrade {
  const fixes = checks.filter((c) => c.verdict === 'AFFECTED' && c.advisoryId).map((c) => {
    const a = d.advisories.find((x) => x.subject === c.subject && x.advisoryId === c.advisoryId)!
    return { subject: c.subject, advisoryId: c.advisoryId!, minFixed: minFixed(c.subject, c.subjectVersion!, a.intervals) ?? null }
  })
  const user = parseVersion(e.tool, e.version)
  const edition = user?.edition ? `-${user.edition}` : '' // gitlab: 릴리스 버전에는 에디션이 없다
  const versions = [...new Set((d.releases ?? []).filter((r) => r.tool === e.tool && r.version).map((r) => r.version!))]
    .map((s) => ({ s, v: parseVersion(e.tool, s) }))
    .filter((x) => x.v && user && compare(x.v, user) > 0)
    .sort((a, b) => compare(a.v!, b.v!))

  const skipped: Upgrade['skipped'] = []
  for (const { s } of versions) {
    const cand = { tool: e.tool, version: s + edition }
    const cs = checksFor(d, cand)
    const verdict = worst(cs.map((c) => c.verdict))
    if (verdict === 'AFFECTED') continue
    const next = stack.map((x) => (x.tool === e.tool ? cand : x))
    const incompatibleWith = [
      ...compatFor(d, cand, next).filter((c) => c.compatible === false).map((c) => c.target),
      ...next.filter((o) => o.tool !== e.tool && compatFor(d, o, next).some((c) => c.target === e.tool && c.compatible === false)).map((o) => o.tool),
    ]
    if (verdict === 'NOT_AFFECTED' && incompatibleWith.length === 0) return { fixes, candidate: s, skipped }
    skipped.push({ version: s, reasons: [...new Set(cs.flatMap((c) => c.reasons))], incompatibleWith })
  }
  return { fixes, candidate: null, skipped }
}

export function analyzeStack(stack: StackEntry[], d: StackData): StackResult[] {
  const results: StackResult[] = stack.map((e) => {
    const checks = checksFor(d, e)
    return { ...e, verdict: worst(checks.map((c) => c.verdict)), checks, compat: compatFor(d, e, stack), spread: [], upgrade: null }
  })
  for (const r of d.relations) {
    if (r.relation !== 'integrates' || results.find((x) => x.tool === r.tool)?.verdict !== 'AFFECTED') continue
    results.find((x) => x.tool === r.target && x.tool !== r.tool)
      ?.spread.push({ from: r.tool, mechanism: r.mechanism, blastRadius: r.blastRadius, note: r.note })
  }
  if (d.releases)
    for (const r of results) if (r.verdict !== 'NOT_AFFECTED') r.upgrade = upgradeFor(d, r, stack, r.checks)
  return results
}
