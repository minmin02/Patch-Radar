// 스택 화면의 순수 함수: 스택 입력·파일 검증, 판정 결과 스냅샷 비교(모니터링), 서버 깨우기 재시도.
// 판정 자체는 engine/stack.ts(analyzeStack)가 한다. 여기서는 재구현하지 않는다.
// ADR-007: 스택·버전·스냅샷은 브라우저(localStorage·파일)에만 둔다. 이 모듈은 네트워크를 쓰지 않는다.
import type { StackEntry, StackResult } from './engine/stack.ts'
import type { Reason, Verdict } from './engine/version.ts'

export interface StackRow { subject: string; version: string; edition?: 'ee' | 'ce' }

export const TOOLS = ['gitlab', 'gitea', 'jenkins', 'sonarqube', 'harbor', 'argocd', 'dependency-track', 'k3s', 'kubernetes']
// contracts/domain.md "대상" 구성요소 카탈로그. 목록 밖 id도 형식만 맞으면 입력 가능(판정은 NO_SOURCE)
export const COMPONENTS = [
  'runc', 'containerd', 'etcd', 'helm', 'coredns', 'traefik', 'flannel', 'kustomize', 'kine', 'sqlite', 'metrics-server',
  'helm-controller', 'local-path-provisioner', 'kubernetes-gateway-api-crd', 'git-lfs', 'trivy', 'harbor-scanner-trivy',
  'distribution', 'go', 'postgresql', 'nginx', 'redis', 'container-registry', 'winstone', 'jetty', 'elasticsearch', 'java',
  'alpine', 'mysql', 'mariadb', 'git', 'docker-compose',
]
const SUBJECT_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

export const VERDICT_KO: Record<Verdict, string> = { AFFECTED: '영향 있음', NOT_AFFECTED: '영향 없음', UNKNOWN: '판정 불가' }
export const REASON_KO: Record<Reason, string> = {
  UNPARSABLE: '버전 형식을 해석할 수 없음',
  PARTIAL_VERSION: '버전이 부분적이라(예: 19.6) 영향 경계에 걸침. 패치 번호까지 입력하세요',
  MISSING_EDITION: '에디션(EE/CE)을 입력해야 판정 가능',
  PATCH_GAP: '영향 범위 상한과 첫 수정 버전 사이 틈에 있음',
  TRACK_MISMATCH: '지원하지 않는 제품 트랙(SonarQube Server 연도 버전)',
  NO_RANGE_DATA: '공지에 영향 버전 범위 데이터가 없음',
  NO_SOURCE: '이 대상의 취약점 수집 소스가 없음',
  RELATION_UNKNOWN: '이 버전에 내장된 구성요소 버전을 모름',
}

/** 화면 입력 → 엔진 입력. gitlab 에디션은 버전 끝 `-ee`/`-ce`로 붙인다(domain.md "버전 정규화" 3단계). */
export function toEngineStack(rows: StackRow[]): StackEntry[] {
  return rows
    .filter((r) => r.subject && r.version.trim())
    .map((r) => {
      const v = r.version.trim()
      const ed = r.subject === 'gitlab' && r.edition && !/-(ee|ce)$/i.test(v) ? `-${r.edition}` : ''
      return { tool: r.subject, version: v + ed }
    })
}

/** 저장소·파일에서 읽은 값을 검증. 형식이 틀린 항목은 버린다. 최상위가 틀리면 null. */
export function parseStackRows(data: unknown): StackRow[] | null {
  const items = Array.isArray(data) ? data : (data as { items?: unknown } | null)?.items
  if (!Array.isArray(items)) return null
  const out: StackRow[] = []
  for (const x of items as Record<string, unknown>[]) {
    if (!x || typeof x.subject !== 'string' || typeof x.version !== 'string' || !SUBJECT_RE.test(x.subject)) continue
    const row: StackRow = { subject: x.subject, version: x.version.slice(0, 64) }
    if (x.edition === 'ee' || x.edition === 'ce') row.edition = x.edition
    out.push(row)
  }
  return out
}

export const stackFile = (rows: StackRow[]) => JSON.stringify({ format: 'patch-radar-stack', version: 1, items: rows }, null, 2)

// ---- 모니터링 스냅샷 ----

export type Severity = 'critical' | 'high' | 'medium' | 'low' | null
/** AFFECTED 공지 하나. key = 도구|관계|대상|공지 */
export interface SnapItem { key: string; tool: string; subject: string; advisoryId: string; severity: Severity; firstSeen: string }
export interface Snapshot { at: string; items: SnapItem[]; verdicts: Record<string, Verdict> }

export interface Monitor {
  prevAt: string | null
  /** 지난 분석에 없던 AFFECTED 공지(첫 분석이면 빈 배열) */
  newlyAffected: SnapItem[]
  /** 지난 분석 이후 영향 있음으로 바뀐 도구 */
  newlyAffectedTools: string[]
  /** 미해결 critical·high, 오래된 순 */
  openSevere: (SnapItem & { days: number })[]
  summary: { tools: Record<Verdict, number>; advisories: Record<'critical' | 'high' | 'medium' | 'low' | 'unknown', number> }
  next: Snapshot
}

const DAY = 86400000

export function monitor(results: StackResult[], severityOf: (subject: string, advisoryId: string) => Severity,
  prev: Snapshot | null, now: Date): Monitor {
  const prevByKey = new Map((prev?.items ?? []).map((i) => [i.key, i]))
  const items = new Map<string, SnapItem>()
  for (const r of results)
    for (const c of r.checks) {
      if (c.verdict !== 'AFFECTED' || !c.advisoryId) continue
      const key = `${r.tool}|${c.relation}|${c.subject}|${c.advisoryId}`
      items.set(key, {
        key, tool: r.tool, subject: c.subject, advisoryId: c.advisoryId,
        severity: severityOf(c.subject, c.advisoryId), firstSeen: prevByKey.get(key)?.firstSeen ?? now.toISOString(),
      })
    }
  const list = [...items.values()]
  const verdicts = Object.fromEntries(results.map((r) => [r.tool, r.verdict]))
  const tools = { AFFECTED: 0, NOT_AFFECTED: 0, UNKNOWN: 0 }
  results.forEach((r) => tools[r.verdict]++)
  const advisories = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 }
  // 같은 공지가 여러 도구에 걸리면 한 번만 센다
  new Map(list.map((i) => [`${i.subject}|${i.advisoryId}`, i.severity])).forEach((s) => advisories[s ?? 'unknown']++)
  return {
    prevAt: prev?.at ?? null,
    newlyAffected: prev ? list.filter((i) => !prevByKey.has(i.key)) : [],
    newlyAffectedTools: prev ? results.filter((r) => r.verdict === 'AFFECTED' && prev.verdicts[r.tool] !== 'AFFECTED').map((r) => r.tool) : [],
    openSevere: list.filter((i) => i.severity === 'critical' || i.severity === 'high')
      .map((i) => ({ ...i, days: Math.max(0, Math.floor((now.getTime() - Date.parse(i.firstSeen)) / DAY)) }))
      .sort((a, b) => b.days - a.days),
    summary: { tools, advisories },
    next: { at: now.toISOString(), items: list, verdicts },
  }
}

export function parseSnapshot(data: unknown): Snapshot | null {
  const s = data as Snapshot | null
  return s && typeof s.at === 'string' && Array.isArray(s.items) && s.verdicts && typeof s.verdicts === 'object' ? s : null
}

// ---- 서버 깨우기 (ADR-006: 무료 인스턴스가 잠들어 첫 요청이 1분 이상 걸리거나 프록시 오류가 난다) ----

/** 네트워크 오류, 또는 서비스 본문(code) 없는 502·503·504(프록시·플랫폼 오류)면 깨어나는 중으로 본다. */
export function isWaking(e: unknown): boolean {
  if (e instanceof TypeError) return true // fetch 네트워크 오류
  const x = e as { status?: number; code?: string } | null
  return !!x && [502, 503, 504].includes(x.status ?? 0) && !x.code
}

/** 깨어나는 중 오류면 delayMs 간격으로 다시 시도(총 tries회, 기본 약 2분). 그 밖 오류는 바로 던진다. */
export async function retryWaking<T>(fn: () => Promise<T>, onWaking: () => void,
  { tries = 12, delayMs = 10000, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } = {}): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn()
    } catch (e) {
      if (!isWaking(e) || i >= tries) throw e
      onWaking()
      await sleep(delayMs)
    }
  }
}
