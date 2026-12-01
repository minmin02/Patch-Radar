package io.patchradar.relation;

import java.sql.Array;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class RelationStore {
    private final JdbcClient jdbc;

    public RelationStore(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** 같은 키면 내용이 바뀐 경우에만 갱신한다(updated_at 포함). */
    public void upsert(Relation r) {
        jdbc.sql("""
                INSERT INTO relation (tool, version, relation, target, target_version, target_version_raw, is_fork,
                    purl, strength, condition, mechanism, blast_radius, method, note, source_urls)
                VALUES (:tool, :version, :relation, :target, :tv, :tvr, :fork, :purl, :strength, :condition,
                    CAST(:mechanism AS text[]), CAST(:blast AS text[]), :method, :note, CAST(:urls AS text[]))
                ON CONFLICT (tool, version, relation, target) DO UPDATE SET
                    target_version = EXCLUDED.target_version, target_version_raw = EXCLUDED.target_version_raw,
                    is_fork = EXCLUDED.is_fork, purl = EXCLUDED.purl, strength = EXCLUDED.strength,
                    condition = EXCLUDED.condition, mechanism = EXCLUDED.mechanism,
                    blast_radius = EXCLUDED.blast_radius, method = EXCLUDED.method, note = EXCLUDED.note,
                    source_urls = EXCLUDED.source_urls, updated_at = now()
                WHERE (relation.target_version, relation.target_version_raw, relation.is_fork, relation.purl,
                       relation.strength, relation.condition, relation.mechanism, relation.blast_radius,
                       relation.method, relation.note, relation.source_urls)
                   IS DISTINCT FROM (EXCLUDED.target_version, EXCLUDED.target_version_raw, EXCLUDED.is_fork,
                       EXCLUDED.purl, EXCLUDED.strength, EXCLUDED.condition, EXCLUDED.mechanism,
                       EXCLUDED.blast_radius, EXCLUDED.method, EXCLUDED.note, EXCLUDED.source_urls)
                """)
                .param("tool", r.tool()).param("version", r.version()).param("relation", r.relation())
                .param("target", r.target()).param("tv", r.targetVersion()).param("tvr", r.targetVersionRaw())
                .param("fork", r.isFork()).param("purl", r.purl()).param("strength", r.strength())
                .param("condition", r.condition()).param("mechanism", pgArray(r.mechanism()))
                .param("blast", pgArray(r.blastRadius())).param("method", r.method()).param("note", r.note())
                .param("urls", pgArray(r.sourceUrls()))
                .update();
    }

    public boolean hasEmbeds(String tool) {
        return jdbc.sql("SELECT EXISTS (SELECT 1 FROM relation WHERE tool = :tool AND relation = 'embeds')")
                .param("tool", tool).query(Boolean.class).single();
    }

    /** 빈 목록 = 조건 없음. */
    public List<Relation> list(List<String> tools, List<String> types) {
        return jdbc.sql("""
                SELECT * FROM relation
                WHERE (cardinality(CAST(:tools AS text[])) = 0 OR tool = ANY(CAST(:tools AS text[])))
                  AND (cardinality(CAST(:types AS text[])) = 0 OR relation = ANY(CAST(:types AS text[])))
                ORDER BY tool, relation, version, target
                """)
                .param("tools", pgArray(tools)).param("types", pgArray(types))
                .query(RelationStore::row).list();
    }

    private static Relation row(ResultSet rs, int i) throws SQLException {
        return new Relation(rs.getString("tool"), rs.getString("version"), rs.getString("relation"),
                rs.getString("target"), rs.getString("target_version"), rs.getString("target_version_raw"),
                rs.getBoolean("is_fork"), rs.getString("purl"), rs.getString("strength"), rs.getString("condition"),
                list(rs.getArray("mechanism")), list(rs.getArray("blast_radius")), rs.getString("method"),
                rs.getString("note"), list(rs.getArray("source_urls")),
                rs.getTimestamp("updated_at").toInstant());
    }

    private static List<String> list(Array a) throws SQLException {
        return a == null ? List.of() : Arrays.asList((String[]) a.getArray());
    }

    /** PostgreSQL 배열 리터럴. 값마다 큰따옴표로 감싸 쉼표·공백을 안전하게 담는다. */
    static String pgArray(List<String> values) {
        List<String> quoted = new ArrayList<>();
        for (String v : values == null ? List.<String>of() : values) {
            quoted.add('"' + v.replace("\\", "\\\\").replace("\"", "\\\"") + '"');
        }
        return "{" + String.join(",", quoted) + "}";
    }
}
