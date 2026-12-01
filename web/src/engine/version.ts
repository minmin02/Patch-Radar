// contracts/domain.md "버전 정규화"·"범위 모델"·"판정"과 docs/research/R3-version-rules.md 구현.
// 순수 함수만 둔다(네트워크·저장소 접근 없음).

export interface Version {
  release: number[]
  pre: (number | string)[] | null
  rev: number | null
  edition: 'ee' | 'ce' | null
  ncomp: number
}

export type Op = '>=' | '>' | '<=' | '<' | '='

// contracts/openapi/vuln-api.yaml Interval
export interface Interval {
  conds: { op: Op; version: string }[]
  qualifier: { track?: 'lts' | 'weekly'; edition?: 'ee' | 'ce'; goModuleMajor?: number }
  patched: string | null
  source?: 'osv' | 'ghsa-repo' | 'gitlab-cna' | 'cve-org' | 'nvd'
}

export type Verdict = 'AFFECTED' | 'NOT_AFFECTED' | 'UNKNOWN'
export type Reason =
  | 'UNPARSABLE' | 'PARTIAL_VERSION' | 'MISSING_EDITION' | 'PATCH_GAP'
  | 'TRACK_MISMATCH' | 'NO_RANGE_DATA' | 'NO_SOURCE' | 'RELATION_UNKNOWN'

export interface Judgement {
  verdict: Verdict
  reasons: Reason[] // UNKNOWN일 때만 비어 있지 않다
}

/** 정규화. 파싱할 수 없으면 null. */
export function parseVersion(tool: string, input: string): Version | null {
  let s = input.trim().replaceAll('\\+', '+')
  if (s.startsWith('jenkins-')) s = s.slice(8)
  if (s[0] === 'v' || s[0] === 'V') s = s.slice(1)
  s = s.replaceAll('+incompatible', '')
  let edition: Version['edition'] = null
  if (tool === 'gitlab' && /-(ee|ce)$/.test(s)) {
    edition = s.slice(-2) as 'ee' | 'ce'
    s = s.slice(0, -3)
  }
  let rev: number | null = null
  const plus = s.indexOf('+')
  if (plus >= 0) {
    const m = tool === 'k3s' ? /^k3s(\d+)$/.exec(s.slice(plus + 1)) : null
    if (m) rev = Number(m[1])
    s = s.slice(0, plus)
  }
  let pre: Version['pre'] = null
  const dash = s.indexOf('-')
  if (dash >= 0) {
    pre = (s.slice(dash + 1).match(/\d+|[A-Za-z]+/g) ?? []).map((t) => (/\d/.test(t) ? Number(t) : t.toLowerCase()))
    s = s.slice(0, dash)
  }
  if (tool === 'sonarqube') s = s.replace(/(\d)[A-Za-z]$/, '$1')
  if (!/^\d+(\.\d+)*$/.test(s)) return null
  const release = s.split('.').map(Number)
  return { release, pre, rev, edition, ncomp: release.length }
}

function comparePre(x: Version['pre'], y: Version['pre']): number {
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const a = x[i], b = y[i]
    if (a === b) continue
    if (typeof a === typeof b) return a < b ? -1 : 1
    return typeof a === 'number' ? -1 : 1 // int < 문자
  }
  return Math.sign(x.length - y.length)
}

/** a < b → 음수, 같음 → 0, a > b → 양수 */
export function compare(a: Version, b: Version): number {
  const n = Math.max(a.release.length, b.release.length)
  for (let i = 0; i < n; i++) {
    const d = (a.release[i] ?? 0) - (b.release[i] ?? 0)
    if (d !== 0) return Math.sign(d)
  }
  const c = comparePre(a.pre, b.pre)
  if (c !== 0) return c
  if (a.rev !== null && b.rev !== null) return Math.sign(a.rev - b.rev)
  return 0
}

function test(op: Op, c: number): boolean {
  switch (op) {
    case '>=': return c >= 0
    case '>': return c > 0
    case '<=': return c <= 0
    case '<': return c < 0
    case '=': return c === 0
  }
}

/**
 * relation-api `version`/`targetVersion` 형식(`>= 3.6.0, < 3.7.0`, `||` = OR, `*`, 정확 버전)을 구간으로.
 * 한정자·patched는 없다. 문법이 맞지 않으면 null.
 */
export function parseRange(s: string): Interval[] | null {
  if (s.trim() === '*') return [{ conds: [], qualifier: {}, patched: null }]
  const out: Interval[] = []
  for (const part of s.split('||')) {
    const conds: Interval['conds'] = []
    for (const c of part.split(',')) {
      const m = /^\s*(>=|<=|>|<|=)?\s*(\S+)\s*$/.exec(c)
      if (!m) return null
      conds.push({ op: (m[1] ?? '=') as Op, version: m[2] })
    }
    out.push({ conds, qualifier: {}, patched: null })
  }
  return out
}

interface ParsedInterval {
  iv: Interval
  conds: { op: Op; v: Version }[]
  patched: Version | null
}

function parseIntervals(tool: string, ivs: Interval[]): ParsedInterval[] | null {
  const out: ParsedInterval[] = []
  for (const iv of ivs) {
    const conds: ParsedInterval['conds'] = []
    for (const c of iv.conds) {
      const v = parseVersion(tool, c.version)
      if (!v) return null
      conds.push({ op: c.op, v })
    }
    out.push({ iv, conds, patched: iv.patched === null ? null : parseVersion(tool, iv.patched) })
  }
  return out
}

/** true | false | null(사용자 입력 정보 부족) */
function qualifierMatch(v: Version, q: Interval['qualifier']): boolean | null {
  let r: boolean | null = true
  if (q.track && q.track !== (v.ncomp >= 3 ? 'lts' : 'weekly')) return false
  if (q.goModuleMajor !== undefined && Math.max(v.release[0], 1) !== q.goModuleMajor) return false
  if (q.edition) {
    if (v.edition === null) r = null
    else if (v.edition !== q.edition) return false
  }
  return r
}

const inside = (v: Version, conds: ParsedInterval['conds']) => conds.every((c) => test(c.op, compare(v, c.v)))
const isUpper = (op: Op) => op === '<' || op === '<='
const CANON: Record<string, number> = { jenkins: 2 }

/** 사용자 버전이 구간 OR 범위에 드는가. 한정자 없는 범위(supports)용. 파싱 불가면 null. */
export function inRange(tool: string, version: string, ivs: Interval[]): boolean | null {
  const v = parseVersion(tool, version)
  const p = parseIntervals(tool, ivs)
  if (!v || !p) return null
  return p.some((x) => inside(v, x.conds))
}

/** domain.md "판정" */
export function judge(tool: string, userVersion: string, intervals: Interval[]): Judgement {
  const unknown = (...reasons: Reason[]): Judgement => ({ verdict: 'UNKNOWN', reasons })
  if (intervals.length === 0) return unknown('NO_RANGE_DATA')
  const v = parseVersion(tool, userVersion)
  const ivs = parseIntervals(tool, intervals)
  if (!v || !ivs) return unknown('UNPARSABLE')
  if (tool === 'sonarqube' && v.release[0] >= 2000) return unknown('TRACK_MISMATCH')

  const live = ivs.filter((x) => qualifierMatch(v, x.iv.qualifier) !== false)

  // 부분 버전 [v, hi)이 경계를 걸치면 판정 불가. 포함 판정보다 먼저 본다(T30: 19.6 vs >= 19.6.0, < 19.6.1).
  if (v.ncomp < (CANON[tool] ?? 3) && v.pre === null) {
    const hi: Version = { ...v, release: [...v.release.slice(0, -1), v.release[v.ncomp - 1] + 1] }
    const bounds = live.flatMap((x) => [...x.conds.map((c) => c.v), ...(x.patched ? [x.patched] : [])])
    if (bounds.some((b) => compare(v, b) < 0 && compare(b, hi) < 0)) return unknown('PARTIAL_VERSION')
  }

  const reasons = new Set<Reason>()
  for (const x of live) {
    const ok = qualifierMatch(v, x.iv.qualifier)
    if (inside(v, x.conds)) {
      if (ok === null) { reasons.add('MISSING_EDITION'); continue }
      return { verdict: 'AFFECTED', reasons: [] }
    }
    // 상한 ≤ v < patched: 범위 상한과 첫 수정 버전 사이의 틈
    if (x.patched && compare(v, x.patched) < 0) {
      const lower = x.conds.filter((c) => !isUpper(c.op))
      const upper = x.conds.filter((c) => isUpper(c.op))
      if (upper.length > 0 && inside(v, lower) && !inside(v, upper)) reasons.add('PATCH_GAP')
    }
  }
  return reasons.size ? unknown(...reasons) : { verdict: 'NOT_AFFECTED', reasons: [] }
}

/**
 * 사용자 버전이 든 구간의 최소 수정 버전: patched, 없으면 exclusive 상한.
 * 상한이 없거나 `<=`(patched 없음)면 null = "이 계열에 수정 없음(다음 주 버전 필요)".
 * 사용자 버전이 어느 구간에도 없으면 undefined.
 */
export function minFixed(tool: string, userVersion: string, intervals: Interval[]): string | null | undefined {
  const v = parseVersion(tool, userVersion)
  const ivs = parseIntervals(tool, intervals)
  if (!v || !ivs) return undefined
  const hit = ivs.find((x) => qualifierMatch(v, x.iv.qualifier) !== false && inside(v, x.conds))
  if (!hit) return undefined
  if (hit.iv.patched) return hit.iv.patched
  return hit.iv.conds.find((c) => c.op === '<')?.version ?? null
}
