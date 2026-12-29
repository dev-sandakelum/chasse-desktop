package com.chasse.desktop;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Read-only application origin, deliberately separate from the LAN phone server. */
final class StudioServer implements AutoCloseable {
    private static final Map<String,String> TYPES = Map.ofEntries(
        Map.entry("html","text/html; charset=utf-8"), Map.entry("js","text/javascript; charset=utf-8"),
        Map.entry("css","text/css; charset=utf-8"), Map.entry("woff2","font/woff2"),
        Map.entry("png","image/png"), Map.entry("svg","image/svg+xml"),
        Map.entry("wasm","application/wasm"), Map.entry("json","application/json"));
    private final HttpServer server;
    private final ExecutorService pool = Executors.newFixedThreadPool(4, task -> {
        Thread worker = new Thread(task, "studio-local");
        worker.setDaemon(true);
        return worker;
    });

    StudioServer(int port) throws IOException {
        if (getClass().getResource("/studio/index.html") == null)
            throw new IOException("Editor resources missing. Build the desktop package with Maven.");
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 32);
        server.createContext("/", this::serve);
        server.setExecutor(pool);
        server.start();
    }

    String url() { return "http://127.0.0.1:" + server.getAddress().getPort() + "/"; }

    private void serve(HttpExchange x) throws IOException {
        try (x) {
            String path = x.getRequestURI().getPath();
            String host = "127.0.0.1:" + server.getAddress().getPort();
            if (!host.equals(x.getRequestHeaders().getFirst("Host")) ||
                    !x.getRequestMethod().equals("GET") || path.contains("..") ||
                    !path.matches("/[a-zA-Z0-9_./-]*")) {
                x.sendResponseHeaders(403, -1);
                return;
            }
            if (path.equals("/")) path = "/index.html";
            if (path.equals("/runtime")) path = "/runtime.html";
            if (path.startsWith("/api/vendor/")) path = path.substring(4);
            if (path.startsWith("/api/stage-font/")) path = "/fonts/" + path.substring(16) + ".woff2";
            String type = TYPES.get(path.substring(path.lastIndexOf('.') + 1));
            try (var input = getClass().getResourceAsStream("/studio" + path)) {
                if (input == null || type == null) { x.sendResponseHeaders(404, -1); return; }
                var h = x.getResponseHeaders();
                h.set("Content-Type", type);
                h.set("X-Content-Type-Options", "nosniff");
                h.set("Cache-Control", path.startsWith("/assets/") ? "private, max-age=31536000, immutable" : "no-cache");
                if (path.startsWith("/vendor/") || path.startsWith("/fonts/"))
                    h.set("Access-Control-Allow-Origin", "*");
                if (path.equals("/index.html"))
                    h.set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
                x.sendResponseHeaders(200, 0);
                input.transferTo(x.getResponseBody());
            }
        }
    }

    @Override public void close() {
        server.stop(0);
        pool.shutdownNow();
    }
}
