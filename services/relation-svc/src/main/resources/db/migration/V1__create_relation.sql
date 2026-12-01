-- 멱등 키 (tool, version, relation, target). contracts/domain.md "관계"
CREATE TABLE relation (
    tool               text        NOT NULL,
    version            text        NOT NULL,
    relation           text        NOT NULL CHECK (relation IN ('embeds', 'supports', 'integrates')),
    target             text        NOT NULL,
    target_version     text,
    target_version_raw text,
    is_fork            boolean     NOT NULL DEFAULT false,
    purl               text,
    strength           text CHECK (strength IN ('required', 'tested', 'recommended')),
    condition          text,
    mechanism          text[]      NOT NULL DEFAULT '{}',
    blast_radius       text[]      NOT NULL DEFAULT '{}',
    method             text        NOT NULL CHECK (method IN ('auto', 'manual')),
    note               text,
    source_urls        text[]      NOT NULL CHECK (cardinality(source_urls) >= 1),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tool, version, relation, target)
);
