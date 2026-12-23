# Security

HirePug holds personal data about job applicants, so we take security reports seriously.

## Reporting a problem

Please do not open a public issue. Report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**.

Tell us what you found, how to reproduce it, and which version you tested. We will confirm that we received it, keep you updated while we fix it, and credit you in the release notes if you would like.

## Supported versions

Only the latest release gets security fixes. Upgrading is described in [docs/self-hosting.md](docs/self-hosting.md#upgrading).

## Running HirePug safely

- Serve it over HTTPS, with a reverse proxy in front of it.
- Set a long random `AUTH_SECRET`. The example value only works on localhost.
- Keep the Postgres port closed to the internet. The included Docker Compose file only opens it to the machine itself.
- Back up the database and files, and protect the backups like the database itself.
