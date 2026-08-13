(() => {
  const { bridge, clear, el, formatPercent, humanize, reportError, whenReady } =
    window.Lab;

  const DECK_SIZE = 400;
  const BLOB_CACHE_LIMIT = 12;
  const PRELOAD_MARGIN = '600px';

  const elements = {
    openCorpusButton: document.querySelector('#openCorpusButton'),
    corpusSummary: document.querySelector('#corpusSummary'),
    blindToggle: document.querySelector('#blindToggle'),
    deckLabel: document.querySelector('#deckLabel'),
    loadSessionButton: document.querySelector('#loadSessionButton'),
    saveSessionButton: document.querySelector('#saveSessionButton'),
    feed: document.querySelector('#feed'),
    feedProgress: document.querySelector('#feedProgress'),
    trainerTab: document.querySelector('#trainerTab'),
    statLabeled: document.querySelector('#statLabeled'),
    statSynthetic: document.querySelector('#statSynthetic'),
    statAuthentic: document.querySelector('#statAuthentic'),
    statAccuracy: document.querySelector('#statAccuracy'),
    scoreNote: document.querySelector('#scoreNote'),
    confusion: document.querySelector('#confusion'),
    cellRR: document.querySelector('#cellRR'),
    cellRA: document.querySelector('#cellRA'),
    cellAR: document.querySelector('#cellAR'),
    cellAA: document.querySelector('#cellAA'),
    exportButton: document.querySelector('#exportButton'),
    exportWarnings: document.querySelector('#exportWarnings'),
    exportResult: document.querySelector('#exportResult'),
    annotateToggle: document.querySelector('#annotateToggle'),
    annotateHint: document.querySelector('#annotateHint'),
    regionEmpty: document.querySelector('#regionEmpty'),
    regionEditor: document.querySelector('#regionEditor'),
    regionTypes: document.querySelector('#regionTypes'),
    regionBoundaryKinds: document.querySelector('#regionBoundaryKinds'),
    regionBoundarySignals: document.querySelector('#regionBoundarySignals'),
    regionExplanation: document.querySelector('#regionExplanation'),
    regionDeleteButton: document.querySelector('#regionDeleteButton'),
    regionList: document.querySelector('#regionList'),
    exportRegionsButton: document.querySelector('#exportRegionsButton'),
    regionWarnings: document.querySelector('#regionWarnings'),
    regionExportResult: document.querySelector('#regionExportResult'),
    rights: {
      sourceId: document.querySelector('#rightsSourceId'),
      license: document.querySelector('#rightsLicense'),
      termsSnapshot: document.querySelector('#rightsTerms'),
      permittedUse: document.querySelector('#rightsPermittedUse'),
      generatorFamily: document.querySelector('#rightsFamily'),
      generatorProvider: document.querySelector('#rightsProvider'),
      generatorModelVersion: document.querySelector('#rightsVersion'),
      confirmed: document.querySelector('#rightsConfirmed'),
    },
  };

  const state = {
    corpus: null,
    items: [],
    labels: {},
    dimensions: {},
    shownAt: {},
    manipulationTypes: [],
    boundaryKinds: [],
    boundarySignals: [],
    blind: true,
    deckStart: 0,
    cards: new Map(),
    blobs: new Map(),
    currentSampleId: null,
    // sampleId -> [region]. Regions are drawn ground truth for the findings a
    // Layer 6 model will emit; see src/training/region-store.js.
    regions: {},
    annotating: false,
    selectedRegionId: null,
    // Sticky defaults, so annotating a run of similar regions stays fast. The
    // basis default is deliberately the conservative one.
    draftType: 'generative_edit',
    draftBasis: 'inferred',
    draftCertainty: 'medium',
  };

  const MIN_REGION_FRACTION = 0.01;

  function deckItems() {
    return state.items.slice(state.deckStart, state.deckStart + DECK_SIZE);
  }

  function itemFor(sampleId) {
    return state.items.find((item) => item.sampleId === sampleId);
  }

  /* ---------- media loading ---------- */

  function trimBlobCache() {
    while (state.blobs.size > BLOB_CACHE_LIMIT) {
      const [oldest, url] = state.blobs.entries().next().value;
      URL.revokeObjectURL(url);
      state.blobs.delete(oldest);
      // Drop the src too, or the card would point at a revoked URL.
      state.cards.get(oldest)?.image.removeAttribute('src');
    }
  }

  async function loadMedia(sampleId, image, placeholder) {
    const cached = state.blobs.get(sampleId);
    if (cached) {
      image.src = cached;
      return;
    }

    try {
      const media = await bridge.readMedia(sampleId);
      const url = URL.createObjectURL(
        new Blob([media.bytes], { type: media.mimeType })
      );
      state.blobs.set(sampleId, url);
      trimBlobCache();
      image.src = url;
    } catch (error) {
      placeholder.textContent = error?.message || 'This file could not be read.';
      placeholder.classList.remove('hidden');
    }
  }

  const mediaObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const { sampleId } = entry.target.dataset;
        const card = state.cards.get(sampleId);
        if (card && !card.image.src) {
          loadMedia(sampleId, card.image, card.placeholder);
        }
      }
    },
    { root: elements.feed, rootMargin: PRELOAD_MARGIN }
  );

  const currentObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const { sampleId } = entry.target.dataset;
        entry.target.classList.toggle('current', entry.isIntersecting);
        if (entry.isIntersecting) {
          state.currentSampleId = sampleId;
          if (!state.shownAt[sampleId]) state.shownAt[sampleId] = Date.now();
          // Selection belongs to one image; moving on clears it.
          state.selectedRegionId = null;
          renderRegionPanel();
        }
      }
    },
    { root: elements.feed, threshold: 0.6 }
  );

  /* ---------- labeling ---------- */

  function setLabel(sampleId, label) {
    const dimensions = state.dimensions[sampleId] || {};
    const existing = state.labels[sampleId];
    const shownAt = state.shownAt[sampleId] || Date.now();

    state.labels[sampleId] = {
      sampleId,
      label,
      manipulationType:
        label === 'synthetic'
          ? existing?.manipulationType || 'fully_synthetic'
          : 'none',
      certainty: 'medium',
      width: dimensions.width || 0,
      height: dimensions.height || 0,
      decidedAt: Date.now(),
      elapsedMs: Math.max(0, Date.now() - shownAt),
    };

    refreshCard(sampleId);
    renderScore();

    // Blind mode reveals the folder answer and waits, because seeing the result
    // is the point. Otherwise labeling flows straight on to the next sample.
    const waiting = state.blind && itemFor(sampleId)?.groundTruth;
    if (!waiting && label !== 'synthetic') advance(1);
  }

  function setManipulationType(sampleId, type) {
    const entry = state.labels[sampleId];
    if (!entry || entry.label !== 'synthetic') return;

    state.labels[sampleId] = { ...entry, manipulationType: type };
    refreshCard(sampleId);

    if (!(state.blind && itemFor(sampleId)?.groundTruth)) advance(1);
  }

  function advance(step) {
    const deck = deckItems();
    const index = deck.findIndex(
      (item) => item.sampleId === state.currentSampleId
    );
    const next = deck[index + step];
    if (!next) return;

    state.cards
      .get(next.sampleId)
      ?.card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ---------- card rendering ---------- */

  function buildCard(item) {
    const card = el('article', 'feed-card');
    card.dataset.sampleId = item.sampleId;

    const media = el('div', 'feed-media');
    media.dataset.sampleId = item.sampleId;
    const placeholder = el('span', 'placeholder', 'Loading…');
    const image = document.createElement('img');
    image.alt = 'Sample awaiting your label';
    image.addEventListener('load', () => {
      placeholder.classList.add('hidden');
      state.dimensions[item.sampleId] = {
        width: image.naturalWidth,
        height: image.naturalHeight,
      };
      // A label made before the image finished decoding has no dimensions yet.
      const entry = state.labels[item.sampleId];
      if (entry && !entry.width) {
        state.labels[item.sampleId] = {
          ...entry,
          width: image.naturalWidth,
          height: image.naturalHeight,
        };
      }
    });
    const regionLayer = el('div', 'region-layer');
    media.append(placeholder, image, regionLayer);
    card.append(media);

    // Boxes are positioned from the rendered image rect, so they have to be
    // redrawn whenever that rect changes.
    image.addEventListener('load', () => renderRegions(item.sampleId));

    const actions = el('div', 'feed-actions');
    const buttons = {};
    for (const [label, text] of [
      ['authentic', 'Real'],
      ['synthetic', 'AI'],
      ['unsure', 'Unsure'],
      ['skip', 'Skip'],
    ]) {
      const button = el('button', `label-button ${label}`, text);
      button.type = 'button';
      button.addEventListener('click', () => setLabel(item.sampleId, label));
      actions.append(button);
      buttons[label] = button;
    }
    card.append(actions);

    const typeRow = el('div', 'type-row hidden');
    const typeButtons = {};
    for (const type of state.manipulationTypes) {
      const button = el('button', 'type-button', humanize(type));
      button.type = 'button';
      button.addEventListener('click', () =>
        setManipulationType(item.sampleId, type)
      );
      typeRow.append(button);
      typeButtons[type] = button;
    }
    card.append(typeRow);

    const footRow = el('div', 'feed-foot-row');
    const reveal = el('span', 'reveal hidden');
    const samplePath = el('span', 'sample-path');
    footRow.append(reveal, samplePath);
    card.append(footRow);

    const record = {
      card,
      image,
      placeholder,
      regionLayer,
      buttons,
      typeRow,
      typeButtons,
      reveal,
      samplePath,
      item,
    };
    state.cards.set(item.sampleId, record);
    attachRegionDrawing(record);
    mediaObserver.observe(media);
    currentObserver.observe(card);
    return record;
  }

  function refreshCard(sampleId) {
    const record = state.cards.get(sampleId);
    if (!record) return;

    const entry = state.labels[sampleId];
    for (const [label, button] of Object.entries(record.buttons)) {
      button.classList.toggle('chosen', entry?.label === label);
    }

    const showTypes = entry?.label === 'synthetic';
    record.typeRow.classList.toggle('hidden', !showTypes);
    for (const [type, button] of Object.entries(record.typeButtons)) {
      button.classList.toggle('chosen', entry?.manipulationType === type);
    }

    // The path can name the label, so it stays hidden until a call is made.
    const answered = Boolean(entry);
    record.samplePath.textContent =
      state.blind && !answered
        ? 'Path hidden in blind mode'
        : record.item.relativePath;

    const truth = record.item.groundTruth;
    const scored =
      answered &&
      truth &&
      (entry.label === 'authentic' || entry.label === 'synthetic');
    record.reveal.classList.toggle('hidden', !scored);
    if (scored) {
      const correct = entry.label === truth;
      record.reveal.className = `reveal ${correct ? 'correct' : 'incorrect'}`;
      record.reveal.textContent = correct
        ? `Correct · folder says ${truth}`
        : `Missed · folder says ${truth}`;
    }
  }

  /* ---------- region annotation ---------- */

  function regionsFor(sampleId) {
    return state.regions[sampleId] || [];
  }

  function selectedRegion() {
    if (!state.currentSampleId || !state.selectedRegionId) return null;
    return (
      regionsFor(state.currentSampleId).find(
        (region) => region.regionId === state.selectedRegionId
      ) || null
    );
  }

  // Coordinates are normalized against the rendered image, never the container.
  // The media box letterboxes, so container-relative maths would drift the
  // moment the aspect ratio differs.
  function normalizedPoint(image, event) {
    const rect = image.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const clamp = (value) => Math.max(0, Math.min(1, value));
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    };
  }

  function addRegion(sampleId, bounds) {
    const region = {
      regionId: `r${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`,
      sampleId,
      label: 'manipulated',
      manipulationType: state.draftType,
      basis: state.draftBasis,
      certainty: state.draftCertainty,
      bounds,
      explanation: '',
      annotatedAt: Date.now(),
      // Unset, never a default kind. A drawn box is not a claim about a seam
      // until the annotator says it is; region-store drops a guessed one anyway.
      boundaryKind: null,
      boundarySignals: [],
    };
    state.regions[sampleId] = [...regionsFor(sampleId), region];
    state.selectedRegionId = region.regionId;
    renderRegions(sampleId);
    renderRegionPanel();
  }

  function updateSelectedRegion(patch) {
    const sampleId = state.currentSampleId;
    const region = selectedRegion();
    if (!region) return;

    state.regions[sampleId] = regionsFor(sampleId).map((candidate) =>
      candidate.regionId === region.regionId
        ? { ...candidate, ...patch }
        : candidate
    );
    renderRegions(sampleId);
    renderRegionPanel();
  }

  function deleteSelectedRegion() {
    const sampleId = state.currentSampleId;
    if (!sampleId || !state.selectedRegionId) return;

    state.regions[sampleId] = regionsFor(sampleId).filter(
      (region) => region.regionId !== state.selectedRegionId
    );
    state.selectedRegionId = null;
    renderRegions(sampleId);
    renderRegionPanel();
  }

  function renderRegions(sampleId) {
    const record = state.cards.get(sampleId);
    if (!record) return;

    const layer = record.regionLayer;
    clear(layer);
    layer.classList.toggle('active', state.annotating);

    const imageRect = record.image.getBoundingClientRect();
    const layerRect = layer.getBoundingClientRect();
    if (imageRect.width === 0 || layerRect.width === 0) return;
    const offsetX = imageRect.left - layerRect.left;
    const offsetY = imageRect.top - layerRect.top;

    for (const [index, region] of regionsFor(sampleId).entries()) {
      const box = el(
        'div',
        `region-box ${region.label} ${region.basis}` +
          (region.regionId === state.selectedRegionId ? ' selected' : '')
      );
      box.style.left = `${offsetX + region.bounds.x * imageRect.width}px`;
      box.style.top = `${offsetY + region.bounds.y * imageRect.height}px`;
      box.style.width = `${region.bounds.width * imageRect.width}px`;
      box.style.height = `${region.bounds.height * imageRect.height}px`;
      box.append(
        el(
          'span',
          'region-box-label',
          `${index + 1} · ${
            region.label === 'authentic' ? 'authentic' : humanize(region.manipulationType)
          }`
        )
      );
      box.addEventListener('pointerdown', (event) => {
        if (!state.annotating) return;
        event.stopPropagation();
        state.selectedRegionId = region.regionId;
        renderRegions(sampleId);
        renderRegionPanel();
      });
      layer.append(box);
    }
  }

  function renderRegionTypeButtons() {
    clear(elements.regionTypes);
    for (const type of state.manipulationTypes) {
      const button = el('button', 'region-button', humanize(type));
      button.type = 'button';
      button.dataset.regionType = type;
      button.addEventListener('click', () => {
        state.draftType = type;
        updateSelectedRegion({ manipulationType: type, label: 'manipulated' });
      });
      elements.regionTypes.append(button);
    }
  }

  // The join axis. Kind is single-select and re-clicking clears it, because
  // "no join here" is a real answer and the only safe default. Signals are
  // multi-select — one seam can show a halo and a noise break at once.
  function renderBoundaryButtons() {
    clear(elements.regionBoundaryKinds);
    for (const kind of state.boundaryKinds) {
      const button = el('button', 'region-button', humanize(kind));
      button.type = 'button';
      button.dataset.boundaryKind = kind;
      button.addEventListener('click', () => {
        const region = selectedRegion();
        if (!region) return;
        const next = region.boundaryKind === kind ? null : kind;
        updateSelectedRegion({
          boundaryKind: next,
          // Signals describe a join. Without one they describe nothing.
          boundarySignals: next ? region.boundarySignals : [],
        });
      });
      elements.regionBoundaryKinds.append(button);
    }

    clear(elements.regionBoundarySignals);
    for (const signal of state.boundarySignals) {
      const button = el('button', 'region-button', humanize(signal));
      button.type = 'button';
      button.dataset.boundarySignal = signal;
      button.addEventListener('click', () => {
        const region = selectedRegion();
        if (!region || !region.boundaryKind) return;
        const current = region.boundarySignals || [];
        updateSelectedRegion({
          boundarySignals: current.includes(signal)
            ? current.filter((entry) => entry !== signal)
            : [...current, signal],
        });
      });
      elements.regionBoundarySignals.append(button);
    }
  }

  function renderRegionPanel() {
    const region = selectedRegion();
    elements.regionEditor.classList.toggle('hidden', !region);
    elements.regionEmpty.classList.toggle('hidden', Boolean(region));

    if (region) {
      for (const button of elements.regionEditor.querySelectorAll(
        '[data-region-label]'
      )) {
        button.classList.toggle(
          'chosen',
          button.dataset.regionLabel === region.label
        );
      }
      for (const button of elements.regionTypes.children) {
        button.classList.toggle(
          'chosen',
          button.dataset.regionType === region.manipulationType
        );
      }
      // A manipulation type is meaningless on an authentic region.
      elements.regionTypes.classList.toggle(
        'disabled',
        region.label === 'authentic'
      );
      for (const button of elements.regionBoundaryKinds.children) {
        button.classList.toggle(
          'chosen',
          button.dataset.boundaryKind === region.boundaryKind
        );
      }
      for (const button of elements.regionBoundarySignals.children) {
        button.classList.toggle(
          'chosen',
          (region.boundarySignals || []).includes(button.dataset.boundarySignal)
        );
      }
      // Signals need a join to attach to, and an authentic join has none by
      // definition — the same rule region-store enforces on export.
      elements.regionBoundarySignals.classList.toggle(
        'disabled',
        !region.boundaryKind || region.label === 'authentic'
      );
      for (const button of elements.regionEditor.querySelectorAll(
        '[data-region-basis]'
      )) {
        button.classList.toggle(
          'chosen',
          button.dataset.regionBasis === region.basis
        );
      }
      for (const button of elements.regionEditor.querySelectorAll(
        '[data-region-certainty]'
      )) {
        button.classList.toggle(
          'chosen',
          button.dataset.regionCertainty === region.certainty
        );
      }
      if (elements.regionExplanation.value !== region.explanation) {
        elements.regionExplanation.value = region.explanation;
      }
    }

    clear(elements.regionList);
    const regions = regionsFor(state.currentSampleId);
    if (regions.length === 0) {
      elements.regionList.append(
        el('li', 'region-list-empty', 'No regions on this image yet.')
      );
    }
    for (const [index, entry] of regions.entries()) {
      const item = el('li', `region-list-item ${entry.label} ${entry.basis}`);
      if (entry.regionId === state.selectedRegionId) item.classList.add('selected');
      item.append(el('span', 'region-index', String(index + 1)));
      item.append(
        el(
          'span',
          'region-summary',
          entry.label === 'authentic'
            ? 'authentic region'
            : humanize(entry.manipulationType)
        )
      );
      item.append(el('span', 'region-basis-chip', entry.basis));
      if (entry.explanation) {
        item.append(el('span', 'region-why', entry.explanation));
      }
      item.addEventListener('click', () => {
        state.selectedRegionId = entry.regionId;
        renderRegions(state.currentSampleId);
        renderRegionPanel();
      });
      elements.regionList.append(item);
    }
  }

  function setAnnotating(enabled) {
    state.annotating = enabled;
    elements.annotateToggle.checked = enabled;
    elements.annotateHint.textContent = enabled
      ? 'Drag on the image to mark a region. Click a box to edit it.'
      : 'Drag on the image to mark a region.';
    for (const sampleId of state.cards.keys()) renderRegions(sampleId);
  }

  function attachRegionDrawing(record) {
    const { regionLayer, image, item } = record;
    let start = null;
    let draftBox = null;

    regionLayer.addEventListener('pointerdown', (event) => {
      if (!state.annotating || event.button !== 0) return;
      start = normalizedPoint(image, event);
      if (!start) return;

      event.preventDefault();
      // Capture keeps the drag alive if the pointer leaves the image. It throws
      // for a pointer that is already gone, which must not abort the draw.
      try {
        regionLayer.setPointerCapture(event.pointerId);
      } catch {
        /* the drag still works without capture */
      }
      draftBox = el('div', 'region-box draft');
      regionLayer.append(draftBox);
    });

    regionLayer.addEventListener('pointermove', (event) => {
      if (!start || !draftBox) return;
      const current = normalizedPoint(image, event);
      if (!current) return;

      const imageRect = image.getBoundingClientRect();
      const layerRect = regionLayer.getBoundingClientRect();
      const offsetX = imageRect.left - layerRect.left;
      const offsetY = imageRect.top - layerRect.top;
      const x = Math.min(start.x, current.x);
      const y = Math.min(start.y, current.y);

      draftBox.style.left = `${offsetX + x * imageRect.width}px`;
      draftBox.style.top = `${offsetY + y * imageRect.height}px`;
      draftBox.style.width = `${Math.abs(current.x - start.x) * imageRect.width}px`;
      draftBox.style.height = `${Math.abs(current.y - start.y) * imageRect.height}px`;
    });

    const finish = (event) => {
      if (!start) return;
      const end = normalizedPoint(image, event);
      draftBox?.remove();
      draftBox = null;

      const from = start;
      start = null;
      if (!end) return;

      const bounds = {
        x: Math.min(from.x, end.x),
        y: Math.min(from.y, end.y),
        width: Math.abs(end.x - from.x),
        height: Math.abs(end.y - from.y),
      };
      // A stray click is not an annotation.
      if (
        bounds.width < MIN_REGION_FRACTION ||
        bounds.height < MIN_REGION_FRACTION
      ) {
        return;
      }
      addRegion(item.sampleId, bounds);
    };

    regionLayer.addEventListener('pointerup', finish);
    regionLayer.addEventListener('pointercancel', () => {
      draftBox?.remove();
      draftBox = null;
      start = null;
    });
  }

  function renderDeckLabel() {
    const total = state.items.length;
    if (total === 0) {
      elements.deckLabel.textContent = '';
      return;
    }
    const start = state.deckStart + 1;
    const end = Math.min(state.deckStart + DECK_SIZE, total);
    elements.deckLabel.textContent = `Deck ${start}–${end} of ${total}`;
  }

  function renderFeed() {
    for (const url of state.blobs.values()) URL.revokeObjectURL(url);
    state.blobs.clear();
    mediaObserver.disconnect();
    currentObserver.disconnect();
    state.cards.clear();
    clear(elements.feed);
    renderDeckLabel();

    const deck = deckItems();
    if (deck.length === 0) {
      const empty = el('div', 'feed-empty');
      empty.append(el('strong', null, 'No images found in that folder'));
      empty.append(
        el(
          'span',
          null,
          'Transpaency reads png, jpg, webp, gif, bmp, and avif files, up to eight folders deep.'
        )
      );
      elements.feed.append(empty);
      return;
    }

    for (const item of deck) {
      const record = buildCard(item);
      elements.feed.append(record.card);
      refreshCard(item.sampleId);
    }

    state.currentSampleId = deck[0].sampleId;
    state.shownAt[deck[0].sampleId] = Date.now();
  }

  /* ---------- scoreboard ---------- */

  function renderScore() {
    const counts = { labeled: 0, authentic: 0, synthetic: 0 };
    const matrix = { rr: 0, ra: 0, ar: 0, aa: 0 };
    let scored = 0;

    for (const item of state.items) {
      const entry = state.labels[item.sampleId];
      if (!entry) continue;
      counts.labeled++;
      if (entry.label === 'authentic') counts.authentic++;
      if (entry.label === 'synthetic') counts.synthetic++;

      if (!item.groundTruth) continue;
      if (entry.label !== 'authentic' && entry.label !== 'synthetic') continue;
      scored++;
      if (item.groundTruth === 'authentic') {
        if (entry.label === 'authentic') matrix.rr++;
        else matrix.ra++;
      } else if (entry.label === 'synthetic') matrix.aa++;
      else matrix.ar++;
    }

    elements.statLabeled.textContent = String(counts.labeled);
    elements.statAuthentic.textContent = String(counts.authentic);
    elements.statSynthetic.textContent = String(counts.synthetic);
    elements.statAccuracy.textContent =
      scored > 0 ? formatPercent((matrix.rr + matrix.aa) / scored) : '—';

    elements.confusion.classList.toggle('hidden', scored === 0);
    elements.cellRR.textContent = String(matrix.rr);
    elements.cellRA.textContent = String(matrix.ra);
    elements.cellAR.textContent = String(matrix.ar);
    elements.cellAA.textContent = String(matrix.aa);

    elements.scoreNote.textContent =
      scored > 0
        ? `Scored against folder-derived ground truth on ${scored} of ${counts.labeled} calls. Folder names are a convention, not a guarantee — spot-check them.`
        : 'Accuracy needs folder-derived ground truth, for example an authentic/ and a synthetic/ folder.';

    elements.feedProgress.textContent =
      state.items.length > 0
        ? `${counts.labeled} of ${state.items.length} labeled`
        : '';
  }

  /* ---------- rights & export ---------- */

  function currentRights() {
    return {
      sourceId:
        elements.rights.sourceId.value.trim() || 'unspecified-collection',
      license: elements.rights.license.value.trim() || 'unspecified',
      termsSnapshot: elements.rights.termsSnapshot.value.trim(),
      permittedUse: elements.rights.permittedUse.value,
      generatorFamily: elements.rights.generatorFamily.value.trim() || 'unknown',
      generatorProvider:
        elements.rights.generatorProvider.value.trim() || 'unknown',
      generatorModelVersion:
        elements.rights.generatorModelVersion.value.trim() || 'unknown',
      provenanceSignalState: 'unaudited',
      trainingPermission: elements.rights.confirmed.checked
        ? 'confirmed'
        : 'unconfirmed',
    };
  }

  function applyRights(rights = {}) {
    elements.rights.sourceId.value = rights.sourceId || '';
    elements.rights.license.value = rights.license || '';
    elements.rights.termsSnapshot.value = rights.termsSnapshot || '';
    elements.rights.permittedUse.value = rights.permittedUse || 'unreviewed';
    elements.rights.generatorFamily.value = rights.generatorFamily || '';
    elements.rights.generatorProvider.value = rights.generatorProvider || '';
    elements.rights.generatorModelVersion.value =
      rights.generatorModelVersion || '';
    elements.rights.confirmed.checked =
      rights.trainingPermission === 'confirmed';
  }

  function renderWarnings(warnings = []) {
    clear(elements.exportWarnings);
    for (const warning of warnings) {
      elements.exportWarnings.append(el('li', null, warning));
    }
  }

  function applyCorpus(corpus) {
    state.corpus = corpus;
    state.items = corpus.items || [];
    state.deckStart = 0;
    state.dimensions = {};
    state.shownAt = {};

    const { counts } = corpus;
    elements.corpusSummary.textContent =
      `${counts.total} images · ${counts.withGroundTruth} with folder ground truth ` +
      `· ${counts.train}/${counts.validation}/${counts.test} train/val/test`;

    renderFeed();
    renderScore();
  }

  /* ---------- events ---------- */

  elements.openCorpusButton.addEventListener('click', async () => {
    elements.openCorpusButton.disabled = true;
    try {
      const result = await bridge.openCorpus();
      if (result.opened) {
        state.labels = {};
        applyCorpus(result);
        renderWarnings([]);
        elements.exportResult.textContent = '';
      }
    } catch (error) {
      reportError(elements.exportResult, error);
    } finally {
      elements.openCorpusButton.disabled = false;
    }
  });

  elements.blindToggle.addEventListener('change', () => {
    state.blind = elements.blindToggle.checked;
    for (const sampleId of state.cards.keys()) refreshCard(sampleId);
  });

  elements.exportButton.addEventListener('click', async () => {
    elements.exportButton.disabled = true;
    elements.exportResult.textContent = '';
    try {
      const result = await bridge.exportManifest({
        labels: state.labels,
        rights: currentRights(),
      });
      renderWarnings(result.warnings);
      elements.exportResult.textContent = result.written
        ? `Wrote ${result.rows} rows to ${result.filePath}`
        : `${result.rows} exportable rows. Nothing was written.`;
    } catch (error) {
      reportError(elements.exportResult, error);
    } finally {
      elements.exportButton.disabled = false;
    }
  });

  elements.saveSessionButton.addEventListener('click', async () => {
    try {
      const result = await bridge.saveSession({
        kind: 'transpaency-label-session',
        version: 1,
        corpusRoot: state.corpus?.root || '',
        seed: state.corpus?.seed || 'transpaency',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        rights: currentRights(),
        labels: state.labels,
      });
      if (result.written) {
        elements.exportResult.textContent = `Session saved to ${result.filePath}`;
      }
    } catch (error) {
      reportError(elements.exportResult, error);
    }
  });

  elements.loadSessionButton.addEventListener('click', async () => {
    try {
      const result = await bridge.loadSession();
      if (!result.loaded) return;

      state.labels = result.session.labels;
      applyRights(result.session.rights);
      for (const sampleId of state.cards.keys()) refreshCard(sampleId);
      renderScore();

      const count = Object.keys(state.labels).length;
      elements.exportResult.textContent = state.corpus
        ? `Loaded ${count} labels.`
        : `Loaded ${count} labels. Open the matching folder to see them.`;
    } catch (error) {
      reportError(elements.exportResult, error);
    }
  });

  const KEY_LABELS = {
    r: 'authentic',
    a: 'synthetic',
    u: 'unsure',
    s: 'skip',
  };

  elements.annotateToggle.addEventListener('change', () =>
    setAnnotating(elements.annotateToggle.checked)
  );

  for (const button of elements.regionEditor.querySelectorAll(
    '[data-region-label]'
  )) {
    button.addEventListener('click', () => {
      const label = button.dataset.regionLabel;
      updateSelectedRegion({
        label,
        // Dropping back to authentic clears the type; going the other way
        // restores the sticky draft rather than inventing one.
        manipulationType: label === 'authentic' ? 'none' : state.draftType,
        // The join itself survives the switch — an authentic hairline is still
        // a hairline, and it is the continuity example 6E needs. Only the
        // discontinuity signals go.
        ...(label === 'authentic' ? { boundarySignals: [] } : {}),
      });
    });
  }

  for (const button of elements.regionEditor.querySelectorAll(
    '[data-region-basis]'
  )) {
    button.addEventListener('click', () => {
      state.draftBasis = button.dataset.regionBasis;
      updateSelectedRegion({ basis: button.dataset.regionBasis });
    });
  }

  for (const button of elements.regionEditor.querySelectorAll(
    '[data-region-certainty]'
  )) {
    button.addEventListener('click', () => {
      state.draftCertainty = button.dataset.regionCertainty;
      updateSelectedRegion({ certainty: button.dataset.regionCertainty });
    });
  }

  elements.regionExplanation.addEventListener('input', () => {
    updateSelectedRegion({ explanation: elements.regionExplanation.value });
  });

  elements.regionDeleteButton.addEventListener('click', deleteSelectedRegion);

  elements.exportRegionsButton.addEventListener('click', async () => {
    const regions = Object.values(state.regions).flat();
    elements.regionExportResult.textContent = '';
    try {
      const result = await bridge.exportRegions({ regions });
      renderRegionWarnings(result.warnings || []);
      if (!result.written) {
        elements.regionExportResult.textContent =
          result.reason || 'Nothing was written.';
        return;
      }
      elements.regionExportResult.textContent =
        `Wrote ${result.labelFiles} label files and ${result.rows} CSV rows to ${result.directory}.`;
    } catch (error) {
      reportError(elements.regionExportResult, error);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (elements.trainerTab.classList.contains('hidden')) return;
    if (event.target instanceof HTMLInputElement) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key.toLowerCase() === 'b') {
      event.preventDefault();
      setAnnotating(!state.annotating);
      return;
    }
    if (
      (event.key === 'Delete' || event.key === 'Backspace') &&
      state.selectedRegionId
    ) {
      event.preventDefault();
      deleteSelectedRegion();
      return;
    }

    if (!state.currentSampleId) return;

    const label = KEY_LABELS[event.key.toLowerCase()];
    if (label) {
      event.preventDefault();
      setLabel(state.currentSampleId, label);
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'Enter') {
      event.preventDefault();
      advance(1);
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      advance(-1);
    }
  });

  function renderRegionWarnings(warnings) {
    clear(elements.regionWarnings);
    for (const warning of warnings) {
      elements.regionWarnings.append(el('li', 'warning', warning));
    }
  }

  // Boxes are laid out from the rendered image rect, so a resize invalidates
  // every one of them.
  window.addEventListener('resize', () => {
    for (const sampleId of state.cards.keys()) renderRegions(sampleId);
  });

  whenReady((bootstrap) => {
    state.manipulationTypes = bootstrap.manipulationTypes || [];
    state.boundaryKinds = bootstrap.boundaryKinds || [];
    state.boundarySignals = bootstrap.boundarySignals || [];
    state.draftType = state.manipulationTypes.includes(state.draftType)
      ? state.draftType
      : state.manipulationTypes[0] || 'generative_edit';
    renderRegionTypeButtons();
    renderRegionPanel();
    applyRights(bootstrap.defaultRights || {});
    if (bootstrap.corpus) applyCorpus(bootstrap.corpus);
    renderScore();
  });
})();
