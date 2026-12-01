package io.patchradar.vuln;

import java.util.List;
import java.util.Map;

/** vuln-api.yaml Advisory = vuln-detected.schema.json $defs.Advisory. 필드 순서가 곧 JSON 순서. */
public record Advisory(String subject, String advisoryId, List<String> aliases, String summary, List<String> cwes,
                       String severity,
                       String url, String publishedAt, String modifiedAt, String rangeStatus,
                       List<Interval> intervals) {

    public record Interval(List<Cond> conds, Map<String, Object> qualifier, String patched, String source) {
    }

    public record Cond(String op, String version) {
    }
}
