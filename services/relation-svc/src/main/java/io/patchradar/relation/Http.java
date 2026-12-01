package io.patchradar.relation;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

import org.springframework.stereotype.Component;

/** 외부 GET. 테스트는 이 클래스를 픽스처 버전으로 바꾼다(외부 호출 금지). */
@Component
public class Http {
    public static class FetchException extends RuntimeException {
        public FetchException(String message) {
            super(message);
        }
    }

    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10))
            .followRedirects(HttpClient.Redirect.NORMAL).build();

    /** 200이면 본문, 404면 null(파일 없음), 그 밖은 FetchException(일시 오류로 보고 재시도). */
    public String get(String url) {
        try {
            // Render 무료 인스턴스(release-svc)는 잠들어 있으면 깨우는 데 1분 가까이 걸린다
            var res = client.send(HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(90))
                    .header("User-Agent", "patch-radar-relation-svc").build(), HttpResponse.BodyHandlers.ofString());
            if (res.statusCode() == 200) {
                return res.body();
            }
            if (res.statusCode() == 404) {
                return null;
            }
            throw new FetchException("HTTP " + res.statusCode() + " " + url);
        } catch (IOException e) {
            throw new FetchException(e + " " + url);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new FetchException("interrupted " + url);
        }
    }
}
