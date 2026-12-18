// The source of the published JSON Schemas (draft 2020-12) in schemas/*.schema.json. Steps and locators are shared
// definitions. `node src/schema-defs.mjs --write` regenerates the files (a test fails if they're out of date); the
// loader, `aft validate` and `aft schema` all use the generated files, so editors, agents and the engine check the
// same format.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA_VERSION = 'v1';
const BASE = `https://autofeaturetour.local/schemas/${SCHEMA_VERSION}`;
const D = '2020-12';

// ---- Building blocks -----------------------------------------------------------------------------------------------

const str = description => ({ type: 'string', description });
const bool = description => ({ type: 'boolean', description });
/** A number, or a "{args.x}" / "{data.x}" placeholder that becomes one. */
const num = (description, extra = {}) => ({ description, anyOf: [{ type: 'number', ...extra }, { $ref: 'common.schema.json#/$defs/placeholder' }] });
const obj = (description, properties, extra = {}) => ({ type: 'object', description, properties, additionalProperties: false, ...extra });
const ref = name => ({ $ref: `common.schema.json#/$defs/${name}` });
const loc = description => ({ ...ref('locator'), description });

const LOCATOR_KEYS = ['role', 'label', 'placeholder', 'text', 'testId', 'css', 'alt'];

const locatorObject = {
  type: 'object',
  description: 'An element by what users see. Exactly one of role, label, placeholder, text, testId, alt or css; optionally narrowed (has, hasText, nth) and scoped (within, frame).',
  properties: {
    role: str('ARIA role: button, link, textbox, checkbox, tab, menuitem, combobox, heading, row, cell, dialog…'),
    name: str('Accessible name, with "role". Substring match unless "exact"; "/regex/flags" is a regular expression.'),
    exact: bool('Match name/label/placeholder/text exactly (default false: substring, case-insensitive).'),
    label: str('A form field by its <label> or aria-label.'),
    placeholder: str('A field by its placeholder text.'),
    text: str('An element by its visible text.'),
    testId: str('data-testid attribute.'),
    alt: str('An image by its alt text.'),
    css: str('A CSS selector. Last resort: it breaks when markup changes and means nothing to a viewer.'),
    nth: num('Pick the n-th match (0-based) instead of the first visible one; also silences the ambiguity warning.', { minimum: 0 }),
    has: { $ref: '#/$defs/locator', description: 'Only elements that contain an element matching this locator.' },
    hasNot: { $ref: '#/$defs/locator', description: 'Only elements that do not contain an element matching this locator.' },
    hasText: str('Only elements whose text contains this, anywhere inside them, across child elements (or "/regex/flags").'),
    hasNotText: str('Only elements whose text does not contain this.'),
    within: { $ref: '#/$defs/locator', description: 'Search inside the first visible element matching this locator (a dialog, a row, a panel). Nest for chains.' },
    frame: { description: 'Search inside an iframe: its CSS selector, or a list of selectors for nested frames (outermost first).',
      anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] },
  },
  additionalProperties: false,
  oneOf: LOCATOR_KEYS.map(k => ({ required: [k] })),
};

const common = {
  $schema: `https://json-schema.org/draft/${D}/schema`,
  $id: `${BASE}/common.schema.json`,
  title: 'AutoFeatureTour shared definitions: locators and steps',
  $defs: {
    placeholder: { type: 'string', pattern: '^\\{(args|data|env:)[A-Za-z0-9_.:-]*\\}$', description: 'A placeholder filled in when the tour loads: {args.x} (fragment parameter), {data.x} (fixture data) or {env:NAME}.' },
    // Named "placeholder…" and kept one string schema on purpose: schema.mjs then reports "at" as a number | placeholder
    // union, by the number's range ("must be <= 1").
    placeholder_or_word: { description: 'A placeholder, or a word anchor: "word:<word or phrase>[#n]", the moment that word (its nth occurrence) is said in the scene\'s narration.',
      type: 'string', pattern: '^(\\{(args|data|env:)[A-Za-z0-9_.:-]*\\}|word:.+)$' },
    locator: {
      description: 'What a step acts on. A string tries, in order: button/link/tab/menuitem/checkbox/radio/option/switch/combobox/textbox by exact name, label, placeholder, the same roles by partial name, exact then partial text, a name="…" attribute, and a custom-element tag; a string starting with #, ., [ or css= is CSS. Or an object.',
      anyOf: [{ type: 'string', minLength: 1 }, locatorObject],
    },
    steps: { type: 'array', description: 'Steps, run in order.', items: { $ref: '#/$defs/step' } },
  },
};

// ---- Slide images: files, captures and stills, with annotations (src/slide-templates.mjs, src/slide-capture.mjs) ----

const TEMPLATE_NAMES = ['title', 'problem', 'criteria', 'screenshot', 'before-after', 'gallery', 'how-to', 'section', 'results', 'closing'];
const ANNOTATION_STYLES = ['box', 'arrow', 'marker', 'blur'];
const fraction = d => ({ type: 'number', minimum: 0, maximum: 1, description: d });
common.$defs.box = {
  type: 'object', additionalProperties: false, required: ['x', 'y', 'w', 'h'],
  description: 'A rectangle on an image, as fractions (0 to 1) of the source image, before any crop: { "x", "y", "w", "h" }.',
  properties: { x: fraction('Left edge, as a fraction of the image width.'), y: fraction('Top edge, as a fraction of the image height.'),
    w: fraction('Width, as a fraction of the image width.'), h: fraction('Height, as a fraction of the image height.') },
};
common.$defs.captureSpec = {
  type: 'object', additionalProperties: false,
  description: 'A screenshot of the app taken off camera during the run (after the previous scene), with the platform mask applied: <run>/captures/<id>.png, listed in captures.json. Reused with --reuse while its scene is reused and the capture is unchanged.',
  properties: {
    url: str('A path under the baseUrl, opened in a new page of the run\'s browser. Omitted: the main page as the previous scene left it.'),
    highlight: { $ref: '#/$defs/locator', description: 'An element to point out: its box becomes the first annotation of the image, with no hand coordinates.' },
    label: str('The label of the highlight\'s annotation.'),
    style: { enum: ANNOTATION_STYLES, description: 'How the highlight is drawn (default box).' },
    crop: { enum: ['viewport', 'element'], description: 'viewport (default): the visible page; element: the highlighted element and "pad" around it (needs "highlight").' },
    pad: { type: 'number', minimum: 0, description: 'Pixels around the element with "crop": "element" (default 24).' },
    waitFor: { $ref: '#/$defs/locator', description: 'Wait for this element to be visible before taking the screenshot.' },
  },
};
common.$defs.annotation = {
  type: 'object', additionalProperties: false,
  description: 'A mark on an image: a box, an arrow, a numbered marker or a blur, at a box or around a target element. Builds in with the slide\'s "reveal".',
  properties: {
    box: { $ref: '#/$defs/box', description: 'Where, as fractions of the source image.' },
    target: { $ref: '#/$defs/locator', description: 'Capture images only: an element whose box on the capture is the place (found when the capture is taken; not found is a SCRIPT failure).' },
    label: str('Text beside the mark.'),
    style: { enum: ANNOTATION_STYLES, description: 'box (default): an outline; arrow: an arrow pointing at it; marker: a numbered dot; blur: hides what is there (PII).' },
    tone: { enum: ['ok', 'warn', 'bad', 'info'], description: 'Colour: ok (green), warn (amber), bad (red), info (accent, default).' },
    n: { type: 'integer', minimum: 0, description: 'The number on a marker (default: its position among the image\'s annotations).' },
  },
  allOf: [{ description: 'an annotation with exactly one of "box" or "target"', oneOf: [{ required: ['box'] }, { required: ['target'] }] }],
};
common.$defs.imageSpec = {
  type: ['string', 'object'], additionalProperties: false,
  description: 'An image: a file (relative to the tour), or { "file" | "capture" | "still", "label", "caption", "fit", "crop", "zoom", "annotations" } with exactly one of file, capture or still.',
  properties: {
    file: str('An image file (png, jpg, gif, svg, webp), relative to the tour file.'),
    capture: { $ref: '#/$defs/captureSpec', description: 'A screenshot of the app taken off camera during the run ({} : the page as the previous scene left it).' },
    still: { description: 'The run\'s own still of a scene (screens/): its number as written in the file (bookends not counted) or its title.', anyOf: [{ type: 'integer', minimum: 1 }, { type: 'string', minLength: 1 }] },
    label: str('A label over the image ("Before", "After").'),
    caption: str('A line under the image.'),
    fit: { enum: ['contain', 'cover'], description: 'contain (default): the whole image, letterboxed; cover: fills its frame, cropping the edges.' },
    crop: { $ref: '#/$defs/box', description: 'Show only this part of the image (fractions of the source image).' },
    zoom: { description: 'An inset, magnified view of this part of the image; true: of the highlight (or the first annotation box).', anyOf: [{ $ref: '#/$defs/box' }, { const: true }] },
    annotations: { type: 'array', maxItems: 12, items: { $ref: '#/$defs/annotation' }, description: 'Marks on the image (boxes, arrows, numbered markers, blurs). A capture\'s highlight comes first.' },
  },
  if: { type: 'object' },
  then: { description: 'an image object with exactly one of "file", "capture" or "still"', oneOf: [{ required: ['file'] }, { required: ['capture'] }, { required: ['still'] }] },
};

// A hook can look test data up (a record id from a query) instead of the tour hard-coding it: "output" makes its
// stdout (or the HTTP response) data for the run's steps, as {data.<key>}.
const NAME = { type: 'string', pattern: '^[A-Za-z0-9_-]+$' };
const hookOutput = {
  output: { enum: ['json', 'text'], description: 'Use what it prints (or the HTTP response) as data: "json" (an object merged into data) or "text" (trimmed, as data.<as>). Setup hooks only.' },
  as: { ...NAME, description: 'With "output": "text": the data key ({data.<as>}).' },
  pin: { ...NAME, description: 'With "output": pin what it created as an artifact of this name ({artifact.<pin>.<field>}; fields: the JSON object, or { <as>: text }), shown as "created by setup".' },
  role: str('With "pin": what kind of thing it is (account, case…); {artifact[<role>].<field>} is the latest of that role.'),
  secret: { type: 'array', items: { type: 'string' }, description: 'With "pin": fields that are secrets (redacted everywhere).' },
};
const hook = {
  description: 'A setup/teardown hook, run off camera with BASE_URL, RUN_DIR and RUN_TAG set.',
  anyOf: [
    obj('A shell command.', { run: str('Command line.'), cwd: str('Working folder, relative to the file.'), optional: bool('Failure is only a warning.'), ...hookOutput }, { required: ['run'] }),
    obj('A Node script.', { node: str('Script path, relative to the file.'), args: { type: 'array', items: { type: 'string' } }, optional: bool('Failure is only a warning.'), ...hookOutput }, { required: ['node'] }),
    obj('An HTTP request.', { http: obj('The request.', { method: str('Default POST.'), url: str('Relative to baseUrl.'), headers: { type: 'object', additionalProperties: { type: 'string' } }, body: { description: 'JSON value or string.' } }, { required: ['url'] }), optional: bool('A non-2xx answer is only a warning.'), ...hookOutput }, { required: ['http'] }),
  ],
};
common.$defs.hook = hook;
const hooksOrOne = { description: 'A hook, or a list of hooks run in order.', anyOf: [ref('hook'), { type: 'array', items: ref('hook'), minItems: 1 }] };

/** Keys any step may carry. */
const STEP_COMMON = {
  camera: bool('false: off camera. The step runs for real and is checked and reported, but it is cut from the video (and not paced to the narration).'),
  optional: bool('If it fails, log it and carry on (gives up after timeouts.optional, default 3 s). A check marked optional never fails the run.'),
  timeout: num('Milliseconds before this step gives up (defaults: timeouts.action / verify / waitFor / navigation).', { minimum: 0 }),
  retries: num('Rule-based retries when an action times out or its target is not there yet (default: the tour\'s "retries", 1). Checks are never retried.', { minimum: 0 }),
  criterion: { description: 'The acceptance criterion this check covers (e.g. 2 or "AC2"); defaults to the scene\'s "criteria".', anyOf: [{ type: 'number' }, { type: 'string' }] },
  comment: str('A note for people; ignored.'),
  zoom: bool('false: the polished look never zooms in on what this step does (its cursor, clicks and keys are still drawn). Presentation only: never makes --reuse record again.'),
  knownIssue: obj('A real app issue makes this step fail, for now (from the review). It still runs: a failure is reported as the known issue and the run carries on ("passed with known issues"); when it passes, the run says the issue looks fixed.', {
    note: str('What the issue is.'), ticket: str('Where it is tracked.'), since: str('When it was decided (ISO date).') }),
  waitForResponse: { description: 'Also wait for a network response whose URL contains this (or matches /regex/), started before the action so it can\'t be missed.', type: 'string' },
  status: num('With waitForResponse: the HTTP status the response must have; any other status is an APP failure.'),
  method: str('With waitForResponse (or mock): only requests with this HTTP method.'),
};

/** One action: its key, its own properties, and the common ones; nothing else (catches typos like "txet"). */
const action = (key, description, value, props = {}, required = []) => ({
  type: 'object', description,
  properties: { [key]: value, ...props, ...STEP_COMMON },
  required: [key, ...required],
  additionalProperties: false,
});

const keyName = str('A key or chord: Enter, Escape, Tab, ArrowDown, Control+A, Shift+Tab…');
const text = str('The text to enter. Use "{env:NAME}" with "secret": true for credentials.');
const secret = bool('The value is a credential: set without typing, never logged, scrubbed from reports.');

export const ACTIONS = {
  goto: action('goto', 'Navigate to a path relative to the environment\'s baseUrl (never an absolute URL in a platform tour). The URL already open is reloaded (a hash route would not navigate).', str('Path, e.g. "/orders" or "#/home".'), {
    reload: bool('Load the page afresh after navigating (clears UI state a hash-route change would keep).'),
  }),
  click: action('click', 'Move the cursor to the element and click it.', loc('The element to click.'), {
    button: { enum: ['left', 'right', 'middle'], description: 'Mouse button (default left).' },
    modifiers: { type: 'array', items: { enum: ['Alt', 'Control', 'Meta', 'Shift', 'ControlOrMeta'] }, description: 'Keys held during the click.' },
    clickCount: num('Number of clicks (2 = double click).', { minimum: 1 }),
    opensPopup: bool('The click opens a new tab or window: wait for it and continue there (switch back with { "switchTo": "main" }). Only the main page is filmed.'),
  }),
  dblclick: action('dblclick', 'Double-click the element.', loc('The element to double-click.')),
  rightClick: action('rightClick', 'Right-click the element (context menu).', loc('The element to right-click.')),
  hover: action('hover', 'Move the cursor over the element (menus, tooltips).', loc('The element to hover.')),
  point: action('point', 'Move the cursor to the element to draw the viewer\'s eye; nothing is clicked.', loc('The element to point at.')),
  fill: action('fill', 'Click the field, clear it and type the text.', loc('The field.'), { text, secret }, ['text']),
  type: action('type', 'Type into the field key by key without clearing it (for fields that react to each key).', loc('The field.'), { text, secret, delay: num('Milliseconds between keys (default 45).', { minimum: 0 }) }, ['text']),
  clear: action('clear', 'Empty a field.', loc('The field.')),
  focus: action('focus', 'Give the element keyboard focus.', loc('The element.')),
  press: action('press', 'Press a key, on the focused element or on "on".', keyName, { on: loc('Focus this element first.') }),
  check: action('check', 'Tick a checkbox, radio button or switch (no-op if already on).', loc('The checkbox, radio or switch.')),
  uncheck: action('uncheck', 'Untick a checkbox or switch (no-op if already off).', loc('The checkbox or switch.')),
  select: action('select', 'Choose an option in a <select>.', loc('The <select>.'), {
    option: { description: 'The option: its label or value, a list for multi-select, or { "label" | "value" | "index" }.',
      anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }, obj('', { label: { type: 'string' }, value: { type: 'string' }, index: { type: 'integer' } })] },
  }, ['option']),
  upload: action('upload', 'Set the files of a file input (or the input behind an upload button).', loc('The file input, or the button that opens the file chooser.'), {
    files: { description: 'File path(s), relative to the tour file, then to the platform\'s fixtures/ folder. Synthetic files only.',
      anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] },
  }, ['files']),
  drag: action('drag', 'Drag the element and drop it on "to", with a visible cursor path.', loc('What to drag.'), { to: loc('Where to drop it.') }, ['to']),
  scroll: action('scroll', 'Scroll: a number of pixels with the wheel (negative = up), or a locator to bring into view.', { description: 'Pixels, or a locator.', anyOf: [{ type: 'number' }, ref('locator')] }),
  waitFor: action('waitFor', 'Wait (off pace) until the element reaches a state; default visible.', loc('The element.'), {
    state: { enum: ['visible', 'hidden', 'attached', 'detached'], description: 'The state to wait for (default visible).' },
  }),
  waitForResponse: {
    type: 'object', description: 'Wait for a network response (when it was triggered by something other than a step; otherwise put "waitForResponse" on that step).',
    properties: { ...STEP_COMMON, waitForResponse: { type: 'string', description: 'URL substring, or /regex/.' } }, required: ['waitForResponse'], additionalProperties: false,
  },
  verify: action('verify', 'A check: the element (or page) must be as described within timeouts.verify, else CRITERION failure. The cursor points at it. Without a condition: visible.',
    { description: 'The element to check, or { "url": … } / { "title": … } for the page.', anyOf: [ref('locator'),
      obj('The page\'s URL contains this (or matches /regex/).', { url: { type: 'string' } }, { required: ['url'] }),
      obj('The page title contains this (or matches /regex/).', { title: { type: 'string' } }, { required: ['title'] })] },
    {
      text: str('The element\'s text contains this (or matches /regex/).'),
      exactText: str('The element\'s text is exactly this (whitespace collapsed).'),
      near: { type: ['boolean', 'integer'], minimum: 0, maximum: 5, description: 'With text / exactText: compare the text of the element\'s parent (true = 1) or n-th parent instead, so a label and its value in separate elements ("Case Report:" + "Complete") are checked together.' },
      value: str('A field\'s value is exactly this.'),
      count: num('Exactly this many visible elements match.', { minimum: 0 }),
      state: { enum: ['visible', 'hidden', 'enabled', 'disabled', 'checked', 'unchecked', 'selected', 'unselected', 'editable', 'focused'],
        description: 'The element\'s state. selected: aria-selected="true" (a tab, an option). checked on something that is not a checkbox, radio or switch reads its aria-selected / aria-checked / aria-pressed.' },
    }),
  capture: action('capture', 'Remember a value from the page for later steps, as "{vars.<as>}" (an id, a generated code, a link): an element\'s attribute, else a field\'s value, else its text; or the page URL. A later step that uses a value never captured is a SCRIPT failure.',
    { description: 'The element to read, or { "url": true } for the page URL.', anyOf: [ref('locator'),
      obj('The page URL.', { url: { const: true } }, { required: ['url'] })] },
    {
      as: { type: 'string', pattern: '^[A-Za-z0-9_-]+$', description: 'The name: later steps use "{vars.<as>}".' },
      attribute: str('Read this attribute (e.g. "href") instead of the text or value.'),
      pattern: str('A regex (with or without /…/flags): keep its first group, or the whole match. No match is a SCRIPT failure.'),
    }, ['as']),
  pin: action('pin', 'Pin what the run just created (an account, a case) as a named artifact: a group of values read from the page, with a role and an undo. Later steps, scenes, teardown and cleanup use "{artifact.<pin>.<field>}" (or "{artifact[<role>].<field>}", the latest of that role). Its "cleanup" joins the run\'s ledger as soon as it is pinned, so `aft cleanup` can remove it after a crash.',
    { ...NAME, description: 'The artifact\'s name.' }, {
      role: str('What kind of thing it is (account, case, order…).'),
      fields: { type: 'object', minProperties: 1, description: 'Field name → where its value comes from: a locator (an element\'s value or text, like capture), { "capture": <locator | { "url": true }>, "attribute", "pattern" }, or { "value": "<text, may use {vars.x}>" }.',
        additionalProperties: { anyOf: [ref('locator'),
          obj('Read like a capture step.', { capture: { anyOf: [ref('locator'), obj('The page URL.', { url: { const: true } }, { required: ['url'] })] }, attribute: str('Read this attribute.'), pattern: str('Regex: keep its first group, or the whole match.') }, { required: ['capture'] }),
          obj('A value as is.', { value: { type: 'string' } }, { required: ['value'] })] } },
      secret: { type: 'array', items: { type: 'string' }, description: 'Fields that are secrets: shown as ●●● and redacted from every report, bundle and caption.' },
      cleanup: { description: 'How to remove it: browser steps (run off camera after the last scene, or by aft cleanup in a signed-in session), or hooks. "{artifact.<pin>.<field>}" works here.', anyOf: [ref('steps'), hooksOrOne] },
      readOnly: bool('It isn\'t created by this run (it was looked up): no cleanup expected, even on a shared environment.'),
    }, ['fields']),
  wait: action('wait', 'Pause for a number of seconds (prefer "at" or waitFor).', num('Seconds.', { minimum: 0 })),
  at: action('at', 'Wait until this point of the scene\'s narration: a fraction of it (0–1), or "word:<word>" (the moment the voice says that word, from its word times; "word:Export#2" for its second occurrence), so the next action lands as it is said. A word the narration doesn\'t have is a SCRIPT failure.',
    { description: 'A fraction of the narration (0 to 1), or "word:<word or phrase>[#n]".', anyOf: [{ type: 'number', minimum: 0, maximum: 1 }, ref('placeholder_or_word')] }),
  dialog: action('dialog', 'How to answer the next alert/confirm/prompt (default: accept). Put it before the step that opens the dialog.', { enum: ['accept', 'dismiss'], description: 'accept or dismiss.' }, {
    text: str('For a prompt(): the answer to type.'),
    expect: str('The dialog\'s message must contain this (or match /regex/), else CRITERION failure when it appears.'),
  }),
  switchTo: action('switchTo', 'Continue on another page: "main" (the first tab), "popup" / "last" (the newest tab).', { enum: ['main', 'popup', 'last'], description: 'Which page.' }),
  signInAs: action('signInAs', 'Switch to another login role partway through the tour, in the same browser (the video carries on): the cookies and the open page\'s storage are cleared, the role\'s saved login (auth/<platform>/<env>/<role>.json, signed in off camera before the run if missing) is loaded, and its checkPath is opened until login.signedIn shows. An expired saved login is renewed once. Later steps are reported with "account": <role>.',
    str('A role in the platform\'s login.json.'), {
      url: str('Open this path after switching instead of the role\'s checkPath.'),
      keepCookies: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Keep the cookies whose domain contains this (another site the tour is signed in to).' },
    }),
  download: action('download', 'Click the element and wait for the download it starts; the file is saved in the run folder under downloads/.', loc('The element that starts the download.'), {
    saveAs: str('File name to save it as (default: the suggested name).'),
    expect: str('The suggested file name must contain this (or match /regex/), else CRITERION failure.'),
  }),
  mock: action('mock', 'Answer matching requests with a canned response, for the rest of the run. Needs "allowMocks": true on the tour, and every mock is listed in the report: a video shown as evidence must say so.', str('URL substring, or /regex/.'), {
    json: { description: 'JSON body to return.' },
    body: str('Text body to return.'),
    contentType: str('Content-Type (default application/json for json, text/plain for body).'),
    times: num('Only the first n matching requests.', { minimum: 1 }),
  }),
  code: action('code', 'A code step: a .mjs file (normally in the platform\'s fragments/) exporting  async ({ page, context, args, ctx }) => …  Must be deterministic.', str('File name, e.g. "todo-count.mjs".'), {
    with: { type: 'object', description: 'Arguments, as args in the function.' },
  }),
  use: action('use', 'Run a fragment: platforms/<platform>/fragments/<name>.json (steps) or .mjs (a code step). Extra keys such as "optional" apply to each of its steps.', str('Fragment name, without extension.'), {
    with: { type: 'object', description: 'Fragment parameters, available to it as {args.<name>}.' },
  }),
};

common.$defs.step = {
  description: 'One step: an object with exactly one action key.',
  anyOf: Object.keys(ACTIONS).map(k => ({ $ref: `#/$defs/action_${k}` })),
};
for (const [k, v] of Object.entries(ACTIONS)) common.$defs[`action_${k}`] = v;

// ---- Files ---------------------------------------------------------------------------------------------------------

const file = (name, title, description, schema) => ({ $schema: `https://json-schema.org/draft/${D}/schema`, $id: `${BASE}/${name}.schema.json`, title, description, ...schema });
const $schemaProp = { $schema: str('This file\'s schema, for editors: a relative path to schemas/<type>.schema.json, or its $id URL (https://autofeaturetour.local/schemas/v1/<type>.schema.json). `aft schema <type> --write <folder>` puts a copy beside a file kept outside the checkout. The loader ignores it.') };

const timeouts = obj('Milliseconds per kind of step.', {
  action: num('Actions: finding and acting on an element (default 10000).'), verify: num('Checks (default 15000).'),
  waitFor: num('waitFor steps (default 30000).'), navigation: num('Page loads (default 30000).'), optional: num('Optional steps (default 3000).'),
});
const ready = obj('When a page counts as ready after an action, for apps that never go network-idle.', {
  busy: str('CSS of busy indicators (spinners, skeletons); wait until none is visible.'), stableMs: num('Then the page must not change for this long (default 1500).'),
  timeout: num('Max wait for busy indicators to go (default 60000).'), stableTimeout: num('Max wait for a stable page (default 15000).'),
  strict: bool('A page that never settles is an APP failure (default: a warning).'),
});
const errors = obj('The app\'s own error UI: a step that leaves it visible fails as APP.', { selector: str('CSS of the error element (dialog, toast).'), text: str('Only when its text matches this regex.') }, { required: ['selector'] });
const appErrors = obj('What browser-side errors during a step do: "fail" (APP failure) or "warn" (listed in the report).', {
  network: { enum: ['fail', 'warn'], description: 'HTTP 5xx responses (default warn).' }, network4xx: { enum: ['fail', 'warn'], description: 'Also fail on 4xx.' },
  console: { enum: ['fail', 'warn'], description: 'console.error messages (default warn).' }, pageErrors: { enum: ['fail', 'warn'], description: 'Uncaught exceptions (default warn).' },
  ignore: { type: 'array', items: { type: 'string' }, description: 'Regexes of known noisy requests/messages: kept in network.json/console.json, marked ignored, never a cause.' },
});
const mask = obj('Blurred in the page before anything is recorded (video, screenshots, trace).', {
  selectors: { type: 'array', items: { type: 'string' }, description: 'CSS of elements to blur.' }, patterns: { type: 'array', items: { type: 'string' }, description: 'Regexes of text to blur.' },
});
const viewport = obj('Browser size in CSS pixels (default 1440×810).', { width: { type: 'integer' }, height: { type: 'integer' } }, { required: ['width', 'height'] });
const pronounce = { type: 'object', additionalProperties: { type: 'string' }, description: 'Narration substitutions: written form → how to say it ("SQL": "sequel").' };
/** The captions' settings: video.captions, and an audience's captions (the same keys). */
const captions = obj('The narration as captions: cues of a few lines that follow the voice (a cue never spans two sentences). --captions, --caption-style, --highlight, --chars-per-line, --caption-lines and --caption-words override these for one run.', {
    preset: { enum: ['classic', 'bold', 'outline', 'box'], description: 'A whole look at once; keys set beside it win. "classic" (default): sentence captions in a box. "bold": burned in, 2–6 words per cue on at most 2 lines of 22 characters, 0.8–2.5 s each, upper case, Segoe UI Black 72 px, white with a black outline, the spoken word yellow and popping 1.15×. "outline": the same with a heavier outline and no shadow. "box": a yellow box behind the spoken word, black text, 1.25×. --caption-style for one run.' },
    mode: { enum: ['file', 'soft', 'burn', 'off'], description: '"file" (default): a .vtt beside the video. "soft": also a subtitle track inside the mp4. "burn": drawn into the picture (the .vtt is then captions.vtt, so players don\'t show it twice). "off": none (--no-captions).' },
    maxCharsPerLine: { type: 'integer', minimum: 10, description: 'Characters per line at most (default 42); longer narration wraps onto more lines and cues.' },
    maxLines: { type: 'integer', minimum: 1, description: 'Lines per caption at most (default 2).' },
    maxWords: { type: 'integer', minimum: 0, description: 'Words per caption at most (default 0: no limit).' },
    minSeconds: num('A caption on screen for less than this is joined to the next one of its sentence, when the two still fit; the last one of a scene stays this long (default 0).', { minimum: 0 }),
    maxSeconds: num('A caption that takes longer than this to say is split, and leaves the screen this long after it appeared rather than staying through a pause (default 0: no limit).', { minimum: 0 }),
    highlight: { enum: ['off', 'word', 'karaoke', 'box'], description: 'Burned-in captions only: colour the word being said ("word"), every word said so far ("karaoke"), or put a box of highlightColor behind the word being said, its text in boxTextColor ("box"). Default off.' },
    highlightColor: { ...str('Colour of the highlighted word (or its box), #rrggbb (default #ffd54a).'), pattern: '^#[0-9a-fA-F]{6}$' },
    boxTextColor: { ...str('With highlight "box": the highlighted word\'s text colour, #rrggbb (default #000000).'), pattern: '^#[0-9a-fA-F]{6}$' },
    activeScale: num('With a highlight: how much bigger the word being said is drawn (default 1: not at all; 1.15 for a "pop").', { minimum: 0.5, maximum: 3 }),
    popIn: num('Milliseconds the word being said takes to grow to activeScale (default 80).', { minimum: 0 }),
    popOut: num('Milliseconds it takes to shrink back when the next word is said (default 120).', { minimum: 0 }),
    color: { ...str('Text colour of burned-in captions, #rrggbb (default #ffffff).'), pattern: '^#[0-9a-fA-F]{6}$' },
    fontSize: num('Burned-in font size in pixels on a 1080p picture (default 46).', { minimum: 12 }),
    font: str('Burned-in font name (default Segoe UI). For a heavy weight name the face: "Segoe UI Black", "Segoe UI Semibold".'),
    bold: { type: 'boolean', description: 'Burned-in text in bold (default false).' },
    uppercase: { type: 'boolean', description: 'Burned-in text in capitals (default false); the .vtt keeps the narration as written.' },
    spacing: num('Extra space between letters of burned-in text, in pixels; negative is tighter (default 0).'),
    outline: num('Outline around burned-in letters, in pixels (default 0: none, the caption sits on a box instead, see background).', { minimum: 0 }),
    outlineColor: { ...str('Colour of the outline, #rrggbb (default #000000).'), pattern: '^#[0-9a-fA-F]{6}$' },
    shadow: num('With an outline: drop shadow distance in pixels (default 0).', { minimum: 0 }),
    position: { enum: ['bottom', 'top'], description: 'Where burned-in captions sit (default bottom); notes (simulated data, known issues) take the other edge.' },
    margin: num('Distance of burned-in captions from that edge, as a fraction of the picture\'s height (default 0.05).', { minimum: 0, maximum: 0.5 }),
    background: num('Opacity of the box behind burned-in captions, 0 (none) to 1 (default 0.55). Not drawn with an outline.', { minimum: 0, maximum: 1 }),
  });
const trace = { description: 'The Playwright trace: true or "on-failure" (default): a trace only for a failed run (trace-failed.zip); "always": trace.zip on every run; false: none (it holds network traffic, cookies and DOM). --trace always|on-failure|off for one run.',
  oneOf: [{ type: 'boolean' }, { enum: ['always', 'on-failure'] }] };
/** false (the feature off), or its settings: one schema rather than a union, so a bad key is reported at its own path. */
const offOr = (description, o) => ({ ...o, description, type: ['boolean', 'object'], not: { const: true } });
const hex = description => ({ type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description });
const video = obj('Post-processing of the recording.', {
  look: { enum: ['plain', 'polished'], description: '"plain" (default): the video in one encode; "polished": auto-zoom on what the steps do, a drawn cursor with click ripples and key chips, the footage in a frame, crossfades, title and end cards, loudness-normalised audio, optional music, and chapters. --look or AFT_LOOK for one run. Presentation only: never makes --reuse record again.' },
  zoom: offOr('Polished look: zoom in on clusters of actions (clicks, typing), hold, then ease out. false: never zoom (--no-zoom). A scene or step with "zoom": false is left out.', obj('Auto-zoom.', {
    max: num('The most it zooms in (default 1.8).', { minimum: 1, maximum: 3 }),
    hold: num('Seconds it stays zoomed in after the last action of a cluster (default 1.2).', { minimum: 0 }),
    padding: num('Room around the actions, as a fraction of the view (default 0.18).', { minimum: 0, maximum: 1 }),
    easeIn: num('Seconds to zoom in, ending at the first action of a cluster (default 0.6).', { minimum: 0 }),
    easeOut: num('Seconds to zoom back out (default 0.8).', { minimum: 0 }),
    cluster: num('Actions less than this many seconds apart are one cluster, with one zoom (default 2.5).', { minimum: 0 }),
  })),
  cursor: offOr('Polished look: a drawn cursor that follows eased paths, with click ripples and key chips; headless recordings then leave out the page\'s own cursor dot. false: none.', obj('The drawn cursor.', {
    size: num('Cursor height in pixels on the 1080p picture (default 36).', { minimum: 8, maximum: 120 }),
    ripples: bool('A ripple at each click (default true).'),
    keys: bool('A chip with the keys pressed or the text typed (default true).'),
  })),
  frame: offOr('Polished look: the footage at about 90% of the picture on a background, with rounded corners and a shadow. false: the footage fills the picture (--no-frame).', obj('The frame.', {
    scale: num('Footage size as a fraction of the picture (default 0.9).', { minimum: 0.6, maximum: 1 }),
    radius: num('Corner radius in pixels (default 24).', { minimum: 0 }),
    shadow: num('Shadow strength, 0 (none) to 1 (default 0.45).', { minimum: 0, maximum: 1 }),
    background: { description: 'The background: a colour "#rrggbb", or a gradient ["#from", "#to"] (default: the slides theme\'s colours).', type: ['string', 'array'], pattern: '^#[0-9a-fA-F]{6}$', items: hex('A colour, #rrggbb.'), minItems: 2, maxItems: 2 },
  })),
  transitions: offOr('Polished look: a short transition between scenes (captions, the timeline bar and chapters move with it). false: hard cuts (--no-transitions).', obj('Transitions.', {
    seconds: num('Length of each transition (default 0.4).', { minimum: 0, maximum: 1.5 }),
    kind: { enum: ['fade', 'fadeblack', 'dissolve', 'smoothleft'], description: 'Which transition (default fade).' },
  })),
  pushIn: offOr('Polished look: a slow push-in while a scene holds after its last action, instead of a frozen frame. false: a still hold.', obj('Push-in.', {
    to: num('How far it has pushed in by the end of the scene (default 1.06).', { minimum: 1, maximum: 1.3 }),
  })),
  cards: { ...obj('Polished look: a title card (the story\'s id and title, the app) before the first scene, and an end card (the verdict, each criterion ✓ ✗ △) after a recording. true or false for both (--no-cards), or which.', { title: bool('The title card (needs a story id or title; default true).'), end: bool('The end card (only after a recording; default true).'), seconds: num('How long each card shows (default 3).', { minimum: 0.5, maximum: 10 }) }), type: ['boolean', 'object'] },
  loudness: { description: 'Polished look: the audio normalised to this loudness, in LUFS, in two passes (default -16). false: as spoken.', type: ['boolean', 'number'], not: { const: true }, minimum: -30, maximum: -10 },
  music: { ...obj('Polished look: background music under the narration, lowered while the voice speaks: a file (relative to the tour), or { file, volume, duck }. --music <file> / --no-music for one run.', { file: str('The music file, relative to the tour.'), volume: num('Its volume, 0 to 1 (default 0.12).', { minimum: 0, maximum: 1 }), duck: bool('Lower it while the voice speaks (default true).') }, { required: ['file'] }), type: ['string', 'object'], minLength: 1 },
  chapters: bool('Polished look: chapters in the mp4, one per scene and card, named after their titles (default true).'),
  size: { enum: ['small', 'balanced', 'archive'], description: 'How the final video is encoded: "small" (1280×720, x264 CRF 26, 48 kbps mono audio: for chat and email), "balanced" (default: 1920×1080, CRF 23, 64 kbps), "archive" (1920×1080, CRF 18, 128 kbps, every frame kept). small and balanced drop repeated frames (a still page, a slide), so they cost almost nothing. --size for one run.' },
  codec: { enum: ['h264', 'av1'], description: 'The video codec: "h264" (default, plays everywhere) or "av1" (SVT-AV1, about 40% smaller; needs an ffmpeg with libsvtav1, else a warning and h264). --codec for one run.' },
  loudnorm: { description: 'The narration\'s loudness in LUFS (default -16: EBU R128 loudnorm, measured first), or false to keep it as the voice made it. Silent narration is never normalised.',
    anyOf: [{ type: 'number', minimum: -70, maximum: -5 }, { const: false }] },
  trimWaits: { enum: ['cut', 'speed', 'off'], description: 'Long waits (page loads, busy indicators, waitFor, waitForResponse, dismissed known issues): cut them (default), speed them up, or keep them. The narration is never cut. --no-trim keeps them for one run.' },
  trimWaitsOver: num('Only waits longer than this many seconds (default 1.5).', { minimum: 0 }),
  speed: num('With "speed": how much faster (default 4).', { minimum: 1 }),
  leadIn: num('Seconds of each trimmed wait that stay, so the cut is not jarring (default 0.3).', { minimum: 0 }),
  captions,
  timeline: { description: 'A thin bar along the top (or bottom) of the video: its length is the machine time it took (generating and checking the script, setup, the filmed scenes, rendering), solid where the video plays in real time, faint where a wait was skipped, amber where a skipped wait was slow; a playhead jumps across each skip with a short "skipped 0:18". true turns it on. timeline.json is written either way. --timeline / --no-timeline and --timeline-include for one run. Presentation only: never makes --reuse record again.',
    anyOf: [{ type: 'boolean' }, obj('The timeline bar.', {
      bar: { type: 'boolean', description: 'Draw the bar (default false).' },
      include: { type: 'array', items: { enum: ['generate', 'validate', 'setup', 'run', 'render'] }, description: 'What the bar counts (default all): generate (the run that wrote the script), validate (checks of it since its last video), setup (the app, sign-in and test data before the first scene, cleanup after the last), run (the filmed scenes and the time off camera between them; always on), render (narration, slides, assembling the video).' },
      slowOver: num('A skipped wait after a page load, waitFor or waitForResponse longer than this many seconds is drawn amber (default 3).', { minimum: 0 }),
      labelOver: num('Skips shorter than this many seconds get no "skipped" label (default 2).', { minimum: 0 }),
      height: num('Bar height in pixels on the 1080p picture (default 6).', { minimum: 2, maximum: 40 }),
      position: { enum: ['top', 'bottom'], description: 'Which edge the bar runs along (default top: players draw their controls over the bottom, where the captions are too). --timeline bottom for one run.' },
    })] },
});
const workaround = obj('A known app or environment issue: what it looks like, what to do about it, how to report it. Tours never mention it; when the issue is absent nothing happens.', {
  name: str('Unique name; reports say "known issue <name>". An environment rule with the same name refines the platform\'s.'),
  comment: str('A note for people (why it happens, the ticket).'),
  when: { description: 'What the issue looks like: a locator (popup, panel, banner, toast), a failing request, or a console message / uncaught exception.',
    anyOf: [ref('locator'),
      obj('A failing request.', { request: str('URL substring, or /regex/.'), status: { description: 'HTTP status: 503, "5xx", "4xx", or a list (default any failure).', anyOf: [{ type: 'integer' }, { type: 'string', pattern: '^\\dxx$' }, { type: 'array', items: { anyOf: [{ type: 'integer' }, { type: 'string', pattern: '^\\dxx$' }] } }] }, method: str('Only this HTTP method.') }, { required: ['request'] }),
      obj('A console error or uncaught exception.', { console: str('Message substring, or /regex/.') }, { required: ['console'] })] },
  paths: { type: 'array', items: { type: 'string' }, description: 'Only on pages whose URL contains (or matches /regex/) one of these.' },
  do: { description: 'Steps that dismiss it (scoped to the matched element unless "scoped": false; its UI must be gone afterwards unless "noWaitAfter"), "tolerate" (leave it; it does not fail the step through errors / appErrors), or "hide" (CSS display:none: fakes the app\'s state, reported as such). Default tolerate.',
    anyOf: [{ enum: ['tolerate', 'hide'] }, { ...ref('steps'), minItems: 1 }] },
  as: { enum: ['warn', 'fail', 'silent'], description: 'warn (default: in the report, the run passes), fail (APP, exit 5: this known issue must not happen here), silent (report.json only).' },
  times: num('At most this many firings per run; after that it is a normal error again.', { minimum: 1 }),
  noWaitAfter: bool('After its steps, do not wait for the UI to go.'),
  scoped: bool('false: its steps search the whole page, not just inside the matched element.'),
  off: bool('In an environment or a story: turn the platform\'s rule of this name off there.'),
  issue: obj('In a story: this works around a real app issue, for now. A passing run is then "passed with known issues", never plain green; a run where it no longer fires says the issue may be fixed.', {
    note: str('What the issue is.'), ticket: str('Where it is tracked (e.g. APP-1234).'), since: str('When it was decided (ISO date).') }),
}, { required: ['name'] });
const fixtureItem = obj('One piece of test data: how to see it is there, set it up and undo it.', {
  name: str('Shown in reports and the ledger.'), comment: str('A note for people.'),
  check: { ...ref('hook'), description: 'A hook that succeeds when the data is already there: setup is skipped ("already in place") and nothing is undone. Run again after setup: still failing is a SCRIPT failure (the setup didn\'t do its job).' },
  setup: { ...hooksOrOne, description: 'Creates it.' }, teardown: { ...hooksOrOne, description: 'Removes it ({artifact.x.y} and {run.tag} allowed). Runs only if setup ran.' },
  readOnly: bool('Nothing is created (a lookup): no teardown expected, even on a shared environment.'),
}, { required: ['name'] });
const workarounds = { type: 'array', items: workaround, description: 'Known issues (see the workaround definition). Platform rules apply everywhere; environments refine them by name.' };
const hooks = obj('Test data, off camera: setup before the browser starts, teardown after it closes (teardown runs whenever setup ran).', { setup: { type: 'array', items: hook }, teardown: { type: 'array', items: hook } });
const launch1 = obj('A service the run starts when nothing answers at healthUrl (already up: used as is, never stopped).', {
  name: str('Label for logs.'), command: str('Shell command that starts it (run from the platform folder).'), cwd: str('Working folder, relative to the platform folder.'),
  env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Extra environment variables ({port} is the free port).' },
  port: { description: '"auto" picks a free port per run ({port}).', anyOf: [{ const: 'auto' }, { type: 'integer' }] },
  healthUrl: str('URL that answers when it is up (default baseUrl; {baseUrl} and {port} allowed).'), anyStatus: bool('Any HTTP status counts as up (default: 2xx/3xx).'),
  timeoutSeconds: num('How long to wait for it (default 120).'), stop: bool('false: leave it running after the run (slow-starting services).'),
});
const attach1 = obj('A service the environment expects to be running; a run never starts it, and if it is down the run is UNREACHABLE.', { name: str('Label.'), healthUrl: str('Default baseUrl.'), anyStatus: bool('Any HTTP status counts as up.') });
const concurrency = obj('How aft runs at the same time share this app (leases, src/leases.mjs; aft queue shows who holds what). The environment\'s keys win over the platform\'s.', {
  data: { enum: ['exclusive', 'tagged', 'shared'], description: 'Runs, validates and stages that use the app\'s data at the same time: "exclusive" (default; one at a time, the others wait), "tagged" (default on a "shared" environment: at the same time when the tour tags what it creates with {run.tag}, else one at a time), "shared" (always at the same time: the tours never touch the same records). aft reset always waits for all of them.' },
  maxRuns: { type: 'integer', minimum: 1, description: 'At most this many runs at once in this environment, whatever "data" allows (a small test server).' },
});
const environment = obj('One deployment of the app.', {
  concurrency,
  comment: str('A note for people.'), baseUrl: str('Root URL of the app in this environment.'), data: { type: 'object', description: 'Values for {data.<key>} in login steps, fixtures and tours (credentials: username, password…). Strings may use {env:NAME}. Environment data overrides the platform data; fixture data overrides both.' },
  launch: { description: 'Start the app if it isn\'t running: one service or a list.', anyOf: [launch1, { type: 'array', items: launch1 }] },
  attach: { description: 'Attach-only: these must already be running.', type: 'array', items: attach1 },
  timeouts, ready, ignoreHTTPSErrors: bool('Accept self-signed certificates.'),
  shared: bool('Other people and runs use this environment (QA): data a run creates there must carry {run.tag} (or be marked "readOnly"); validate warns when a tour creates untagged data. A shared environment is never reset.'),
  reset: { description: 'Hooks that put the environment back to a known state (restore a database snapshot): run by `aft reset` and `--reset` before a batch of runs. Refused on a shared environment.', type: 'array', items: ref('hook'), minItems: 1 },
  workarounds: { ...workarounds, description: 'Known issues in this environment, merged with the platform\'s by name: a new name adds a rule here only; the same name refines it (partial entries are merged over the platform rule, "off": true disables it here).' },
}, { required: ['baseUrl'] });

const tone = { enum: ['ok', 'warn', 'bad', 'info'], description: 'Colour: ok (green), warn (amber), bad (red), info (accent).' };
const tonedText = { description: 'Text, or { "text", "tone" }. A leading ✓ (ok), △ or ⚠ (warn), ✗ (bad) or ℹ (info) sets the tone too.',
  anyOf: [{ type: 'string' }, obj('Text with a tone.', { text: str('The text.'), tone }, { required: ['text'] })] };
const TEMPLATE = { enum: TEMPLATE_NAMES, description: [
  'A standard slide (src/slide-templates.mjs): the template supplies the layout, reveal, tones and default text (heading, narration), filled in from the story, the platform and the run with {story.id}, {criteria}, {result.verdict}… bindings. A template scene needs no title or narration. Common keys (kicker, heading, subtitle, body, bullets, callout, note, reveal, dim, theme, accent) work on any template. Templates:',
  'title: the ticket id, title, app, date and audience (from story, platform, run).',
  'problem: the problem, who it affects, the goal (body, default the story description; who; goal).',
  'criteria: the acceptance criteria, numbered; with ticks (✓ met, ✗ not met, △ known issue) after the run (marks).',
  'screenshot: one image, large, with annotations and an optional zoom (image: a file, a capture or a still).',
  'before-after: two images side by side with labels (images[0], images[1]).',
  'gallery: 2 to 4 images in a grid with captions (images).',
  'how-to: numbered steps, each with a thumbnail, from the tour\'s scenes (scenes; drawn after the run).',
  'section: a divider between parts (heading).',
  'results: the verdict, the criteria table and stats (scenes, checks, time) from report.json (drawn after the run).',
  'closing: the takeaway and a call to action (callout, cta, contact; the audience\'s outro).',
].join(' ') };
const slide = obj('A still slide instead of steps: drawn without a browser or app (no url, steps or camera), narrated like any scene. A tour can be all slides (an explainer) or mix slides with recorded scenes. Content blocks (body, bullets, code, table, columns, stats, flow, callout, image) are drawn in the order they are written.', {
  kicker: str('A small label above the heading ("Concern 1 · Context limits").'),
  heading: str('The heading (default: the scene title). **bold**, *italic* and `code` work in every text field.'),
  subtitle: str('A line under the heading (a title slide).'),
  body: str('Paragraphs of text (blank lines separate them).'),
  bullets: { type: 'array', items: tonedText, maxItems: 8, description: 'Points, one per line.' },
  code: str('A code or text excerpt, monospaced.'),
  table: obj('A table.', { head: { type: 'array', items: { type: 'string' }, description: 'Column headings.' },
    rows: { type: 'array', items: { anyOf: [{ type: 'array', items: tonedText }, obj('A row with a tone (colours its first cell).', { cells: { type: 'array', items: tonedText }, tone }, { required: ['cells'] })] }, description: 'Rows: a list of cells, or { "cells", "tone" }.' } }, { required: ['rows'] }),
  columns: { type: 'array', minItems: 2, maxItems: 4, description: 'Side-by-side cards (a comparison: "Misconception" / "Reality").',
    items: obj('A card.', { heading: str('Card heading.'), body: str('Text.'), bullets: { type: 'array', items: tonedText }, tone }) },
  stats: { type: 'array', minItems: 1, maxItems: 4, description: 'Big numbers with a label ("13K" / "tokens in a 20-page rule set").',
    items: obj('A number.', { value: str('The number, as shown.'), label: str('What it is.'), tone }, { required: ['value'] }) },
  flow: { type: 'array', items: tonedText, minItems: 2, maxItems: 9, description: 'Boxes left to right. Between boxes: an arrow, or a connector written as its own item: "+", "=", "→", "&", "or", "vs" (["Rules", "+", "Form", "→", "Decision"]).' },
  callout: { description: 'The takeaway, in a coloured box: text, or { "text", "tone" } (default info).', anyOf: [{ type: 'string' }, obj('A callout.', { text: str('The text.'), tone }, { required: ['text'] })] },
  image: { $ref: 'common.schema.json#/$defs/imageSpec', description: 'An image: a file (png, jpg, gif, svg, webp) relative to the tour file, or { "file" | "capture" | "still", "label", "caption", "fit", "crop", "zoom", "annotations" }. Beside the other content when it is written last, else a block of its own.' },
  images: { type: 'array', minItems: 1, maxItems: 6, items: ref('imageSpec'), description: 'Several images (files, captures or stills), each with its label, caption, fit, crop, zoom and annotations. gallery: 2 to 4 in a grid (validate warns about more); before-after: images[0] beside images[1].' },
  template: TEMPLATE,
  marks: { enum: [true, false, 'auto'], description: 'criteria template: ✓ / ✗ / △ per criterion from the run. "auto" (default): ticks when the scene comes after the last browser scene; true: always (the slide is drawn after the run); false: a plain numbered list.' },
  scenes: { type: 'array', minItems: 1, items: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'string', minLength: 1 }] }, description: 'how-to template: the scenes it lists, by number as written in the file or by title (default: every filmed browser scene).' },
  who: str('problem template: who the problem affects.'),
  goal: str('problem template: what the change is for.'),
  cta: str('closing template: the call to action ("Try it on QA today").'),
  contact: str('closing template: who to ask (a name, a channel, an address).'),
  chart: obj('Horizontal bars (a ```chart block in markdown: "label | value" lines).', {
    bars: { type: 'array', minItems: 1, maxItems: 10, items: obj('A bar.', { label: str('What it is.'), value: { type: 'number', description: 'Its length.' }, tone }, { required: ['label', 'value'] }) },
    unit: str('Shown after each value ("ms", "tokens").'), max: { type: 'number', description: 'The full-length value (default: the largest).' } }, { required: ['bars'] }),
  caption: str('A line under the image (in markdown, the alt text of the image).'),
  imageSide: bool('false: an image written last is a block below the rest, not beside it.'),
  note: str('Small print in the footer (a source, a date). For a takeaway, use "callout".'),
  reveal: { description: 'Build the slide in: each bullet, row, card, stat, flow box or paragraph appears in turn. true: one per sentence of the narration; a list: when each appears, as fractions of the narration ([0, 0.3, 0.6]).',
    anyOf: [{ type: 'boolean' }, { type: 'array', items: { type: 'number', minimum: 0, maximum: 1 } }] },
  theme: { enum: ['dark', 'light'], description: 'This slide only.' }, accent: str('This slide\'s accent colour (CSS).'),
  dim: bool('With "reveal": earlier items fade as each new one appears, so the current point stands out.'),
  use: str('A shared slide: platforms/<p>/slides/<name>.json, slides/<name>.json beside the tour, or a path to a .json file ({ "title", "narration", "slide" } or a slide). The other keys of this slide, and the narration of the scene, override it.'),
});
const slideStyle = obj('How slide scenes look (a platform\'s apply to its tours; the tour\'s win).', { theme: { enum: ['dark', 'light'], description: 'Default dark.' }, accent: str('Accent colour (CSS), e.g. "#1f6fd1".'), footer: str('Footer text on every slide.'),
  logo: str('A logo image drawn on title, closing and framed slides; a path relative to the file that sets it (platform.json or the tour).'),
  font: str('The slides\' font: a CSS font-family list ("Inter, Segoe UI, sans-serif"), or a .woff2 / .woff / .ttf / .otf file relative to the file that sets it.') });
const bookends = { description: 'Standard slides added with no authoring (--bookends / --no-bookends win): true adds title and criteria at the start and results and closing at the end (criteria and results only when the story has acceptance criteria); or { "start", "end" }: the templates to add at each end, in order.',
  anyOf: [{ type: 'boolean' }, obj('Which templates to add at each end.', { start: { type: 'array', items: { enum: TEMPLATE_NAMES }, description: 'Templates before the first scene.' }, end: { type: 'array', items: { enum: TEMPLATE_NAMES }, description: 'Templates after the last scene.' } })] };
/** Who a video is for (src/audiences.mjs): a built-in (marketing, sales, engineering, training, support, exec) refined key by key, or a new one. */
const audience = obj('An audience: who the video is for. Its tone guides the narration variants (aft retell writes them); its voice, rate, captions and scene rules apply when a run picks it with --audience. On a platform or tour, a built-in name refines the built-in key by key; a new name is a custom audience.', {
  label: str('The name shown to people ("Sales"); default: the name, capitalized.'),
  description: str('What this audience is, for people.'),
  tone: str('How the narration speaks to them (aft retell gives it to the model): "benefits and outcomes, in the customer\'s words; no internals".'),
  voice: str('The narrator for this audience: an installed voice (short names work), or "@role" (a voice role). Between --voice and the tour\'s voice.'),
  rate: num('Speaking rate for this audience, -10 to 10. Between --rate and the tour\'s rate.', { minimum: -10, maximum: 10 }),
  voices: { type: 'object', additionalProperties: { type: 'string' }, description: 'Voice roles for this audience: role → voice ("customer": "Guy"); scenes use them as "voice": "@customer". Over the tour\'s and platform\'s "voices"; --voice-for wins.' },
  look: { enum: ['plain', 'polished'], description: 'How the video looks (data for the video look; not used by the engine yet).' },
  captions: { ...captions, description: 'Caption settings for this audience, over the tour\'s video.captions key by key (the same keys).' },
  maxSeconds: num('The video should be at most this long: validate (estimated) and run (measured) warn when it is longer.', { exclusiveMinimum: 0 }),
  intro: bool('Open with an intro card (data for the slide templates; not used by the engine yet).'),
  outro: str('A closing line or call to action ("Book a demo"; data for the slide templates).'),
  bookends: { type: 'array', items: { type: 'string' }, description: 'Slide template names for the cards before and after the tour ("title", "problem", "closing"; data for the slide templates).' },
  showChecks: bool('End with a "Checks that ran" slide listing every verify step.'),
  skipStyles: { type: 'array', items: { type: 'string' }, description: 'Scenes with one of these "style"s are left out of the video (still run and checked), unless the scene\'s "audiences" names this audience.' },
  sample: str('The line aft voices --try --audience speaks.'),
});
const AUDIENCE_NAME = '^[a-z][a-z0-9-]*$';
const audiences = { type: 'object', propertyNames: { pattern: AUDIENCE_NAME, not: { const: 'default' } }, additionalProperties: audience,
  description: 'Audiences (who a video is for): built-in names (marketing, sales, engineering, training, support, exec) refine the built-in key by key; new names add one. "default" is reserved (no audience). aft audiences lists them; --audience picks one or several.' };
const voiceRolesDef = { type: 'object', propertyNames: { pattern: '^[A-Za-z][A-Za-z0-9_-]*$' }, additionalProperties: { type: 'string' },
  description: 'Voice roles: role → voice ("narrator": "Jenny", "customer": "Guy"). A scene says "voice": "@customer". The platform\'s, then the tour\'s, then the audience\'s, then --voice-for win.' };
const narrationVariant = { anyOf: [
  { type: 'string', description: 'Reviewed narration for this audience.' },
  obj('Narration written by aft retell, not yet reviewed (aft retell --accept, or editing it into a plain string, marks it reviewed).', {
    text: str('The narration.'), generated: bool('Written by a model; not yet reviewed.'),
    basedOn: str('The hash of the default narration it was written from (an edited default makes it stale).') }, { required: ['text'] })] };
const scene = obj('One scene: narration over the steps that show it.', {
  slide,
  platform: str('This scene runs on another app: platforms/<name>/ (its baseUrl, login, known issues, fragments and data). Its sign-in is its own saved login, loaded into the same browser; pick its environment and role in the tour "platforms".'),
  voice: str('The narrator of this scene, when it is not the tour narrator (a second voice, for a dialogue or a quote): a voice name, or "@role" for a voice role ("voices", --voice-for). Wins over --voice.'),
  narrations: { type: 'object', propertyNames: { pattern: AUDIENCE_NAME }, additionalProperties: narrationVariant, description: 'Narration per audience: audience → text (reviewed), or { "text", "generated": true, "basedOn" } (written by aft retell, not yet reviewed). A run with --audience uses it instead of "narration"; an audience without one uses "narration".' },
  audiences: { type: 'array', items: { type: 'string', pattern: AUDIENCE_NAME }, description: 'Only these audiences see this scene (for the others it runs off camera, or a slide is left out).' },
  skipFor: { type: 'array', items: { type: 'string', pattern: AUDIENCE_NAME }, description: 'These audiences don\'t see this scene.' },
  style: str('What kind of scene it is, e.g. "verification" (a detail scene: audiences whose skipStyles list it leave it out).'),
  rate: num('Speaking rate of this scene, -10 to 10 (wins over --rate).', { minimum: -10, maximum: 10 }),
  title: str('Shown on title cards and in reports.'), narration: str('What the narrator says; the scene lasts as long as it does. Required unless "camera": false.'),
  camera: bool('false: off camera. The scene runs for real (unpaced, no narration needed), its checks still count and it is in the report and storyboard, but it is not in the video.'),
  url: str('Path opened off camera just before the scene starts.'), criteria: { type: 'array', items: { anyOf: [{ type: 'integer' }, { type: 'string' }] }, description: 'Acceptance criteria this scene demonstrates (1-based).' },
  steps: ref('steps'), comment: str('A note for people.'),
  unresolved: { type: 'array', items: { type: 'string' }, description: 'Story items the generator could not map to the app; recording refuses until resolved.' },
  todo: str('Work left for a person; recording refuses until removed.'),
  hold: num('Seconds the scene stays on screen after its narration ends, instead of the default pause (--tail, 0.75 s).', { minimum: 0 }),
  zoom: bool('false: the polished look never zooms in on this scene (the cursor, clicks and keys are still drawn). Presentation only: never makes --reuse record again.'),
}, { anyOf: [{ required: ['title'] }, { required: ['slide'], properties: { slide: { required: ['use'] } } }, { required: ['slide'], properties: { slide: { required: ['template'] } } }] });

const story = obj('The user story the tour verifies.', {
  id: str('Ticket id, e.g. TODO-202 (used in the run folder name).'), title: str('Story title.'), description: str('Story text.'),
  acceptanceCriteria: { type: 'array', items: { type: 'string' }, description: 'Numbered from 1 in scenes\' "criteria".' }, text: str('The story as pasted.'),
  project: { type: ['string', 'null'], description: 'The ticket\'s project key (Jira "RMS"): matched to a platform\'s "projects".' },
  source: obj('Where the story came from (aft make).', {
    kind: { enum: ['jira', 'file', 'stdin', 'text'], description: 'jira: fetched by key; file, stdin or text: given as text.' },
    key: str('The ticket key (RMS-6795).'), url: str('The ticket\'s URL.'), file: str('The story file.'),
  }, { required: ['kind'] }),
});

const PLATFORM_ONLY = { baseUrl: environment.properties.baseUrl, environments: { type: 'object', additionalProperties: environment, description: 'Stand-alone tours only.' },
  launch: environment.properties.launch, login: { description: 'Stand-alone tours only: { "role", "steps", "signedIn", "checkPath", "maxAgeMinutes" }.', type: 'object' },
  ready, errors, appErrors, mask, ignoreHTTPSErrors: bool('Stand-alone tours only.'), startPath: str('Stand-alone tours only.'), target: str('Stand-alone tours only: auth folder name.'),
  discover: { type: 'object', description: 'Stand-alone tours only.' } };

const decision = obj('A decision about one finding of a run of this story (made in the review, or by hand).', {
  finding: str('The finding\'s id (report.json / validation.json review.findings[].id).'),
  decision: { enum: ['script', 'workaround', 'app-issue', 'accept'], description: 'script: the script is wrong (fix the step); workaround: a real issue, worked around for now (with a story workaround); app-issue: a real app issue, the failure stands; accept: expected or good enough (weak evidence, a known issue that is fine here).' },
  note: str('Why.'), ticket: str('Where it is tracked.'), at: str('When (ISO date).'), by: str('Who proposed it, when not the person ("ai": an accepted AI fix).'),
  workaround: str('The story workaround this decision added (undoing the decision removes it).'), knownIssue: bool('This decision marked the step "knownIssue" (undoing it removes that).'),
}, { required: ['finding', 'decision'] });
const QUESTION_TYPES = ['choose-target', 'criterion-ambiguous', 'missing-data', 'role', 'blocked', 'confirm-destructive', 'record-this', 'free-text'];
const assumption = obj('A question the autopilot answered by rule instead of a person (aft make): what it assumed, so a person can check it.', {
  id: str('a1, a2, …'), kind: { enum: QUESTION_TYPES, description: 'The type of question it answered.' },
  text: str('The question.'), answer: str('The answer it took.'), rule: str('The rule that gave the answer.'),
  criterion: { anyOf: [{ type: 'integer' }, { type: 'string' }], description: 'The acceptance criterion it is about (1-based).' },
  scene: { type: 'integer', description: 'The scene it is about (1-based).' }, by: { const: 'autopilot' },
}, { required: ['id', 'kind', 'text', 'answer', 'rule'] });
const review = obj('The review of this story\'s runs: decisions about findings, carried over to every later run (they change how a result is read, never how the run executes).', {
  decisions: { type: 'array', items: decision, description: 'One per finding.' },
  assumptions: { type: 'array', items: assumption, description: 'What the autopilot assumed while writing the tour (aft make); criterion-ambiguous ones stay open findings until a person decides.' },
});

export const SCHEMAS = {
  common,
  tour: file('tour', 'AutoFeatureTour tour (*.tour.json)', 'What to show: scenes of narration and steps. Names its platform; holds no URLs, credentials, launch commands or app-wide settings (stand-alone tours without "platform" may, for quick experiments).', {
    type: 'object', additionalProperties: false, required: ['scenes'],
    properties: {
      ...$schemaProp,
      name: str('Run folder name (default: the file name).'), platform: str('The app: platforms/<platform>/.'),
      findings: str('The findings document of this tour (markdown, relative to the tour file): what the spike or investigation concluded. Every run writes <run>/findings/ (findings.md, findings.json, source.md) from it. Findings are "### F-1 · Title" headings with "- status: confirmed" (refuted, partial, open), "- severity:", "- evidence:" lines. aft scratch --from sets it to the document the deck came from.'),
      platforms: { type: 'object', description: 'Other apps the scenes visit (a scene with "platform": "<name>"): which environment and login role of each. Default: that platform defaults.', additionalProperties: obj('One other platform.', { env: str('Its environment (environments.json).'), role: str('Its login role (login.json).') }) },
      env: str('Default environment (--target overrides; default: the platform\'s default).'), role: str('Login role (--role overrides; default: login.json "default").'),
      fixtures: { type: 'array', items: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' }, description: 'Fixtures from the platform\'s fixtures/: data ({data.x}), setup/teardown and off-camera steps.' },
      story, scenes: { type: 'array', minItems: 1, items: scene, description: 'The scenes, in order.' },
      timeouts, retries: num('Retries for actions that time out (default 1).'), onError: { enum: ['fail', 'skip'], description: '"skip": an action that can\'t be done is skipped (checks still fail). Default fail.' },
      audiences, voices: voiceRolesDef,
      hooks, voice: str('The narrator: an installed voice (aft voices lists them); a short name works ("Zira"), or "@role" (a voice role). --voice and the audience\'s voice override it; the voice of a scene wins over all.'), rate: num('Speaking rate, -10 (slow) to 10 (fast); default 0. --rate overrides it.', { minimum: -10, maximum: 10 }), pronounce, viewport, trace,
      allowMocks: bool('Permit "mock" steps. Mocked responses are listed in the report; scenes a mock answered in get a "simulated data" caption. Refused for "style": "verification".'),
      mocks: { type: 'array', items: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' }, description: 'Mock sets from the platform\'s mocks/ folder, applied off camera before the first scene (needs allowMocks).' },
      video,
      slides: slideStyle, bookends,
      pages: str('Stand-alone tours only: a folder of static pages (relative to the tour file) served on a free local port for the run. It is the tour\'s baseUrl, so goto paths are files in it ("index.html?s=2"). Copied into the run folder with the tour.'),
      comment: str('A note for people.'), style: str('Generation hint (verification, demo, training, explainer); the engine ignores it, except that an explainer gets no review of criteria.'),
      generatedBy: str('Which planner wrote it.'), plannedAt: str('When it was generated.'), draft: bool('Generated with gaps; recording refuses unless --allow-draft.'),
      needs: { type: 'array', items: { type: 'string' }, description: 'What a draft still needs.' },
      workarounds: { ...workarounds, description: 'Known issues for this story only, after the platform\'s and environment\'s rules (the same name refines one, "off": true turns it off for this story). Mark a real app issue worked around for now with "issue".' },
      review,
      stage: obj('Staging ("do / redo until here", aft stage): how the live app is handed off.', {
        role: str('The role to hand off as (a second window with the saved login of that role); default: the tour role. --as overrides.'),
        note: str('Hand-off text shown on the stage card: what to try by hand from there.'),
      }),
      ...PLATFORM_ONLY,
    },
  }),
  platform: file('platform', 'AutoFeatureTour platform (platforms/<name>/platform.json)', 'How the app behaves wherever it runs.', {
    type: 'object', additionalProperties: false,
    properties: { ...$schemaProp, comment: str('A note for people.'), ready, errors, appErrors, ignore: appErrors.properties.ignore, mask, pronounce, viewport, slides: slideStyle, bookends, voice: str('The default narrator for the tours of this platform (aft voices lists them).'), rate: num('Default speaking rate, -10 to 10.', { minimum: -10, maximum: 10 }),
      ignoreHTTPSErrors: bool('Accept self-signed certificates.'), startPath: str('Where sessions and discovery start (default /).'),
      projects: { type: 'array', items: { type: 'string' }, description: 'Ticket project keys of this app (Jira "RMS"): aft make picks this platform for their tickets.' },
      discover: obj('Discovery hints.', { paths: { type: 'array', items: { type: 'string' }, description: 'Extra paths to crawl.' } }),
      concurrency, timeouts, retries: num('Retries for actions that time out (default 1).'), trace, video, workarounds, audiences, voices: voiceRolesDef, data: { type: 'object', description: 'Values for {data.<key>} in login steps, fixtures and tours (credentials: username, password…). Strings may use {env:NAME}. Environment data overrides the platform data; fixture data overrides both.' } },
  }),
  environments: file('environments', 'AutoFeatureTour environments (platforms/<name>/environments.json)', 'Where the app runs: one entry per environment, plus "default".', {
    type: 'object', properties: { ...$schemaProp, default: str('The environment used when none is given.') },
    additionalProperties: environment,
  }),
  login: file('login', 'AutoFeatureTour login (platforms/<name>/login.json)', 'How to sign in, per role. Credentials only as "{env:NAME}" (environment or .env). Saved state: auth/<platform>/<env>/<role>.json.', {
    type: 'object', additionalProperties: false, required: ['roles'],
    properties: { ...$schemaProp, comment: str('A note for people.'), default: str('Role used when none is given.'),
      signedIn: str('CSS of an element only a signed-in page shows; how an expired session is noticed.'), checkPath: str('Path opened to check the session (default startPath).'),
      maxAgeMinutes: num('Sign in again when the saved state is older than this.'),
      roles: { type: 'object', description: 'Role name → its sign-in steps.', additionalProperties: obj('A role.', { steps: ref('steps'), comment: str('A note.') }, { required: ['steps'] }) } },
  }),
  fragment: file('fragment', 'AutoFeatureTour fragment (platforms/<name>/fragments/<fragment>.json)', 'Reusable steps, called as { "use": "<fragment>", "with": { … } }; parameters are {args.<name>} in its steps.', {
    type: 'object', additionalProperties: false, required: ['steps'],
    properties: { ...$schemaProp, description: str('What it does (shown to authors).'),
      params: { type: 'object', description: 'Parameters: name → { required } or { default }. Unknown and missing required ones are refused.',
        additionalProperties: obj('A parameter.', { required: bool('Must be given.'), default: { description: 'Value when not given.' }, description: str('What it is.') }) },
      steps: ref('steps') },
  }),
  fixture: file('fixture', 'AutoFeatureTour fixture (platforms/<name>/fixtures/<fixture>.json)', 'Test data a tour needs: values, hooks to create/remove it, and browser steps run off camera before the first scene.', {
    type: 'object', additionalProperties: false,
    properties: { ...$schemaProp, description: str('What it sets up.'), data: { type: 'object', description: 'Values, as {data.<key>} in tours and steps.' },
      items: { type: 'array', items: fixtureItem, description: 'Paired setup/teardown items, run in order before the browser starts; undone in reverse after it closes, and only the ones that ran. Each is recorded in the run\'s ledger.json before it runs, so `aft cleanup` can finish the undo after a crash.' },
      setup: { type: 'array', items: hook, description: 'Before the browser starts (run from fixtures/). Older form: prefer "items".' }, teardown: { type: 'array', items: hook, description: 'After the browser closes, if every setup hook ran. Older form: prefer "items".' },
      checkSteps: { ...ref('steps'), description: 'Browser checks, off camera before "steps": if they all pass, the data is already in place and "steps" are skipped.' },
      steps: { ...ref('steps'), description: 'Browser steps, off camera before the first scene.' },
      cleanupSteps: { ...ref('steps'), description: 'Browser steps that undo "steps", off camera after the last scene, before the browser closes (also when a scene failed). Skipped when "checkSteps" found the data already in place.' },
      readOnly: bool('This fixture only reads existing data (nothing to clean up), even on a shared environment.') },
  }),
  mocks: file('mocks', 'AutoFeatureTour mock set (platforms/<name>/mocks/<set>.json)', 'Canned responses a tour can opt into with "mocks": ["<set>"] (and "allowMocks": true). Mocked runs are not end to end; reports and captions say so.', {
    type: 'object', additionalProperties: false, required: ['mocks'],
    properties: { ...$schemaProp, description: str('What it simulates and why.'), mocks: { type: 'array', minItems: 1, items: ref('action_mock'), description: 'mock steps.' } },
  }),
  // Not a definition file: the state of a conversation (aft generate --converse), written by the engine
  // (src/converse.mjs) into its run folder. Published so the UI and other tools can read it.
  conversation: file('conversation', 'AutoFeatureTour conversation (out/<story>/<run>/conversation.json)', 'The state of "generate as a conversation": the turns, the questions and answers, the per-scene state. The draft tour is tour.json next to it.', {
    type: 'object', required: ['schema', 'state', 'turns', 'scenes'],
    properties: {
      schema: { const: 'aft-conversation/1' }, name: str('The tour name (the story id).'), story: { ...story, additionalProperties: true }, platform: str('The platform.'), env: { type: ['string', 'null'] }, role: { type: ['string', 'null'] },
      style: { type: ['string', 'null'] }, stageName: str('The stage the probes run on (stage-conv-…).'), headless: bool('Started with --headless: later turns stage headless too (unless --headed).'), claudeSessionId: { type: ['string', 'null'], description: 'The Claude session resumed each turn.' },
      state: { enum: ['exploring', 'waiting', 'recording', 'done', 'failed'], description: 'waiting: on the person (questions, or nothing more to probe); done: the agent has nothing left (finished: true once --finish wrote the tour).' },
      finished: bool('--finish validated the draft and wrote the tour; the stage was ended.'), error: str('Why the last turn failed.'),
      turns: { type: 'array', items: obj('One turn.', { who: { enum: ['agent', 'person', 'tool', 'autopilot'], description: 'autopilot: answers given by rule (aft make), not by a person.' }, at: str('When.'), text: str('The message.'),
        questions: { type: 'array', items: { type: 'string' } }, answers: { type: 'object' }, probes: { type: 'array', items: { type: 'object' } },
        sceneUpdates: { type: 'array' }, proposals: { type: 'array', items: { type: 'string' } }, recorded: { type: 'object' }, validation: { type: 'object' }, probesDropped: num('Probes asked for after the budget ran out.') }, { required: ['who', 'text'], additionalProperties: true }) },
      questions: { type: 'array', items: obj('A question to the person.', { id: str('q1, q2, …'), type: { enum: QUESTION_TYPES },
        text: str('The question.'), scene: num('The scene it is about.'), options: { type: 'array', items: { type: 'object' } }, evidence: str('What the agent saw.'), open: bool('Not answered yet.'), answer: str('The answer.') }, { required: ['id', 'type', 'text'], additionalProperties: true }) },
      decisions: { type: 'array', items: obj('An answer.', { question: str('The question id.'), type: { enum: QUESTION_TYPES }, text: str('The question.'), answer: str('The answer.'), at: str('When.'),
        by: { enum: ['person', 'autopilot'], description: 'Who answered (default: the person).' }, rule: str('autopilot: the rule that gave the answer.') }, { additionalProperties: true }), description: 'Every answer, in order.' },
      autopilot: bool('Answered by rules instead of a person (aft make).'),
      assumptions: { type: 'array', items: assumption, description: 'What the autopilot assumed (copied to the tour\'s review.assumptions).' },
      proposals: { type: 'array', items: obj('A change that belongs to the review, applied only if accepted.', { id: str('p1, …'), kind: { enum: ['workaround', 'decision'] }, status: { enum: ['proposed', 'accepted', 'rejected'] }, why: str('Why.') }, { required: ['id', 'kind', 'status'], additionalProperties: true }) },
      budget: obj('Probe budget.', { probes: num('Used.'), limit: num('For the whole conversation.'), perTurn: num('Rounds per turn.') }),
      scenes: { type: 'array', items: obj('A scene of the draft, with its state.', { state: { enum: ['planned', 'explored', 'recorded', 'verified'] }, title: str('Title.'), todo: str('Work left on it, as the agent sees it.') }, { additionalProperties: true }) },
      tried: { type: 'array', items: { type: 'string' }, description: 'Steps that passed a try on the stage (normalized JSON).' },
      recording: { type: 'object', description: 'While recording by hand: { scene, afterStep, dir }.' },
    },
    additionalProperties: true,
  }),
};

export const TYPES = ['tour', 'platform', 'environments', 'login', 'fragment', 'fixture', 'mocks'];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--write')) {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'schemas');
  fs.mkdirSync(dir, { recursive: true });
  for (const [k, v] of Object.entries(SCHEMAS)) fs.writeFileSync(path.join(dir, `${k}.schema.json`), JSON.stringify(v, null, 2) + '\n');
  console.log(`wrote ${Object.keys(SCHEMAS).length} schemas to ${dir}`);
}
