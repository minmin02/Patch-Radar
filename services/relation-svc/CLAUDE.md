# relation-svc (포트 8084)

도구 간 관계(embeds, supports, integrates)를 모아 버전 파라미터 없이 통째로 제공한다(ADR-007, ADR-008).

- 계약: `contracts/domain.md` "관계", `contracts/openapi/relation-api.yaml`, `contracts/events/release-stored.schema.json`
- 조사 근거: `docs/research/R2-relation-sources.md`(출처 파일·샘플), `G1-decisions.md`
- 패키지 `io.patchradar.relation` 한 곳:
  - `StoredConsumer`: Redis Stream `release.stored`, consumer group `relation-svc`. 독 메시지는 ACK, 출처 조회 일시 오류는 5회까지 ACK 없이 재시도 후 `note`로 남김
  - `Extractor`: 도구별 태그 고정 파일 → embeds(+ ArgoCD tested-kubernetes-versions → supports). k3s 본문은 release-api `GET /api/releases/{id}`
  - `Startup`: 기동 시 시드 반영 + 백필(embeds가 없는 도구만 release-api `GET /api/releases?tool=&size=N`, 실패하면 10분 뒤 재시도, 기동은 막지 않음)
  - `RelationStore`(JdbcClient), `RelationController`(`GET /api/relations`), `Http`(외부 GET, 404 → null, 그 밖 → 일시 오류)
- 수동 관계(supports Java·DB, integrates): `src/main/resources/seed/relations.json`. 모든 항목에 `sourceUrls` 필수, 근거 URL이 없는 후보는 넣지 않는다
- DB: `relation` 스키마, 테이블 `relation`, PK = 멱등 키 `(tool, version, relation, target)`. 내용이 같으면 `updated_at`도 바꾸지 않는다
- 추출 실패는 버리지 않는다: `targetVersion = null` + `note`(사유). 포크 접미사(`-k3s3`, `-gitlab`, `-patch-redis`)는 떼고 `isFork = true`
- 설정: `RELEASE_API_URL`(기본 `http://localhost:8080`), `patchradar.backfill.limit`(기본 20, 0이면 끔)
- 테스트: 외부 호출 금지. `FakeHttp`가 `src/test/resources/fixtures/`(R2 샘플 태그의 실제 파일)를 raw URL에 매핑한다. 출처 파일 형식이 바뀌면 실제 파일을 받아 픽스처를 추가하고 추출기를 고친다
