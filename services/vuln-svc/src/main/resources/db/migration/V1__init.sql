-- 소스 응답 캐시. key 예: 'osv:Go:github.com/opencontainers/runc', 'repo:goharbor/harbor', 'gitlab:2026'
-- body는 소스 실패·304 때 직전 응답으로 병합하기 위해 둔다(gitlab zip은 body 없이 etag만)
create table fetch_state (
    key        text primary key,
    etag       text,
    body       text,
    checked_at timestamptz not null
);

-- 멱등 키 (subject, advisory_id). data = vuln-api.yaml Advisory JSON
create table advisory (
    subject      text        not null,
    advisory_id  text        not null,
    published_at timestamptz not null,
    data         text        not null,
    updated_at   timestamptz not null default now(),
    primary key (subject, advisory_id)
);

-- 대상별 마지막 수집 성공 시각(모든 소스가 성공한 경우만)
create table subject_sync (
    subject   text primary key,
    synced_at timestamptz not null
);
