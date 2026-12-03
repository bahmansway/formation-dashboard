# Formation Desk

Dashboard for the company formation service (1st Formations, Privacy package).

- **Orders** — every client, status, 1st Formations order ref, company number
- **Client form** — `/apply` (Azerbaijani + English), arrives as a "New" order
- **Cost & Profit** — price and cost per company (cost defaults to £121.59), monthly totals
- **Chrome filler** — Settings → download, load unpacked. Fills 1st Formations pages from an order. Never types passwords or card numbers, never clicks Pay/Submit.

Env vars: `DATABASE_URL`, `ADMIN_PASSWORD`, `API_KEY`, `PORT`.
