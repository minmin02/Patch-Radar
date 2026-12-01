# web

한 화면에서 도구 릴리스와 내 스택의 취약점 판정을 본다. React + Vite, 운영은 nginx. 탭 두 개(릴리스 / 스택 분석).

- API 기준은 `contracts/openapi/` 전체다: `release-api.yaml`(릴리스·핵심요약), `vuln-api.yaml`(`/api/vulns`, `/api/vulns/coverage`), `relation-api.yaml`(`/api/relations`), `explanation-api.yaml`(`/api/explanations`). 클라이언트는 `src/api.ts`.
- 라우팅은 `contracts/domain.md` "공개 경로" 표 순서대로 `vite.config.ts`(개발 프록시)와 `nginx.conf`(로컬 운영)에 같은 규칙을 둔다. 배포 Render routes(`render.yaml`)는 ops 담당.
- 릴리스 화면: 도구 필터(다중 선택), 기간·검색·보안 필터, 최신순 목록, 상세(본문 Markdown/HTML 렌더링, 원문 링크), 핵심요약 버튼. SSE는 비활성화(ADR-006).
- 스택 분석 화면(`src/StackView.tsx`, ADR-007·008·009):
  - 스택(도구·구성요소 + 버전, GitLab 에디션)과 마지막 분석 스냅샷은 `localStorage`에만 둔다(읽기·쓰기 모두 try/catch, 실패해도 화면 동작). 팀 공유는 JSON 파일 내보내기/불러오기만. **URL에 스택을 담지 않는다.**
  - 서버 요청에 사용자 버전을 넣지 않는다(경로·쿼리·본문·헤더). 대상·도구 id만 보내 공개 데이터를 받고 판정은 `src/engine`의 `analyzeStack`으로 브라우저에서 한다. 판정 로직을 화면 쪽에 다시 만들지 않는다.
  - `UNKNOWN`은 "판정 불가 + 사유(한국어)"로 보여 주고 안전처럼 보이게 하지 않는다.
  - 설명(`POST /api/explanations`)은 버튼을 눌렀을 때만, 판정과 무관하게 모든 공지 항목에 같은 모양의 버튼으로.
  - 외부 취약점 API 직접 호출, 분석·추적 스크립트 금지.
- 서버 깨우기(ADR-006): 네트워크 오류나 본문 `code` 없는 502·503·504면 "서버를 깨우는 중" 안내 후 자동 재시도(`retryWaking`, `src/monitor.ts`).
- 외부 데이터(본문, AI 요약·설명)는 `src/markdown.ts`로 sanitize한 뒤에만 넣는다.
- 의존성은 최소로: UI 프레임워크 없이 CSS로 충분하면 추가하지 않는다.
- 검증: `npm test`(엔진 + `src/**/*.test.ts` 순수 함수), `make test SERVICE=web`(빌드), `make lint`
