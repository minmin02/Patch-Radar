-- release.stored 발행 여부. 기존 행은 이미 처리된 것으로 보고 true, 새 행은 false로 시작한다
ALTER TABLE release ADD COLUMN stored_published BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE release ALTER COLUMN stored_published SET DEFAULT FALSE;
