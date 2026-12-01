package io.patchradar.relation;

import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.connection.stream.Consumer;
import org.springframework.data.redis.connection.stream.MapRecord;
import org.springframework.data.redis.connection.stream.ReadOffset;
import org.springframework.data.redis.connection.stream.StreamOffset;
import org.springframework.data.redis.connection.stream.StreamReadOptions;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** release.stored 소비(consumer group relation-svc). 멱등: 관계 행은 (tool, version, relation, target)으로 upsert. */
@Component
public class StoredConsumer {
    private static final Logger log = LoggerFactory.getLogger(StoredConsumer.class);
    static final String GROUP = "relation-svc";
    private static final Consumer CONSUMER = Consumer.from(GROUP, "relation-svc-1");
    /** 출처 조회 일시 오류는 이 횟수까지 ACK 없이 재시도하고, 그다음엔 실패 사유를 note로 남긴다. */
    private static final int MAX_ATTEMPTS = 5;

    private final StringRedisTemplate redis;
    private final Extractor extractor;
    private final RelationStore store;
    private final JsonMapper json;
    private final String key;
    // ponytail: 메모리 카운트라 재시작하면 0부터 다시 센다
    private final Map<String, Integer> attempts = new HashMap<>();
    private volatile boolean running = true;
    private Thread thread;

    public StoredConsumer(StringRedisTemplate redis, Extractor extractor, RelationStore store, JsonMapper json,
                          @Value("${patchradar.stream.key}") String key) {
        this.redis = redis;
        this.extractor = extractor;
        this.store = store;
        this.json = json;
        this.key = key;
    }

    @PostConstruct
    void start() {
        thread = new Thread(this::loop, "stored-consumer");
        thread.setDaemon(true);
        thread.start();
    }

    @PreDestroy
    void stop() {
        running = false;
        thread.interrupt();
    }

    private void loop() {
        while (running) {
            try {
                redis.opsForStream().createGroup(key, ReadOffset.from("0"), GROUP); // MKSTREAM 포함
            } catch (Exception e) {
                if (!String.valueOf(e.getMessage()).contains("BUSYGROUP")
                        && !String.valueOf(e.getCause()).contains("BUSYGROUP")) {
                    log.warn("consumer group setup failed, retrying: {}", e.toString());
                    sleep();
                    continue;
                }
            }
            break;
        }
        // 자기 pending(0)을 먼저 비우고, 없으면 새 메시지(>)를 기다린다. ACK 안 된 메시지는 다음 반복에서 다시 처리된다
        while (running) {
            try {
                var pending = read(ReadOffset.from("0"), StreamReadOptions.empty().count(20));
                var batch = pending.isEmpty()
                        ? read(ReadOffset.lastConsumed(), StreamReadOptions.empty().count(20).block(Duration.ofSeconds(2)))
                        : pending;
                for (var record : batch) {
                    handle(record);
                }
            } catch (Exception e) {
                if (running) {
                    log.warn("consume failed, retrying: {}", e.toString());
                    sleep();
                }
            }
        }
    }

    @SuppressWarnings("unchecked")
    private List<MapRecord<String, Object, Object>> read(ReadOffset offset, StreamReadOptions options) {
        List<MapRecord<String, Object, Object>> r =
                redis.opsForStream().read(CONSUMER, options, StreamOffset.create(key, offset));
        return r == null ? List.of() : r;
    }

    private void handle(MapRecord<String, Object, Object> record) {
        Extractor.Release release;
        try {
            release = parse(record.getValue());
        } catch (RuntimeException e) { // 독 메시지: 로그 남기고 ACK
            log.error("dropping invalid message {}: {}", record.getId(), e.toString());
            redis.opsForStream().acknowledge(key, GROUP, record.getId());
            return;
        }
        String id = record.getId().getValue();
        Extractor.Result result = extractor.extract(release);
        if (result.transientFailure() && attempts.merge(id, 1, Integer::sum) < MAX_ATTEMPTS) {
            throw new IllegalStateException("transient fetch failure for " + release.tool() + " " + release.releaseKey());
        }
        result.rows().forEach(store::upsert); // DB 오류면 ACK 없이 전파 → 재시도
        attempts.remove(id);
        redis.opsForStream().acknowledge(key, GROUP, record.getId());
    }

    private Extractor.Release parse(Map<Object, Object> fields) {
        Object raw = fields.get("payload");
        if (raw == null) {
            throw new IllegalArgumentException("missing payload field");
        }
        JsonNode n = json.readTree(raw.toString());
        String tool = text(n, "tool");
        if (tool == null || !Relation.TOOLS.contains(tool)) {
            throw new IllegalArgumentException("unknown tool: " + tool);
        }
        String releaseKey = text(n, "releaseKey");
        String url = text(n, "url");
        JsonNode id = n.get("releaseId");
        if (releaseKey == null || url == null || id == null || !id.isIntegralNumber()) {
            throw new IllegalArgumentException("missing releaseKey, url or releaseId");
        }
        return new Extractor.Release(tool, releaseKey, text(n, "version"), id.asLong(), url);
    }

    private static String text(JsonNode n, String field) {
        JsonNode v = n.get(field);
        return v == null || v.isNull() || v.asString().isEmpty() ? null : v.asString();
    }

    private static void sleep() {
        try {
            Thread.sleep(1000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
