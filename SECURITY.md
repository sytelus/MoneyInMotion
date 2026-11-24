# Security

MiM handles bank statements and personal financial corrections. Treat its
statements, snapshots, edits, staging receipts, backups, logs, and config as
sensitive.

## No login, so keep it local

MiM has no authentication. Anyone who can reach its port can read everything,
upload statements, change accounts and rules, and replace data through
restore. By default the server listens only on `127.0.0.1`, so only your own
machine can reach it. Setting `host` in `~/.moneyinmotion/config.json` (for
example `"0.0.0.0"`) exposes it to the network; then keep the port closed in
the firewall on shared networks. If you deploy to a VM ([docs/deployment.md](docs/deployment.md)), keep it on a
private network or VPN, or behind an authenticating HTTPS reverse proxy.
Never expose the port directly to the Internet.

Defense in depth, which does **not** establish identity (this is the one list
of these measures; [docs/api.md](docs/api.md) has the exact rules):

- Helmet security headers, and the site and API on one origin;
- `Cache-Control: no-store` on API responses;
- browser changes with a foreign `Origin`, or same-site or cross-site Fetch
  Metadata, rejected before their bodies are read;
- bounded JSON and upload sizes, and Zod validation of every request;
- path containment, and no symlinks followed below account folders; and
- generic messages for unexpected errors in production.

## Data handling rules

- Never commit statements, snapshots, edits, staging batches, private config,
  or screenshots with financial values. Reduce failures to sanitized fixtures.
- Don't log request bodies, uploaded contents, or corrected values. Error
  messages go to the server's console as they are, and a filesystem error
  can name a file's full path, so treat the console output as private too.
- Backups are **unencrypted** ZIPs in the server user's home folder. Keep an
  encrypted copy on another device. Restore only archives you trust: the
  checksums detect damage, not tampering.
- Run only one MiM process per data folder, and keep sync tools from writing
  into it while MiM is running.
- On Windows, file permission bits don't apply. A data folder directly under a
  drive root (for example `E:\data`) inherits that drive's permissions, which
  often let every local user read it. Restrict the folder's permissions to your
  account if others use the machine.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting for this repository. Don't open a
public issue with exploit details or any real financial data.
