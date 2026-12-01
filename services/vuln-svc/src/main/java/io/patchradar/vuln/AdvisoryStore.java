package io.patchradar.vuln;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.connection.RedisStreamCommands.TrimOptions;
import org.springframework.data.redis.connection.RedisStreamCommands.XAddOptions;
import org.springframework.data.redis.connection.stream.StreamRecords;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** advisory 테이블과 vuln.detected 발행. 멱등 키 (subject, advisoryId). */
@Component
public class AdvisoryStore {

    static final JsonMapper JSON = JsonMapper.builder().build();
    static final long MAXLEN = 10_000; // XADD MAXLEN ~ (근사 trim)

    private final JdbcClient db;
    private final StringRedisTemplate redis;
    private final String streamKey;

    public AdvisoryStore(JdbcClient db, StringRedisTemplate redis,
                         @Value("${patchradar.stream.key:vuln.detected}") String streamKey) {
        this.db = db;
        this.redis = redis;
        this.streamKey = streamKey;
    }

    /**
     * 내용이 같으면 아무것도 하지 않는다. 새 공지면 "new", 범위·심각도가 바뀌면 "updated" 이벤트를 발행하고 반환한다.
     * 요약·cwes 등 그 밖의 변경은 저장만 갱신한다.
     * 이벤트를 먼저 발행하고 저장한다(저장 실패 시 다음 주기에 다시 발행 → 소비자 멱등).
     */
    public String save(Advisory a) {
        String json = JSON.writeValueAsString(a);
        String old = db.sql("select data from advisory where subject = ? and advisory_id = ?")
                .params(a.subject(), a.advisoryId()).query(String.class).optional().orElse(null);
        if (json.equals(old)) {
            return null;
        }
        String change = old == null ? "new" : rangeOrSeverityChanged(old, json) ? "updated" : null;
        if (change != null) {
            Map<String, Object> e = new LinkedHashMap<>();
            e.put("eventId", UUID.randomUUID().toString());
            e.put("occurredAt", Instant.now().truncatedTo(ChronoUnit.SECONDS).toString());
            e.put("change", change);
            e.put("advisory", a);
            redis.opsForStream().add(StreamRecords.string(Map.of("payload", JSON.writeValueAsString(e)))
                    .withStreamKey(streamKey), XAddOptions.trim(TrimOptions.maxLen(MAXLEN).approximate()));
        }
        db.sql("""
                insert into advisory (subject, advisory_id, published_at, data) values (?, ?, ?, ?)
                on conflict (subject, advisory_id) do update set published_at = excluded.published_at,
                  data = excluded.data, updated_at = now()""")
                .params(a.subject(), a.advisoryId(), OffsetDateTime.parse(a.publishedAt()), json).update();
        return change;
    }

    private static boolean rangeOrSeverityChanged(String oldJson, String newJson) {
        JsonNode o = JSON.readTree(oldJson), n = JSON.readTree(newJson);
        for (String f : List.of("rangeStatus", "intervals", "severity")) {
            if (!o.path(f).equals(n.path(f))) {
                return true;
            }
        }
        return false;
    }

    /** 최신 발행순. subjects가 null이면 전체. */
    public List<JsonNode> list(List<String> subjects) {
        String where = subjects == null ? "" : "where subject in (:s) ";
        var q = db.sql("select data from advisory " + where + "order by published_at desc, advisory_id");
        if (subjects != null) {
            q = q.param("s", subjects);
        }
        return q.query(String.class).list().stream().map(JSON::readTree).toList();
    }
}
