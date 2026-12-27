(() => {
  'use strict';
  const LOCALE = document.documentElement.lang || undefined;
  const $ = id => document.getElementById(id);
  const BUILDER = JSON.parse($('builder-data').textContent);

  // Question types, named and grouped as in Google Forms.
  const TYPES = {
    short: gettext("Short answer"), paragraph: gettext("Paragraph"),
    radio: gettext("Multiple choice"), checkbox: gettext("Checkboxes"), dropdown: gettext("Dropdown"),
    file: gettext("File upload"),
    scale: gettext('Linear scale'), rating: gettext("Rating"), grid: gettext("Multiple choice grid"), checkgrid: gettext("Checkbox grid"),
    date: gettext("Date"), time: gettext("Time"),
  };
  const CHOICE = new Set(['radio', 'checkbox', 'dropdown']);
  const BRANCHING = new Set(['radio', 'dropdown']);
  const GRIDS = new Set(['grid', 'checkgrid']);
  const GRADABLE = new Set(['short', 'radio', 'checkbox', 'dropdown']);
  const RATING_ICONS = [['star', gettext("Star")], ['heart', gettext("Heart")], ['thumbs-up', gettext("Thumbs up")]];

  const FILE_KINDS = {
    document: [gettext("Document"), '.doc,.docx,.txt,.eml'],
    presentation: [gettext("Presentation"), '.ppt,.pptx'],
    spreadsheet: [gettext("Spreadsheet"), '.xls,.xlsx,.csv'],
    pdf: ['PDF', '.pdf'],
    image: [gettext("Image"), '.heic,.png,.jpeg,.jpg,.webp,.ico'],
    video: [gettext("Video"), '.mp4,.mov,.avi,.mkv,.webm'],
    audio: [gettext("Audio"), '.mp3'],
  };
  const FILE_EXTENSIONS = [
    ...Object.values(FILE_KINDS).flatMap(([, extensions]) => extensions.split(',').map(ext => ext.slice(1))),
    'zip', 'rar', '7z', 'tar',
  ];
  const FILE_COUNTS = [1, 5, 10];
  const FILE_SIZES = { '1 MB': 2 ** 20, '10 MB': 10 * 2 ** 20 };

  // Response validation, as offered per type in Google Forms.
  const RULES = {
    number: [gettext("Number"), { gt: gettext("Greater than"), gte: gettext("Greater than or equal to"), lt: gettext("Less than"), lte: gettext("Less than or equal to"), eq: gettext("Equal to"), ne: gettext("Not equal to"), between: gettext("Between"), notbetween: gettext("Not between"), isnum: gettext("Is number"), whole: gettext("Whole number") }],
    text: [gettext("Text"), { contains: gettext("Contains"), notcontains: gettext("Doesn't contain"), email: gettext("Email"), url: gettext("URL") }],
    length: [gettext("Length"), { maxlen: gettext("Maximum character count"), minlen: gettext("Minimum character count") }],
    regex: [gettext("Regular expression"), { rcontains: gettext("Contains"), rnotcontains: gettext("Doesn't contain"), matches: gettext("Matches"), notmatches: gettext("Doesn't match") }],
    count: [gettext("Selection"), { atleast: gettext("Select at least"), atmost: gettext("Select at most"), exactly: gettext("Select exactly") }],
  };
  const RULE_KINDS = { short: ['number', 'text', 'length', 'regex'], paragraph: ['length', 'regex'], checkbox: ['count'] };
  const NO_VALUE = new Set(['isnum', 'whole', 'email', 'url']);
  const TWO_VALUES = new Set(['between', 'notbetween']);
  const MONTHS = Array.from({ length: 12 }, (_, month) => new Date(2024, month, 1).toLocaleString(LOCALE, { month: 'long' }));
  const REQUIRED_MSG = gettext("This question is required.");

  const DEFAULT_SETTINGS = {
    label: '', quiz: false, showMissed: true, showCorrect: true, showPoints: true,
    collectName: true, allowEdit: false, limitOne: false, accepting: false, showInOpenForms: true, public: false, approval: false,
    progress: false, shuffle: false, confirmation: gettext("Thank you! Your response has been recorded."), another: true,
    requiredDefault: false, defaultPoints: 1,
  };

  // Drag settings copied from ephios' disposition view (static/ephios/js/disposition.js).
  const EPHIOS_SORTABLE = {
    sort: true, filter: '.do-not-drag', preventOnFilter: false, emptyInsertThreshold: 20, fallbackTolerance: 5,
    animation: 150, easing: 'cubic-bezier(1, 0, 0, 1)', scrollSensitivity: 150, scrollSpeed: 15,
  };

  let counter = 0;
  const newId = () => `f${Date.now().toString(36)}${(counter++).toString(36)}`;
  const range = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
  const now = () => new Date().toISOString();
  const pointsEn = n => interpolate(ngettext('%s point', '%s points', n), [n]);
  const formatTime = iso => new Date(iso).toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });

  // Data -------------------------------------------------------------------

  function question(type, label = '', extra = {}) {
    const base = {
      id: newId(), description: '', showDescription: false, required: false,
      options: [1, 2].map(n => interpolate(gettext('Option %s'), [n])), goTo: ['next', 'next'], other: false, shuffle: false, goToByAnswer: false,
      validate: false, validation: { kind: '', op: '', a: '', b: '', error: '' },
      scale: { min: 1, max: 5, minLabel: '', maxLabel: '' },
      rating: { levels: 5, icon: 'star' },
      rows: [interpolate(gettext('Row %s'), [1])], cols: [interpolate(gettext('Column %s'), [1])], oneColumn: false,
      date: { year: true, time: false }, duration: false, hours: false,
      file: { restrict: false, kinds: [], maxFiles: 1, maxSize: '10 MB' },
      points: 1, correct: [], correctText: [],
    };
    const item = { ...base, ...extra, type, label };
    item.other = ['radio', 'checkbox'].includes(type) && item.other;
    item.optionIds = item.options.map((_, i) => extra.optionIds?.[i] || `${item.id}c${i}`);
    if (['radio', 'dropdown'].includes(type)) item.correct = item.correct.slice(0, 1);
    for (const key of ['validation', 'scale', 'rating', 'date', 'file']) item[key] = { ...base[key], ...(extra[key] || {}) };
    if (item.validate) fixValidation(item);
    item.file.maxSize = item.file.maxSize in FILE_SIZES ? item.file.maxSize : '10 MB';
    item.file.kinds = item.file.kinds.filter(kind => kind in FILE_KINDS);
    return item;
  }

  const section = (title, questions = [], description = '') => ({ id: newId(), title, description, after: 'next', questions });

  // Working hours need a full date and a clock time.
  const takesHours = item => item.type === 'date' && item.date.year && item.date.time;

  function fixValidation(item) {
    const kinds = RULE_KINDS[item.type];
    if (!kinds) { item.validate = false; return; }
    if (!kinds.includes(item.validation.kind)) item.validation = { kind: kinds[0], op: '', a: '', b: '', error: '' };
    const v = item.validation;
    if (!(v.op in RULES[v.kind][1])) v.op = Object.keys(RULES[v.kind][1])[0];
  }

  function blankForm() {
    return { id: newId(), title: '', description: '', settings: { ...DEFAULT_SETTINGS }, sections: [section('', [question('radio', '')])], updated: now() };
  }

  // Storage --------------------------------------------------------------
  // Forms and answers live in our self-hosted Formbricks, reached through ephios (plugins/forms/builder.py).
  // A form is a Formbricks survey whose blocks and elements use Formbricks' shapes, so Formbricks validates
  // the answers; metadata.ephios keeps this builder's own settings. An answer is a Formbricks response with
  // Formbricks' value shapes, and the builder's record rides along in the hidden field "ephios".

  const SURVEYS = $('app').dataset.surveys;
  const RESPONSES = $('app').dataset.responses;
  const FILES = $('app').dataset.files;
  const language = new Intl.Locale(LOCALE || 'en').maximize();
  const LANGUAGE = `${language.language}-${language.region}`;
  const RATING_RANGES = new Set([3, 4, 5, 6, 7, 10]);

  function validateForm(f) {
    for (const item of questionsOf(f)) if (item.validate && item.validation.kind === 'regex') {
      try { new RegExp(item.validation.a); }
      catch (error) { throw new Error(interpolate(gettext('Enter a valid regular expression for "%s".'), [item.label])); }
    }
    for (const item of questionsOf(f)) for (const values of CHOICE.has(item.type) ? [[...item.options, ...(item.other ? [gettext('Other')] : [])]] : GRIDS.has(item.type) ? [item.rows, item.cols] : []) {
      if (values.some(value => !value.trim()) || new Set(values.map(value => value.trim())).size !== values.length) {
        throw new Error(interpolate(gettext('Enter distinct, nonempty choices for "%s".'), [item.label || gettext('Untitled question')]));
      }
    }
    const visited = new Set();
    const canFinish = index => {
      if (index === f.sections.length) return true;
      if (visited.has(index)) return false;
      visited.add(index);
      const part = f.sections[index];
      let targets = [part.after || 'next'];
      for (const item of part.questions.filter(item => BRANCHING.has(item.type) && item.goToByAnswer)) {
        if (item.required && !item.other) targets = [];
        targets.push(...item.options.map((_, choice) => item.goTo[choice] || 'next'));
      }
      return [...new Set(targets)].some(target => {
        const next = f.sections.findIndex(section => section.id === target);
        return target === 'submit' || canFinish(next < 0 ? index + 1 : next);
      });
    };
    if (!canFinish(0)) throw new Error(gettext("The form's routing does not reach Submit."));
  }

  function toElement(item, language = LANGUAGE) {
    const text = value => ({ [language]: value });
    const base = { id: item.id, headline: text(item.label || gettext("Untitled form")), required: Boolean(item.required) };
    if (item.showDescription && item.description) base.subheader = text(item.description);
    if (item.validate && RULE_KINDS[item.type]) base.validation = validationRules(item.validation, item.id);
    const shuffleOption = item.shuffle ? 'all' : 'none';
    const choices = () => [
      ...item.options.map((option, i) => ({ id: item.optionIds[i], label: text(option) })),
      ...(item.other ? [{ id: 'other', label: text(gettext("Other")) }] : []),
    ];
    const labels = (list, prefix, fallback) =>
      list.map((label, i) => ({ id: `${item.id}${prefix}${i}`, label: text(label || interpolate(fallback, [i + 1])) }));
    switch (item.type) {
      case 'info':
        return { ...base, type: 'cta', required: false, buttonExternal: false };
      case 'paragraph':
        return { ...base, type: 'openText', inputType: 'text', longAnswer: true };
      case 'radio':
        return { ...base, type: 'multipleChoiceSingle', choices: choices(), shuffleOption };
      case 'dropdown':
        return { ...base, type: 'multipleChoiceSingle', choices: choices(), shuffleOption, displayType: 'dropdown' };
      case 'checkbox':
        return { ...base, type: 'multipleChoiceMulti', choices: choices(), shuffleOption };
      case 'grid':
      case 'checkgrid':
        return {
          ...base, type: 'matrix', allowMulti: item.type === 'checkgrid', shuffleOption: 'none',
          rows: labels(item.rows, 'r', gettext('Row %s')), columns: labels(item.cols, 'k', gettext('Column %s')),
        };
      case 'rating': {
        if (!RATING_RANGES.has(item.rating.levels)) break;
        const scale = item.rating.icon === 'heart' ? 'heart' : 'star';
        return { ...base, type: 'rating', scale, range: item.rating.levels };
      }
      case 'scale': {
        const range = item.scale.max - item.scale.min + 1;
        if (item.scale.min !== 1 || !RATING_RANGES.has(range)) break;
        return {
          ...base, type: 'rating', scale: 'number', range,
          ...(item.scale.minLabel ? { lowerLabel: text(item.scale.minLabel) } : {}),
          ...(item.scale.maxLabel ? { upperLabel: text(item.scale.maxLabel) } : {}),
        };
      }
      case 'date':
        if (!item.date.year) break;
        return { ...base, type: 'date', format: 'd-M-y', withTime: Boolean(item.date.time) };
      case 'time':
        return { ...base, type: 'openText', inputType: item.duration ? 'text' : 'time' };
    }
    if (item.type === 'file') {
      // Formbricks takes at most 10 MB per file, and only its own file types.
      return { ...base, type: 'fileUpload', allowMultipleFiles: item.file.maxFiles > 1, maxSizeInMB: Math.min(10, FILE_SIZES[item.file.maxSize] / 2 ** 20),
        ...(item.file.restrict && item.file.kinds.length ? { allowedFileExtensions: item.file.kinds.flatMap(kind => FILE_KINDS[kind][1].split(',').map(ext => ext.slice(1))) } : {}) };
    }
    if (['scale', 'rating'].includes(item.type)) {
      const [min, max] = item.type === 'scale' ? [item.scale.min, item.scale.max] : [1, item.rating.levels];
      return { ...base, type: 'openText', inputType: 'number', validation: { logic: 'and', rules: [
        { id: `${item.id}min`, type: 'minValue', params: { min } },
        { id: `${item.id}max`, type: 'maxValue', params: { max } },
        { id: `${item.id}whole`, type: 'pattern', params: { pattern: '^\\d+$' } },
      ] } };
    }
    // Short answers and settings Formbricks has no element for are stored as text.
    return { ...base, type: 'openText', inputType: item.validate && item.validation.kind === 'number' ? 'number' : 'text' };
  }

  function toSurvey(f) {
    const language = f.language || LANGUAGE;
    const text = value => ({ [language]: value });
    const ending = f.endingId || `${f.sections[0].id}end`;
    const target = (value, index) => value === 'submit' ? ending
      : f.sections.some(part => part.id === value) ? value : f.sections[index + 1]?.id || ending;
    const route = (id, n, condition, goTo) => ({
      id: `${id}route${n}`,
      conditions: { id: `${id}group${n}`, connector: 'and', conditions: [{ id: `${id}condition${n}`, ...condition }] },
      actions: [{ id: `${id}jump${n}`, objective: 'jumpToBlock', target: goTo }],
    });
    return {
      name: f.title || gettext("Untitled form"),
      status: f.settings.accepting ? 'inProgress' : 'paused',
      metadata: { ephios: f },
      hiddenFields: { enabled: true, fieldIds: ['ephios'] },
      welcomeCard: { enabled: Boolean(f.description), headline: text(f.title || gettext('Untitled form')), subheader: text(f.description), timeToFinish: false, showResponseCount: false },
      blocks: f.sections.map((part, i) => {
        // Formbricks' first matching rule wins; our last answered branching question wins.
        const byAnswer = [...part.questions].reverse().filter(item => BRANCHING.has(item.type) && item.goToByAnswer).flatMap(item => item.options.map((_, choice) =>
          route(item.id, choice, { leftOperand: { type: 'element', value: item.id }, operator: 'equals', rightOperand: { type: 'static', value: item.optionIds[choice] } }, target(item.goTo[choice], i))));
        const after = target(part.after, i);
        // Formbricks takes a fallback only beside a rule, so a section that always jumps gets one rule leading the same way.
        const logic = byAnswer.length || after === target('next', i) ? byAnswer
          : [route(part.id, '', { leftOperand: { type: 'hiddenField', value: 'ephios' }, operator: 'isSet' }, after)];
        return {
          id: part.id, name: part.title || interpolate(gettext('Section %s'), [i + 1]),
          elements: [
            ...(part.title || part.description || !part.questions.length ? [toElement({ id: `${part.id}intro`, type: 'info', label: part.title || gettext('Untitled section'), description: part.description, showDescription: true }, language)] : []),
            ...part.questions.map(item => toElement(item, language)),
          ],
          logic, ...(logic.length ? { logicFallback: after } : {}),
        };
      }),
      endings: [{ id: ending, type: 'endScreen', headline: text(f.settings.confirmation || gettext("Thank you!")) }],
    };
  }

  const fromSurvey = doc => {
    const saved = doc.metadata.ephios;
    return {
      ...saved, id: doc.id, title: doc.name, updated: doc.updatedAt,
      language: doc.languages?.find(language => language.default)?.language.code || saved.language || LANGUAGE,
      endingId: doc.endings?.[0]?.id,
      // Formbricks decides: a form without single-use links opens for anyone with its link, and only a running one takes answers.
      settings: { ...DEFAULT_SETTINGS, ...saved.settings, public: Boolean(saved.settings.public && BUILDER.publicUrl), accepting: doc.status === 'inProgress' },
      sections: saved.sections.map(part => ({
        ...part,
        questions: part.questions.filter(raw => TYPES[raw.type] || raw.type === 'info').map(raw => question(raw.type, raw.label, raw)),
      })),
    };
  };

  async function call(method, url, body) {
    const upload = body instanceof FormData;
    const response = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { ...(!upload ? { 'Content-Type': 'application/json' } : {}), 'X-CSRFToken': getCookie('csrftoken') },
      body: upload ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await response.json().catch(() => null);
    if (response.redirected) throw new Error(gettext('Your session has expired. Sign in again in another tab, then retry.'));
    if (response.ok && response.status !== 204 && !json) throw new Error(gettext('Invalid response from the server.'));
    if (!response.ok) {
      const problem = json && json.invalid_params && json.invalid_params[0];
      throw new Error((problem && problem.reason) || (json && (json.detail || json.title || json.message)) || interpolate(gettext("Formbricks returned status %s"), [response.status]));
    }
    return json && json.data;
  }

  // What Formbricks holds, by id, so a save only sends the forms that changed.
  const syncedForms = new Map();
  const surveyVersions = new Map();

  function rename(oldId, newId) {
    if (view.formId === oldId) view.formId = newId;
    if (location.hash.includes(oldId)) window.history.replaceState(null, '', location.hash.replace(oldId, newId));
    // Buttons and links on the page keep the old id until the next render.
    for (const node of document.querySelectorAll(`[data-f="${oldId}"], [href*="${oldId}"]`)) {
      for (const name of ['data-f', 'href']) if (node.hasAttribute(name)) node.setAttribute(name, node.getAttribute(name).replace(oldId, newId));
    }
  }

  async function sync() {
    for (const f of store.forms) {
      f.language ||= LANGUAGE;
      const snapshot = JSON.stringify(toSurvey(f));
      if (syncedForms.get(f.id) === snapshot) continue;
      validateForm(f);
      const creating = !syncedForms.has(f.id);
      const body = JSON.parse(snapshot);
      // Formbricks reads a new question in a removed one's place as a changed id, so removed ones first move last and leave in the save after.
      const kept = new Set(body.blocks.flatMap(block => block.elements.map(element => element.id)));
      const removed = creating ? [] : JSON.parse(syncedForms.get(f.id)).blocks.flatMap(block => block.elements).filter(element => !kept.has(element.id));
      if (removed.length) {
        const blocks = [...body.blocks.slice(0, -1), { ...body.blocks.at(-1), elements: [...body.blocks.at(-1).elements, ...removed] }];
        surveyVersions.set(f.id, (await call('PATCH', `${SURVEYS}${f.id}/`, { ...body, blocks, updatedAt: surveyVersions.get(f.id) })).updatedAt);
      }
      const saved = await call(creating ? 'POST' : 'PATCH', creating ? SURVEYS : `${SURVEYS}${f.id}/`, {
        ...body, ...(creating ? { defaultLanguage: f.language } : { updatedAt: surveyVersions.get(f.id) }),
      });
      if (creating) {
        const oldId = f.id;
        f.id = saved.id;
        rename(oldId, f.id);
        body.metadata.ephios.id = f.id;
      }
      surveyVersions.set(f.id, saved.updatedAt);
      syncedForms.set(f.id, JSON.stringify(body));
    }
  }

  async function load() {
    const { surveys, responses } = await call('GET', RESPONSES);
    const docs = surveys.filter(doc => doc.metadata && doc.metadata.ephios);
    for (const doc of docs) if (doc.archivedAt) archivedIds.add(doc.id);
    for (const doc of docs) if (doc.history) historyIds.set(doc.id, doc.history);
    store.forms = docs.map(fromSurvey);
    for (const f of store.forms) {
      syncedForms.set(f.id, JSON.stringify(toSurvey(f)));
      surveyVersions.set(f.id, f.updated);
    }
    store.responses = responses;
    route();
  }

  let store = { forms: [], responses: [] };
  let form = null;
  let view = { page: 'forms' };
  let mode = 'none';
  let active = null;
  let keyOpen = null;
  let page = 0;
  let history = [];
  let sent = false;
  let result = null;
  let editingId = null;
  let pendingEdit = null;
  let undo = null;
  let toastTimer = null;
  let respView = 'summary';
  let respPerson = '';
  let respQuestion = null;
  let showArchived = false;
  const archivedIds = new Set();
  const historyIds = new Map();
  const answers = new Map();
  const drafts = new Map();
  let requestKey = crypto.randomUUID();
  const orders = new Map();
  const openPanels = new Set();

  let syncing = Promise.resolve();
  const toastError = error => showToast(error.message, null, 'alert-danger');
  // After the pending save, so a form created a moment ago already has its Formbricks id.
  const afterSync = step => {
    syncing = syncing.then(sync).then(step).catch(toastError);
  };
  const syncNow = () => {
    afterSync(() => $('form-changes')?.toggleAttribute('hidden', !changed()));
  };
  // Like Odoo's form view: edits to a form wait for Save or Discard, and leaving the form saves them.
  const changed = () => Boolean(form) && syncedForms.get(form.id) !== JSON.stringify(toSurvey(form));
  const save = () => {
    undo = null;
    document.querySelector('[data-undo]')?.remove();
    if (form) form.updated = now();
    $('form-changes')?.removeAttribute('hidden');
  };
  const formById = id => store.forms.find(f => f.id === id) || null;
  const responsesOf = id => store.responses.filter(r => r.formId === id);
  const questionsOf = f => f.sections.flatMap(part => part.questions).filter(item => item.type !== 'info');
  const answered = item => responsesOf(form.id).some(r => Object.hasOwn(r.answers, item.id));
  const unusedLabel = (list, pattern) => range(1, list.length + 1).map(n => interpolate(pattern, [n])).find(label => !list.includes(label));
  const respondent = r => (r.anonymous ? gettext("Anonymous") : r.user);
  const responsePerson = r => r.person || respondent(r);
  const selectedResponses = () => responsesOf(form.id).filter(r => !respPerson || responsePerson(r) === respPerson).sort((a, b) => a.time.localeCompare(b.time));
  // An approval's state as a pill, with stock ephios' state label from the server.
  const STATE_PILLS = { executed: 'text-bg-success', denied: 'text-bg-danger', failed: 'text-bg-danger' };
  const approvalPill = r => (r.approval ? el('span', { class: `badge rounded-pill ms-1 ${STATE_PILLS[r.approval.state] || 'text-bg-warning'}`, text: r.approval.label }) : null);
  // Members change an answer only while the form takes answers and no manager has decided on it.
  const editable = (f, r) => Boolean(f && !f.settings.quiz && f.settings.allowEdit && f.settings.accepting && (!r.approval || ['needs_confirmation', 'failed'].includes(r.approval.state)));
  // An approved answer is kept: the server refuses to delete it.
  const deletable = r => r.approval?.state !== 'executed';
  // Beside another badge it is a plain badge, as stock's are: badge-eventtype's overflow lifts it on Safari.
  const badgeClass = (f, alone = true) => `badge${alone ? ' badge-eventtype' : ''} ${f.settings.quiz ? 'text-bg-primary' : 'text-bg-info'}`;
  const pill = (f, alone) => el('span', { class: badgeClass(f, alone), text: f.settings.label || (f.settings.quiz ? gettext("Quiz") : gettext("Form")) });
  const fileUrls = (r, item) => {
    const value = r.answers?.[item.id];
    return Array.isArray(value) && value.every(url => typeof url === 'string') ? value : [];
  };
  function fileName(url) {
    let name = url.split('/').pop().split('?')[0];
    try { name = decodeURIComponent(name); } catch (error) { /* Keep a malformed name readable. */ }
    return name.replace(/--fid--[^.]+(?=\.[^.]+$)/, '');
  }
  const fileLinks = (r, item) => fileUrls(r, item).map((url, index) => {
    const allowed = BUILDER.canEdit || (r.mine && r.files?.[item.id]?.includes(url));
    return el(allowed ? 'a' : 'span', { class: 'd-block text-break', href: allowed && `${FILES}?response=${r.id}&element=${item.id}&index=${index}`, target: allowed && '_blank', rel: allowed && 'noopener', text: fileName(url) });
  });

  // DOM helpers ------------------------------------------------------------

  function el(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) {
      if (value === false || value == null) continue;
      if (key === 'class') node.className = value;
      else if (key === 'style') node.style.cssText = value;
      else if (key === 'text') node.textContent = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    node.append(...children.flat().filter(child => child != null && child !== false));
    return node;
  }

  const cardOf = (cardClass, bodyClass, ...children) => el('div', { class: cardClass }, el('div', { class: bodyClass }, ...children));

  const icon = (name, extraClass = '') => el('i', { class: `fas fa-${name} ${extraClass}`, 'aria-hidden': 'true' });

  const iconButton = (name, label, attributes, cls = 'btn btn-secondary') =>
    el('button', { type: 'button', class: cls, 'aria-label': label, title: label, ...attributes }, icon(name));
  const removeButton = (label, attributes) => iconButton('times', label, attributes, 'btn btn-link btn-sm text-body-secondary flex-shrink-0');

  const selectEl = (attributes, entries, current) =>
    el('select', { class: 'form-select form-select-sm', ...attributes },
      ...entries.map(([value, label]) => el('option', { value, selected: String(value) === String(current) }, label)));
  // The attributes ephios' Select2Widget renders; handleForms() turns such selects into select2.
  const SELECT2 = { 'data-minimum-input-length': 0, 'data-allow-clear': 'false' };

  const bq = (item, path) => ({ 'data-q': item.id, 'data-bind': path });
  const bs = (part, path) => ({ 'data-s': part.id, 'data-bind': path });

  function getPath(object, path) {
    return path.split('.').reduce((node, key) => (node == null ? node : node[key]), object);
  }

  function setPath(object, path, value) {
    const keys = path.split('.');
    const last = keys.pop();
    keys.reduce((node, key) => node[key], object)[last] = value;
  }

  function find(id) {
    for (const part of form.sections) {
      const index = part.questions.findIndex(item => item.id === id);
      if (index >= 0) return { part, index, item: part.questions[index] };
    }
    return null;
  }

  const sectionOf = id => form.sections.find(part => part.id === id);

  function ownerOf(node) {
    if (node.dataset.q) return find(node.dataset.q).item;
    if (node.dataset.s) return sectionOf(node.dataset.s);
    return form;
  }

  function moveIndex(list, from, to) {
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
  }

  function remapIndex(index, from, to) {
    if (index === from) return to;
    if (from < to && index > from && index <= to) return index - 1;
    if (from > to && index >= to && index < from) return index + 1;
    return index;
  }

  function order(key, length, shuffle) {
    const plain = range(0, length - 1);
    if (!shuffle) return plain;
    if (orders.get(key)?.length !== length) {
      for (let i = plain.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [plain[i], plain[j]] = [plain[j], plain[i]];
      }
      orders.set(key, plain);
    }
    return orders.get(key);
  }

  const gotoEntries = () => [
    ['next', gettext("Continue to next section")],
    ...form.sections.map((part, index) => [part.id, interpolate(gettext('Go to section %s (%s)'), [index + 1, part.title || (index === 0 ? form.title || gettext('Untitled form') : gettext('Untitled section'))])]),
    ['submit', gettext("Submit form")],
  ];

  // Members get forms without the answer key, only whether a question has one.
  const isKeyed = item => item.keyed || (GRADABLE.has(item.type) && (item.type === 'short' ? item.correctText.some(text => text.trim()) : item.correct.length > 0));

  // Answer controls ----------------------------------------------------------

  // A ticked alternative of a sent answer keeps its full strength among the dimmed ones, as Google Forms shows a result.
  function choiceRow(kind, item, index, label, disabled, required, checked) {
    const id = `answer-${item.id}-${index}`;
    const strength = checked ? ' opacity-100' : '';
    return el('div', { class: 'form-check' },
      el('input', { class: `form-check-input${strength}`, type: kind, id, name: item.id, value: index, required, disabled, checked }),
      el('label', { class: `form-check-label${strength}`, for: id, text: label }));
  }

  function control(item, disabled) {
    const required = item.required && !disabled;
    const id = `answer-${item.id}`;
    const name = item.id;
    // An icon box followed by its fields, the parts a Bootstrap input group is built from.
    const part = (iconName, ...fields) => [el('span', { class: 'input-group-text px-1', 'aria-hidden': 'true' }, icon(iconName, 'fa-fw')), ...fields.flat()];
    const group = (...parts) => el('div', { class: 'input-group' }, ...parts);
    const clock = attributes => part('clock', disabled
      ? el('input', { class: 'form-control', type: 'text', disabled: true, placeholder: gettext('hh:mm'), 'aria-label': gettext("Time") })
      : el('input', { class: 'form-control', type: 'time', required, ...attributes }));
    switch (item.type) {
      case 'short': {
        const numeric = item.validate && item.validation.kind === 'number';
        const email = item.validate && item.validation.op === 'email';
        return el('input', { class: 'form-control', type: 'text', id, name, required, disabled, inputmode: numeric ? 'decimal' : email ? 'email' : null, autocomplete: 'off' });
      }
      case 'paragraph':
        return el('textarea', { class: 'form-control', id, name, rows: 3, required, disabled });
      case 'radio':
      case 'checkbox': {
        const kind = item.type === 'radio' ? 'radio' : 'checkbox';
        const otherId = `${id}-other`;
        return el('div', { role: kind === 'radio' ? 'radiogroup' : 'group', 'aria-labelledby': `label-${item.id}` },
          ...order(`o-${item.id}`, item.options.length, item.shuffle && !disabled)
            .map(index => choiceRow(kind, item, item.optionIds[index], item.options[index], disabled, kind === 'radio' && required)),
          item.other ? el('div', { class: 'form-check d-flex align-items-center gap-2' },
            el('input', { class: 'form-check-input mt-0', type: kind, id: otherId, name, value: 'other', disabled }),
            el('label', { class: 'form-check-label text-nowrap', for: otherId, text: gettext("Other:") }),
            el('input', { class: 'form-control form-control-sm', type: 'text', name: `${name}__other`, 'data-other': item.id, 'aria-label': gettext("Other"), disabled })) : null);
      }
      case 'dropdown':
        return el('select', { class: 'form-select w-auto mw-100', id, name, required, disabled },
          el('option', { value: '' }, gettext("Select")),
          ...order(`o-${item.id}`, item.options.length, item.shuffle && !disabled).map(index => el('option', { value: item.optionIds[index] }, item.options[index])));
      case 'file': {
        const kinds = item.file.restrict ? item.file.kinds : [];
        const max = item.file.maxFiles;
        const note = interpolate(ngettext('Upload at most %s file, up to %s each.', 'Upload at most %s files, up to %s each.', max), [max, item.file.maxSize]) + (kinds.length ? ` ${kinds.map(k => FILE_KINDS[k][0]).join(', ')}` : '');
        return [
          el('input', { class: 'form-control', type: 'file', id, name, required, disabled, multiple: max > 1, accept: kinds.length ? kinds.map(k => FILE_KINDS[k][1]).join(',') : FILE_EXTENSIONS.map(ext => `.${ext}`).join(',') }),
          el('div', { class: 'form-text', text: note }),
          ...[
            ...JSON.parse(answers.get(`${name}__urls`) || '[]').map((url, index) => [fileName(url), 'stored', index]),
            ...[...(answers.get(name) || [])].map((file, index) => [file.name, 'pending', index]),
          ].map(([label, kind, index]) => el('div', { class: 'd-flex align-items-center gap-2 small' },
            el('span', { class: 'text-break', text: label }),
            removeButton(interpolate(gettext('Remove %s'), [label]), { 'data-action': 'file-remove', 'data-q': item.id, 'data-kind': kind, 'data-index': index, disabled }))),
        ];
      }
      case 'scale': {
        const { min, max, minLabel, maxLabel } = item.scale;
        return el('div', { class: 'scale', role: 'radiogroup', 'aria-labelledby': `label-${item.id}` },
          minLabel ? el('span', { class: 'scale-label text-body-secondary', text: minLabel }) : null,
          ...range(min, max).map(value => el('label', { class: 'scale-option' },
            el('span', { text: String(value) }),
            el('input', { class: 'form-check-input m-0', type: 'radio', name, value, required, disabled }))),
          maxLabel ? el('span', { class: 'scale-label text-body-secondary', text: maxLabel }) : null);
      }
      case 'rating': {
        return el('div', { class: `rating rating-${item.rating.icon}`, role: 'radiogroup', 'aria-labelledby': `label-${item.id}` }, ...range(1, item.rating.levels).map(value => {
          const label = interpolate(gettext("%s out of %s"), [value, item.rating.levels]);
          return [
            el('input', { type: 'radio', id: `${id}-${value}`, name, value, required, disabled, class: 'star-input visually-hidden', 'aria-label': label }),
            el('label', { for: `${id}-${value}`, class: 'star', title: label }, icon(item.rating.icon))];
        }));
      }
      case 'grid':
      case 'checkgrid': {
        const kind = item.type === 'grid' ? 'radio' : 'checkbox';
        return el('div', { class: 'table-responsive' },
          el('table', { class: 'table table-sm align-middle text-center grid-table mb-0' },
            el('thead', {}, el('tr', {}, el('th', { scope: 'col' }), ...item.cols.map(col => el('th', { scope: 'col', class: 'fw-normal', text: col })))),
            el('tbody', {}, ...order(`r-${item.id}`, item.rows.length, item.shuffle && !disabled).map(row => el('tr', { role: kind === 'radio' ? 'radiogroup' : 'group', 'aria-label': item.rows[row] },
              el('th', { scope: 'row', class: 'text-start fw-normal', text: item.rows[row] }),
              ...item.cols.map((col, index) => el('td', {},
                el('input', { class: 'form-check-input', type: kind, name: `${name}__r${row}`, value: index, disabled, 'aria-label': `${item.rows[row]}: ${col}` }))))))));
      }
      case 'date': {
        const dateField = disabled
          ? el('input', { class: 'form-control', type: 'text', disabled: true, placeholder: gettext('Date'), 'aria-label': gettext("Date") })
          : item.date.year
            ? el('input', { class: 'form-control', type: 'date', id, name, required })
            : [
              selectEl({ class: 'form-select', id, name: `${name}__d`, 'aria-label': gettext("Day"), required }, [['', gettext("Day")], ...range(1, 31).map(day => [day, String(day)])], ''),
              selectEl({ class: 'form-select', name: `${name}__m`, 'aria-label': gettext("Month"), required }, [['', gettext("Month")], ...MONTHS.map((month, index) => [index + 1, month])], ''),
            ];
        const date = part('calendar-alt', dateField);
        if (item.hours) {
          // The day, then the start and the end under their own names; the two share a row on phones.
          const named = (key, label) => el('div', { class: 'col-6 col-sm' },
            el('label', { class: 'form-text mt-0 mb-1 d-block', for: `${id}-${key}`, text: label }),
            group(clock({ id: `${id}-${key}`, name: `${name}__${key}` })));
          return el('div', { class: 'row g-2 align-items-end' }, el('div', { class: 'col-12 col-sm' }, group(date)), named('t', gettext("From")), named('e', gettext("To")));
        }
        const time = item.date.time ? clock({ name: `${name}__t`, 'aria-label': gettext("Time") }) : [];
        if (disabled || item.date.year) return group(date, time);
        // Day and month selects get a group of their own, above the time on phones and beside it on wider screens.
        return el('div', { class: 'row g-2' }, ...[date, time].filter(parts => parts.length).map(parts => el('div', { class: 'col-12 col-sm' }, group(parts))));
      }
      case 'time':
        if (item.duration) {
          return el('div', { class: 'd-flex flex-wrap align-items-end gap-2 duration' },
            ...[['h', gettext("Hours")], ['min', gettext("Minutes")], ['s', gettext("Seconds")]].map(([key, label], index) => el('div', {},
              el('label', { class: 'form-text mt-0 mb-1 d-block', for: index ? `${id}-${key}` : id, text: label }),
              el('input', { class: 'form-control', type: 'number', min: 0, max: key === 'h' ? null : 59, placeholder: '0', id: index ? `${id}-${key}` : id, name: `${name}__${key}`, disabled }))));
        }
        return group(clock({ id, name }));
      default:
        return null;
    }
  }

  function answerBlock(item, disabled) {
    if (item.type === 'info') {
      return el('div', { class: 'mb-4', id: `q-${item.id}` },
        el('h4', { class: 'h5 mb-1', text: item.label || gettext("Untitled title") }),
        item.description ? el('p', { class: 'text-body-secondary mb-0 pre-line', text: item.description }) : null);
    }
    const grouped = ['radio', 'checkbox', 'scale', 'rating', 'grid', 'checkgrid'].includes(item.type);
    const described = item.showDescription && item.description;
    let points = null;
    if (form.settings.quiz && GRADABLE.has(item.type)) {
      if (disabled) points = el('span', { class: 'badge text-bg-light border fw-normal ms-2', text: pointsEn(item.points) });
      else if (form.settings.showPoints && isKeyed(item)) points = el('span', { class: 'small text-body-secondary fw-normal ms-2', text: interpolate(gettext("%s points"), [item.points]) });
    }
    const label = el(grouped ? 'p' : 'label', { class: described ? 'form-label mb-1' : 'form-label', id: `label-${item.id}`, for: grouped ? null : `answer-${item.id}` },
      item.label || gettext("Untitled question"),
      item.required ? el('span', { class: 'asteriskField', title: gettext("Required") }, '*') : null,
      points);
    const clearable = !item.required && !disabled && ['radio', 'scale', 'rating', 'grid'].includes(item.type);
    return el('div', { class: 'mb-4', id: `q-${item.id}`, 'data-answer': item.id },
      label,
      described ? el('div', { class: 'form-text mt-0 mb-2 pre-line', text: item.description }) : null,
      control(item, disabled),
      clearable ? el('button', { type: 'button', class: 'btn btn-link btn-sm px-0 clear-q', 'data-action': 'clear-q', 'data-q': item.id, hidden: true }, gettext("Clear selection")) : null,
      el('div', { class: 'invalid-feedback', role: 'alert', hidden: true }));
  }

  // Question editor ------------------------------------------------------------

  const switchRow = (attributes, id, label, help, reverse = false) => el('div', { class: `form-check form-switch mb-0${reverse ? ' form-check-reverse' : ''}` },
    el('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id, ...attributes }),
    el('label', { class: 'form-check-label', for: id, text: label }),
    help ? el('div', { class: 'form-text mt-0', text: help }) : null);

  function menu(label, items, extraClass = '') {
    return el('div', { class: `dropdown q-menu ${extraClass}` },
      el('button', { type: 'button', class: 'btn btn-link btn-sm text-body-secondary', 'data-bs-toggle': 'dropdown', 'aria-expanded': 'false', 'aria-label': label, title: label }, icon('ellipsis-v')),
      el('div', { class: 'dropdown-menu dropdown-menu-end', role: 'menu' }, ...items));
  }

  const menuHeader = text => el('h6', { class: 'dropdown-header', text });
  const menuCheck = (text, checked, attributes) =>
    el('button', { type: 'button', class: 'dropdown-item d-flex align-items-center gap-2', role: 'menuitemcheckbox', 'aria-checked': String(checked), ...attributes },
      icon('check', checked ? '' : 'invisible'), text);
  const menuAction = (text, attributes, cls = 'dropdown-item') => el('button', { type: 'button', class: cls, role: 'menuitem', ...attributes }, text);

  function questionMenu(item, first, last) {
    const flag = (path, value) => ({ 'data-action': 'flag', 'data-q': item.id, 'data-flag': path, 'data-value': value, disabled: ['date.time', 'date.year', 'duration'].includes(path) && answered(item) });
    // On phones, Duplicate/Remove/Move live in this menu, as in Google Forms.
    const phone = (text, action, iconName, disabled) => el('button', { type: 'button', class: 'dropdown-item d-sm-none', role: 'menuitem', 'data-action': action, 'data-q': item.id, disabled }, icon(iconName, 'me-2'), text);
    const actions = [phone(gettext("Duplicate item"), 'q-copy', 'copy'), phone(gettext("Remove"), 'q-delete', 'trash-alt'), phone(gettext("Move up"), 'q-up', 'arrow-up', first), phone(gettext("Move down"), 'q-down', 'arrow-down', last)];
    if (item.type === 'info') return menu(gettext("More options"), actions, 'd-sm-none');
    const items = [...actions, el('hr', { class: 'dropdown-divider d-sm-none' }), menuHeader(gettext("Show")), menuCheck(gettext("Description"), item.showDescription, flag('showDescription'))];
    if (RULE_KINDS[item.type]) items.push(menuCheck(gettext("Response validation"), item.validate, flag('validate')));
    if (BRANCHING.has(item.type)) items.push(menuCheck(gettext("Go to section based on answer"), item.goToByAnswer, flag('goToByAnswer')));
    if (CHOICE.has(item.type)) items.push(menuCheck(gettext("Shuffle option order"), item.shuffle, flag('shuffle')));
    if (GRIDS.has(item.type)) {
      items.push(menuCheck(gettext("Limit to one response per column"), item.oneColumn, flag('oneColumn')));
      items.push(menuCheck(gettext("Shuffle row order"), item.shuffle, flag('shuffle')));
    }
    if (item.type === 'date') {
      items.push(menuCheck(gettext("Include time"), item.date.time, flag('date.time')));
      items.push(menuCheck(gettext("Include year"), item.date.year, flag('date.year')));
    }
    if (item.type === 'time') {
      items.push(menuHeader(gettext("Answer type")));
      items.push(menuCheck(gettext("Time"), !item.duration, flag('duration', 'false')));
      items.push(menuCheck(gettext("Duration"), item.duration, flag('duration', 'true')));
    }
    return menu(gettext("More options"), items);
  }

  const dragHandle = () => el('div', { class: 'q-handle', title: gettext("Drag to reorder"), 'aria-hidden': 'true' }, icon('grip-horizontal'));
  const optHandle = () => el('span', { class: 'opt-handle', title: gettext("Drag to reorder"), 'aria-hidden': 'true' }, icon('grip-vertical'));
  const optSpacer = () => el('span', { class: 'opt-handle invisible', 'aria-hidden': 'true' }, icon('grip-vertical'));
  // The mark before an option or list row: a number, or an empty check box or radio circle.
  const numberGlyph = text => el('span', { class: 'glyph-num tabular-numbers text-body-secondary', text });
  const boxGlyph = square => el('span', { class: square ? 'glyph rounded-1' : 'glyph rounded-circle', 'aria-hidden': 'true' });

  function listEditor(item, key, singular, glyph, { minLength = 2, rowClass = '', inputClass = '', rowExtra, afterRows, footerExtra, addLabel, ariaLabel, removeLabel } = {}) {
    const list = item[key];
    return [
      el('div', { 'data-sort': key, 'data-q': item.id }, ...list.map((value, index) => el('div', { class: `opt-row d-flex ${rowClass}align-items-center gap-2 mb-1` },
        optHandle(),
        glyph(index),
        el('input', { class: `form-control form-control-sm${inputClass}`, value, 'aria-label': ariaLabel ? ariaLabel(index) : `${singular} ${index + 1}`, ...bq(item, `${key}.${index}`) }),
        rowExtra?.(index) || null,
        removeButton(removeLabel ? removeLabel(index) : interpolate(gettext('Remove %s %s'), [singular.toLowerCase(), index + 1]), { 'data-action': 'list-del', 'data-list': key, 'data-q': item.id, 'data-index': index, disabled: list.length < minLength })))),
      afterRows || null,
      el('div', { class: `d-flex ${rowClass}align-items-center gap-2 mt-1` },
        optSpacer(),
        glyph(list.length + (afterRows ? 1 : 0)),
        el('button', { type: 'button', class: 'btn btn-link btn-sm px-0', 'data-action': 'list-add', 'data-list': key, 'data-q': item.id }, addLabel || interpolate(gettext('Add %s'), [singular.toLowerCase()])),
        footerExtra || null),
    ];
  }

  function optionsEditor(item) {
    const glyph = index => (item.type === 'dropdown' ? numberGlyph(`${index + 1}.`) : boxGlyph(item.type === 'checkbox'));
    const branching = item.goToByAnswer && BRANCHING.has(item.type);
    const allowOther = item.type !== 'dropdown';
    return el('div', {}, ...listEditor(item, 'options', '', glyph, {
      minLength: 3,
      rowClass: branching ? 'flex-wrap flex-sm-nowrap ' : '',
      inputClass: ' w-auto flex-grow-1',
      ariaLabel: index => interpolate(gettext('Option %s'), [index + 1]),
      removeLabel: index => interpolate(gettext('Remove option %s'), [index + 1]),
      addLabel: gettext("Add option"),
      rowExtra: branching ? index => selectEl({ class: 'form-select form-select-sm w-auto mw-100', 'aria-label': interpolate(gettext('After option %s'), [index + 1]), ...bq(item, `goTo.${index}`) }, gotoEntries(), item.goTo[index]) : null,
      afterRows: item.other && allowOther ? el('div', { class: 'd-flex align-items-center gap-2 mb-1' },
        optSpacer(),
        glyph(item.options.length),
        el('input', { class: 'form-control form-control-sm', value: gettext('Other…'), disabled: true, 'aria-label': gettext("Other") }),
        removeButton(gettext("Remove \"Other\""), { 'data-action': 'other-del', 'data-q': item.id })) : null,
      footerExtra: allowOther && !item.other ? [
        el('span', { class: 'small text-body-secondary', text: gettext('or') }),
        el('button', { type: 'button', class: 'btn btn-link btn-sm px-0', 'data-action': 'other-add', 'data-q': item.id }, gettext("add \"Other\"")),
      ] : null,
    }));
  }

  function gridEditor(item) {
    return el('div', { class: 'row g-4' },
      el('div', { class: 'col-12 col-md-6' }, el('p', { class: 'fw-semibold mb-2', text: gettext("Rows") }), ...listEditor(item, 'rows', gettext("Row"), index => numberGlyph(`${index + 1}.`))),
      el('div', { class: 'col-12 col-md-6' }, el('p', { class: 'fw-semibold mb-2', text: gettext("Columns") }), ...listEditor(item, 'cols', gettext("Column"), () => boxGlyph(item.type === 'checkgrid'))));
  }

  function scaleEditor(item) {
    const labelRow = (value, path) => el('div', { class: 'd-flex align-items-center gap-2 mb-1' },
      numberGlyph(String(value)),
      el('input', { class: 'form-control form-control-sm', value: getPath(item, path), placeholder: gettext("Label (optional)"), 'aria-label': interpolate(gettext('Label for %s'), [value]), ...bq(item, path) }));
    return el('div', {},
      el('div', { class: 'd-flex align-items-center gap-2 mb-3' },
        selectEl({ class: 'form-select form-select-sm w-auto', 'aria-label': gettext("Scale starts at"), 'data-cast': 'number', ...bq(item, 'scale.min') }, [[0, '0'], [1, '1']], item.scale.min),
        el('span', { text: gettext("to") }),
        selectEl({ class: 'form-select form-select-sm w-auto', 'aria-label': gettext("Scale ends at"), 'data-cast': 'number', ...bq(item, 'scale.max') }, range(2, 10).map(n => [n, String(n)]), item.scale.max)),
      labelRow(item.scale.min, 'scale.minLabel'),
      labelRow(item.scale.max, 'scale.maxLabel'));
  }

  function ratingEditor(item) {
    return el('div', { class: 'd-flex flex-wrap align-items-center gap-3' },
      el('label', { class: 'd-flex align-items-center gap-2 mb-0 small' }, gettext("Levels"),
        selectEl({ class: 'form-select form-select-sm w-auto', 'data-cast': 'number', ...bq(item, 'rating.levels') }, range(3, 10).map(n => [n, String(n)]), item.rating.levels)),
      el('label', { class: 'd-flex align-items-center gap-2 mb-0 small' }, gettext("Symbol"),
        selectEl({ class: 'form-select form-select-sm w-auto', ...bq(item, 'rating.icon') }, RATING_ICONS, item.rating.icon)),
      el('span', { class: 'rating-preview d-flex gap-1', 'aria-hidden': 'true' }, ...range(1, item.rating.levels).map(() => icon(item.rating.icon))));
  }

  function fileEditor(item) {
    return el('div', {},
      switchRow({ checked: item.file.restrict, ...bq(item, 'file.restrict') }, `restrict-${item.id}`, gettext("Allow only specific file types")),
      item.file.restrict ? el('div', { class: 'row row-cols-2 row-cols-md-4 g-1 mt-1 ms-1' },
        ...Object.entries(FILE_KINDS).map(([kind, [label]]) => el('div', { class: 'col' },
          el('div', { class: 'form-check mb-0' },
            el('input', { class: 'form-check-input', type: 'checkbox', id: `kind-${item.id}-${kind}`, checked: item.file.kinds.includes(kind), 'data-value': kind, ...bq(item, 'file.kinds') }),
            el('label', { class: 'form-check-label', for: `kind-${item.id}-${kind}`, text: label }))))) : null,
      el('div', { class: 'row g-2 mt-2' },
        el('div', { class: 'col-12 col-sm-6' },
          el('label', { class: 'form-label small mb-1', for: `maxfiles-${item.id}`, text: gettext("Maximum number of files") }),
          selectEl({ id: `maxfiles-${item.id}`, 'data-cast': 'number', ...bq(item, 'file.maxFiles') }, FILE_COUNTS.map(n => [n, String(n)]), item.file.maxFiles)),
        el('div', { class: 'col-12 col-sm-6' },
          el('label', { class: 'form-label small mb-1', for: `maxsize-${item.id}`, text: gettext("Maximum file size") }),
          selectEl({ id: `maxsize-${item.id}`, ...bq(item, 'file.maxSize') }, Object.keys(FILE_SIZES).map(size => [size, size]), item.file.maxSize))));
  }

  function typeEditor(item) {
    if (CHOICE.has(item.type)) return optionsEditor(item);
    if (GRIDS.has(item.type)) return gridEditor(item);
    if (item.type === 'scale') return scaleEditor(item);
    if (item.type === 'rating') return ratingEditor(item);
    if (item.type === 'file') return fileEditor(item);
    if (item.type === 'short') return el('input', { class: 'form-control w-75', disabled: true, placeholder: gettext("Short answer text"), 'aria-label': gettext("Short answer text") });
    if (item.type === 'paragraph') return el('textarea', { class: 'form-control', rows: 2, disabled: true, placeholder: gettext("Long answer text"), 'aria-label': gettext("Long answer text") });
    return control(item, true);
  }

  function validationEditor(item) {
    const v = item.validation;
    const kinds = RULE_KINDS[item.type];
    const numeric = ['number', 'length', 'count'].includes(v.kind);
    const valueInput = (path, label) => el('input', {
      class: 'form-control form-control-sm w-auto', style: 'max-width:10rem', value: getPath(item, path), 'aria-label': label,
      placeholder: numeric ? gettext("Number") : v.kind === 'regex' ? gettext("Pattern") : gettext("Text"), inputmode: numeric ? 'decimal' : null, ...bq(item, path),
    });
    return el('div', { class: 'd-flex flex-wrap align-items-center gap-2 mt-3' },
      kinds.length > 1 ? selectEl({ class: 'form-select form-select-sm w-auto', 'aria-label': gettext("Validation type"), ...bq(item, 'validation.kind') }, kinds.map(kind => [kind, RULES[kind][0]]), v.kind) : null,
      selectEl({ class: 'form-select form-select-sm w-auto', 'aria-label': gettext("Validation rule"), ...bq(item, 'validation.op') }, Object.entries(RULES[v.kind][1]), v.op),
      NO_VALUE.has(v.op) ? null : valueInput('validation.a', gettext("Value")),
      TWO_VALUES.has(v.op) ? [el('span', { class: 'small', text: gettext('and') }), valueInput('validation.b', gettext("Second value"))] : null,
      el('input', { class: 'form-control form-control-sm w-auto flex-grow-1', value: v.error, placeholder: gettext("Custom error text"), 'aria-label': gettext("Custom error text"), ...bq(item, 'validation.error') }),
      removeButton(gettext("Remove response validation"), { 'data-action': 'flag', 'data-q': item.id, 'data-flag': 'validate', 'data-value': 'false' }));
  }

  function questionFooter(item, first, last) {
    const isInfo = item.type === 'info';
    const answerKey = form.settings.quiz && GRADABLE.has(item.type)
      ? el('button', { type: 'button', class: 'btn btn-link btn-sm px-0 me-auto', 'data-action': 'key-open', 'data-q': item.id }, icon('clipboard-check', 'me-1'), interpolate(gettext('Answer key (%s)'), [pointsEn(item.points)]))
      : null;
    return el('div', { class: 'd-flex flex-wrap align-items-center justify-content-end gap-2 mt-3 pt-2 border-top' },
      answerKey,
      el('div', { class: 'd-none d-sm-flex align-items-center gap-2' },
        iconButton('copy', gettext("Duplicate"), { 'data-action': 'q-copy', 'data-q': item.id }, 'btn btn-link text-body-secondary'),
        iconButton('trash-alt', gettext("Delete"), { 'data-action': 'q-delete', 'data-q': item.id }, 'btn btn-link text-body-secondary'),
        isInfo ? null : el('div', { class: 'vr mx-1' })),
      takesHours(item) ? switchRow({ checked: item.hours, disabled: answered(item), ...bq(item, 'hours') }, `hours-${item.id}`, gettext("Working hours"), null, true) : null,
      isInfo ? null : switchRow({ checked: item.required, ...bq(item, 'required') }, `required-${item.id}`, GRIDS.has(item.type) ? gettext("Require a response in each row") : gettext("Required"), null, true),
      questionMenu(item, first, last));
  }

  const editShell = (item, ...children) => el('div', { class: 'list-group-item list-group-item-secondary q-editing q-item py-3', id: `q-${item.id}` }, dragHandle(), ...children);

  function answerKeyEditor(item) {
    let body;
    if (item.type === 'short') {
      const list = item.correctText.length ? item.correctText : [''];
      body = [
        el('p', { class: 'small text-body-secondary mb-2', text: gettext("Add the correct answers. Upper and lower case are ignored.") }),
        ...list.map((value, index) => el('div', { class: 'd-flex align-items-center gap-2 mb-1' },
          el('input', { class: 'form-control form-control-sm', value, placeholder: gettext("Correct answer"), 'aria-label': interpolate(gettext('Correct answer %s'), [index + 1]), ...bq(item, `correctText.${index}`) }),
          removeButton(interpolate(gettext('Remove correct answer %s'), [index + 1]), { 'data-action': 'list-del', 'data-list': 'correctText', 'data-q': item.id, 'data-index': index, disabled: list.length < 2 }))),
        el('button', { type: 'button', class: 'btn btn-link btn-sm px-0', 'data-action': 'list-add', 'data-list': 'correctText', 'data-q': item.id }, gettext("Add a correct answer")),
      ];
    } else {
      const kind = item.type === 'checkbox' ? 'checkbox' : 'radio';
      body = [
        el('p', { class: 'small text-body-secondary mb-2', text: kind === 'checkbox' ? gettext("Choose all correct answers:") : gettext("Choose the correct answer:") }),
        ...[...item.options.map((label, index) => [index, label]), ...(kind === 'radio' ? [[-1, gettext('None')]] : [])].map(([index, option]) => el('div', { class: item.correct.includes(index) ? 'px-2 py-1 rounded bg-success-subtle' : 'px-2 py-1 rounded' },
          el('div', { class: 'form-check mb-0' },
            el('input', { class: 'form-check-input', type: kind, name: `key-${item.id}`, id: `key-${item.id}-${index}`, checked: index === -1 ? !item.correct.length : item.correct.includes(index), 'data-value': index, ...bq(item, 'correct') }),
            el('label', { class: 'form-check-label', for: `key-${item.id}-${index}`, text: option || interpolate(gettext('Option %s'), [index + 1]) })))),
      ];
    }
    return editShell(item,
      el('div', { class: 'd-flex flex-wrap align-items-center justify-content-between gap-2 mb-3' },
        el('div', { class: 'fw-semibold d-flex align-items-center gap-2' }, icon('clipboard-check'), gettext("Answer key")),
        el('label', { class: 'd-flex align-items-center gap-2 mb-0 small' },
          el('input', { class: 'form-control form-control-sm', type: 'number', min: 0, step: 1, style: 'width:5rem', value: item.points, 'data-cast': 'number', ...bq(item, 'points') }),
          gettext('Points'))),
      el('p', { class: 'fw-bold mb-2 text-break', text: item.label || gettext("Untitled question") }),
      ...body,
      el('div', { class: 'd-flex justify-content-end border-top pt-2 mt-3' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', 'data-action': 'key-done', 'data-q': item.id }, gettext("Done"))));
  }

  function editQuestion(item, first, last) {
    if (item.type === 'info') {
      return editShell(item,
        el('input', { class: 'form-control fw-bold q-label-input', value: item.label, placeholder: gettext("Title"), 'aria-label': gettext("Title"), ...bq(item, 'label') }),
        el('textarea', { class: 'form-control form-control-sm mt-2 auto-grow', rows: 2, placeholder: gettext("Description (optional)"), 'aria-label': gettext("Description"), ...bq(item, 'description') }, item.description),
        questionFooter(item, first, last));
    }
    if (keyOpen === item.id && form.settings.quiz && GRADABLE.has(item.type)) return answerKeyEditor(item);
    const typeSelect = selectEl({ ...SELECT2, class: 'django-select2 form-select', 'aria-label': gettext("Question type"), disabled: answered(item), ...bq(item, 'type') },
      Object.entries(TYPES), item.type);
    return editShell(item,
      el('div', { class: 'row g-2' },
        el('div', { class: 'col-12 col-md' },
          el('input', { class: 'form-control fw-bold q-label-input', value: item.label, placeholder: gettext("Question"), 'aria-label': gettext("Question"), ...bq(item, 'label') })),
        el('div', { class: 'col-12 col-md-5 col-lg-4' }, typeSelect)),
      answered(item) ? el('p', { class: 'form-text', text: gettext("This question has responses. Duplicate it to change its type or date format.") }) : null,
      item.showDescription ? el('textarea', { class: 'form-control form-control-sm mt-2 auto-grow', rows: 1, placeholder: gettext("Description"), 'aria-label': gettext("Description"), ...bq(item, 'description') }, item.description) : null,
      el('div', { class: 'mt-3' }, typeEditor(item)),
      item.validate && RULE_KINDS[item.type] ? validationEditor(item) : null,
      questionFooter(item, first, last));
  }

  function compactQuestion(item) {
    const block = answerBlock(item, true);
    block.className = 'list-group-item list-group-item-action q-compact q-item py-3';
    block.prepend(dragHandle());
    block.removeAttribute('data-answer');
    block.setAttribute('tabindex', '0');
    block.setAttribute('role', 'button');
    block.setAttribute('aria-label', interpolate(gettext('Edit: %s'), [item.label || (item.type === 'info' ? gettext('Untitled title') : gettext('Untitled question'))]));
    block.dataset.select = item.id;
    return block;
  }

  function sectionMenu(part, index) {
    const count = form.sections.length;
    const attrs = action => ({ 'data-action': action, 'data-s': part.id });
    return menu(gettext("Section options"), [
      menuAction(gettext("Duplicate section"), attrs('s-copy')),
      menuAction(gettext("Move section up"), { ...attrs('s-up'), disabled: index === 0 }),
      menuAction(gettext("Move section down"), { ...attrs('s-down'), disabled: index === count - 1 }),
      menuAction(gettext("Merge with above"), { ...attrs('s-merge'), disabled: index === 0 }),
      el('hr', { class: 'dropdown-divider' }),
      menuAction(gettext("Delete section"), { ...attrs('s-delete'), disabled: count === 1 }, 'dropdown-item text-danger'),
    ]);
  }

  function editSection(part, sectionIndex) {
    const count = form.sections.length;
    const lastSection = sectionIndex === count - 1;
    return el('section', { class: active === part.id ? 'card mb-3 section-card q-editing' : 'card mb-3 section-card', id: `s-${part.id}` },
      count < 2 && !part.title && !part.description ? null : el('div', { class: 'card-header' },
        el('div', { class: 'd-flex align-items-center justify-content-between gap-2 mb-2' },
          el('span', { class: 'd-flex align-items-center gap-1' },
            el('span', { class: 'section-handle', title: gettext("Drag to reorder"), 'aria-hidden': 'true' }, icon('grip-vertical')),
            el('span', { class: 'badge text-bg-primary', text: interpolate(gettext('Section %s of %s'), [sectionIndex + 1, count]) })),
          sectionMenu(part, sectionIndex)),
        el('input', { class: 'form-control fw-bold section-title-input', value: part.title, placeholder: gettext("Section title"), 'aria-label': gettext("Section title"), ...bs(part, 'title') }),
        el('textarea', { class: 'form-control form-control-sm mt-2 auto-grow', rows: 1, placeholder: gettext("Description (optional)"), 'aria-label': gettext("Section description"), ...bs(part, 'description') }, part.description)),
      el('div', { class: 'list-group list-group-flush', 'data-sort': 'questions', 'data-s': part.id },
        ...part.questions.map((item, index) => (item.id === active
          ? editQuestion(item, sectionIndex === 0 && index === 0, lastSection && index === part.questions.length - 1)
          : compactQuestion(item))),
        ),
      count > 1 ? el('div', { class: 'card-footer d-flex flex-wrap align-items-center gap-2' },
        el('label', { class: 'small text-nowrap', for: `after-${part.id}`, text: interpolate(gettext('After section %s'), [sectionIndex + 1]) }),
        selectEl({ id: `after-${part.id}`, class: 'form-select form-select-sm w-auto mw-100', ...bs(part, 'after') }, gotoEntries(), part.after)) : null);
  }

  const titleCard = () => cardOf('card mb-3', 'card-body',
      el('input', { class: 'form-control form-control-lg fw-bold mb-2', value: form.title, 'data-form': '', 'data-bind': 'title', 'aria-label': gettext("Form title"), placeholder: gettext("Untitled form") }),
      el('textarea', { class: 'form-control auto-grow', rows: 2, 'data-form': '', 'data-bind': 'description', 'aria-label': gettext("Form description"), placeholder: gettext("Form description") }, form.description));

  // Settings (laid out like Google Forms) ---------------------------------

  function settingsView() {
    const s = form.settings;
    const memberLink = new URL(`#fill-${form.id}`, location.href).href;
    const toggle = key => el('div', { class: 'form-check form-switch' },
      el('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id: `set-${key}`, checked: s[key], 'data-form': '', 'data-bind': `settings.${key}` }));
    const row = (key, label, help, control = toggle(key)) => el('div', { class: 'set-row' },
      el('div', { class: 'min-w-0' },
        el('label', { class: 'set-label', for: `set-${key}`, text: label }),
        help ? el('div', { class: 'form-text mt-0', text: help }) : null),
      control);
    const panel = (id, title, help, ...content) => el('details', { class: 'set-acc', 'data-panel': id, open: openPanels.has(id) },
      el('summary', {},
        el('div', { class: 'min-w-0' }, el('div', { class: 'set-title', text: title }), el('div', { class: 'form-text mt-0', text: help })),
        icon('chevron-down', 'chev')),
      el('div', { class: 'set-body' }, ...content));
    const subhead = text => el('h3', { class: 'set-subhead', text });
    return [
      cardOf('card mb-3', 'card-body py-1',
          row('label', gettext("Label"), gettext("The pill shown on the form."), [
            el('input', { class: 'form-control w-auto', id: 'set-label', list: 'set-labels', value: s.label, placeholder: s.quiz ? gettext("Quiz") : gettext("Form"), 'data-form': '', 'data-bind': 'settings.label' }),
            el('datalist', { id: 'set-labels' }, ...[...new Set(store.forms.map(f => f.settings.label).filter(Boolean))].map(value => el('option', { value })))]),
          row('quiz', gettext("Make this a quiz"), gettext("Assign point values, set answers, and automatically provide feedback.")),
          s.quiz ? panel('quiz', gettext("Quiz settings"), gettext("Choose what respondents see after they submit."),
            subhead(gettext("Respondent can see")),
            row('showMissed', gettext("Missed questions"), gettext("Which of their answers were wrong.")),
            row('showCorrect', gettext("Correct answers"), gettext("Shown for the questions they got wrong.")),
            row('showPoints', gettext("Point values"), gettext("Their total score and the points for each question."))) : null,
          panel('responses', gettext("Responses"), gettext("Manage how responses are collected and protected."),
            row('accepting', gettext("Accepting responses"), gettext("Turn off to close the form to new responses.")),
            row('showInOpenForms', gettext("Show in Open forms"), gettext("Turn off to hide the form from Open forms. The form can still be opened with the link.")),
            !s.showInOpenForms && syncedForms.has(form.id) ? el('div', { class: 'set-row d-block' },
              el('a', { class: 'text-break', href: memberLink, target: '_blank', rel: 'noopener', text: memberLink })) : null,
            BUILDER.publicUrl && !s.quiz ? row('public', gettext("Public"), gettext("Anyone with the link can answer without logging in. Responses are anonymous.")) : null,
            BUILDER.publicUrl && !s.quiz && s.public && syncedForms.has(form.id) ? el('div', { class: 'set-row d-block' },
              el('a', { class: 'text-break', href: `${BUILDER.publicUrl}/s/${form.id}`, target: '_blank', rel: 'noopener', text: `${BUILDER.publicUrl}/s/${form.id}` })) : null,
            row('collectName', gettext("Record who answered"), gettext("Responses show the member's ephios name. Turn off for anonymous responses.")),
            s.collectName ? row('approval', gettext("Requires approval"), gettext("A manager approves or denies each response on the home page.")) : null,
            !s.quiz ? row('allowEdit', gettext("Allow response editing"), gettext('Members can change their answers after submitting, from My responses.')) : null,
            row('limitOne', gettext("Limit to 1 response"), gettext("Applies to signed-in members. The public link does not identify people."))),
          panel('presentation', gettext("Presentation"), gettext("Manage how the form and responses are presented."),
            subhead(gettext("Form presentation")),
            row('progress', gettext("Show progress bar"), gettext("Lets people know how much of the form is left.")),
            row('shuffle', gettext("Shuffle question order")),
            subhead(gettext("After submission")),
            el('div', { class: 'set-row d-block' },
              el('label', { class: 'set-label mb-2', for: 'set-confirmation', text: gettext("Confirmation message") }),
              el('textarea', { class: 'form-control auto-grow', id: 'set-confirmation', rows: 2, 'data-form': '', 'data-bind': 'settings.confirmation' }, s.confirmation)),
            row('another', gettext("Show link to submit another response")))),
      cardOf('card mb-3', 'card-body py-1',
          el('h2', { class: 'h5 mt-3 mb-2', text: gettext("Defaults") }),
          panel('defaults', gettext("Question defaults"), gettext("Settings applied to all new questions."),
            row('requiredDefault', gettext("Make questions required by default")),
            row('defaultPoints', gettext("Default quiz point value"), gettext("Point value for every new question."),
              el('input', { class: 'form-control w-auto', type: 'number', min: 0, step: 1, id: 'set-defaultPoints', style: 'max-width:6rem', value: s.defaultPoints, 'data-form': '', 'data-cast': 'number', 'data-bind': 'settings.defaultPoints' })))),
    ];
  }

  // Responses ------------------------------------------------------------------

  function formatAnswer(value) {
    if (value == null || value === '') return '';
    if (Array.isArray(value)) return value.join(', ');
    if (typeof value === 'object') return Object.entries(value).map(([row, col]) => `${row}: ${Array.isArray(col) ? col.join(', ') : col}`).join('; ');
    return String(value);
  }

  // A date answer as the page writes dates; working hours carry their end after a slash: 2026-11-20T18:00/21:30.
  function formatDate(value) {
    const [start, end] = String(value ?? '').split('/');
    const [day, clock] = start.split('T');
    const date = new Date(`${day.replace(/^--/, '2024-')}T00:00`);
    if (Number.isNaN(date.getTime())) return formatAnswer(value);
    const options = day.startsWith('--') ? { day: 'numeric', month: 'long' } : { day: '2-digit', month: '2-digit', year: 'numeric' };
    return [date.toLocaleDateString(LOCALE, options), clock && clock + (end ? `–${end}` : '')].filter(Boolean).join(' ');
  }

  function bars(entries, total) {
    return el('div', {}, ...entries.map(([label, count]) => {
      const percent = total ? Math.round((count / total) * 100) : 0;
      return el('div', { class: 'mb-2 bar-row' },
        el('div', { class: 'd-flex justify-content-between gap-2 small' },
          el('span', { class: 'text-break', text: label }),
          el('span', { class: 'text-body-secondary text-nowrap tabular-numbers', text: `${count} (${percent} %)` })),
        el('div', { class: 'progress', role: 'progressbar', 'aria-label': label, 'aria-valuenow': percent, 'aria-valuemin': 0, 'aria-valuemax': 100 },
          el('div', { class: 'progress-bar', style: `width:${percent}%` })));
    }));
  }

  // The latest ten texts as the list of stock's card, which stands under the card's body.
  function textList(list) {
    return el('ul', { class: 'list-group list-group-flush small' },
      ...list.slice(-10).map(text => el('li', { class: 'list-group-item pre-line text-break', text })),
      list.length > 10 ? el('li', { class: 'list-group-item text-body-secondary', text: interpolate(gettext('and %s more'), [list.length - 10]) }) : null);
  }

  function summaryCard(item, list) {
    const values = list.map(r => r.answers?.[item.id]).filter(v => v != null && v !== '' && !(Array.isArray(v) && !v.length));
    const n = values.length;
    let body = [], rows = null;
    if (!n) {
      body = [el('p', { class: 'small text-body-secondary mb-0', text: gettext("No answers to this question yet.") })];
    } else if (CHOICE.has(item.type)) {
      const flat = values.flatMap(v => (Array.isArray(v) ? v : [v])).map(String);
      const isOther = v => item.other && !item.options.includes(v);
      const counts = item.options.map(option => [option, flat.filter(v => v === option).length]);
      const extra = new Map();
      for (const v of flat) if (!isOther(v) && !item.options.includes(v)) extra.set(v, (extra.get(v) || 0) + 1);
      counts.push(...extra);
      const others = flat.filter(isOther);
      if (others.length) counts.push([gettext("Other"), others.length]);
      body = [bars(counts, n), others.length ? el('p', { class: 'small fw-semibold mt-3 mb-0', text: gettext("\"Other\" answers") }) : null];
      if (others.length) rows = textList(others);
    } else if (['scale', 'rating'].includes(item.type) && values.every(v => Number.isFinite(toNumber(v)))) {
      const [lo, hi] = item.type === 'scale' ? [item.scale.min, item.scale.max] : [1, item.rating.levels];
      const numbers = values.map(toNumber);
      const average = numbers.reduce((a, b) => a + b, 0) / numbers.length;
      body = [
        bars([...new Set([...range(lo, hi), ...numbers])].sort((a, b) => a - b).map(v => [String(v), numbers.filter(x => x === v).length]), n),
        el('p', { class: 'small text-body-secondary mb-0', text: interpolate(gettext('Average %s'), [average.toLocaleString(LOCALE, { maximumFractionDigits: 1 })]) }),
      ];
    } else if (GRIDS.has(item.type)) {
      const rows = [...new Set([...item.rows, ...values.flatMap(Object.keys)])];
      const cols = [...new Set([...item.cols, ...values.flatMap(v => Object.values(v).flat())])];
      body = [el('div', { class: 'table-responsive' },
        el('table', { class: 'table table-sm text-center grid-table mb-0 small' },
          el('thead', {}, el('tr', {}, el('th', { scope: 'col' }), ...cols.map(col => el('th', { scope: 'col', class: 'fw-normal', text: col })))),
          el('tbody', {}, ...rows.map(row => el('tr', {},
            el('th', { scope: 'row', class: 'text-start fw-normal', text: row }),
            ...cols.map(col => el('td', { class: 'tabular-numbers', text: String(values.filter(v => (Array.isArray(v[row]) ? v[row].includes(col) : v[row] === col)).length) })))))))];
    } else {
      rows = textList(values.map(formatAnswer));
    }
    return el('div', { class: 'card mb-3' },
        el('div', { class: 'card-body' },
          el('h3', { class: 'h6 mb-0 text-break', text: item.label || gettext("Untitled question") }),
          el('p', { class: `small text-body-secondary mb-${body.length ? 3 : 0}`, text: interpolate(ngettext('%s answer', '%s answers', n), [n]) }),
          ...body),
        rows);
  }

  function responseQuestions(list) {
    const items = questionsOf(form);
    const ids = new Set(items.map(item => item.id));
    for (const r of list) for (const id of Object.keys(r.answers || {})) if (!ids.has(id)) {
      items.push({ id, type: 'paragraph', label: r.labels?.[id] || interpolate(gettext("Deleted question (%s)"), [id]) });
      ids.add(id);
    }
    return items;
  }

  function questionView(list) {
    const items = responseQuestions(list);
    if (!items.some(item => item.id === respQuestion)) respQuestion = items[0]?.id ?? null;
    const item = items.find(entry => entry.id === respQuestion);
    return el('div', { class: 'card mb-3' },
        el('div', { class: 'card-body' },
          el('label', { class: 'form-label small', for: 'resp-question', text: gettext("Question") }),
          selectEl({ id: 'resp-question', class: 'form-select' }, items.map(entry => [entry.id, entry.label || gettext("Untitled question")]), respQuestion)),
        item ? el('ul', { class: 'list-group list-group-flush' }, ...list.map(r => {
          const value = formatAnswer(r.answers?.[item.id]);
          return el('li', { class: 'list-group-item d-flex flex-wrap justify-content-between gap-2' },
            value ? el('span', { class: 'text-break pre-line', text: value }) : el('span', { class: 'fst-italic text-body-secondary', text: gettext("No answer") }),
            el('span', { class: 'small text-body-secondary text-nowrap', text: respondent(r) }));
        })) : null);
  }

  const tone = right => (right ? 'success' : 'danger');
  // Stock's state icon, with its name for screen readers.
  const mark = right => el('span', { class: `text-${tone(right)}` }, icon(right ? 'check' : 'times'),
    el('span', { class: 'visually-hidden', text: right ? gettext("Correct") : gettext("Incorrect") }));
  // A line of an answer; a graded one is tinted and ends in its mark.
  const answerRow = (content, right) => (right == null ? el('div', { class: 'px-2 py-1 rounded' }, content)
    : el('div', { class: `px-2 py-1 rounded d-flex justify-content-between align-items-center gap-2 bg-${tone(right)}-subtle` }, content, mark(right)));

  // One question of a sent answer. A quiz lists every alternative with the picked ones ticked, as Google Forms shows a
  // result; the mark, the points and the right answer stand as far as the server sent them.
  function answerItem(r, item) {
    const answer = r.answers?.[item.id];
    const value = item.type === 'date' ? formatDate(answer) : formatAnswer(answer);
    const { correct, points, earned, answer: key } = r.feedback?.[item.id] || {};
    const stored = item.type === 'file' ? fileLinks(r, item) : [];
    const kind = form.settings.quiz && ['radio', 'checkbox'].includes(item.type) && item.type;
    const picked = [answer || []].flat().map(String);
    const text = el('div', { class: 'pre-line text-break', text: value });
    return el('li', { class: 'list-group-item' },
      el('div', { class: 'd-flex justify-content-between gap-2' },
        el('div', { class: `small fw-semibold text-break${correct == null ? '' : ` text-${tone(correct)}`}` }, correct == null ? null : [mark(correct), ' '], item.label || gettext("Untitled question")),
        points == null ? null : el('span', { class: 'small text-nowrap tabular-numbers', text: `${earned}/${points}` })),
      // Of several ticks in a wrong answer, only the right answer tells which ones were wrong.
      kind ? [...item.options, ...picked.filter(option => !item.options.includes(option))].map((option, index) =>
          answerRow(choiceRow(kind, { id: `${item.id}-shown` }, index, option, true, false, picked.includes(option)),
            correct == null || !picked.includes(option) ? null : correct || (key ? key.includes(option) : kind === 'radio' ? false : null)))
        : stored.length ? el('div', {}, ...stored)
          : !value ? el('div', { class: 'fst-italic text-body-secondary small', text: gettext("No answer") })
            : correct == null ? text : answerRow(text, correct),
      key?.length ? [el('div', { class: 'small text-body-secondary mt-2', text: gettext("Correct answer") }),
        ...key.map((option, index) => answerRow(kind ? choiceRow(kind, { id: `${item.id}-key` }, index, option, true, false, true) : el('div', { class: 'text-break', text: option })))] : null);
  }

  // One response's answers, under its page's header card.
  function responseCard(r) {
    return el('div', { class: 'card mb-3' },
        el('ul', { class: 'list-group list-group-flush' }, ...responseQuestions([r]).map(item => answerItem(r, item))));
  }

  function responsesTable(list) {
    const items = responseQuestions(list);
    const quiz = list.some(r => r.score);
    const email = list.some(r => r.email);
    const header = [gettext("Submitted"), gettext("Respondent"), ...(email ? [gettext("Email")] : []), ...(quiz ? [gettext("Score")] : []), ...items.map(item => item.label || gettext("Untitled question"))];
    const rows = list.map(r => [formatTime(r.time), respondent(r), ...(email ? [r.email || ''] : []), ...(quiz ? [r.score ? interpolate(gettext('%s out of %s'), [r.score.earned, r.score.max]) : ''] : []), ...items.map(item => formatAnswer(r.answers?.[item.id]))]);
    // A leading = + - or @ would run as a formula in Excel, so such answers start with an apostrophe.
    const cellText = cell => String(cell ?? '').replace(/^[\s]*[=+\-@]/, "'$&").replace(/"/g, '""');
    return [header, ...rows].map(row => row.map(cell => `"${cellText(cell)}"`).join(',')).join('\r\n');
  }

  function quizStats(list) {
    const scored = list.filter(r => r.score && r.score.max);
    if (!form.settings.quiz || !scored.length) return null;
    const values = scored.map(r => r.score.earned).sort((a, b) => a - b);
    const max = Math.max(...scored.map(r => r.score.max));
    const middle = Math.floor(values.length / 2);
    const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
    const average = values.reduce((a, b) => a + b, 0) / values.length;
    const fmt = x => x.toLocaleString(LOCALE, { maximumFractionDigits: 1 });
    return el('div', { class: 'd-flex flex-wrap gap-4 mt-3 small' },
      ...[[gettext("Average"), `${fmt(average)} / ${max}`], [gettext("Median"), `${fmt(median)} / ${max}`], [gettext("Range"), `${fmt(values[0])}–${fmt(values[values.length - 1])}`]].map(([label, value]) =>
        el('div', {}, el('div', { class: 'text-body-secondary', text: label }), el('div', { class: 'fs-5 tabular-numbers', text: value }))));
  }

  function responsesView() {
    const all = responsesOf(form.id).sort((a, b) => a.time.localeCompare(b.time));
    // Members are told apart by their ephios id, so two people with one name stay two.
    const byPerson = new Map(all.map(r => [responsePerson(r), r]));
    const shared = name => [...byPerson.values()].filter(r => respondent(r) === name).length > 1;
    const label = r => (shared(respondent(r)) && r.email ? `${respondent(r)} (${r.email})` : respondent(r));
    const people = [...byPerson].map(([key, r]) => [key, label(r)]).sort((a, b) => a[1].localeCompare(b[1], LOCALE));
    if (!byPerson.has(respPerson)) respPerson = '';
    const list = selectedResponses();
    const n = list.length;
    const viewButton = (value, label) => el('button', {
      type: 'button', class: respView === value ? 'btn btn-sm btn-outline-primary active' : 'btn btn-sm btn-outline-primary',
      'aria-pressed': String(respView === value), 'data-action': 'resp-view', 'data-value': value,
    }, label);
    const head = cardOf('card mb-3', 'card-body',
        el('div', { class: 'd-flex flex-wrap align-items-center justify-content-between gap-3' },
          el('h2', { class: 'h3 mb-0 tabular-numbers', text: interpolate(ngettext('%s response', '%s responses', n), [n]) }),
          people.length > 1 ? selectEl({ class: 'form-select form-select-sm w-auto d-print-none', 'aria-label': gettext("Member"), 'data-person': '' },
            [['', gettext("All members")], ...people], respPerson) : null),
        quizStats(list),
        n ? el('div', { class: 'd-flex flex-wrap align-items-center gap-2 mt-3 d-print-none' },
          el('div', { class: 'btn-group', role: 'group', 'aria-label': gettext("Response view") },
            viewButton('summary', gettext("Summary")), viewButton('question', gettext("Question")), viewButton('individual', gettext("Individual")))) : null);
    if (!n) {
      return [head, cardOf('card', 'card-body text-center py-5',
          el('div', { class: 'fs-1 text-body-secondary mb-2' }, icon('inbox')),
          el('h3', { class: 'h5', text: gettext("Waiting for responses") }),
          el('p', { class: 'text-body-secondary', text: gettext("Answers show up here as soon as members submit the form.") }),
          el('a', { class: 'btn btn-primary', href: `#fill-${form.id}` }, icon('eye', 'me-1'), gettext("Open the form")))];
    }
    if (respView === 'question') return [head, questionView(list)];
    if (respView === 'individual') return [head, answerList(list)];
    return [head, ...responseQuestions(list).map(item => summaryCard(item, list))];
  }

  // Answering --------------------------------------------------------------

  // Where "Next" leads: answer-based routing first, then the section's own setting.
  function nextStep(index) {
    const part = form.sections[index];
    let goTo = null;
    for (const item of part.questions) {
      if (!BRANCHING.has(item.type) || !item.goToByAnswer) continue;
      const value = answerFor(item);
      if (!item.optionIds.includes(value)) continue;
      goTo = item.goTo[item.optionIds.indexOf(value)] || 'next';
    }
    if (goTo === null) goTo = part.after || 'next';
    const sequential = index + 1 < form.sections.length ? index + 1 : 'submit';
    if (goTo === 'next') return sequential;
    if (goTo === 'submit') return 'submit';
    const found = form.sections.findIndex(other => other.id === goTo);
    return found >= 0 ? found : sequential;
  }

  function updatePager() {
    const button = $('pager-primary');
    if (!button) return;
    const done = nextStep(page) === 'submit';
    button.type = done ? 'submit' : 'button';
    button.textContent = done ? gettext("Submit") : gettext("Next");
    if (done) button.removeAttribute('data-action');
    else button.dataset.action = 'next';
  }

  function updateClear(block) {
    const button = block.querySelector('.clear-q');
    if (button) button.hidden = !block.querySelector('input:checked');
  }

  function previewSection(part) {
    const count = form.sections.length;
    const questions = order(`s-${part.id}`, part.questions.length, form.settings.shuffle).map(index => part.questions[index]);
    const percent = Math.round(((page + 1) / count) * 100);
    return el('section', {},
      part.title ? el('h2', { class: 'h4 mt-3 mb-1', text: part.title }) : count > 1 && page > 0 ? el('h2', { class: 'h4 mt-3 mb-1', text: gettext("Untitled section") }) : null,
      part.description ? el('p', { class: 'text-body-secondary pre-line', text: part.description }) : null,
      el('div', { class: 'mt-3' }, ...questions.map(item => answerBlock(item, false))),
      el('div', { class: 'row g-2 align-items-center border-top pt-3 mt-4' },
        history.length ? el('div', { class: 'col-auto' }, el('button', { type: 'button', class: 'btn btn-secondary text-nowrap', 'data-action': 'back' }, gettext("Back"))) : null,
        form.settings.progress && count > 1 ? el('div', { class: 'col-12 col-sm order-last order-sm-0 d-flex align-items-center gap-2' },
          el('div', { class: 'progress flex-grow-1', role: 'progressbar', 'aria-label': gettext("Progress"), 'aria-valuenow': percent, 'aria-valuemin': 0, 'aria-valuemax': 100, style: 'height:.5rem' },
            el('div', { class: 'progress-bar', style: `width:${percent}%` })),
          el('small', { class: 'text-body-secondary text-nowrap', text: interpolate(gettext("Page %s of %s"), [page + 1, count]) })) : null,
        el('div', { class: 'col-auto ms-auto d-flex align-items-center gap-2' },
          el('a', { class: 'btn btn-link text-nowrap', href: `#clear-${form.id}` }, gettext("Clear form")),
          el('button', { type: 'button', class: 'btn btn-primary text-nowrap', id: 'pager-primary', 'data-action': 'next' }, gettext("Next")))));
  }

  function remember() {
    for (const field of $('form-card').querySelectorAll('input, textarea, select')) {
      if (!field.name) continue;
      if (field.type === 'radio' || field.type === 'checkbox') answers.set(`${field.name}=${field.value}`, field.checked);
      else if (field.type !== 'file') answers.set(field.name, field.value);
    }
  }

  function restoreAnswers(values) {
    for (const item of questionsOf(form)) {
      const id = item.id, value = values[id];
      if (value == null) continue;
      if (CHOICE.has(item.type)) {
        for (const picked of Array.isArray(value) ? value : [value]) {
          const index = item.options.indexOf(picked);
          if (index >= 0) answers.set(item.type === 'dropdown' ? id : `${id}=${item.optionIds[index]}`, item.type === 'dropdown' ? item.optionIds[index] : true);
          else if (item.other) {
            answers.set(`${id}=other`, true);
            answers.set(`${id}__other`, String(picked));
          }
        }
      } else if (GRIDS.has(item.type)) {
        for (const [row, picked] of Object.entries(value)) for (const col of Array.isArray(picked) ? picked : [picked]) {
          answers.set(`${id}__r${item.rows.indexOf(row)}=${item.cols.indexOf(col)}`, true);
        }
      } else if (['rating', 'scale'].includes(item.type)) answers.set(`${id}=${value}`, true);
      else if (item.type === 'file') answers.set(`${id}__urls`, JSON.stringify(fileUrls({ answers: values }, item)));
      else if (item.type === 'date') {
        const [day, clock = ''] = value.split('T');
        if (item.date.year) answers.set(id, day);
        else {
          const [month, date] = day.replace(/^--/, '').split('-');
          answers.set(`${id}__m`, Number(month));
          answers.set(`${id}__d`, Number(date));
        }
        answers.set(`${id}__t`, clock.slice(0, 5));
        if (item.hours) answers.set(`${id}__e`, clock.slice(6, 11));
      } else if (item.type === 'time' && item.duration) {
        (String(value).match(/\d+/g) || []).forEach((part, i) => answers.set(`${id}__${['h', 'min', 's'][i]}`, part));
      } else answers.set(id, value);
    }
  }

  function restore() {
    const card = $('form-card');
    if (!card) return;
    for (const field of card.querySelectorAll('input, textarea, select')) {
      if (!field.name) continue;
      if (field.type === 'radio' || field.type === 'checkbox') field.checked = answers.get(`${field.name}=${field.value}`) || false;
      else if (field.type !== 'file' && answers.has(field.name)) field.value = answers.get(field.name);
    }
    for (const block of card.querySelectorAll('[data-answer]')) updateClear(block);
    updatePager();
  }

  const toNumber = value => Number(String(value).replace(/\s/g, '').replace(',', '.'));

  function validationRules({ kind, op, a, b }, id = 'rule') {
    const number = toNumber(a);
    const low = Math.min(number, toNumber(b)), high = Math.max(number, toNumber(b));
    const pattern = value => ['pattern', { pattern: value }];
    const escaped = String(a).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rules = {
      gt: [['isGreaterThan', { min: number }]], gte: [['minValue', { min: number }]],
      lt: [['isLessThan', { max: number }]], lte: [['maxValue', { max: number }]],
      eq: [['minValue', { min: number }], ['maxValue', { max: number }]],
      ne: [['isLessThan', { max: number }], ['isGreaterThan', { min: number }]],
      between: [['minValue', { min: low }], ['maxValue', { max: high }]],
      notbetween: [['isLessThan', { max: low }], ['isGreaterThan', { min: high }]],
      isnum: [pattern('^[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?$')],
      whole: [pattern('^[+-]?\\d+$')],
      contains: [['pattern', { pattern: escaped, flags: 'i' }]],
      notcontains: [['pattern', { pattern: `^(?![\\s\\S]*${escaped})[\\s\\S]*$`, flags: 'i' }]],
      email: [['email', {}]], url: [['url', {}]],
      maxlen: [['maxLength', { max: number }]], minlen: [['minLength', { min: number }]],
      rcontains: [pattern(a)], rnotcontains: [pattern(`^(?![\\s\\S]*(?:${a}))[\\s\\S]*$`)],
      matches: [pattern(`^(?:${a})$`)], notmatches: [pattern(`^(?!(?:${a})$)[\\s\\S]*$`)],
      atleast: [['minSelections', { min: number }]], atmost: [['maxSelections', { max: number }]],
      exactly: [['minSelections', { min: number }], ['maxSelections', { max: number }]],
    };
    const chosen = !NO_VALUE.has(op) && String(a).trim() === '' ? (kind === 'number' ? rules.isnum : []) : rules[op] || [];
    return { logic: ['ne', 'notbetween'].includes(op) ? 'or' : 'and', rules: chosen.map(([type, params], index) => ({ id: `${id}rule${index}`, type, params })) };
  }

  function ruleMessage({ op, a, b }) {
    return {
      gt: interpolate(gettext("Enter a number greater than %s"), [a]), gte: interpolate(gettext("Enter a number greater than or equal to %s"), [a]),
      lt: interpolate(gettext("Enter a number less than %s"), [a]), lte: interpolate(gettext("Enter a number less than or equal to %s"), [a]),
      eq: interpolate(gettext("Must equal %s"), [a]), ne: interpolate(gettext("Must not equal %s"), [a]),
      between: interpolate(gettext("Enter a number between %s and %s"), [a, b]), notbetween: interpolate(gettext("Enter a number outside %s to %s"), [a, b]),
      isnum: gettext("Enter a number"), whole: gettext("Enter a whole number"),
      contains: interpolate(gettext("Must contain \"%s\""), [a]), notcontains: interpolate(gettext("Must not contain \"%s\""), [a]),
      email: gettext("Enter a valid email address"), url: gettext("Enter a valid URL"),
      maxlen: interpolate(gettext("Use at most %s characters"), [a]), minlen: interpolate(gettext("Use at least %s characters"), [a]),
      atleast: interpolate(gettext("Select at least %s"), [a]), atmost: interpolate(gettext("Select at most %s"), [a]), exactly: interpolate(gettext("Select exactly %s"), [a]),
    }[op] || gettext("The response has an invalid format");
  }

  function passes(rule, value) {
    const numeric = rule.op in RULES.number[1];
    if (numeric && (String(value).trim() === '' || !Number.isFinite(toNumber(value)))) return false;
    const checks = {
      minValue: p => toNumber(value) >= p.min, maxValue: p => toNumber(value) <= p.max,
      isGreaterThan: p => toNumber(value) > p.min, isLessThan: p => toNumber(value) < p.max,
      minLength: p => String(value).length >= p.min, maxLength: p => String(value).length <= p.max,
      minSelections: p => value >= p.min, maxSelections: p => value <= p.max,
      pattern: p => String(value).length <= 4096 && new RegExp(p.pattern, p.flags).test(numeric ? String(toNumber(value)) : value),
      email: () => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value).trim()),
      url: () => /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/i.test(String(value).trim()),
    };
    const validation = validationRules({ ...rule, kind: numeric ? 'number' : rule.kind });
    try { return validation.rules[validation.logic === 'or' ? 'some' : 'every'](({ type, params }) => checks[type](params)); }
    catch (error) { return false; }
  }

  const ruleError = (item, value) => (item.validate && RULE_KINDS[item.type] && !passes(item.validation, value)
    ? item.validation.error || ruleMessage(item.validation) : '');

  function fileAllowed(file, kinds) {
    return kinds.some(kind => FILE_KINDS[kind][1].split(',').some(ext => file.name.toLowerCase().endsWith(ext)));
  }

  function checkItem(item, block) {
    const value = answerFor(item);
    const field = name => block.querySelector(`[name="${name}"]`);
    if (item.type === 'file') {
      const files = [...(answers.get(item.id) || [])];
      if (!files.length) return item.required && !value ? REQUIRED_MSG : '';
      if (files.length + (value?.length || 0) > item.file.maxFiles) return interpolate(ngettext('Upload at most %s file.', 'Upload at most %s files.', item.file.maxFiles), [item.file.maxFiles]);
      const unsupported = files.find(file => !FILE_EXTENSIONS.includes(file.name.split('.').pop().toLowerCase()));
      if (unsupported) return interpolate(gettext("The file type of \"%s\" is not supported."), [unsupported.name]);
      const tooBig = files.find(file => file.size > FILE_SIZES[item.file.maxSize]);
      if (tooBig) return interpolate(gettext("\"%s\" is larger than %s."), [tooBig.name, item.file.maxSize]);
      const kinds = item.file.restrict ? item.file.kinds : [];
      const wrong = kinds.length ? files.find(file => !fileAllowed(file, kinds)) : null;
      return wrong ? interpolate(gettext("The file type of \"%s\" is not allowed."), [wrong.name]) : '';
    }
    if (GRIDS.has(item.type)) {
      if (item.required && Object.keys(value || {}).length < item.rows.length) return gettext("This question requires an answer in each row.");
      const used = Object.values(value || {}).flat();
      if (item.oneColumn && new Set(used).size !== used.length) return gettext("Select at most one answer in each column.");
    }
    if (item.type === 'date') {
      const parts = item.date.year ? [field(item.id)] : [field(`${item.id}__d`), field(`${item.id}__m`)];
      if (item.date.time) parts.push(field(`${item.id}__t`));
      if (item.hours) parts.push(field(`${item.id}__e`));
      if (parts.some(node => node.validity?.badInput)) return gettext("Invalid date.");
      const filled = parts.filter(node => node.value).length;
      if (filled && filled < parts.length) return gettext("Enter the complete date.");
      if (!item.date.year && Number(parts[0].value) > new Date(2024, Number(parts[1].value), 0).getDate()) return gettext("Invalid date.");
    }
    if (item.type === 'time') {
      const parts = item.duration ? ['h', 'min', 's'].map(key => field(`${item.id}__${key}`)) : [field(item.id)];
      if (parts.some(node => node.validity.badInput || node.validity.rangeUnderflow || node.validity.rangeOverflow)) return item.duration ? gettext("Invalid duration.") : gettext("Invalid time.");
    }
    if (item.other && answers.get(`${item.id}=other`) && !String(answers.get(`${item.id}__other`) || '').trim()) return gettext("Enter an answer for \"Other\".");
    if (value == null) return item.required ? REQUIRED_MSG : '';
    return ruleError(item, item.type === 'checkbox' ? value.length : value);
  }

  function showError(block, message) {
    const feedback = block.querySelector('.invalid-feedback');
    feedback.hidden = !message;
    feedback.textContent = message;
    for (const node of block.querySelectorAll('.form-control, .form-select, .form-check-input')) {
      node.classList.toggle('is-invalid', Boolean(message));
      if (message) node.setAttribute('aria-invalid', 'true');
      else node.removeAttribute('aria-invalid');
    }
  }

  function sectionValid() {
    remember();
    let firstMissing = null;
    for (const block of $('form-card').querySelectorAll('[data-answer]')) {
      const message = checkItem(find(block.dataset.answer).item, block);
      showError(block, message);
      if (message && !firstMissing) firstMissing = block;
    }
    if (!firstMissing) return true;
    firstMissing.scrollIntoView({ block: 'center', behavior: 'smooth' });
    firstMissing.querySelector('input:not([type=hidden]), select, textarea')?.focus({ preventScroll: true });
    return false;
  }

  function recheck(node) {
    remember();
    const block = node.closest('[data-answer]');
    if (!block) return;
    updateClear(block);
    if (!block.querySelector('.invalid-feedback').hidden) showError(block, checkItem(find(block.dataset.answer).item, block));
  }

  // Turns the collected field values into readable answers for the Responses tab.
  function answerFor(item) {
    const get = key => answers.get(key);
    const id = item.id;
    switch (item.type) {
      case 'short':
      case 'paragraph': {
        const value = get(id);
        return typeof value === 'string' && value.trim() ? item.validate && item.validation.kind === 'number' ? String(toNumber(value)) : value : null;
      }
      case 'radio': {
        const picked = item.optionIds.find(choice => get(`${id}=${choice}`));
        if (picked) return picked;
        return item.other && get(`${id}=other`) ? get(`${id}__other`) || '' : null;
      }
      case 'checkbox': {
        const picked = item.optionIds.filter(choice => get(`${id}=${choice}`));
        if (item.other && get(`${id}=other`)) picked.push(get(`${id}__other`) || '');
        return picked.length ? picked : null;
      }
      case 'dropdown':
        return get(id) || null;
      case 'scale':
      case 'rating': {
        const values = item.type === 'scale' ? range(item.scale.min, item.scale.max) : range(1, item.rating.levels);
        const value = values.find(n => get(`${id}=${n}`));
        return value === undefined ? null : toElement(item).type === 'openText' ? String(value) : value;
      }
      case 'grid':
      case 'checkgrid': {
        const out = {};
        item.rows.forEach((row, r) => {
          const cols = item.cols.filter((_, c) => get(`${id}__r${r}=${c}`));
          if (cols.length) out[row] = item.type === 'grid' ? cols[0] : cols;
        });
        return Object.keys(out).length ? out : null;
      }
      case 'date': {
        const day = item.date.year ? get(id) : get(`${id}__m`) && get(`${id}__d`) && `--${String(get(`${id}__m`)).padStart(2, '0')}-${String(get(`${id}__d`)).padStart(2, '0')}`;
        // Working hours are saved as an ISO 8601 interval: 2026-11-20T18:00/21:30.
        return day ? day + (item.date.time && get(`${id}__t`) ? `T${get(`${id}__t`)}` : '') + (item.hours && get(`${id}__e`) ? `/${get(`${id}__e`)}` : '') : null;
      }
      case 'time': {
        if (!item.duration) return get(id) || null;
        const parts = ['h', 'min', 's'].map(key => get(`${id}__${key}`));
        return parts.some(Boolean) ? parts.map(value => value || '0').join(':') : null;
      }
      case 'file': {
        const stored = JSON.parse(get(`${id}__urls`) || '[]');
        return stored.length ? stored : null;
      }
      default:
        return null;
    }
  }

  // An answer goes straight to Formbricks once the pending form save is done; the page then shows what the server saved.
  const visitedQuestions = () => [...new Set([...history, page])].flatMap(index => form.sections[index].questions).filter(item => item.type !== 'info');

  async function submitResponse() {
    const items = visitedQuestions();
    const out = {};
    const fileProofs = {};
    for (const item of items) {
      const value = answerFor(item);
      if (value != null) out[item.id] = value;
      if (item.type === 'file' && value) {
        const proofs = JSON.parse(answers.get(`${item.id}__proofs`) || '{}');
        for (const url of value) if (proofs[url]) fileProofs[url] = proofs[url];
      }
    }
    const body = { data: out, requestKey, fileProofs };
    const saved = { ...(editingId ? await call('PATCH', `${RESPONSES}${editingId}/`, body)
      : await call('POST', RESPONSES, { ...body, surveyId: form.id })), mine: true };
    store.responses = [...store.responses.filter(r => r.id !== saved.id), saved];
    result = { id: saved.id, feedback: saved.feedback };
    editingId = null;
  }

  function sentView() {
    const s = form.settings;
    const feedback = result?.feedback || {};
    const graded = questionsOf(form).filter(item => feedback[item.id]);
    const showList = s.quiz && graded.length && (s.showMissed || s.showCorrect || s.showPoints);
    const links = [
      result && editable(form, store.responses.find(r => r.id === result.id) || {}) ? el('button', { type: 'button', class: 'btn btn-link px-0', 'data-action': 'edit-response', 'data-r': result.id }, gettext("Edit your response")) : null,
      s.another && !s.limitOne ? el('button', { type: 'button', class: 'btn btn-link px-0', 'data-action': 'restart' }, gettext("Submit another response")) : null].filter(Boolean);
    // As Google Forms ends a form: a quiz's result waits behind a button, on the answer's own page, over the form's links.
    // A form with neither has no card.
    return showList || links.length ? [cardOf('card', 'card-body',
        showList ? el('p', { class: !links.length && 'mb-0' }, el('a', { class: 'btn btn-primary', href: `#answer-${result.id}` }, gettext("View score"))) : null,
        links.length ? el('div', { class: 'd-flex flex-wrap gap-3' }, ...links) : null)] : [];
  }

  function fillBody() {
    const s = form.settings;
    const card = (...children) => [cardOf('card', 'card-body', ...children)];
    if (sent) return sentView();
    if (!s.accepting) {
      return card(
        el('p', { class: 'mb-1', text: gettext("This form no longer accepts responses.") }),
        el('p', { class: 'small text-body-secondary mb-0', text: gettext("Contact the person who sent you the form if you believe this is a mistake.") }));
    }
    const mine = responsesOf(form.id).filter(r => r.mine);
    if (s.limitOne && mine.length && !editingId) {
      const last = mine.sort((a, b) => b.time.localeCompare(a.time))[0];
      return card(
        el('p', { class: 'mb-1', text: gettext("You have already answered this form.") }),
        el('p', { class: 'small text-body-secondary', text: gettext("You can only respond once.") }),
        el('div', { class: 'd-flex flex-wrap gap-2' },
          el('a', { class: 'btn btn-secondary btn-sm', href: `#answer-${last.id}` }, gettext("View your response")),
          editable(form, last) ? el('button', { type: 'button', class: 'btn btn-primary btn-sm', 'data-action': 'edit-response', 'data-r': last.id }, gettext("Edit response")) : null));
    }
    const anyRequired = form.sections.some(part => part.questions.some(item => item.required && item.type !== 'info'));
    return card(
      page === 0 && form.description ? el('p', { class: 'text-body-secondary pre-line mb-2', text: form.description }) : null,
      page === 0 ? el('p', { class: 'small text-body-secondary mb-1' },
        icon(s.collectName ? 'user' : 'lock', 'me-1'),
        s.collectName ? gettext("Your response is recorded with your name and email.") : gettext("Your response is anonymous.")) : null,
      page === 0 && anyRequired ? el('p', { class: 'small text-body-secondary', text: gettext("* Indicates a required question") }) : null,
      previewSection(form.sections[page]));
  }

  // Pages ------------------------------------------------------------------

  // Stock's event header menu: ⋮ over one line per action, a link when it has an address; and the note on an archived form.
  const pageMenu = (...items) => [
    el('button', { class: 'btn', type: 'button', 'data-bs-toggle': 'dropdown', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-label': gettext("Form options") }, el('i', { class: 'fas fa-ellipsis-v' })),
    el('ul', { class: 'dropdown-menu dropdown-menu-end' }, ...items.filter(Boolean).map(([iconName, label, attributes]) =>
      el('li', {}, el(attributes.href ? 'a' : 'button', { type: !attributes.href && 'button', class: 'dropdown-item', ...attributes }, el('span', { class: `fas fa-${iconName}` }), ' ', label))))];
  // Stock's event header card: the menu floats beside the title, the badges and details go under it.
  const headerCard = (menu, title, byline, ...rest) => cardOf('card mb-3', 'card-body pb-0',
    el('h1', { class: 'card-title fw-bold fs-1 text-break' }, el('div', { class: 'dropstart float-end text-nowrap d-print-none' }, ...menu), title),
    el('h5', { class: 'card-subtitle mb-2 text-body-secondary fw-bolder lh-base' }, ...byline),
    ...rest);
  // A standing notice goes where stock has its messages: first on the page, above the title, never inside a card.
  const archivedNote = f => (archivedIds.has(f.id) ? el('div', { class: 'alert alert-warning', text: gettext("This form and all its responses will be permanently deleted after 30 days.") }) : null);

  const narrow = (...children) => el('div', { class: 'row' }, el('div', { class: 'col-12 col-lg-10 col-xl-8' }, ...children));

  // The site's page header and the button row under it, so every page's content starts at the same height.
  const pageHeader = (text, titleClass = 'mb-0') => el('div', { class: 'page-header' },
    el('div', { class: 'd-flex flex-wrap align-items-center justify-content-between gap-2 mb-2' }, el('h1', { class: titleClass, text })));
  const buttonRow = (...buttons) => el('div', { class: 'd-flex flex-wrap column-gap-1 row-gap-2' }, ...buttons);

  // A form laid out as stock's question list: title and description, responses and badges, then the buttons.
  // Given the member's own answers it counts those and opens the form; else it holds the manager's buttons.
  function formRow(f, mine) {
    const n = (mine || responsesOf(f.id)).length;
    const archived = archivedIds.has(f.id);
    const button = (attributes, iconName, label, wide = 'md') => el(attributes.href ? 'a' : 'button', { class: 'btn btn-secondary btn-sm text-nowrap', title: label, 'aria-label': label, ...attributes },
      icon(iconName), el('span', { class: `d-none d-${wide}-inline ms-1`, text: label }));
    const action = (name, iconName, label, wide) => button({ type: 'button', 'data-action': name, 'data-f': f.id }, iconName, label, wide);
    const badges = () => [
      f.settings.approval && f.settings.collectName ? el('span', { class: 'badge bg-warning', text: gettext("Requires approval") }) : null,
      el('span', { class: 'badge bg-light text-dark', text: interpolate(ngettext('%s question', '%s questions', questionsOf(f).length), [questionsOf(f).length]) }),
    ].filter(Boolean).flatMap(badge => [badge, ' ']);
    return el('li', { class: 'list-group-item' },
      el('div', { class: 'row mb-0 justify-content-between' },
        el('div', { class: 'col-12 col-lg-8' },
          el('div', { class: 'row' },
            el('div', { class: 'col min-w-0 col-lg-7' },
              el('h5', { class: 'mb-0 d-inline text-break', text: f.title || gettext("Untitled form") }),
              f.description ? [el('br'), el('span', { class: 'text-muted text-break', text: f.description })] : null),
            el('div', { class: 'col-auto col-lg-5' },
              icon('inbox'), ` ${interpolate(ngettext('%s response', '%s responses', n), [n])}`,
              el('div', { class: 'd-none d-lg-inline' }, el('br'), badges())))),
        el('div', { class: 'col min-w-0 d-lg-none' }, badges()),
        el('div', { class: 'col-auto d-flex align-items-end align-items-lg-center justify-content-end gap-1' },
          mine ? button({ href: f.settings.limitOne && n ? `#answer-${mine[0].id}` : `#fill-${f.id}` }, 'eye', gettext("Show"))
          : archived ? action('form-unarchive', 'undo', gettext("Unarchive")) : [
            button({ href: `#form-${f.id}` }, 'edit', gettext("Edit")),
            action('form-archive', 'archive', gettext("Archive")),
            n ? el('span', { tabindex: 0, 'data-bs-toggle': 'tooltip', 'data-bs-placement': 'bottom', title: gettext("This form cannot be deleted as it has at least one response. You can still archive it.") },
              button({ type: 'button', disabled: true }, 'trash-alt', gettext("Delete"), 'lg'))
              : action('form-delete', 'trash-alt', gettext("Delete"), 'lg')])));
  }

  function formsPage() {
    const rows = store.forms.filter(f => archivedIds.has(f.id) === showArchived)
      .sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
    return [
      pageHeader(showArchived ? gettext("Archived forms") : gettext("Forms")),
      buttonRow(
        showArchived
          ? el('button', { type: 'button', class: 'btn btn-sm btn-secondary text-nowrap', 'data-action': 'forms-archived' }, icon('arrow-left', 'me-1'), gettext("Back to active forms"))
          : [el('button', { type: 'button', class: 'btn btn-sm btn-secondary text-nowrap', 'data-action': 'form-new' }, icon('plus', 'me-1'), gettext("Add form")),
            el('a', { class: 'btn btn-sm btn-secondary text-nowrap ms-auto', href: '#people' }, gettext("Show by person")),
            el('button', { type: 'button', class: 'btn btn-sm btn-secondary text-nowrap', 'data-action': 'forms-archived' }, gettext("Show archived forms"))]),
      showArchived ? el('div', { class: 'alert alert-warning mt-2 mb-0', text: gettext("Archived forms and all their responses are permanently deleted after 30 days.") }) : null,
      rows.length
        ? el('ul', { class: 'list-group mt-2 mb-3' }, ...rows.map(f => formRow(f)))
        : showArchived ? el('div', { class: 'mb-3' }, el('h5', { class: 'mt-5 text-center', text: gettext("No results") })) : cardOf('card mt-2', 'card-body text-center py-5',
            el('h2', { class: 'h5', text: gettext("No forms yet") }),
            el('p', { class: 'text-body-secondary', text: gettext("Create a form to collect answers from members.") }),
            el('button', { type: 'button', class: 'btn btn-primary', 'data-action': 'form-new' }, icon('plus', 'me-1'), gettext("Add form"))),
    ];
  }

  function editorPage() {
    const base = `#form-${form.id}`;
    const picked = selectedResponses();
    const tab = (href, label, current) => el('li', { class: 'nav-item' },
      el('a', { class: current ? 'nav-link active' : 'nav-link', href, 'aria-current': current ? 'page' : null }, label));
    let body;
    if (mode === 'settings') body = settingsView();
    else if (mode === 'responses') body = responsesView();
    else body = [titleCard(), el('div', { id: 'sections-list' }, ...form.sections.map(editSection))];
    const addButton = (kind, iconName, label) =>
      el('button', { type: 'button', class: 'btn btn-link text-body-secondary', 'data-add': kind, title: label, 'aria-label': label }, icon(iconName));
    const toolbar = mode === 'edit'
      ? el('div', { class: 'col-auto d-none d-sm-block' },
        cardOf('card add-toolbar', 'card-body p-1 d-flex flex-column',
            addButton('question', 'plus-circle', gettext("Add question")),
            addButton('info', 'heading', gettext("Add title and description")),
            addButton('section', 'grip-lines', gettext("Add section"))))
      : null;
    return [archivedNote(form), el('div', { class: 'row' },
      el('div', { class: 'col-12 col-sm col-lg-10 col-xl-8' },
      headerCard([
              el('span', { id: 'form-changes', hidden: !changed() },
                el('button', { type: 'button', class: 'btn btn-secondary text-nowrap', 'data-action': 'form-discard', 'aria-label': gettext('Discard changes') },
                  el('span', { class: 'fas fa-times' }), el('span', { class: 'd-none d-sm-inline', text: ` ${gettext('Discard changes')}` })), ' ',
                el('button', { type: 'button', class: 'btn btn-primary text-nowrap', 'data-action': 'form-save', 'aria-label': gettext('Save') },
                  el('span', { class: 'fas fa-save' }), el('span', { class: 'd-none d-sm-inline', text: ` ${gettext('Save')}` }))),
              ...pageMenu(
                ['trash-alt', gettext('Delete form'), { 'data-action': 'form-delete', 'data-f': form.id }],
                ['copy', gettext('Copy form'), { 'data-action': 'form-copy' }],
                syncedForms.has(form.id) && ['file-pdf', gettext('Download PDF'), { href: `${SURVEYS}${form.id}/pdf/`, download: '' }],
                ['download', gettext("Download responses (.csv)"), { 'data-action': 'resp-download', disabled: !picked.length }],
                BUILDER.logUrl && historyIds.has(form.id) && ['clipboard-list', gettext('View edit history'), { href: `${BUILDER.logUrl}?object_type=formrecord&object_id=${historyIds.get(form.id)}` }],
                ['trash-alt', gettext("Delete all responses"), { 'data-action': 'resp-clear', disabled: !picked.some(deletable) }])],
          el('span', { id: 'form-heading', text: form.title || gettext("Untitled form") }),
          [el('span', { id: 'form-pill', class: 'me-1' }, pill(form)),
            el('span', { class: 'text-body-secondary d-inline-block' }, el('i', { class: 'far fa-calendar' }), ` ${formatTime(form.updated)}`)],
          el('ul', { class: 'nav nav-tabs card-tabs d-print-none' },
            tab(base, gettext("Questions"), mode === 'edit'),
            tab(`${base}-responses`, gettext("Responses"), mode === 'responses'),
            tab(`${base}-settings`, gettext("Settings"), mode === 'settings'))),
      el('form', { id: 'form-card', novalidate: true }, ...body),
      el('a', { class: 'btn btn-secondary mb-3 d-print-none', href: '#' }, gettext("Back"))),
      toolbar)];
  }

  function fillPage() {
    return [
      editingId && !sent && form.settings.accepting ? el('div', { class: 'alert alert-info', text: gettext("You are editing a response you already submitted.") }) : null,
      narrow(
        pageHeader(form.title || gettext("Untitled form"), 'text-break mb-0'),
        el('form', { id: 'form-card', novalidate: true }, ...fillBody()))];
  }

  // Asks before a form's typed answers are emptied, on a page of its own as stock asks before a delete.
  function clearPage() {
    return [
      pageHeader(gettext("Clear form")),
      el('p', { text: gettext("Are you sure you want to clear all your answers?") }),
      el('a', { role: 'button', class: 'btn btn-secondary', href: `#fill-${form.id}` }, gettext("Back")),
      ' ',
      el('button', { type: 'button', class: 'btn btn-danger', 'data-action': 'clear-form' }, gettext("Clear form")),
    ];
  }

  function myAnswersPage() {
    const mine = store.responses.filter(r => r.mine).sort((a, b) => b.time.localeCompare(a.time));
    const open = store.forms.filter(f => f.settings.accepting && f.settings.showInOpenForms);
    return [
      pageHeader(gettext('My responses')),
      el('h2', { class: 'h5 mb-2', text: gettext("Open forms") }),
      open.length ? el('ul', { class: 'list-group mb-4' }, ...open.map(f => formRow(f, mine.filter(r => r.formId === f.id))))
        : el('p', { class: 'text-body-secondary', text: gettext("No forms are currently open.") }),
      el('h2', { class: 'h5 mb-2', text: gettext('Submitted responses') }),
      mine.length ? answerList(mine) : el('p', { class: 'fst-italic text-body-secondary', text: gettext("You have not submitted any responses yet. Your responses will appear here.") }),
    ];
  }

  // The day and the time an answer was sent in.
  function whenText(r) {
    const sent = new Date(r.time);
    return `${sent.toLocaleDateString(LOCALE, { weekday: 'short' }).replace('.', '')}, ${sent.toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' })} ${sent.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })}`;
  }

  // Sent answers, each in its row of stock's event list as the server renders it.
  function answerList(list) {
    const rows = el('template');
    rows.innerHTML = list.map(r => r.row).join('');
    return el('ul', { class: 'list-group mt-2 mb-3' }, ...rows.content.querySelectorAll('li'));
  }

  // The old forms' list of people: everyone who answered, with an hourglass while an answer waits.
  function peoplePage() {
    const byPerson = new Map();
    for (const r of store.responses) if (r.person) byPerson.set(r.person, [...(byPerson.get(r.person) || []), r]);
    const people = [...byPerson]
      .map(([pk, list]) => ({ pk, name: list[0].user, waiting: list.filter(r => r.approval?.state === 'needs_confirmation').length }))
      .sort((a, b) => a.name.localeCompare(b.name, LOCALE));
    return [
      pageHeader(gettext("Show by person")),
      buttonRow(el('a', { class: 'btn btn-sm btn-secondary text-nowrap', href: '#' }, icon('arrow-left', 'me-1'), gettext("Back to active forms"))),
      people.length ? el('ul', { class: 'list-group mt-2 mb-3' }, ...people.map(p => {
        const waiting = interpolate(gettext('%s waiting for approval'), [p.waiting]);
        return el('li', { class: 'list-group-item d-flex align-items-center gap-3' },
          el('i', { class: `fas fa-fw fa-hourglass-half text-warning flex-shrink-0${p.waiting ? '' : ' invisible'}`, role: 'img', 'aria-label': waiting, title: waiting }),
          el('div', { class: 'flex-grow-1 min-w-0' }, el('h2', { class: 'h5 mb-0 d-inline text-break', text: p.name })),
          el('a', { class: 'btn btn-secondary btn-sm text-nowrap flex-shrink-0', href: `#person-${p.pk}` }, icon('eye', 'me-1'), gettext("Show")));
      })) : el('h2', { class: 'h5 mt-5 text-center', text: gettext("No results") }),
    ];
  }

  function personPage() {
    const list = store.responses.filter(r => r.person === view.person).sort((a, b) => b.time.localeCompare(a.time));
    return [
      pageHeader(list[0]?.user || gettext("Member")),
      buttonRow(el('a', { class: 'btn btn-sm btn-secondary text-nowrap', href: '#people' }, icon('arrow-left', 'me-1'), gettext("Show by person"))),
      list.length ? answerList(list) : el('h2', { class: 'h5 mt-5 text-center', text: gettext("No results") }),
    ];
  }

  function answerPage() {
    const r = store.responses.find(x => x.id === view.responseId);
    const f = r ? formById(r.formId) : null;
    if (!r || !f) {
      return [
        pageHeader(gettext("Response not found")),
        el('a', { class: 'btn btn-secondary', href: '#my-answers' }, gettext("Back to my responses")),
      ];
    }
    const s = f.settings;
    // The old form page: a header card, then the form as the member saw it, holding their answers.
    return [
      archivedNote(f),
      headerCard(pageMenu(
              r.mine && editable(f, r) && ['edit', gettext("Edit response"), { 'data-action': 'edit-response', 'data-r': r.id }],
              s.accepting && !(s.limitOne && store.responses.some(x => x.mine && x.formId === f.id)) && ['plus', gettext('Add new response'), { href: `#fill-${f.id}` }],
              ['file-pdf', gettext('Download PDF'), { href: `${RESPONSES}${r.id}/pdf/`, download: '' }],
              ['download', gettext("Download responses (.csv)"), { 'data-action': 'resp-download', 'data-r': r.id }],
              BUILDER.canEdit && deletable(r) && ['trash-alt', gettext("Delete response"), { 'data-action': 'resp-delete', 'data-r': r.id }]),
          // A quiz's total stands by the title, where Google Forms has its «Total points».
          [r.score ? el('span', { class: 'float-end ms-2' },
              el('span', { class: 'fs-6 fw-normal align-middle me-2', text: gettext("Score") }),
              el('span', { class: 'badge text-bg-secondary fs-6 align-middle tabular-numbers', text: `${r.score.earned}/${r.score.max}` })) : null,
            r.summary?.title || f.title || gettext("Untitled form")],
          [el('span', { class: 'me-1' }, pill(f, !r.approval), approvalPill(r)),
            el('span', { class: 'text-body-secondary me-1 d-inline-block' }, el('i', { class: 'fas fa-user' }), ` ${respondent(r)}`),
            el('span', { class: 'text-body-secondary d-inline-block' }, el('i', { class: 'far fa-calendar' }), ` ${whenText(r)}`)]),
      responseCard(r),
      el('a', { class: 'btn btn-secondary action-navigate-back mb-3 d-print-none', href: '#my-answers' }, gettext("Back"))];
  }

  // Rendering and routing ----------------------------------------------------

  function render() {
    for (const node of $('app').querySelectorAll('[data-sort], #sections-list')) window.Sortable?.get(node)?.destroy();
    for (const node of $('app').querySelectorAll('[data-bs-toggle="tooltip"]')) jQuery(node).tooltip('dispose');
    const pages = { editor: editorPage, fill: fillPage, clear: clearPage, 'my-answers': myAnswersPage, answer: answerPage, people: peoplePage, person: personPage };
    $('app').replaceChildren(...(pages[view.page] || formsPage)().filter(Boolean));
    handleForms(jQuery('#app'));
    const editing = view.page === 'editor' && mode === 'edit';
    $('bottom-bar').hidden = !editing;
    document.body.classList.toggle('has-bottom-bar', editing);
    if (editing) initSortables();
    if (view.page === 'fill' && !sent) restore();
    placeToolbar();
  }

  // Like Google Forms: the side toolbar sits level with the selected question and stays in view.
  function placeToolbar() {
    const bar = document.querySelector('.add-toolbar');
    if (!bar) return;
    const column = bar.parentElement.getBoundingClientRect();
    const target = (active && ($(`q-${active}`) || $(`s-${active}`))) || $('form-card');
    const wanted = target.getBoundingClientRect().top - column.top;
    const highest = 16 - column.top;
    const lowest = window.innerHeight - column.top - bar.offsetHeight - 16;
    bar.style.transform = `translateY(${Math.max(0, Math.min(Math.max(wanted, highest), lowest))}px)`;
  }
  addEventListener('scroll', placeToolbar, { passive: true });
  addEventListener('resize', placeToolbar);
  // select2 reports a pick as a jQuery event only, so it is passed on as the change the builder listens for.
  jQuery('#app').on('select2:select', 'select.django-select2', event => {
    event.target.dispatchEvent(new Event('change', { bubbles: true }));
  });

  function resetTransient() {
    active = null;
    keyOpen = null;
    page = 0;
    history = [];
    // A sent answer's confirmation leaves with its page.
    if (sent) $('messages').replaceChildren();
    sent = false;
    result = null;
    editingId = null;
    answers.clear();
    orders.clear();
    respPerson = '';
    requestKey = crypto.randomUUID();
  }

  function route() {
    if (sent && !result) {
      window.history.replaceState(null, '', `#fill-${form.id}`);
      return;
    }
    const hash = location.hash.slice(1);
    const previous = view;
    if (previous.page === 'fill' && !sent) {
      remember();
      drafts.set(form.id, { fields: [...answers], page, history: [...history], editingId, requestKey });
    }
    resetTransient();
    form = null;
    mode = 'none';
    let match = hash.match(/^form-([a-z0-9]+)(?:-(responses|settings))?$/);
    if (match && BUILDER.canEdit && formById(match[1])) {
      form = formById(match[1]);
      view = { page: 'editor', formId: form.id };
      mode = match[2] === 'responses' ? 'responses' : match[2] === 'settings' ? 'settings' : 'edit';
      const only = form.sections.length === 1 && form.sections[0].questions.length === 1 ? form.sections[0].questions[0] : null;
      if (mode === 'edit' && only && !only.label) active = only.id;
    } else if ((match = hash.match(/^fill-([a-z0-9]+)$/)) && formById(match[1])) {
      form = formById(match[1]);
      view = { page: 'fill', formId: form.id };
      mode = 'preview';
      if (pendingEdit && pendingEdit.formId === form.id) {
        restoreAnswers(pendingEdit.answers);
        editingId = pendingEdit.id;
      } else if (drafts.has(form.id)) {
        const draft = drafts.get(form.id);
        for (const [key, value] of draft.fields) answers.set(key, value);
        ({ page, history, editingId, requestKey } = draft);
        if ([page, ...history].some(index => !form.sections[index])) {
          page = 0;
          history = [];
        }
      }
    } else if ((match = hash.match(/^clear-([a-z0-9]+)$/)) && formById(match[1]) && drafts.has(match[1])) {
      form = formById(match[1]);
      view = { page: 'clear' };
    } else if ((match = hash.match(/^answer-([a-z0-9]+)$/))) {
      const r = store.responses.find(x => x.id === match[1]);
      form = r ? formById(r.formId) : null;
      view = { page: 'answer', responseId: match[1] };
    } else if (hash === 'people' && BUILDER.canEdit) {
      view = { page: 'people' };
    } else if ((match = hash.match(/^person-(\d+)$/)) && BUILDER.canEdit) {
      view = { page: 'person', person: match[1] };
    } else if (hash === 'my-answers') {
      view = { page: 'my-answers' };
    } else {
      view = { page: BUILDER.canEdit ? 'forms' : 'my-answers' };
    }
    if (previous.page === 'editor' && (view.page !== 'editor' || view.formId !== previous.formId)) syncNow();
    pendingEdit = null;
    render();
    window.scrollTo(0, 0);
  }

  function startEdit(responseId) {
    const r = store.responses.find(x => x.id === responseId);
    if (!r) return;
    pendingEdit = r;
    const target = `#fill-${r.formId}`;
    if (location.hash === target) route();
    else location.hash = target;
  }

  // Stock's message above the page's title. One that stays is scrolled into view: an error, or a sent answer's confirmation.
  function showToast(message, snapshot = null, tag = 'alert-success', stay = tag === 'alert-danger') {
    clearTimeout(toastTimer);
    undo = snapshot;
    $('messages').replaceChildren(
      el('div', { class: `alert ${tag} alert-dismissible`, role: 'alert' },
        el('button', { type: 'button', class: 'btn-close', 'data-bs-dismiss': 'alert', 'aria-label': gettext("Close") }),
        message,
        snapshot ? el('button', { type: 'button', class: 'btn btn-link alert-link p-0 ms-2 align-baseline', 'data-undo': '' }, gettext("Undo")) : null));
    if (stay) { $('messages').scrollIntoView({ block: 'center' }); return; }
    toastTimer = setTimeout(() => {
      $('messages').replaceChildren();
      undo = null;
    }, snapshot ? 6000 : 3500);
  }

  function focusField(selector) {
    const card = $('form-card');
    let field = card ? card.querySelector(selector) : null;
    if (field?.disabled) field = field.parentElement.querySelector('button:not(:disabled)');
    if (!field) return;
    field.scrollIntoView({ block: 'center', behavior: 'smooth' });
    field.focus({ preventScroll: true });
  }

  function selectorFor(node) {
    let selector = `[data-bind="${node.dataset.bind}"]`;
    if (node.dataset.q) selector += `[data-q="${node.dataset.q}"]`;
    if (node.dataset.s) selector += `[data-s="${node.dataset.s}"]`;
    if (node.dataset.value) selector += `[data-value="${node.dataset.value}"]`;
    return selector;
  }

  function openQuestion(id) {
    active = id;
    keyOpen = null;
    render();
    focusField(`#q-${id} .q-label-input`);
  }

  function showPage(next) {
    page = next;
    render();
    $('form-card')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function insertQuestion(part, item) {
    const found = active ? find(active) : null;
    if (found && found.part === part) part.questions.splice(found.index + 1, 0, item);
    else if (part.id === active) part.questions.unshift(item);
    else part.questions.push(item);
    active = item.id;
    keyOpen = null;
  }

  const cloneQuestion = item => ({ ...structuredClone(item), id: newId(), optionIds: item.options.map(newId) });

  function addItem(kind, part) {
    if (kind !== 'section') {
      const current = active ? find(active)?.item : null;
      const added = kind === 'info' ? question('info', '')
        : question(current && current.type !== 'info' ? current.type : 'radio', '', { required: form.settings.requiredDefault, points: form.settings.defaultPoints });
      insertQuestion(part, added);
      return `#q-${added.id} .q-label-input`;
    }
    // Like Google Forms: questions after the selected one move into the new section.
    const added = section('');
    const current = active ? find(active) : null;
    if (current && current.part === part) added.questions = part.questions.splice(current.index + 1);
    form.sections.splice(form.sections.indexOf(part) + 1, 0, added);
    return `#s-${added.id} .section-title-input`;
  }

  const commit = () => setTimeout(() => {
    save();
    render();
  });

  function initSortables() {
    if (!window.Sortable) return;
    const sections = $('sections-list');
    if (sections && form.sections.length > 1) {
      Sortable.create(sections, {
        ...EPHIOS_SORTABLE, draggable: '.section-card', handle: '.section-handle',
        onEnd: event => {
          moveIndex(form.sections, event.oldDraggableIndex, event.newDraggableIndex);
          commit();
        },
      });
    }
    for (const node of $('form-card').querySelectorAll('[data-sort="questions"]')) {
      Sortable.create(node, {
        ...EPHIOS_SORTABLE, group: { name: 'questions' }, draggable: '.q-item', handle: '.q-handle',
        onEnd: event => {
          const [moved] = sectionOf(event.from.dataset.s).questions.splice(event.oldDraggableIndex, 1);
          sectionOf(event.to.dataset.s).questions.splice(event.newDraggableIndex, 0, moved);
          commit();
        },
      });
    }
    for (const node of $('form-card').querySelectorAll('[data-sort="options"], [data-sort="rows"], [data-sort="cols"]')) {
      Sortable.create(node, {
        ...EPHIOS_SORTABLE, draggable: '.opt-row', handle: '.opt-handle',
        onEnd: event => {
          const item = find(node.dataset.q).item;
          const from = event.oldDraggableIndex;
          const to = event.newDraggableIndex;
          moveIndex(item[node.dataset.sort], from, to);
          if (node.dataset.sort === 'options') {
            moveIndex(item.optionIds, from, to);
            moveIndex(item.goTo, from, to);
            item.correct = item.correct.map(index => remapIndex(index, from, to));
          }
          commit();
        },
      });
    }
  }

  // Actions ----------------------------------------------------------------

  function pageAction(action, button) {
    switch (action) {
      case 'form-new': {
        const created = blankForm();
        store.forms.push(created);
        location.hash = `#form-${created.id}`;
        return true;
      }
      case 'form-copy': {
        // The same form once more, closed until its editor opens it.
        const copy = { ...structuredClone(form), id: newId(), updated: now() };
        copy.settings.accepting = false;
        store.forms.push(copy);
        location.hash = `#form-${copy.id}`;
        return true;
      }
      case 'forms-archived':
        showArchived = !showArchived;
        render();
        return true;
      case 'form-save':
        syncNow();
        return true;
      case 'form-discard': {
        const saved = syncedForms.get(form.id);
        if (saved) Object.assign(form, JSON.parse(saved).metadata.ephios);
        else {
          store.forms.splice(store.forms.indexOf(form), 1);
          location.hash = '#forms';
          return true;
        }
        active = null;
        render();
        return true;
      }
      // The server asks before it archives, unarchives or deletes a form, once the pending save is through.
      case 'form-archive':
      case 'form-unarchive':
      case 'form-delete': {
        const target = formById(button.dataset.f);
        afterSync(() => location.assign(`${SURVEYS}${target.id}/${action.slice(5)}/`));
        return true;
      }
      case 'edit-response':
        startEdit(button.dataset.r);
        return true;
      // The typed answers go; an answer under edit stays the one that Submit saves.
      case 'clear-form':
        drafts.set(form.id, { ...drafts.get(form.id), fields: [], page: 0, history: [] });
        location.hash = `#fill-${form.id}`;
        return true;
      case 'resp-view':
        respView = button.dataset.value;
        render();
        return true;
      case 'resp-download': {
        const list = button.dataset.r ? store.responses.filter(r => r.id === button.dataset.r) : selectedResponses();
        // The byte order mark makes Excel read the file as UTF-8, so æ, ø and å survive.
        const link = el('a', { href: URL.createObjectURL(new Blob(['\ufeff', responsesTable(list)], { type: 'text/csv' })), download: `${form.title || gettext("Untitled form")}.csv` });
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        return true;
      }
      // The server asks before it deletes answers, as stock asks for the events picked in its list.
      case 'resp-delete':
      case 'resp-clear': {
        const ids = action === 'resp-delete' ? [button.dataset.r] : selectedResponses().filter(deletable).map(r => r.id);
        if (!ids.length) return true;
        const fields = [['csrfmiddlewaretoken', getCookie('csrftoken')], ['back', location.hash], ...ids.map(id => ['bulk_action', id])];
        const ask = el('form', { method: 'post', action: `${SURVEYS}${form.id}/responses/delete/`, hidden: true }, ...fields.map(([name, value]) => el('input', { name, value })));
        document.body.append(ask);
        afterSync(() => ask.submit());
        return true;
      }
      default:
        return false;
    }
  }

  function previewAction(action, button) {
    if (sent && action !== 'restart') return;
    if (action === 'next') {
      if (!sectionValid()) return;
      remember();
      history.push(page);
      showPage(nextStep(page));
    } else if (action === 'back') {
      remember();
      showPage(history.pop());
    } else if (action === 'restart') {
      drafts.delete(form.id);
      resetTransient();
      showPage(0);
    } else if (action === 'clear-q') {
      const block = button.closest('[data-answer]');
      for (const node of block.querySelectorAll('input:checked')) node.checked = false;
      remember();
      showError(block, '');
      updateClear(block);
      updatePager();
    } else if (action === 'file-remove') {
      remember();
      const stored = button.dataset.kind === 'stored';
      const key = button.dataset.q + (stored ? '__urls' : '');
      const files = stored ? JSON.parse(answers.get(key) || '[]') : [...(answers.get(key) || [])];
      files.splice(Number(button.dataset.index), 1);
      answers.set(key, stored ? JSON.stringify(files) : files);
      render();
    }
  }

  function editAction(action, button) {
    const found = button.dataset.q ? find(button.dataset.q) : null;
    const item = found?.item;
    const part = button.dataset.s ? sectionOf(button.dataset.s) : null;
    const sectionIndex = part ? form.sections.indexOf(part) : -1;
    let focus = null;
    let snapshot = null;
    let message = '';

    switch (action) {
      case 'q-up':
      case 'q-down': {
        const { part: home, index } = found;
        const homeIndex = form.sections.indexOf(home);
        if (action === 'q-up' && index > 0) moveIndex(home.questions, index, index - 1);
        else if (action === 'q-up' && homeIndex > 0) form.sections[homeIndex - 1].questions.push(...home.questions.splice(index, 1));
        else if (action === 'q-down' && index < home.questions.length - 1) moveIndex(home.questions, index, index + 1);
        else if (action === 'q-down' && homeIndex < form.sections.length - 1) form.sections[homeIndex + 1].questions.unshift(...home.questions.splice(index, 1));
        focus = `#q-${item.id} [data-action="${action}"]`;
        break;
      }
      case 'q-copy': {
        const copy = cloneQuestion(item);
        insertQuestion(found.part, copy);
        focus = `#q-${copy.id} .q-label-input`;
        break;
      }
      case 'q-delete':
        snapshot = { target: form, data: structuredClone(form) };
        message = item.type === 'info' ? gettext("Title deleted.") : gettext("Question deleted.");
        found.part.questions.splice(found.index, 1);
        active = null;
        keyOpen = null;
        break;
      case 'flag': {
        const path = button.dataset.flag;
        const value = button.dataset.value ? button.dataset.value === 'true' : !getPath(item, path);
        setPath(item, path, value);
        if (!takesHours(item)) item.hours = false;
        if (path === 'validate' && value) fixValidation(item);
        if (path === 'showDescription' && value) focus = `#q-${item.id} [data-bind="description"]`;
        else if (path === 'validate' && value) focus = `#q-${item.id} [data-bind="validation.op"]`;
        else focus = `#q-${item.id} .q-menu > button`;
        break;
      }
      case 'key-open':
        keyOpen = item.id;
        active = item.id;
        focus = `#q-${item.id} [data-bind="points"]`;
        break;
      case 'key-done':
        keyOpen = null;
        focus = `#q-${item.id} [data-action="key-open"]`;
        break;
      case 'other-add':
      case 'other-del':
        item.other = action === 'other-add';
        focus = `#q-${item.id} [data-action="${item.other ? 'other-del' : 'other-add'}"]`;
        break;
      case 'list-add': {
        const key = button.dataset.list;
        if (key === 'correctText') {
          if (!item.correctText.length) item.correctText.push('');
          item.correctText.push('');
        } else {
          const tpl = { options: gettext('Option %s'), rows: gettext('Row %s') }[key] || gettext('Column %s');
          item[key].push(unusedLabel(item[key], tpl));
          if (key === 'options') {
            item.optionIds.push(newId());
            item.goTo.push('next');
          }
        }
        focus = `#q-${item.id} [data-bind="${key}.${item[key].length - 1}"]`;
        break;
      }
      case 'list-del': {
        const key = button.dataset.list;
        const index = Number(button.dataset.index);
        item[key].splice(index, 1);
        if (key === 'options') {
          item.optionIds.splice(index, 1);
          item.goTo.splice(index, 1);
          item.correct = item.correct.filter(i => i !== index).map(i => (i > index ? i - 1 : i));
        }
        focus = `#q-${item.id} [data-action="list-add"][data-list="${key}"]`;
        break;
      }
      case 's-copy': {
        const copy = { ...structuredClone(part), id: newId() };
        copy.questions = part.questions.map(cloneQuestion);
        form.sections.splice(sectionIndex + 1, 0, copy);
        focus = `#s-${copy.id} .section-title-input`;
        break;
      }
      case 's-up':
      case 's-down':
        moveIndex(form.sections, sectionIndex, sectionIndex + (action === 's-up' ? -1 : 1));
        focus = `#s-${part.id} .section-title-input`;
        break;
      case 's-merge':
      case 's-delete':
        snapshot = { target: form, data: structuredClone(form) };
        message = action === 's-merge' ? gettext("Sections merged.") : gettext("Section deleted.");
        if (action === 's-merge') form.sections[sectionIndex - 1].questions.push(...part.questions);
        form.sections.splice(sectionIndex, 1);
        break;
      default:
        return;
    }
    save();
    render();
    if (snapshot) showToast(message, snapshot);
    if (focus) focusField(focus);
  }

  // Events ----------------------------------------------------------------

  $('app').addEventListener('input', event => {
    const target = event.target;
    if (mode === 'preview') {
      if (target.dataset.other && target.value) target.closest('.form-check').querySelector('input[value="other"]').checked = true;
      recheck(target);
      updatePager();
      return;
    }
    if (!form || !target.dataset.bind || target.matches('select, [type=checkbox], [type=radio]')) return;
    const value = target.dataset.cast === 'number' ? Math.max(0, Number(target.value) || 0) : target.value;
    setPath(ownerOf(target), target.dataset.bind, value);
    if ('form' in target.dataset && target.dataset.bind === 'title') $('form-heading').textContent = target.value || gettext("Untitled form");
    if ('form' in target.dataset && target.dataset.bind === 'settings.label') $('form-pill').replaceChildren(pill(form));
    save();
  });

  $('app').addEventListener('change', event => {
    const target = event.target;
    if (mode === 'preview') {
      if (target.type === 'file') {
        answers.set(target.name, [...(answers.get(target.name) || []), ...target.files]);
        remember();
        render();
        return;
      }
      recheck(target);
      updatePager();
      return;
    }
    if (target.id === 'resp-question') {
      respQuestion = target.value;
      render();
      return;
    }
    if (target.matches('[data-person]')) {
      respPerson = target.value;
      render();
      return;
    }
    if (!form || !target.dataset.bind || !target.matches('select, [type=checkbox], [type=radio]')) return;
    const owner = ownerOf(target);
    const path = target.dataset.bind;
    if (path === 'file.kinds') {
      const kinds = new Set(owner.file.kinds);
      if (target.checked) kinds.add(target.dataset.value);
      else kinds.delete(target.dataset.value);
      owner.file.kinds = Object.keys(FILE_KINDS).filter(kind => kinds.has(kind));
    } else if (path === 'correct') {
      const index = Number(target.dataset.value);
      if (owner.type === 'checkbox') {
        owner.correct = target.checked ? [...new Set([...owner.correct, index])].sort((a, b) => a - b) : owner.correct.filter(i => i !== index);
      } else {
        owner.correct = index < 0 ? [] : [index];
      }
    } else {
      const value = target.type === 'checkbox' ? target.checked : target.dataset.cast === 'number' ? Number(target.value) : target.value;
      setPath(owner, path, value);
    }
    if (path === 'type' || path === 'validation.kind') {
      if (path === 'type') {
        owner.correct = [];
        owner.correctText = [];
        if (!['radio', 'checkbox'].includes(owner.type)) owner.other = false;
        if (!takesHours(owner)) owner.hours = false;
      }
      if (path === 'validation.kind') owner.validation.op = '';
      fixValidation(owner);
    }
    save();
    const selector = selectorFor(target);
    render();
    focusField(selector);
  });

  $('app').addEventListener('click', event => {
    if (event.target.closest('.q-handle, .opt-handle, .section-handle')) return;
    const button = event.target.closest('button[data-action]');
    if (!button) {
      const block = mode === 'edit' && event.target.closest('[data-select]');
      if (block) openQuestion(block.dataset.select);
      return;
    }
    const action = button.dataset.action;
    if (pageAction(action, button)) return;
    if (mode === 'preview') previewAction(action, button);
    else if (mode === 'edit') editAction(action, button);
  });

  $('app').addEventListener('keydown', event => {
    if (mode === 'preview' && event.key === 'Enter' && event.target.matches('input, select')) {
      event.preventDefault();
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (!event.target.matches('[data-select]')) return;
    event.preventDefault();
    openQuestion(event.target.dataset.select);
  });

  $('app').addEventListener('submit', async event => {
    event.preventDefault();
    if (mode !== 'preview' || sent || !sectionValid()) return;
    if (event.submitter !== $('pager-primary')) return;
    const next = nextStep(page);
    remember();
    if (next !== 'submit') {
      history.push(page);
      showPage(next);
      return;
    }
    sent = true;
    for (const node of $('form-card').querySelectorAll('input, textarea, select, button')) node.disabled = true;
    try {
      await syncing;
      await sync();
      await uploadFiles();
      await submitResponse();
      drafts.delete(form.id);
    } catch (error) {
      sent = false;
      render();
      toastError(error);
      return;
    }
    render();
    showToast(el('span', { class: 'pre-line', text: form.settings.confirmation || DEFAULT_SETTINGS.confirmation }), null, 'alert-success', true);
  });

  // Files go to ephios, which stores them in Formbricks; the answer keeps where each one is.
  async function uploadFiles() {
    for (const item of visitedQuestions().filter(question => question.type === 'file')) {
      const files = [...(answers.get(item.id) || [])];
      if (!files.length) continue;
      const urls = JSON.parse(answers.get(`${item.id}__urls`) || '[]');
      for (const file of files) {
        const body = new FormData();
        body.append('file', file);
        body.append('surveyId', form.id);
        body.append('elementId', item.id);
        const uploaded = await call('POST', FILES, body);
        urls.push(uploaded.url);
        const proofs = JSON.parse(answers.get(`${item.id}__proofs`) || '{}');
        proofs[uploaded.url] = uploaded.proof;
        answers.set(`${item.id}__proofs`, JSON.stringify(proofs));
        answers.set(`${item.id}__urls`, JSON.stringify(urls));
        answers.set(item.id, files.slice(files.indexOf(file) + 1));
      }
      answers.delete(item.id);
    }
  }

  // Remember which settings panels are open across re-renders.
  $('app').addEventListener('toggle', event => {
    const id = event.target.dataset?.panel;
    if (!id) return;
    if (event.target.open) openPanels.add(id);
    else openPanels.delete(id);
  }, true);

  $('messages').addEventListener('click', event => {
    if (!event.target.closest('[data-undo]') || !undo) return;
    Object.assign(undo.target, undo.data, { id: undo.target.id });
    undo = null;
    $('messages').replaceChildren();
    syncNow();
    render();
  });

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-add]');
    if (!button || mode !== 'edit') return;
    const found = active ? find(active) : null;
    const part = found ? found.part : form.sections.find(other => other.id === active) || form.sections[form.sections.length - 1];
    const focus = addItem(button.dataset.add, part);
    save();
    render();
    focusField(focus);
  });

  // Like Google Forms: typing in a section's title or description selects the section, so the toolbar moves beside it.
  $('app').addEventListener('focusin', event => {
    const header = event.target.closest('.section-card > .card-header');
    const id = header && event.target.matches('input, textarea') ? header.parentElement.id.slice(2) : null;
    if (!id || mode !== 'edit' || active === id) return;
    const { selectionStart, selectionEnd } = event.target;
    const selector = selectorFor(event.target);
    active = id;
    render();
    const field = document.querySelector(selector);
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(selectionStart, selectionEnd);
  });

  for (const node of document.querySelectorAll('[data-icon]')) node.prepend(icon(node.dataset.icon, 'me-1'));
  addEventListener('hashchange', route);
  addEventListener('beforeunload', event => {
    if (view.page === 'fill' && !result) remember();
    if (changed() || (view.page === 'fill' && !result && [...answers.values()].some(Boolean))) event.preventDefault();
  });
  // ephios' own page spinner shows until forms and answers are in, so no empty list flashes first.
  $('unloading-spinner')?.classList.remove('d-none');
  load().catch(error => {
    route();
    toastError(error);
  }).finally(() => $('unloading-spinner')?.classList.add('d-none'));
})();
