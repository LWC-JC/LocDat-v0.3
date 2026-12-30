// ===== LocDat configuration (from Configuration.xlsx) =====
const APP_VERSION = '0.6.6';
const APP_STAGE = 'Beta';

// ---------------------------------------------------------------------------
// TEMPORARY AUTHENTICATION — public gist, testing only.
// This is NOT access control: the password is publicly readable and validated
// client-side. Remove once LocDat is hosted behind the LWC Entra ID gate.
// See: LocDat_M365_Auth_Hosting_Guide.md
// ---------------------------------------------------------------------------
const AUTH_CONFIG_URL = 'https://gist.githubusercontent.com/LWC-JC/5d9ec7b11578ed9007c22dfa5a54c508/raw/locdat-auth.json';
const AUTH_CACHE_DAYS = 7;

// ---------------------------------------------------------------------------
// Coordinate reference system  (v0.5.6)
// MGA (Map Grid of Australia) zone n spans longitude (6n - 186)°E to (6n - 180)°E.
//   Zone 52 = 126–132°E   Zone 53 = 132–138°E   Zone 54 = 138–144°E
// South Australia spans zones 52, 53 and 54, so the zone must not be hardcoded.
// The zone is stored on the PROJECT and auto-suggested from the first captured
// location's longitude, so a single dataset uses one consistent grid.
//
// NOTE ON DATUM: device GNSS reports WGS84/ITRF. LocDat projects those coordinates
// onto the GDA2020 grid without applying a datum transformation. The resulting
// difference is on the order of tenths of a metre (Australian plate motion since
// epoch 2020.0) — well inside handset GPS accuracy of roughly ±3–10 m, but be aware
// the exported "GDA2020" label is a projection, not a transformation.
// ---------------------------------------------------------------------------
const MGA_ZONES = [49, 50, 51, 52, 53, 54, 55, 56];
const DEFAULT_MGA_ZONE = 54;     // Adelaide / eastern SA
const COORD_DATUM = 'GDA2020';

const LITH_CONFIG = {
  majorConstituents: ['CLAY', 'SILT', 'SAND', 'GRAVEL', 'COBBLE'],
  minorConstituents: ['', 'Clayey', 'Silty', 'Sandy', 'Gravelly', 'Cobbled'],
  grainSize: ['', 'Fine', 'Fine-medium', 'Medium', 'Medium-course', 'Course'],
  plasticity: ['', 'Non-plastic', 'Low', 'Low-medium', 'Medium', 'Medium-high', 'High'],
  primaryColour:   ['', 'Brown', 'Red', 'Orange', 'Yellow', 'White', 'Black', 'Grey', 'Green'],
  combination: ['', '-', 'Mottled'],
  secondaryColour: ['', 'Brown', 'Red', 'Orange', 'Yellow', 'White', 'Black', 'Grey', 'Green'],
  colourShade: ['', 'Light', 'Dark'],
  moisture: ['', 'Dry', 'dry-moist', 'Moist', 'Moist-wet', 'Wet'],
  consistencyCohesive: ['', 'Very soft', 'Soft', 'Firm', 'Stiff', 'Very stiff', 'Hard'],
  consistencyNonCohesive: ['', 'Very loose', 'Loose', 'Medium dense', 'Dense', 'Very Dense'],
  grading: ['', 'Well', 'Poorly', 'Gap', 'Uniform'],
  particleShape: ['', 'Rounded', 'Sub-rounded', 'Sub-angular', 'Angular'],
  inclusions: ['', 'Brick fragments', 'Asphalt fragments', 'Concrete fragments', 'Ash', 'Slag', 'Black speck inclusions', 'potentially asbestos cement sheeting', 'Metal fragments', 'Glass fragments', 'Timber fragments', 'Plastic fragments', 'Wood fragments'],
  inclusionAmount: ['', 'Trace', 'With'],
  odour:   ['', 'Hydrocarbon', 'Organic', 'Sulfur', 'Chemical', 'Other', 'No odour'],
  staining: ['', 'Dark', 'Light']
};

const SAMPLE_TYPES    = ['Normal', 'Field_D', 'Interlab_D', 'Rinse', 'Trip Blank'];
const SAMPLE_MATRIX   = ['Soil', 'Water', 'Gas', 'Other'];
const SAMPLE_CONTAINERS = ['Jar', 'Clear vial', 'Amber bottle', 'PFAS-free', 'Bag'];
const SAMPLE_METHODS_SOIL  = ['', 'Grab Sample', 'Core Sample', 'Auger cutting sample', 'Other'];
const SAMPLE_METHODS_GW    = ['', 'Micro-purge pump', 'Peristaltic pump', 'Bailer', 'Other'];
const SAMPLE_METHODS_SV    = ['', 'Summa canister', 'Radiello', 'Waterloo', 'Other'];
const SAMPLE_METHODS_OTHER = SAMPLE_METHODS_SOIL;
const SAMPLE_METHODS = SAMPLE_METHODS_SOIL; // legacy fallback

const COC_LAB_ROLES   = ['Primary', 'Secondary'];
const COC_QC_TYPES    = ['RINSE', 'TB', 'TS'];
const COC_QC_LABELS   = { RINSE: 'Equipment Rinse', TB: 'Trip Blank', TS: 'Trip Spike' };

const WP_EC_UNITS      = ['μS/cm', 'mS/cm'];
const WP_DO_UNITS      = ['ppm', '%'];
const WP_ODOUR         = ['', 'Hydrocarbon', 'Organic', 'Sweet', 'Other'];
const WP_SHEEN         = ['No', 'Yes'];
const WP_TURBIDITY     = ['Clear', 'Slight', 'Moderate', 'High'];
const WP_COLOUR        = ['', 'Brown', 'Grey', 'Black', 'Other'];
const WP_ABSTRACTION   = ['', 'Bailer', 'Pump', 'Surge block', 'Other'];

// Groundwater purging (v0.6.4)
const PURGE_METHODS    = ['Micro-purge pump', 'Peristaltic pump', 'Other pump', 'Bailer', 'Other'];
const PURGE_COVER      = ['Standpipe', 'Gatic', 'Other'];
const PURGE_YES_NO     = ['Yes', 'No'];
const PURGE_WIND_SPEED = ['Low', 'Moderate', 'High'];
const PURGE_WIND_DIR   = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const PURGE_DEFAULT_CASING_M = 0.05;
const PURGE_DEFAULT_BORE_M   = 0.15;
const PURGE_FILTER_POROSITY  = 0.2;   // drainable fraction of the filter pack in the target volume

// Well construction (v0.6.1)
const WC_SURFACE_COMPLETION = ['Gatic', 'Standpipe'];
const WC_CASING_MATERIAL    = ['PVC', 'Steel', 'Other'];
const WC_CASING_DIAMETERS   = [50, 100];   // mm, quick buttons; any other size can be typed

const MEASUREMENT_CONFIG = {
  types: ['', 'PID', 'RemScan'],
  units: ['', 'ppm', 'mg/kg']
};

const MAX_PERSONNEL = 10;   // initials buttons shown beside Logger, Sampler, Gauged By and Person

// Water parameter stabilisation limits (v0.6): variance between the last two readings.
// Limits are inclusive. pct = (latest - previous) / previous; abs = latest - previous.
const WP_VARIANCE_LIMITS = {
  pH:              { mode: 'abs', limit: 0.05, unit: '',    label: 'pH 0.05' },
  ec:              { mode: 'pct', limit: 3,    unit: '%',   label: 'EC 3%' },
  redox:           { mode: 'abs', limit: 10,   unit: ' mV', dp: 1, label: 'redox 10 mV' },
  temperature:     { mode: 'abs', limit: 0.5,  unit: ' °C', label: 'temperature 0.5 °C' },
  dissolvedOxygen: { mode: 'pct', limit: 10,   unit: '%',   label: 'DO 10%' }
};

// Default settings
const DEFAULT_SETTINGS = {
  userName: '',
  personnel: [],
  autoIds: {
    locationPrefix:       'Loc-',
    soilBorePrefix:       'SB',
    soilBoreSamplePrefix: '[SoilBoreId]_[from]-[to]',
    soilSamplePrefix:     'SS',
    gwSamplePrefix:       'GW',
    svSamplePrefix:       'SV',
    otherSamplePrefix:    'OS'
  },
  cocDefaults: {
    dispatchCompanyName:    'Land & Water Consulting Pty Ltd',
    dispatchCompanyAddress: 'Suite 3, 4-8 Goodwood Road, WAYVILLE, SA, 5034',
    dispatchContactName:  '',
    dispatchContactPhone: '',
    dispatchContactEmail: '',
    resultsEmail1:        '',
    resultsEmail2:        ''
  },
  customAttrGroup: {
    name: 'CUSTOM1',
    attr1Name: '', attr1Units: '',
    attr2Name: '', attr2Units: '',
    attr3Name: '', attr3Units: ''
  }
};

const FILL_NATURAL_OPTIONS = ['', 'Fill', 'Natural', 'Re-worked Natural'];

// Attribute group types that can be added to a Location
const ATTR_GROUPS = [
  { key: 'soilBorehole',     name: 'Soil Bore',                multi: true },
  { key: 'soilSample',       name: 'Soil Sample',              multi: true },
  { key: 'gwSample',         name: 'Water Sample',             multi: true },
  { key: 'svSample',         name: 'Soil Vapour Sample',       multi: true },
  { key: 'otherSample',      name: 'Other Sample',             multi: true },
  { key: 'gwWellGauge',      name: 'Groundwater Well Gauge',   multi: true },
  { key: 'gwPurge',          name: 'Groundwater Purging',      multi: true },
  { key: 'waterParams',      name: 'Surface water parameters', multi: false },
  { key: 'fieldMeasurement', name: 'Field Measurement',        multi: true },
  { key: 'custom1',          name: 'Custom 1',                 multi: true }
];
