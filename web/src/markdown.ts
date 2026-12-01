// 외부 데이터(릴리스 본문, AI 요약·설명) 렌더링: 반드시 sanitize한다
import DOMPurify from 'dompurify'
import { marked } from 'marked'

export const SANITIZE = {
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed'],
  FORBID_ATTR: ['style'],
}

export const isHttp = (u: string) => {
  try {
    return ['http:', 'https:'].includes(new URL(u).protocol)
  } catch {
    return false
  }
}

// 본문 링크는 http(s)만, 항상 새 탭 + noopener. 그 외 href는 제거해 텍스트로 남김
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    if (!isHttp(node.getAttribute('href') ?? '')) node.removeAttribute('href')
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

export const sanitize = (html: string) => DOMPurify.sanitize(html, SANITIZE)
export const md = (s: string) => sanitize(marked.parse(s, { async: false }) as string)
