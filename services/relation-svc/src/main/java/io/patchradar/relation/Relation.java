package io.patchradar.relation;

import java.time.Instant;
import java.util.List;
import java.util.Set;

/** contracts/openapi/relation-api.yaml Relation. 멱등 키 (tool, version, relation, target). */
public record Relation(String tool, String version, String relation, String target, String targetVersion,
                       String targetVersionRaw, boolean isFork, String purl, String strength, String condition,
                       List<String> mechanism, List<String> blastRadius, String method, String note,
                       List<String> sourceUrls, Instant updatedAt) {

    /** contracts/domain.md 도구 표. */
    public static final Set<String> TOOLS = Set.of("gitlab", "gitea", "jenkins", "sonarqube", "harbor", "argocd",
            "dependency-track", "k3s", "kubernetes");
    public static final Set<String> TYPES = Set.of("embeds", "supports", "integrates");

    public Relation {
        mechanism = mechanism == null ? List.of() : mechanism;
        blastRadius = blastRadius == null ? List.of() : blastRadius;
    }

    static Relation embeds(String tool, String version, String target, String targetVersion, String raw,
                           boolean fork, String purl, String note, List<String> urls) {
        return new Relation(tool, version, "embeds", target, targetVersion, raw, fork, purl, null, null, null, null,
                "auto", note, urls, null);
    }
}
