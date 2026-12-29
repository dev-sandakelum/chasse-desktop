package com.chasse.desktop;

import java.net.URI;
import java.net.http.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class StudioServerTest {
    @Test void packagedStudio() throws Exception {
        try (var studio = new StudioServer(0)) {
            var config = AppConfig.load(new String[]{"--app-url=https://example.invalid"});
            config.bindStudio(studio);
            assertEquals(studio.url(), config.appUrl());
            var client = HttpClient.newHttpClient();
            for (String path : new String[]{"", "runtime?f=test", "api/vendor/stagesmith.js", "api/stage-font/fraunces"}) {
                var response = client.send(HttpRequest.newBuilder(URI.create(studio.url()+path)).build(), HttpResponse.BodyHandlers.ofByteArray());
                assertEquals(200, response.statusCode(), path);
                assertTrue(response.body().length > 0);
            }
            var missing = client.send(HttpRequest.newBuilder(URI.create(studio.url()+"app.properties")).build(), HttpResponse.BodyHandlers.discarding());
            assertEquals(404, missing.statusCode());
        }
    }

    public static void main(String[] args) throws Exception {
        try (var studio = new StudioServer(0)) {
            System.out.println(studio.url());
            System.in.read();
        }
    }
}
