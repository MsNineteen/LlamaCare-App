# LlamaCare deployment notes

## Local preview

Use Node.js 22.5 or later:

```sh
npm ci
npm test
npm start
```

The local server serves only `public/` and uses a separate, initially empty
SQLite database at `private/data/llamacare-dev.sqlite`. Keep development data
fictional. The existing SQLite database is retained privately as a migration
source and is not served by the application.

Do not open the HTML files through VS Code Live Server or another static-only
server for registration/login testing; those pages need the `/api/` backend.
Use `npm start` and open the URL printed by the Node server. A non-JSON API
response usually means the page is being served without the Node API or the
Netlify Function redirect. HTTP 405 on a registration/login POST means the
current host is not routing `/api/*` requests to the Node API or Netlify
Function.

Patient registration saves the patient's name, surname, contact number, and
keyed ID/passport hash directly to the configured database, then signs them in.
Login matches name, surname, and ID/passport against the saved record. SMS
verification is currently disabled and can be added later. Existing patient
rows are not cleared or replaced.

This identity-only login is for fictional-data previews only: someone who
knows a patient's name and ID/passport could sign in as them. Do not use real
patient data until an additional authentication method is implemented and
reviewed.

## Netlify preview

1. Create a managed PostgreSQL database specifically for the Netlify deploy
   preview. Do not point a preview at production data.
2. Link this project to Netlify and configure `DATABASE_URL` as a secret for
   deploy previews only. Use the provider's TLS-enabled connection string.
3. From a trusted local shell, set `DATABASE_URL` to that preview database and
   run `npm ci` followed by `npm run db:migrate`.
4. Configure the Netlify site's base directory as the repository root (not
   `public/`), then let `netlify.toml` set the build command, `public/` publish
   directory, `netlify/functions` directory, and `/api/*` rewrite. Deploy and
   verify the build log lists the `api` Function. If `/.netlify/functions/api`
   returns Netlify's generic 404 page, the Function was not deployed; check the
   base directory and redeploy. Verify account flows using fictional patient
   data only.

The schema migration is transactional and records its version in
`schema_migrations`. It creates missing tables and does not delete existing
rows. Migration 002 adds patient surnames, keyed identifier hashes, verified
phone status and a challenge table reserved for future SMS verification. New
patient ID/passport values are not stored in plaintext. Existing accounts are
preserved. The SQLite copy command is separate and dry-run by default:

```sh
npm run db:copy:preview
```

It reports table row counts only. Do not use `npm run db:copy` (which applies
the copy) for a preview: it may transfer real patient information and password
hashes. Any real-data migration requires an approved, access-controlled
destination, a verified backup, and an authorized operator. The source SQLite
file is opened read-only and is never deleted or modified by the copy script.

Migration 003 adds clinic settings, clinician-published appointment slots,
patient bookings and persisted queue entries. It does not seed clinic or
patient data. The appointment selection in WaitMate opens the patient's
account-scoped appointment page; consultation selection continues to the
existing pre-consultation questions. An authorized doctor configures the
single clinic and its South African opening hours. Doctors and nurses publish
availability; patients can book their own slots, while authorized staff can
book for an existing active patient. Appointment check-in is allowed
on the scheduled clinic day from 60 minutes before the slot; arrivals more than
15 minutes after the slot start are routed to the consultation queue. Clinic
staff must configure real clinic details and schedules before patient booking
is available.

## Manual configuration and limitations

- Netlify site linking, the managed PostgreSQL service, preview-scoped
  `DATABASE_URL`, and the deploy preview must be configured by an authorized
  operator; this repository does not contain deployment credentials.
- Configure `LLAMACARE_IDENTIFIER_KEY` as a random secret of at least 32
  characters for local development and Netlify. It protects keyed patient
  ID/passport hashes and must never be committed. SMS is not currently used;
  Twilio setup will be documented when SMS verification is implemented.
- To run the local preview, set the identifier secret in PowerShell before
  starting the server:

  ```powershell
  $env:LLAMACARE_IDENTIFIER_KEY = "<random secret, at least 32 characters>"
  npm start
  ```

- On Netlify, configure `LLAMACARE_IDENTIFIER_KEY` and `DATABASE_URL` as
  private environment variables for the intended deploy context, run the
  migrations, and redeploy. Test only with fictional patient information.
- Patient login currently requires first name, surname, and ID/passport.
  South African identity numbers are validated; ID/passport values are stored
  as keyed hashes. This is not a substitute for identity proofing or secure
  authentication.
- Device fingerprint data is never collected. Biometric sign-in through
  WebAuthn/passkeys is not implemented yet; do not describe it as available.
- Automated clinical triage/notifications are not
  implemented. The staff portal supports clinic scheduling, existing-patient
  assisted booking and a basic waiting queue; it is not a full clinical record
  or patient-management system.
- The staff portal authenticates against pre-provisioned staff accounts; it
  does not support self-registration or selecting an employee role. Staff
  accounts must be provisioned by an authorized administrator.
- The application has not been independently assessed or certified for POPIA
  or HIPAA compliance. Do not use real patient information until the
  deployment, operational controls, and legal requirements have been reviewed.
