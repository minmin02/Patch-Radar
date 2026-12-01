package io.patchradar.vuln;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
public class VulnSvcApplication {

	public static void main(String[] args) {
		SpringApplication.run(VulnSvcApplication.class, args);
	}

	@Configuration
	@EnableScheduling
	@ConditionalOnProperty(name = "patchradar.poll.enabled", havingValue = "true", matchIfMissing = true)
	static class SchedulingConfig {
	}
}
