-- vuln-api 0.2.0: 기존 공지 JSON에 cwes 기본값(빈 배열). 다음 수집에서 소스 값으로 갱신된다(이벤트 없음).
update advisory set data = jsonb_set(data::jsonb, '{cwes}', '[]'::jsonb)::text
where not (data::jsonb ? 'cwes');
