# Deploying to the Azure VM

Target: `emeka-truck-routing.southafricanorth.cloudapp.azure.com`, Ubuntu 24.04, x86_64, 8 GB, with Docker and Compose installed. Ports 80 and 443 are open in the Azure network security group.

The stack is the Compose project `truck-routing`, with services `app` and `caddy`. Caddy gets a Let's Encrypt certificate automatically on first start and keeps it in the `truck-routing_caddy_data` volume.

## Rules on this VM

- The VM also runs another project's container, `ai-copilot-postgres-1`. Do not stop, restart, remove or reconfigure it.
- Never run `docker system prune`, `docker volume prune` or `docker compose down -v`. The last one deletes Caddy's certificates, and Let's Encrypt rate-limits reissuing them.
- Run Compose commands only from this project's directory. The project name is fixed in `docker-compose.yml`, so they only affect `truck-routing`.

Replace `<user>` with your SSH user on the VM and `<repo-url>` with the GitHub repository's clone URL.

## First deploy

### 1. Preflight checks on the VM

```bash
ssh <user>@emeka-truck-routing.southafricanorth.cloudapp.azure.com

docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'   # note ai-copilot-postgres-1's status
sudo ss -ltnp '( sport = :80 or sport = :443 )'            # expect no output: both ports free
getent hosts emeka-truck-routing.southafricanorth.cloudapp.azure.com   # should be this VM's public IP
```

### 2. Clone

```bash
git clone <repo-url> ~/truck-routing
cd ~/truck-routing
git log -1 --oneline
```

If the repository is private, give the VM read access first, for example a read-only deploy key, and clone over SSH. Do not store a personal access token on the VM.

### 3. Configure

`.env` is git-ignored, so it lives only on the VM and `git pull` never touches it.

```bash
cp .env.example .env
chmod 600 .env
python3 -c 'import secrets; print(secrets.token_urlsafe(50))'   # copy into SECRET_KEY
nano .env
```

Set these in `.env`:

```
HERE_API_KEY=<your HERE key>
SECRET_KEY=<the generated value>
ALLOWED_HOSTS=emeka-truck-routing.southafricanorth.cloudapp.azure.com
DEBUG=0
SITE_ADDRESS=emeka-truck-routing.southafricanorth.cloudapp.azure.com
APP_VERSION=
```

Then set `APP_VERSION` to the checked-out commit:

```bash
sed -i "s/^APP_VERSION=.*/APP_VERSION=$(git rev-parse --short HEAD)/" .env
```

### 4. Build and start

```bash
docker compose config --quiet && echo "compose config OK"
docker compose build
docker compose up -d
docker compose ps        # app should become "healthy"; caddy starts after it
docker compose logs --tail=50 caddy   # look for "certificate obtained successfully"
```

### 5. Verify

```bash
curl -fsS https://emeka-truck-routing.southafricanorth.cloudapp.azure.com/api/health
# {"status":"ok","version":"<commit>","hereConfigured":true}
curl -sI http://emeka-truck-routing.southafricanorth.cloudapp.azure.com/ | head -3   # 308 redirect to https
docker ps --format '{{.Names}}\t{{.Status}}'   # ai-copilot-postgres-1 unchanged
```

Then open the site in a browser. The page shows the API status, the version and whether the HERE key is set.

## Updating

Push to GitHub from your machine first, then on the VM:

```bash
cd ~/truck-routing
git rev-parse --short HEAD > ~/truck-routing-prev-commit   # for rollback
git pull --ff-only
sed -i "s/^APP_VERSION=.*/APP_VERSION=$(git rev-parse --short HEAD)/" .env
docker compose up -d --build
docker compose ps
curl -fsS https://emeka-truck-routing.southafricanorth.cloudapp.azure.com/api/health
```

`--ff-only` stops instead of merging if the VM's copy has diverged. Never edit tracked files on the VM; change them locally, push, then pull.

## Rollback

```bash
cd ~/truck-routing
git checkout --detach "$(cat ~/truck-routing-prev-commit)"
sed -i "s/^APP_VERSION=.*/APP_VERSION=$(git rev-parse --short HEAD)/" .env
docker compose up -d --build
```

To return to the latest code later: `git checkout - && git pull --ff-only` (back to the branch you were on), then rebuild as in Updating.

## Useful commands

```bash
docker compose logs -f app            # gunicorn access and error logs
docker compose restart app
docker compose exec app python healthcheck.py && echo healthy
docker compose stop                   # stops only this project; keeps the volumes
```

## Runtime notes

- gunicorn runs **one worker with 8 threads**, because the cache is Django's in-process local-memory cache. Do not add workers until the cache moves to Redis.
- DEBUG is off unless `DEBUG=1`. Django refuses to start without `SECRET_KEY` when DEBUG is off.
- Django trusts `X-Forwarded-Proto` from Caddy, so it knows requests came in over HTTPS and sends HSTS (1 hour for now). Caddy, not Django, redirects HTTP to HTTPS.
- The container health check sends the first `ALLOWED_HOSTS` entry as the Host header, so it passes Django's host check without adding `localhost`.
