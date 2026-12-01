import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// 개발 중 /api 프록시. 운영 nginx.conf와 같은 규칙, contracts/domain.md "공개 경로" 표 순서(위에서부터 먼저 맞는 규칙)
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '^/api/releases/[^/]+/summary$': 'http://localhost:8082', // summary-svc
      '^/api/explanations(\\?|$)': 'http://localhost:8082', // summary-svc
      '^/api/vulns(/|\\?|$)': 'http://localhost:8083', // vuln-svc
      '^/api/relations(\\?|$)': 'http://localhost:8084', // relation-svc
      '/api': 'http://localhost:8080', // release-svc
    },
  },
})
