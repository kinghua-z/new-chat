# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in NewChat, please **do not** open a
public GitHub issue. Instead, report it via GitHub's
[private vulnerability reporting](https://github.com/kinghua-z/NewChat/security/advisories/new).

We will respond within 48 hours and work with you to understand and address the
issue promptly.

## Supported Versions

| Version | Supported          |
|---------|--------------------|
| latest  | :white_check_mark: |

## Security Best Practices

When deploying NewChat:

1. **JWT Secret**: Always set `JWT_SECRET` to a long, random string in
   production. The default value is for development only.
2. **HTTPS**: Always run behind a reverse proxy (nginx, Caddy) with TLS
   termination in production.
3. **Database**: Use strong passwords and restrict network access to the MySQL
   instance.
4. **Trust Proxy**: Set `TRUST_PROXY=true` only when behind a trusted reverse
   proxy, otherwise clients could spoof IP addresses.
5. **Rate Limiting**: Configure rate limits appropriate for your deployment
   scale.