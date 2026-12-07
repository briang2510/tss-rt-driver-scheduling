# TSS/RT Appalachia Driver Scheduling — Rev 13

Read START HERE.html before deploying. Upload only deploy contents. Two distinct D1 databases, DB (SWAPP) and NEPA_DB (NEPA), are mandatory. Initialize both with migrations/0001_init.sql. Set all runtime secrets listed in the guide; no real credentials are included in the deploy folder. The regional entry password is required before accessing the separate lead/management sign-ins. Overall has its own secret and read-only API.

For upgrades, preserve and back up the existing scheduling DB as SWAPP if appropriate; add NEPA separately. Run npm test under Node 22+ (simulated D1, not Cloudflare). See guide for limits and acceptance checks.

Rev 7 and later: leads can view both shifts in their own region using the read-only Monthly schedule tab. Daily attendance reporting remains limited to their authorized shift and current date. For Rev 6 upgrades, retain both databases and set OVERALL_PASSWORD privately as requested. No schema change.

Rev 8: update both SWAPP lead secrets, both NEPA lead secrets, and the NEPA management secret to the latest requested values using Cloudflare runtime secrets. Retain the other role passwords and rotate SESSION_SECRET. No credentials are embedded and no schema migration is required.

Rev 9: both regional shift-lead monthly calendars show O counts and a selected-date off-rotation list by shift. No schema migration or password changes from Rev 8.

Rev 10: Overall Appalachia calendar includes O counts in both-regions, SWAPP and NEPA views; daily regional sections show off-rotation counts by shift and names. No database migration or password changes from Rev 9.

Rev 11: original company logos in headers, no motto, plain SWAPP and NEPA links; browser access without individual driver accounts or installation. Regional authentication and all other permissions remain unchanged. No migration required from Rev 10.

Rev 12: confirmed exact supplied logos, text-only regional selection buttons, and added the two-page driver guide with home-screen shortcut instructions. No database migration, credential or scheduling changes from Rev 11.

Account setup guide update: create/select the dedicated Cloudflare account Appalachia-RT-Scheduling before provisioning the Worker and both D1 databases. Worker, repository and database names remain unchanged. See Step 1A in START HERE.html.

Rev 13: verify the live wrangler.jsonc against the supplied preconfigured file, and preserve both database IDs, existing secrets and D1 records. Upload only updated deploy files. No migration needed; truck catalog and effective-dated truck assignment history are added to JSON state. Imported status is unverified until reviewed. Trainer trucks are reserved for dated training assignments; status is separate. Current fleet CSV and counts are snapshots, not historic uptime. See private management guide outside deploy.

Configured for Appalachia-RT-Scheduling: DB = f4e5bc55-9e4f-421a-916b-906a3175ec11; NEPA_DB = 102571dc-969d-4d0b-a501-bc6c1c9938ec. Verify against the live Worker before committing. Do not upload the private management guide.
