# Putting the Node backend on cPanel

The website stays where it is. Only the backend moves, and the Python one on
Render keeps running until you are satisfied, so you can switch back at any time.
Both use the same database.

## What the host needs to provide

1. **Setup Node.js App** in cPanel, with Node 18 or newer.
2. **Outgoing connections to your database.** Many shared hosts block them. Step 6
   tests this; if it fails, ask the host to allow the database's address and port.
3. A **subdomain** for the backend, such as `api.yourdomain.com`, with SSL (https).
   Use a subdomain rather than a folder such as `yourdomain.com/api`.

## Steps

1. Create the subdomain.
2. Upload the contents of `backend-node` to a folder outside `public_html`, for
   example `printex-api`. Leave out `node_modules`, `.env`, `media`, `.data` and
   `test`.
3. In **Setup Node.js App**, choose **Create Application**:
   - Node.js version: 18 or newer
   - Application mode: Production
   - Application root: `printex-api`
   - Application URL: the subdomain
   - Application startup file: `app.js`
4. Add the **Environment variables**. `.env.example` lists them all. Copy the
   values from the current backend (Render → Environment). At least:
   `DATABASE_URL`, `JWT_SECRET`, `APP_ENV=production`, `ALLOWED_ORIGINS`.
   If Render has the `R2_…` values, copy them too, or old photos stay where they
   are but new ones are saved on this server instead.
5. Click **Run NPM Install**.
6. Under **Run JS script**, run `check`. Fix any `FAIL` line.
7. Click **Restart**, then open `https://api.yourdomain.com/health`. It should
   show `"status":"ok"`.
8. In **Vercel → Settings → Environment Variables** set both, then redeploy:
   - `NEXT_PUBLIC_API_URL` = `https://api.yourdomain.com/api/v1`
   - `BACKEND_INTERNAL_URL` = `https://api.yourdomain.com`
9. Sign in on the website and try: the parts list, adding stock, a proforma PDF,
   the payroll export and a photo upload.

To go back, restore the two Vercel values and redeploy.

If M-Pesa or card payments are ever switched on, also update their callback
addresses to the new subdomain.

## When something is wrong

- The app's log is the "Passenger log file" shown in Setup Node.js App.
- `503 … database connection problem`: wrong `DATABASE_URL`, or the host blocks
  the connection.
- The website says it cannot reach the server: check `ALLOWED_ORIGINS` is exactly
  the website's address (https, no trailing slash).
- Photos uploaded to this server are in `media/` inside the app folder. Include
  it in your backups, and don't delete it when uploading a new version.

## Updating later

Upload the changed files (not `node_modules` or `media`), run NPM Install if
`package.json` changed, and click Restart. A new database migration must be in
`backend-node/migrations/`; it runs when the app starts.
