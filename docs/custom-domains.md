# Custom domains

A company can show its careers page at a hostname of its own, such as `jobs.acme.com`, instead of at the usual address. An owner or admin adds the hostname under Settings, Careers page, and creates two DNS records to prove that it is theirs. Once HirePug finds both records, the careers page is at `https://jobs.acme.com/` and each open job at `https://jobs.acme.com/{job}`, with its application form.

Nothing else of HirePug is there: not the dashboard, signing in, previews of jobs, the widget, the job feeds or another company's jobs.

From then on, the links that HirePug makes, its emails, the addresses in the job feeds, the sitemap and the canonical tags for search engines use the domain. The old addresses, `{APP_URL}/jobs/{company}` and `{CAREERS_URL}/{company}`, redirect to it, also those of each job. The widget and the addresses of the job feeds themselves stay on `APP_URL`. When the domain is removed or no longer verified, all of this goes back to the usual address, and links to the domain stop working.

HirePug does not get certificates itself. Something in front of it has to serve HTTPS for hostnames that are not known beforehand. This page explains how to do that with Caddy, which is the supported set-up.

## Settings

```bash
CUSTOM_DOMAINS_ENABLED=true
CUSTOM_DOMAIN_CNAME_TARGET=sites.example.com
```

`CUSTOM_DOMAIN_CNAME_TARGET` is the hostname that companies point their CNAME record at. Create a DNS record for it that leads to your reverse proxy. See [configuration](configuration.md#custom-domains) for what the check looks for.

## Before you turn it on

- **HirePug then answers only on hostnames that it knows**: those of `APP_URL` and `CAREERS_URL`, and verified domains. On any other hostname or IP address, also one that you reached it by before, it answers 404. Only `/api/health` and the domain check below still answer there, and static files: `/assets/…`, `/icon.svg`, `/logo.svg`, `/pug.svg` and `/embed.js`. Those are served before HirePug's own code runs. They are public, and the same on every hostname.
- **HTTPS must already work when a domain becomes verified.** The old addresses redirect to `https://` on the domain from that moment, and HirePug does not check whether it answers there. That moment can be "Check" in the settings, but also the daily check, which nobody is watching. So have Caddy set up before you turn this on. With Cloudflare, add the hostname there as soon as the company adds its domain in HirePug.
- **Your reverse proxy must pass the original `Host` header on.** That header decides which page is shown.
- **Do not expose the domain check more than needed.** It says which hostnames are verified, and only your reverse proxy needs it. The Caddyfile below keeps it off the internet. If HirePug's own port can be reached from outside, close it, for example with `127.0.0.1:3000:3000` under `ports` in `docker-compose.yml`.

## Caddy

With on-demand TLS, Caddy gets a certificate when someone first opens a hostname. Before it does, it asks HirePug whether the hostname is verified:

```
GET /api/internal/domain-check?domain=jobs.acme.com
```

HirePug answers 200 for a verified hostname and 404 for any other. After 100 refused hostnames from one IP address in ten minutes, it answers 429 to further ones. Verified hostnames always get 200.

This is a complete Caddyfile for Caddy 2. Replace the two hostnames with those of `APP_URL` and `CAREERS_URL`, and `localhost:3000` with the address at which Caddy reaches HirePug, such as `app:3000` when it runs in the same Docker network.

```caddy
{
	on_demand_tls {
		# Straight to HirePug, not through a public hostname.
		ask http://localhost:3000/api/internal/domain-check
	}
}

# APP_URL and CAREERS_URL. They have to be here: the domain check says 404 for
# them, so Caddy gets their certificates the usual way. Without CAREERS_URL,
# leave the second one out.
hire.example.com, careers.example.com {
	respond /api/internal/* 404
	reverse_proxy localhost:3000
}

# Every other hostname: the domains of companies.
https:// {
	tls {
		on_demand
	}
	# Also here: a request with another Host header can arrive.
	respond /api/internal/* 404
	reverse_proxy localhost:3000
}
```

Caddy passes the `Host` header on, sets `X-Forwarded-For` and redirects `http://` to `https://` by itself. Ports 80 and 443 must be open. Keep Caddy's data folder when you replace its container, or it asks for every certificate again.

### Try it

You need a hostname whose DNS you can change, here `jobs.acme.com`.

1. Start HirePug with the two settings above, and Caddy with the Caddyfile. Check that `https://hire.example.com` opens HirePug.
2. In HirePug, open Settings, Careers page. Under "Careers domain", add `jobs.acme.com`.
3. At the DNS provider, create the CNAME and the TXT record that HirePug shows. Do not press "Check" yet.
4. Wait until `dig +short jobs.acme.com` lists `CUSTOM_DOMAIN_CNAME_TARGET`. Then run `curl -I https://jobs.acme.com`. It must fail with a TLS error, because the hostname is not verified.
5. In HirePug, press "Check". The status becomes "Verified".
6. Run `curl -I https://jobs.acme.com` again. The first time it can take a few seconds. It must answer 200, with a valid certificate.
7. Open `https://jobs.acme.com` in a browser. Open a job and send an application.
8. Open the old address, `https://careers.example.com/{company}`, or `https://hire.example.com/jobs/{company}` without `CAREERS_URL`. It must lead to `https://jobs.acme.com`.
9. Press "Remove" in HirePug, and reload the page. It now says "Not found", and the old address shows the careers page again. Caddy keeps the certificate until it expires, and then does not renew it.

## Cloudflare for SaaS

If you already use Cloudflare, it can serve the certificates instead, with [Cloudflare for SaaS](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/getting-started/). HirePug does not talk to Cloudflare, so **you have to add each company's hostname there by hand**, and remove it there too.

1. In the zone of `CUSTOM_DOMAIN_CNAME_TARGET`, create a proxied DNS record that leads to your server. On the page "Custom Hostnames", make it the fallback origin.
2. Make `CUSTOM_DOMAIN_CNAME_TARGET` that hostname, or another proxied record that leads to it.
3. As soon as a company has added its domain in HirePug, select "Add Custom Hostname" in Cloudflare and enter it. With HTTP validation, the company needs no records besides the two that HirePug shows.
4. Wait until Cloudflare shows the hostname as active, then press "Check" in HirePug.

Cloudflare passes the company's hostname on in the `Host` header. Nothing asks the domain check in this set-up.

Cloudflare is one more proxy in front of HirePug, so [`TRUSTED_PROXIES`](configuration.md#visitor-addresses) may need to change: `1` when Cloudflare connects straight to HirePug, and `2` with your own reverse proxy in between. That one must then add to the `X-Forwarded-For` header that it gets from Cloudflare. Caddy does so only for the addresses in its [`trusted_proxies`](https://caddyserver.com/docs/caddyfile/options#trusted-proxies).
