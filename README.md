# LocDat

Site contamination field data collection PWA.

## Running locally

**LocDat cannot be opened by double-clicking index.html.** Chrome blocks IndexedDB (the local data store) when HTML files are loaded directly from disk. Use a local web server instead.

### Quickest option

- **Windows:** double-click `start-windows.bat`
- **Mac / Linux:** `./start-unix.sh`

Both require Python 3. They start a local server on port 8765 and open your default browser at `http://localhost:8765`.

### Manual option

```bash
cd locdat
python3 -m http.server 8000
```

Then open `http://localhost:8000` in Chrome.

## Deploying to Android phone

1. Upload the entire `locdat` folder to a static web host — **GitHub Pages** (free), **Netlify Drop**, or **Cloudflare Pages**.
2. On your phone, open the hosted URL in Chrome.
3. Tap the ⋮ menu → **Add to home screen**. LocDat installs as a standalone app icon.
4. Launch from the home screen. GPS, camera and local storage all work.

> **Provisioning matters.** Install and open LocDat **in the office, with network**, before mobilising. First load requires internet to fetch the map/spreadsheet libraries. Installing to the home screen also makes Android far more likely to grant persistent storage.

## Data

All data lives in the browser's IndexedDB. It persists across app restarts and survives browser close, but **is tied to the specific browser on the specific device**.

### Backup / Restore (v0.5.6)

**Home → Backup / Restore.**

| Button | Contents | When |
|---|---|---|
| **Backup Data** | Everything except photos | Several times a day |
| **Full Backup** | Everything including photos | End of every field day |
| **Restore from Backup File** | Replaces *everything* on the device, including settings | Recovery, or moving to another device |

When the backup is ready, choose where it goes:

- **Choose folder…** opens the Android "save as" screen (needs Chrome 132 or later). Whether OneDrive is offered there depends on the device and has not been tested. The app checks the saved file is the right size.
- **Save to Downloads** always works. Upload the file with the OneDrive app afterwards.

Backups are ordinary zip files. **They are not encrypted** and contain all projects on the device.

Restore checks the whole file first and writes it in one step. If the file is damaged or the restore fails, existing data is left as it was. Current data is backed up to Downloads before it is replaced.

### Storage warning banner

LocDat asks the browser to protect its data from automatic clean-up. If that is refused, a red banner stays on screen: *"This device may delete your data — export at the end of every day."* Installing LocDat to the home screen may help.

## Export

**Export Data** on the home screen produces:

- A single **Excel workbook (.xlsx)** with one sheet per data category — Project, Locations, Soil Boreholes, Soil Lithology, Samples, Field Measurements, GW Well Gauges, GW Well Construction, Groundwater Purge Details, Surface Water Conditions, Water Parameters, COC Batches, COC QC Samples, Daily Field Notes, Custom. Column headings are ESDAT-aligned where applicable.
- **Field COC (.pdf)**: a printable sample list for one COC batch, exported from the COC Batch screen. See *Field COC* below.
- **Field Borelogs (.pdf)**: a printable A4 summary of each selected soil bore. See *Field Borelog* below.
- **Field Sampling Records (.pdf)**: a printable A4 record of each groundwater or surface water sampling event. See *Field Sampling Records* below.
- A single **photos zip (.zip)** containing every selected photo. Filenames embed the date/time and source (location, sample, borehole) for traceability.

**Export is not a backup** — it is a one-way extract and cannot be loaded back into the app. Use Backup / Restore for recovery.

## Coordinates

Coordinates are recorded as latitude/longitude and projected to **MGA (GDA2020)**.

The **MGA zone is a project setting**, set from the first location captured and editable in Edit Project. LocDat warns if a location falls outside the project's zone. The export gives the zone each row's easting and northing are actually in.

Changing the zone recalculates GPS and map coordinates. **Manually entered coordinates are never changed**; LocDat lists them so you can check them.

| Zone | Longitude | Covers (indicative) |
|---|---|---|
| 52 | 126–132°E | Far west SA / WA border |
| 53 | 132–138°E | Ceduna, Whyalla, Port Lincoln, Yorke Peninsula |
| 54 | 138–144°E | Adelaide, Mt Gambier, western Victoria |

> **Datum note:** device GNSS reports WGS84/ITRF. LocDat projects those coordinates onto the GDA2020 grid without applying a datum transformation. The difference is of the order of tenths of a metre — well inside handset GPS accuracy (typically ±3–10 m) — but the exported `GDA2020` label reflects the projection, not a transformation. Do not use LocDat coordinates where survey-grade accuracy is required.

## Deleting data

Deleting a **project** or **location** requires typing its ID. Deleting a **soil bore** requires a confirmation. In all three cases a full backup (including photos) goes to `Downloads` first, and LocDat asks you to check it before deleting. **If the backup cannot be created, nothing is deleted.**

Deleting single records (a sample, lithology layer or COC batch) does not create a backup.

## Internet requirements

- **First load of the app** requires internet (to fetch Leaflet, proj4, SheetJS and JSZip from CDN). After that, the service worker caches them.
- **The satellite map tiles always require internet** — they are loaded fresh from Esri World Imagery each time you view a location.
- Everything else — data entry, photos, GPS, export and backup — works fully offline.

## Duplicates in the export

`Parent_Sample_ID` uses the link stored when a duplicate is created. Duplicates made before v0.5.6, or typed in by hand, are matched on depth and date/time. If there is not exactly one match the cell is left blank and LocDat lists the sample.

## Copy Borelog (v0.6)

**Soil Bore → Copy Borelog** fills an empty bore from a borelog at another location in the same project. It copies drill date, driller, method, logger, total depth, notes and all lithology layers. PID, samples, well construction and photos are not copied. The button is only shown while the bore has no data.

Copied bores and layers show "Copied from…" on screen and in the `Copied_From` column (last column) of the *Soil Boreholes* and *Soil Lithology* sheets. The note stays if the layer is edited afterwards.

## Water parameter variance (v0.6)

The last row of the Water Parameters table compares the last two readings of each parameter: EC within 3%, pH 0.05, DO 10%, redox 10 mV, temperature 0.5 °C. Limits are inclusive. EC and DO are (latest − previous) ÷ previous. A dash means there are not two comparable readings from the same day. Variance is not exported.

## Well construction (v0.6.1)

**GW Well Construction** records surface completion (Gatic or Standpipe), casing diameter in mm and casing material (PVC, Steel or Other). They export as `Surface_Completion`, `Casing_Diameter_mm` and `Casing_Material`, the last three columns of the *GW Well Construction* sheet. A material typed under Other exports as `Other: <text>`.

**Log / Sample Borehole** and **GW Well Construction** on the Soil Bore screen save any edits before opening.

## Field Borelog (v0.6.2)

**Export Data → Export Field Borelogs (PDF)**, then tick the bores. One bore saves as a PDF; two or more save as a zip with one PDF per bore. It works offline.

Each A4 page shows project, location, bore and well details, then depth, lithology, PID, samples and GW well drawn to scale. The export date and time are in the footer. It is a field record for initial review, not a final borelog.

- The scale is chosen so the whole bore fits on one page where the text stays readable. The Scale and Interval settings on the Borehole Overview are not used.
- A line joins text to its true depth when the text has had to move. Very long notes continue on a Notes page.
- Lithology includes consistency, plasticity, odour, staining and layer notes, which the on-screen overview leaves out.
- The well column shows annulus fill and screen side by side. Casing is not drawn because no casing depths are recorded.
- Characters outside the Western European set, such as emoji, print as `?`.

`borelog.js` builds the PDF. `jspdf.umd.min.js` is jsPDF 4.2.1 (MIT licence), unmodified and stored in the app folder. **Both must be uploaded with the other files.**

## Field COC (v0.6.3)

**COC Batch → Export Field COC (PDF)** makes an A4 chain of custody to print and send with the samples. It works offline, before or after the batch is marked as sent. Any edits on the batch screen are saved first.

It lists every field and QC sample in the batch (ID, date, matrix, containers) with the project number, laboratory, dispatch date, dispatch company and contact details. It does not list the analysis; the Comments box reads "Analysis request to be emailed."

- **COC completed by**, **Dispatch signature**, **Dispatch signed date** and the lab receipt boxes are blank for handwriting.
- **Results to** lists the two results emails and the contact email.
- Before the PDF is made, LocDat lists anything missing: batch details, sample dates, containers, repeated IDs, or an inter-lab duplicate in a Primary lab batch. You can go back or export anyway.
- If any sample has no containers entered, the container total is left blank.
- Batch notes are not printed.
- **COC Version** is typed on the batch and starts at 1. Change it by hand if a revised form is issued.

**Container quantities.** Tap a container type, then − / + to set how many. Samples saved before v0.6.3 have no quantities; the Field COC counts them as 1 of each type and says so.

**QC matrix.** Rinses and trip blanks start as Water, trip spikes start blank. Change it on the QC sample.

New Excel columns, all last on their sheets: `Container_Quantities` (*Samples*), `Sample_Matrix` and `Container_Quantities` (*COC QC Samples*), `COC_Version` (*COC Batches*). The existing `Containers` columns are unchanged.

**Dates fixed.** Before v0.6.3, a COC batch or daily field note created before 9:30 AM (10:30 AM in daylight saving) was given the previous day's date. Check the dates on earlier ones.

`coc.js` builds the PDF. **It must be uploaded with the other files.**

## Groundwater Purging (v0.6.4)

*Water Parameters* is now two attribute groups:

- **Groundwater Purging**: one dated purge event per visit, with bore, weather and purging details, its own readings and its own running total.
- **Surface water parameters**: the previous Water Parameters screen, unchanged apart from the name.

**Target purge volume (L)** = [(H × π × r²) + 0.2 (h × π × (R² − r²))] × 1000 × well volumes

| Symbol | Meaning | Source |
|---|---|---|
| H | Water column (m) | Depth to base − depth to groundwater |
| r, R | Casing and bore radius (m) | Half the diameters entered. Defaults 0.05 m and 0.15 m |
| h | Saturated filter pack (m) | Sand interval in GW Well Construction below the water level, or typed in |
| | Well volumes | 1, 2 or 3. Default 1 |

- **Check the bore hole diameter.** It is always the 0.15 m default until changed; it is not in the construction record. Casing diameter comes from the construction record if there is one.
- Construction depths are taken as metres below ground. **Casing stick-up** converts them to top of casing: positive above ground, negative below. Blank is taken as 0.
- With no filter pack thickness the target is labelled casing only.
- The target is rounded to 0.1 L. The running total is red below it and green once it is reached.
- **Volume Since Last Reading** is the amount removed since the previous reading. LocDat adds these up.
- If LNAPL is entered its thickness is shown. No density correction is made.
- For a micro-purge pump, parameter stabilisation governs and the target is a guide.
- Depths are filled from a well gauge taken the same day, read as mBTOC. The gauge record is not changed.
- Tapping + Add Reading, a reading or Collect Sample saves the details first.
- The target uses the current construction record. If that is edited later, the target changes on screen and in the export.

**Readings from earlier versions** are sorted once, when v0.6.4 first opens or an older backup is restored. They become groundwater if the location has a well gauge or well construction record, otherwise surface water. Groundwater readings go into one purge event per day with its details blank. Use **Move readings…** under the table to correct any.

**Export.** *Groundwater Purge Details* is a new sheet with one row per purge event. *Water Parameters* holds groundwater and surface water readings together, with three new last columns: `Water_Type`, `Purge_Event` and `Cumulative_Volume_L`. Readings now follow the export tick boxes; before v0.6.4 they were exported even if unticked.

Deleting a purge event also deletes its readings. A full backup goes to `Downloads` first.

**The database changes in this version.** After a device has opened v0.6.4 it cannot go back to v0.6.3, and v0.6.4 backups cannot be restored into v0.6.3. Take a Full Backup before updating.

`purge.js` holds this feature. **It must be uploaded with the other files.**

## Field Sampling Records (v0.6.5)

**Export Data → Export Field Sampling Records (PDF)**, then tick the records. One saves as a PDF; two or more save as a zip with one PDF per record. It works offline.

- **Groundwater**: one record per purge event, with well information, weather, purging, water parameters and samples.
- **Surface water**: one record per location per sampling day, with weather, water parameters and samples.

Each record is one A4 page where it fits. The text is tightened slightly if needed; a longer record carries on to more pages at normal text size. Blank fields print as "Not recorded".

**How samples are matched.** A water sample does not store which event it belongs to, so LocDat uses dates:

1. The event on the same day.
2. Otherwise a purge event up to 3 days before the sample.
3. Otherwise the sample gets a record of its own: groundwater if the location has a purge event, well gauge or well construction, else surface water.

Duplicates are listed under their primary sample. If groundwater and surface water were both recorded at one location on one day, the samples print on both records with a note to check them. Check sample dates: a wrong date can put a sample on the wrong record.

- A sample depth of 0 to 0 is the default, so it prints as a dash.
- Rinses and trip blanks added to a COC batch are not tied to a location and are not listed.
- Depths come from the purge event, or from a same-day well gauge if the event has none.

**Pump depth (m)** is next to Method on Groundwater Purging. It exports as `Pump_Depth_m`, the last column of *Groundwater Purge Details*.

**Surface water weather and sampler** are entered at the top of *Surface water parameters*, once per location per day. The screen opens on today; change the date for an earlier day. They export on a new *Surface Water Conditions* sheet.

**The database changes in this version.** After a device has opened v0.6.5 it cannot go back to v0.6.4, and v0.6.5 backups cannot be restored into v0.6.4. Take a Full Backup before updating.

`records.js` holds this feature. **It must be uploaded with the other files.**

## COC dispatch company (v0.6.6)

Each COC batch now has a **Dispatch Company Name** and **Dispatch Company Address**, under *Dispatch Contact*. Both print on the first page of the Field COC.

- **Defaults** are in **Configure → COC Dispatch Defaults**. They start as Land & Water Consulting Pty Ltd, Suite 3, 4-8 Goodwood Road, WAYVILLE, SA, 5034, including on devices already set up. Changing them affects new batches only.
- **Batches made before v0.6.6** have no company details. Open the batch and tap **Fill company details from defaults**; it fills blank fields only. A batch marked as sent must be unlocked first.
- If either is blank, LocDat says so before the PDF is made.
- The contact labels on the form no longer say "LWC".

New Excel columns, last on *COC Batches*: `Dispatch_Company_Name` and `Dispatch_Company_Address`.

The database version has not changed, and no files were added.

## Known limitations (v0.6.6)

- The password is in a public gist and is checked on the device. **It is not security.** Use dummy data until LocDat is behind the LWC M365 login.
- The operator name is one setting per device, so it is unreliable on shared devices.
- Before v0.6, a reading of 0 was saved as blank. Those zeros cannot be recovered.
- Soil bore IDs are numbered per device. Two tablets on one project can both create the same ID.
- No checks on depth order, overlapping layers or repeated sample IDs.
- Photos are not compressed. A full backup is built in memory and may fail with many photos.
- `Standing_Water_Level_m` in the export is a copy of depth to water, not a reduced level.
- `Gauged By` is recorded but not exported.
