package io.patchradar.relation;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/** 외부 호출 대신 URL → 본문. 등록 안 된 URL은 404, fail에 있으면 일시 오류. */
class FakeHttp extends Http {
    final Map<String, String> pages = new ConcurrentHashMap<>();
    final Set<String> fail = ConcurrentHashMap.newKeySet();

    FakeHttp fixture(String url, String file) {
        pages.put(url, fixture(file));
        return this;
    }

    static String fixture(String file) {
        try (var in = FakeHttp.class.getResourceAsStream("/fixtures/" + file)) {
            return new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Override
    public String get(String url) {
        if (fail.contains(url)) {
            throw new FetchException("HTTP 503 " + url);
        }
        return pages.get(url);
    }

    /** R2 1절 실제 샘플(태그 고정 파일)을 해당 raw URL에 등록한다. */
    static FakeHttp withR2Samples() {
        String gh = Extractor.GH;
        return new FakeHttp()
                .fixture(gh + "argoproj/argo-cd/v3.6.3/hack/tool-versions.sh", "argocd-tool-versions.sh")
                .fixture(gh + "argoproj/argo-cd/v3.6.3/docs/operator-manual/tested-kubernetes-versions.md", "argocd-tested.md")
                .fixture(gh + "goharbor/harbor/v2.15.5/Makefile", "harbor-Makefile")
                .fixture(gh + "goharbor/harbor/v2.15.5/make/photon/db/Dockerfile.base", "harbor-db-Dockerfile.base")
                .fixture(gh + "jenkinsci/jenkins/jenkins-2.580.2/pom.xml", "jenkins-pom.xml")
                .fixture(gh + "jenkinsci/winstone/8.1053.v85e6c1a_3b_278/pom.xml", "winstone-pom.xml")
                .fixture(gh + "SonarSource/sonarqube/26.11.0.134175/gradle.properties", "sonar-gradle.properties")
                .fixture(gh + "DependencyTrack/dependency-track/5.2.2/pom.xml", "dt-pom.xml")
                .fixture(gh + "DependencyTrack/dependency-track/5.2.2/apiserver/src/main/docker/Dockerfile", "dt-Dockerfile")
                .fixture(gh + "go-gitea/gitea/v28.4.0/go.mod", "gitea-go.mod")
                .fixture(gh + "kubernetes/kubernetes/v1.37.2/.go-version", "k8s-go-version")
                .fixture(Extractor.OMNIBUS + "19.4.11+ce.0/config/software/postgresql.rb", "gitlab-postgresql.rb")
                .fixture(Extractor.OMNIBUS + "19.4.11+ce.0/config/software/nginx.rb", "gitlab-nginx.rb")
                .fixture(Extractor.OMNIBUS + "19.4.11+ce.0/config/software/redis.rb", "gitlab-redis.rb")
                .fixture(Extractor.OMNIBUS + "19.4.11+ce.0/config/software/registry.rb", "gitlab-registry.rb");
    }
}
