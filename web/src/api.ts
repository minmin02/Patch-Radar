// contracts/openapi/release-api.yaml 의 스키마를 수동으로 옮긴 타입
import type { Relation as EngineRelation } from './engine/stack.ts'
import type { Interval } from './engine/version.ts'
export type ToolId =
  | 'gitlab' | 'gitea' | 'jenkins' | 'sonarqube' | 'harbor'
  | 'argocd' | 'dependency-track' | 'k3s' | 'kubernetes'

export interface ReleaseSummary {
  id: number
  tool: ToolId
  version: string | null
  title: string
  url: string
  publishedAt: string
  security: boolean
}

export interface Release extends ReleaseSummary {
  body: string | null
  bodyFormat: 'markdown' | 'html' | 'text' | null
}

export interface Tool {
  id: ToolId
  name: string
  category: string
  latest: ReleaseSummary | null
}

export interface ReleasePage {
  items: ReleaseSummary[]
  page: number
  size: number
  total: number
}

export interface ReleaseQuery {
  tools: ToolId[]
  q: string
  from: string // YYYY-MM-DD (로컬 날짜)
  to: string // YYYY-MM-DD, 해당 날짜 포함
  security: boolean
}

export class ApiError extends Error {
  status: number
  code?: string
  retryAfter?: number
  constructor(message: string, status: number, code?: string, retryAfter?: number) {
    super(message)
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

async function get<T>(url: string, signal?: AbortSignal, method = 'GET'): Promise<T> {
  const res = await fetch(url, { method, signal })
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    let code: string | undefined
    try {
      const b = await res.json()
      msg = b.message ?? msg
      code = b.code
    } catch { /* 본문이 JSON이 아니면(프록시 오류 등) 상태 코드만 */ }
    const ra = Number(res.headers.get('Retry-After'))
    throw new ApiError(msg, res.status, code, ra > 0 ? ra : undefined)
  }
  return res.json()
}

export interface Summary {
  releaseId: number
  summary: string // 한국어 Markdown
  model: string
  cached: boolean
  createdAt: string
}

export const listTools = () => get<Tool[]>('/api/tools')
export const getSummary = (id: number, signal?: AbortSignal) => get<Summary>(`/api/releases/${id}/summary`, signal)
export const createSummary = (id: number, signal?: AbortSignal) => get<Summary>(`/api/releases/${id}/summary`, signal, 'POST')
export const getRelease = (id: number) => get<Release>(`/api/releases/${id}`)

// 날짜 입력은 로컬 자정 기준. to 는 "미만"이므로 다음날 자정
export function dateRange(f: Pick<ReleaseQuery, 'from' | 'to'>) {
  const from = f.from ? new Date(`${f.from}T00:00`) : null
  const to = f.to ? new Date(`${f.to}T00:00`) : null
  if (to) to.setDate(to.getDate() + 1)
  return { from, to }
}

export function listReleases(f: ReleaseQuery, page: number, signal: AbortSignal) {
  const p = new URLSearchParams()
  f.tools.forEach((t) => p.append('tool', t))
  const { from, to } = dateRange(f)
  if (from) p.set('from', from.toISOString())
  if (to) p.set('to', to.toISOString())
  if (f.q) p.set('q', f.q)
  if (f.security) p.set('security', 'true')
  p.set('page', String(page))
  p.set('size', '20')
  return get<ReleasePage>(`/api/releases?${p}`, signal)
}

// ---- 스택 분석(ADR-007·008): 버전 파라미터 없이 공개 데이터만 받는다 ----
// contracts/openapi/vuln-api.yaml, relation-api.yaml, explanation-api.yaml

export interface Advisory {
  subject: string
  advisoryId: string
  aliases: string[]
  summary: string
  cwes?: string[] // vuln-api 0.2.0. 없으면 빈 배열로 본다
  severity: 'critical' | 'high' | 'medium' | 'low' | null
  url: string
  publishedAt: string
  rangeStatus: 'OK' | 'NO_RANGE'
  intervals: Interval[]
}
export interface Coverage { subject: string; status: 'COVERED' | 'NO_SOURCE'; lastSyncedAt: string | null }
export type Relation = EngineRelation & { sourceUrls: string[]; strength: string | null }

const qs = (name: string, vs: string[]) => vs.map((v) => `${name}=${encodeURIComponent(v)}`).join('&')

export const listVulns = (subjects: string[]) =>
  subjects.length ? get<{ generatedAt: string; items: Advisory[] }>(`/api/vulns?${qs('subject', subjects)}`)
    : Promise.resolve({ generatedAt: new Date().toISOString(), items: [] as Advisory[] })
export const getCoverage = () => get<Coverage[]>('/api/vulns/coverage')
export const listRelations = (tools: string[]) =>
  tools.length ? get<{ items: Relation[] }>(`/api/relations?${qs('tool', tools)}`).then((r) => r.items) : Promise.resolve([])

/** 업그레이드 후보용 릴리스 버전. 도구별 최근 최대 300건(100건 × 3페이지) */
// ponytail: 오래된 릴리스는 후보에서 빠짐, 필요하면 페이지 상한을 올린다
export async function listReleaseVersions(tools: string[]) {
  const out: { tool: string; version: string | null }[] = []
  for (let page = 0; page < 3 * tools.length && tools.length; page++) {
    const r = await get<ReleasePage>(`/api/releases?${qs('tool', tools)}&page=${page}&size=100`)
    out.push(...r.items.map((x) => ({ tool: x.tool, version: x.version })))
    if ((page + 1) * 100 >= r.total) break
  }
  return out
}

export interface ExplainKey { subject: string; advisoryId: string; relation: 'direct' | 'embeds' | 'integrates'; tool: string; target: string }
export interface Explanation extends ExplainKey { explanation: string; model: string; cached: boolean; createdAt: string }
// 공개 키 5개만 보낸다. 사용자 버전은 넣지 않는다(ADR-009)
export const createExplanation = (k: ExplainKey) =>
  get<Explanation>(`/api/explanations?${new URLSearchParams({ ...k })}`, undefined, 'POST')
