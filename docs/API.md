# API tokens

A token lets a script use the portal's API as you, without your password.

## Create one

1. Open **Profile** from the user menu and find **API tokens**.
2. Give the token a name, pick its permissions and how long it lasts (a year at most).
3. Copy it. It is shown only once: the portal keeps a hash, not the token.

Send it in the `Authorization` header:

```bash
curl -H "Authorization: Bearer $QHPC_TOKEN" \
  "https://portal.example.org/api/manager/jobs?action=list"
```

Keep a token like a password. Don't commit it, and give it only the
permissions the script needs.

## Permissions

| Scope | Requests |
| --- | --- |
| `jobs:read` | `GET /api/manager/jobs?action=list`, `info`, `full` or `files` (scheduler view) |
| | `GET /api/jobs?action=list`, `info` or `residuals` (your portal job records) |
| | `GET /api/jobs/<jobId>/output/stream` (server-sent events) |
| | `GET /api/manager/queues` |
| `jobs:submit` | `POST /api/manager/submit` |
| `jobs:manage` | `GET /api/manager/jobs?action=cancel`, `hold` or `release` with `&jobId=<jobId>` |

Every other request refuses tokens, including the admin pages, the file manager
and token management itself.

`jobs:submit` runs code on the cluster as you. A job can read and change your
files, whatever other permissions the token has.

`action=list` on `/api/manager/jobs` returns the whole queue, like
**All cluster jobs** in the portal.

## Errors

| Status | Meaning |
| --- | --- |
| 401 | The token is unknown, expired or revoked, or the account can't use the portal |
| 403 | The token doesn't have the scope, or the request doesn't take tokens |

## How access ends

- **Revoke** on the profile page works from the next request.
- Deactivating the user in **Admin → Users** stops all of their tokens.
  Reactivating the user makes them work again.
- A user who no longer has a system account is refused.
- An output stream that is already open keeps going until the job ends.

Changing the password, or locking or expiring the system account, does **not**
stop a token, because token requests don't go through PAM. Deactivate the user in
the portal too.

The system account is looked up on every request. Accounts with uid 0 can't use
tokens, and a token never has admin rights, even when its owner is an admin.
Creating and revoking tokens is written to the audit log.
