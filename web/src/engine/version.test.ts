/// <reference types="node" />
// R3 테스트 벡터 56개를 문서 표에서 직접 읽어 실행한다(옮겨 적기 오류 방지).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compare, judge, minFixed, parseRange, parseVersion, type Interval, type Reason } from './version.ts'

const R3 = new URL('../../../docs/research/R3-version-rules.md', import.meta.url)

// 벡터 표기: `||` = OR, `,` = AND, `[q]` = 한정자, `@v` = patched
function vectorRange(s: string): Interval[] {
  return s.split('||').map((part) => {
    let p = part.trim()
    const qualifier: Interval['qualifier'] = {}
    const q = /^\[(\w+)\]\s*/.exec(p)
    if (q) {
      p = p.slice(q[0].length)
      const k = q[1]
      if (k === 'lts' || k === 'weekly') qualifier.track = k
      else if (k === 'ee' || k === 'ce') qualifier.edition = k
      else qualifier.goModuleMajor = Number(k.slice(1))
    }
    let patched: string | null = null
    const at = /\s*@(\S+)$/.exec(p)
    if (at) { patched = at[1]; p = p.slice(0, at.index) }
    const iv = parseRange(p)
    assert.ok(iv && iv.length === 1, `range ${part}`)
    return { ...iv[0], qualifier, patched }
  })
}

const vectors = readFileSync(R3, 'utf8').split('\n')
  .filter((l) => /^\| T\d\d \|/.test(l))
  .map((l) => {
    const c = l.split(/(?<!\\)\|/).map((x) => x.trim().replaceAll('`', '').replaceAll('\\|', '|'))
    return { id: c[1], tool: c[2], version: c[3], range: c[4], expected: c[5] }
  })

// 표에 사유 열이 없어 UNKNOWN 벡터의 기대 사유는 여기 둔다(R3 "의도/근거" 열 기준).
const REASONS: Record<string, Reason> = {
  T05: 'PATCH_GAP', T10: 'PARTIAL_VERSION', T30: 'PARTIAL_VERSION', T31: 'MISSING_EDITION',
  T36: 'PARTIAL_VERSION', T37: 'TRACK_MISMATCH', T53: 'UNPARSABLE', T54: 'UNPARSABLE',
}

test('R3 벡터는 56개', () => assert.equal(vectors.length, 56))

for (const t of vectors) {
  test(`${t.id} ${t.tool} ${t.version} | ${t.range}`, () => {
    const j = judge(t.tool, t.version, vectorRange(t.range))
    assert.equal(j.verdict, t.expected)
    if (t.expected === 'UNKNOWN') assert.deepEqual(j.reasons, [REASONS[t.id]])
  })
}

test('정규화', () => {
  assert.deepEqual(parseVersion('gitlab', ' v19.6.0-rc43-ee '), { release: [19, 6, 0], pre: ['rc', 43], rev: null, edition: 'ee', ncomp: 3 })
  assert.deepEqual(parseVersion('k3s', '1.27.5\\+k3s1'), { release: [1, 27, 5], pre: null, rev: 1, edition: null, ncomp: 3 })
  assert.equal(parseVersion('kubernetes', '1.27.5+k3s1')?.rev, null) // k3s 외 빌드 메타는 버림
  assert.equal(parseVersion('jenkins', 'jenkins-2.555')?.ncomp, 2)
  assert.equal(parseVersion('kubernetes', '19.x'), null)
  assert.equal(parseVersion('argocd', '1.0.0-ee')?.edition, null) // 에디션은 gitlab만
  const v = (s: string) => parseVersion('gitea', s)!
  assert.ok(compare(v('1.27.9'), v('28.0.0')) < 0)
  assert.ok(compare(v('1.22.0-rc.1'), v('1.22.0-rc1')) === 0)
})

test('빈 구간 = NO_RANGE_DATA', () => {
  assert.deepEqual(judge('argocd', '3.6.1', []), { verdict: 'UNKNOWN', reasons: ['NO_RANGE_DATA'] })
})

test('최소 수정 버전', () => {
  const r = vectorRange('< 1.31.12 || >= 1.32.0-alpha.0, < 1.32.7 @1.32.8 || [v2] >= 2.11.0, <= 2.14.21')
  assert.equal(minFixed('kubernetes', '1.31.5', r), '1.31.12') // exclusive 상한
  assert.equal(minFixed('kubernetes', '1.32.1', r), '1.32.8') // patched 우선
  assert.equal(minFixed('argocd', '2.12.0', r), null) // <= 상한: 이 계열에 수정 없음
  assert.equal(minFixed('kubernetes', '1.40.0', r), undefined)
})
