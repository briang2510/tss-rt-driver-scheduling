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

## RT Driver Audit · Samsara Data Library

Open **Management → RT Driver Audit** in the correct region. The existing regional management session controls access. Choosing a name from the management roster records the claimed reviewer and job title. The selection cannot authenticate that individual.

1. Select a reviewer. In **Trip History**, choose the fleet CSV or XLSX exports for this region. Use **Save uploads to library**. You can save the trips before adding any ELDs.
2. Add individual or multiple **Hours of Service** exports with the same button. A combined file needs a driver on each status record or a driver overview preceding that driver's records. Use Samsara’s detailed Hours of Service export with Date, Driver, Start Time, End Time and Status. Trip History needs Driver, Asset, Start Time, End Time and End Location. Include the following day for overnight shifts. On the fall clock change, use explicit EST or EDT where available. Trip History can resolve a repeated hour using Duration (minutes), allowing a one-minute difference for rounded timestamps. When both hours fit, the importer requires a trip spanning the clock change on the same truck with the same driver and an adjoining stop that rules out one of the two times. It labels inferred times for review. Unresolved times and nonexistent spring times still stop the import.
3. Select inclusive Eastern shift start dates and click **Check fleet readiness**. Expand a count for dates. The check uses the selected saved files, the roster anchor, rotation history, overrides, leave and approved time off. It separates incomplete shifts, rest statuses, ELD gaps and missing attributed trips. It does not establish attendance, paid hours or intent. Check unmatched names, truck handoffs and supporting records.
4. Choose a driver, day shift, night shift or both shifts. Confirm the exact shop name. Expand the saved file list to adjust selections, search or download originals. All saves are selected by default on page load. Exclude superseded versions as needed. Search only changes the visible rows. **Run audit with saved records** includes selected exports near the period plus files still in the upload fields. **Run one-time audit** uses only the upload fields. **Clear setup** leaves saved originals and audit history in place.
5. Review the schedule and interval evidence. Choose a **Print layout** and select **Report preview**. Page through the draft, then **Close preview**. Preview again after any changes. Use **Finalize and save** to file the report. Only saved reports offer **Print / Save PDF**. Use Letter paper in portrait orientation and turn off browser headers and footers.

### Automatically save a review for Chad Kerns

Both Run buttons save the audit to shared regional history as soon as a valid run completes for any reviewer other than Chad Kerns. Wait for **Draft saved for Chad Kerns**. Use **Retry save** after a connection error. Applied decisions, interval reviews and valid layout or threshold changes update the same draft. Text still being edited is excluded. Chad’s own new runs retain manual filing.

Open **Chad’s review queue** to see drivers waiting for review. The button counts distinct audits, so one group audit counts once. Choose a name, then **Open audit**. A draft can be previewed immediately. Under **Continue review as**, the preparer or Chad can select their name and click **Continue review** without re-uploading exports. The draft keeps the computed shift evidence and source references. Only uploads explicitly saved in the library retain the original files.

**Finalize and save** files the same audit after preview and the required decisions. The original preparer and the person filing the audit are recorded separately. Drafts cannot be printed or signed off. If the schedule changes, the saved draft stays available for review and a fresh run is needed before filing. If another reviewer edits the draft, reopen the latest copy before applying more changes.

### Find a filed report

Select **Driver history** or expand **Audit history by driver** at the bottom. Filter by name or pending review and select the driver to see their filings. **Back to drivers** returns to the same filters. **Report preview** shows the latest saved version without opening the editor. Shift and group reports still include all drivers in the original filing.

Use **Open audit** to see the version list, enter a correction or record Chad Kerns’ attendance review. Older versions are labeled as historical copies. If another manager saves a revision while the preview is open, reopen the audit before printing. New uploads do not rewrite filed audits.

**Storage and deployment.** Keep both configured D1 databases and all existing secrets. The Worker expects the private R2 binding `AUDIT_FILES`. The config uses automatic provisioning. Confirm that R2 is enabled and the deployment has permission to provision or bind the bucket. Keep public bucket access off. When configuring an existing bucket, use the original dedicated bucket on every deployment. A new empty bucket cannot recover previous originals. The Worker creates `rt_sources` in each regional D1 database on first use. No scheduling migration is needed.

Originals are stored under regional prefixes with SHA-256 identifiers. The readiness index records ELD intervals and compact trip presence for 5-to-5 shift checks. Audits download and verify originals before using full timestamps. Matching is by normalized driver name across trucks. Review duplicate names and missing assignments. Equal file contents are skipped, equal parsed rows count once, and changed uploads are stored separately. A retry can complete an interrupted save. Only files explicitly saved are retained as originals. Filed audits retain evidence, decisions and source fingerprints even for one-time uploads. No automatic deletion is configured. Apply the organization's access, retention and backup procedures to both D1 and R2.

Use exports up to 64 MiB per file. Split very large files by month if the parser or index limit is reached. XLSX also has an expanded worksheet limit of 96 MB. Large filed reports may need shorter audit periods. Test with synthetic files first in each region. Check that original download, reload, audit preview, print and history work, and that drivers and shift leads cannot access the library.
