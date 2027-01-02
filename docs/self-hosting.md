# Self-hosting

HirePug needs one app container and PostgreSQL 17.

## Docker Compose

```bash
cp .env.example .env
```

Edit `.env`:

- Set `AUTH_SECRET` to the output of `openssl rand -base64 32`.
- Set `APP_URL` to the exact address people will use, such as `https://hire.example.com`. Signing in fails from any other address.
- Set `SIGNUP_MODE=single` if the instance is only for your company.
- Set up email with `EMAIL_DRIVER=smtp` and the `SMTP_*` settings. Without it, you have to share invitation links yourself.

Then start it:

```bash
docker compose up -d
```

Database migrations run every time the app container starts. Data is kept in two named volumes: `postgres` for the database and `uploads` for files.

HirePug serves plain HTTP. Put a reverse proxy with HTTPS, such as Caddy or nginx, in front of it. It must pass on the `Host` header and set `X-Forwarded-For`. If requests pass more than one proxy, set [`TRUSTED_PROXIES`](configuration.md#visitor-addresses). It must also wait up to 10 minutes for the answer under `/api/export/`, or large CSV exports fail: nginx waits 60 seconds by default.

To show careers pages at the companies' own domains, such as `jobs.acme.com`, see [custom domains](custom-domains.md).

### Using the published image

Instead of building HirePug yourself, you can run the image that each release publishes. In `docker-compose.yml`, replace `build: .` with:

```yaml
image: ghcr.io/hirepug/hirepug:0.1.1
```

## Upgrading

Read the release notes first: they say when an upgrade needs more than this.

```bash
git pull
docker compose up -d --build
```

With the published image, change its version in `docker-compose.yml`, then run `docker compose pull && docker compose up -d`. The app applies new database migrations when it starts, before it takes any requests. Take a backup first: migrations cannot be undone.

## Backups

Back up both the database and the uploaded files, and keep the copies somewhere else than the server.

```bash
# The database
docker compose exec -T postgres pg_dump -U hirepug hirepug > hirepug.sql

# Uploaded files
docker run --rm -v hirepug_uploads:/data -v "$PWD":/backup alpine \
  tar czf /backup/uploads.tar.gz -C /data .
```

To restore, stop the app and start only the database. Then replace the database with the backup, put the files back, and start everything:

```bash
docker compose stop app
docker compose up -d postgres
docker compose exec -T postgres dropdb -U hirepug hirepug
docker compose exec -T postgres createdb -U hirepug hirepug
docker compose exec -T postgres psql -U hirepug -v ON_ERROR_STOP=1 hirepug < hirepug.sql
docker run --rm -v hirepug_uploads:/data -v "$PWD":/backup alpine \
  tar xzf /backup/uploads.tar.gz -C /data
docker compose up -d
```

With `STORAGE_DRIVER=s3`, files are in your bucket instead: use its own versioning or backups. Deleted candidates stay in old backups, so decide how long you keep them.

## Railway

The repository includes a `railway.json` that builds the Dockerfile, runs migrations before each deploy and checks `/api/health`.

1. Create a project from the repository.
2. Add a Postgres service.
3. On the app service, set these variables:
   - `DATABASE_URL` to `${{Postgres.DATABASE_URL}}`
   - `AUTH_SECRET` to the output of `openssl rand -base64 32`
   - `APP_URL` to the service's public URL

### File storage on Railway

A container's own disk is wiped on every deploy, so uploaded files need one of these:

- **S3-compatible storage** (recommended): `STORAGE_DRIVER=s3` and the `S3_*` settings, see [configuration](configuration.md#file-storage).
- **A Railway volume** mounted at `/data/uploads`. Railway mounts volumes as root, so also set `RAILWAY_RUN_UID=0`.

## Calendar links

On "My profile", everyone can make a link that shows their interviews in their own calendar. Google Calendar and Outlook on the web fetch it from their own servers, so for them `APP_URL` must be reachable from the internet.

The link contains a secret: whoever has it can see those interviews. A reverse proxy that logs addresses logs it too.

## Health check

`GET /api/health` returns 200 when the app can reach the database and 503 when it cannot:

```json
{ "status": "ok", "db": "ok", "worker": "running" }
```

`worker` is `running`, `starting`, or `off` when `WORKER_MODE=off`.
