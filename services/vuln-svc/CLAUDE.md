# vuln-svc

도구·내장 구성요소의 공개 취약점 공지를 수집해 정규화된 영향 범위(구간 OR)로 제공하고 `vuln.detected`를 발행한다. 포트 8083.

- 계약: `contracts/openapi/vuln-api.yaml`, `contracts/events/vuln-detected.schema.json`, `contracts/domain.md`("버전 정규화", "범위 모델", "취약점 수집"). 근거 조사는 `docs/research/R1`·`R3`, 결정은 `docs/research/G1-decisions.md`.
- **사용자 버전을 받는 파라미터·로그를 만들지 않는다(ADR-007).** 외부 호출도 패키지 단위로만 한다(OSV `querybatch`의 `version` 금지).
- 파일(패키지 `io.patchradar.vuln`):
  - `Subjects`: 대상 카탈로그(소스 종류, OSV 패키지 → `goModuleMajor`, 저장소 공지 repo). 대상 추가는 여기와 domain.md 표를 함께.
  - `Version`: domain.md 버전 정규화·비교. `canonical()`은 API에 싣는 정규 문자열(1·2단계).
  - `Parsers`: 소스 원문 → `Advisory`. OSV, 저장소 공지(엄격 파서), CVE JSON 5(gitlab-org/cves, CVE.org), k8s 공식 CVE 피드, 병합(`merge`). `cwes`는 소스별 CWE id를 합쳐 형식 검사·중복 제거·번호 오름차순.
  - `Syncer`: 3시간 주기 수집(`patchradar.poll.interval`). 소스 실패는 직전 성공 응답(`fetch_state.body`)으로 병합해 결과가 흔들리지 않게 한다.
  - `AdvisoryStore`: 멱등 저장 `(subject, advisoryId)`, 새 공지·범위/심각도 변경만 이벤트 발행(요약·`cwes`만 바뀌면 저장만). XADD `MAXLEN ~ 10000`.
  - `VulnController`: `/api/vulns`, `/api/vulns/coverage`.
- 범위 파싱 실패·모호(쉼표 OR, 겹치는 구간에 patched가 들어감 등)는 추측하지 않고 `rangeStatus=NO_RANGE`, `intervals=[]`로 저장한다(버리지 않음).
- DB: `vuln` 스키마(`fetch_state`, `advisory`, `subject_sync`). 마이그레이션 `src/main/resources/db/migration/V{n}__*.sql`.
- 환경변수: `GITHUB_TOKEN`(선택, 빈 값이면 무인증 60회/시간 — collector와 IP 한도 공유), `DB_*`, `REDIS_*`.
- 테스트: 외부 호출 금지. 실제 응답 발췌 픽스처는 `src/test/resources/fixtures/`. DB는 `patchradar_test`, 스트림 키·subject는 테스트마다 고유값, 남긴 행은 지운다.
