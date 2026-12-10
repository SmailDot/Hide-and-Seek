# Deploying the server

Topology: client -> Cloudflare (proxied, `api.aidot.me`) -> Nginx (443) -> Docker container on `127.0.0.1:3000`.

## 1. Build and run on the VPS

```bash
docker build -t hide-and-seek-server server
docker run -d --name hs --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -e CORS_ORIGINS=https://play.aidot.me \
  hide-and-seek-server
```

Env: `PORT` (default 3000), `CORS_ORIGINS` (comma-separated browser origins).

## 2. Cloudflare

- DNS: `api.aidot.me` A/AAAA record to the VPS, **Proxied** (orange cloud).
- Network settings: WebSockets **On**.
- SSL/TLS mode: Full (strict), with a Cloudflare Origin Certificate on the VPS.

## 3. Nginx

```nginx
server {
  listen 443 ssl;
  server_name api.aidot.me;

  ssl_certificate     /etc/ssl/cloudflare/api.aidot.me.pem;
  ssl_certificate_key /etc/ssl/cloudflare/api.aidot.me.key;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 3600s;
  }
}
```

## 4. Health check

```bash
curl -s https://api.aidot.me/health        # {"ok":true}
docker inspect --format '{{.State.Health.Status}}' hs
```

## 5. Update / rollback

```bash
# update (tag the old image first so rollback is possible)
docker tag hide-and-seek-server hide-and-seek-server:previous
git pull && docker build -t hide-and-seek-server server
docker rm -f hs && docker run -d --name hs --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -e CORS_ORIGINS=https://play.aidot.me hide-and-seek-server

# rollback
docker rm -f hs && docker run -d --name hs --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -e CORS_ORIGINS=https://play.aidot.me hide-and-seek-server:previous
```

Every update restarts the container and ends all running games (see below).

## Known limitations

- **In-memory state**: restarting the container ends every running game (ARCHITECTURE section 8).
- **CORS and WebSockets**: WebSocket upgrades bypass the CORS origin list. The origin is only advisory for browsers; Android sends none.
- **localhost origin**: allowed in production builds.
- **Room cap**: `MAX_ROOMS` (500) can be exhausted by about 100 fabricated deviceIds (5 creates per device per 60 s). Phase 2: per-IP limit, or a shorter TTL for rooms that never had a second member.
- **Identity**: deviceId is the identity; impersonation is accepted for v1 (per ARCHITECTURE).
- **Mock locations**: Web/iOS cannot detect them; only the speed check applies.
