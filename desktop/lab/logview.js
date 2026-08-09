// Per-observation log for a live watching session.
//
// The log exists to show *why* a claim scored the way it did, so it is organised
// the way the evidence actually is: some records describe the whole observation,
// and some describe one bound region. Records are grouped accordingly, and the
// claim section names the rule Layer 10 applied and the records that moved it.
//
// Everything here is derived from traces, so the log can only ever show what
// already crossed the sanitization boundary. The region map is drawn from
// normalized bounds — rectangles, never pixels. Nothing is invented: a region no
// provider reported on says exactly that.
(() => {
  const { bridge, clear, el, formatPercent, humanizeClaim, whenReady } =
    window.Lab;

  const MAX_OBSERVATIONS = 200;

  const PROVIDERS = [
    ['6A', 'lighting', 'Lighting'],
    ['6B', 'facialMapping', 'Facial mapping'],
    ['6C', 'syntheticMedia', 'Synthetic media'],
    ['6D', 'processingProfile', 'Processing'],
  ];

  // Layer 10's ASSESSMENT_BASIS, phrased for a reader. The values come from the
  // fusion layer itself so the log never re-derives a status and drifts from it.
  //
  // `status` uses the spec's verdict vocabulary, which has no term for "tested
  // and not found"; `basis` is where that distinction survives, so the log shows
  // it rather than the status alone.
  const BASIS_TEXT = {
    no_evidence: 'no provider returned a result for this claim',
    all_evidence_excluded:
      'every record was withheld at the fusion boundary — see excluded below',
    insufficient_evidence:
      'records arrived, but none of them could move the claim',
    tested_not_detected:
      'the tests ran and found nothing — which is not proof of authenticity',
    positive_evidence: 'evidence supports the claim within its stated scope',
    conflicting_evidence: 'credible evidence disagrees',
    out_of_scope: 'this claim does not apply to the observation',
  };

  const EXCLUSION_TEXT = {
    observation_binding_mismatch: 'bound to a different observation',
    expired: 'outside its freshness window',
    incoherent_confidence: 'probabilistic result carried no finite confidence',
  };

  const elements = {
    rows: document.querySelector('#logRows'),
    search: document.querySelector('#logSearch'),
    follow: document.querySelector('#logFollow'),
    copyButton: document.querySelector('#logCopyButton'),
    clearButton: document.querySelector('#logClearButton'),
    status: document.querySelector('#logStatus'),
    modelStatus: document.querySelector('#logModelStatus'),
    filterButtons: [...document.querySelectorAll('.filter-button')],
  };

  const state = {
    observations: [],
    filter: 'all',
    search: '',
    modelResultsSeen: 0,
  };

  function stamp(timestamp) {
    const date = new Date(timestamp);
    const pad = (value, width = 2) => String(value).padStart(width, '0');
    return (
      `${pad(date.getHours())}:${pad(date.getMinutes())}:` +
      `${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
    );
  }

  function continuityOf(frame) {
    if (!frame || !frame.previousFingerprint) return 'baseline';
    return frame.previousFingerprint === frame.fingerprint ? 'stable' : 'changed';
  }

  function observationMeta(trace) {
    const { frame, asset } = trace;
    if (asset) {
      return (
        `${asset.containerLabel || 'unrecognised container'} · ${asset.byteLength} bytes · ` +
        `digest ${String(asset.digest).slice(0, 12)}… · ` +
        `declared ${asset.declaredExtension || 'none'}` +
        (asset.containerMatchesExtension === false
          ? ' · bytes contradict the name'
          : '')
      );
    }
    if (!frame) return '';
    return (
      `${frame.width}×${frame.height} · fp ${String(frame.fingerprint).slice(0, 12)}… · ` +
      `luma ${frame.lumaMean} · edges ${frame.edgeDensity} · ${continuityOf(frame)}`
    );
  }

  // Splits records into one bucket per bound region plus a whole-observation
  // bucket. Provenance, integrity, and source identity are properties of the
  // observation, not of any region, so they belong in the latter.
  function observationFrom(trace) {
    const regions = trace.pointsOfInterest.map((poi, index) => ({
      index: index + 1,
      id: poi.observationId,
      label: poi.label,
      bounds: poi.bounds,
      confidence: poi.confidence,
      discoveryMethod: poi.discoveryMethod,
      records: [],
    }));
    const byRegionId = new Map(regions.map((region) => [region.id, region]));
    const frameRecords = [];

    for (const record of trace.evidence) {
      const region = record.pointOfInterestId
        ? byRegionId.get(record.pointOfInterestId)
        : null;
      (region ? region.records : frameRecords).push(record);
    }

    const evidenceById = new Map(
      trace.evidence.map((record) => [record.evidenceId, record])
    );

    const providers = PROVIDERS.map(([tag, key, name]) => {
      const connected = Boolean(trace.connectedProviders?.[key]);
      if (connected) state.modelResultsSeen++;
      return { tag, name, connected };
    });

    const claims = trace.assessments.map((assessment) => {
      const records = (assessment.evidenceIds || [])
        .map((id) => evidenceById.get(id))
        .filter(Boolean);
      const counts = {};
      for (const record of records) {
        counts[record.evidenceClass] = (counts[record.evidenceClass] || 0) + 1;
      }

      return {
        claim: assessment.claim,
        status: assessment.status,
        basis: assessment.basis,
        counts,
        totalRecords: records.length,
        contradictions: assessment.contradictions || [],
        independentSourceCount: assessment.independentSourceCount || 0,
        // Records fusion withheld, with the reason. These are the ones that did
        // not count, which is exactly what a reader needs to see.
        excluded: (assessment.excludedEvidence || []).map((entry) => ({
          record: evidenceById.get(entry.evidenceId) || null,
          reason: entry.reason,
        })),
      };
    });

    const observation = {
      traceId: trace.traceId,
      time: trace.startedAt,
      isProbe: Boolean(trace.probe),
      probeScenario: trace.probe?.scenario || null,
      sourceName: trace.source?.name || 'unknown source',
      isFile: Boolean(trace.asset),
      assurance: trace.policy?.assuranceRequired || '—',
      intent: trace.policy?.intent || '—',
      meta: observationMeta(trace),
      aspect:
        trace.frame?.width && trace.frame?.height
          ? trace.frame.width / trace.frame.height
          : 16 / 9,
      regions,
      frameRecords,
      providers,
      claims,
      action: trace.response?.action || null,
      actionTone: trace.response?.tone || 'unresolved',
      actionMessage: trace.response?.message || '',
    };

    observation.haystack = [
      observation.sourceName,
      observation.meta,
      observation.probeScenario,
      ...trace.evidence.map(
        (record) => `${record.layer} ${record.method} ${record.result} ${record.evidenceClass}`
      ),
      ...claims.map((claim) => `${claim.claim} ${claim.status} ${claim.basis}`),
      observation.action,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    return observation;
  }

  function recordNode(record) {
    const row = el('li', `record tone-${record.evidenceClass}`);
    row.append(el('span', 'rec-layer', `L${record.layer}`));
    row.append(el('span', 'rec-method', record.method));
    row.append(el('span', 'rec-result', record.result));
    row.append(el('span', 'rec-class', record.evidenceClass));
    row.append(
      el('span', 'rec-conf', record.confidence === null ? 'conf null' : `conf ${record.confidence}`)
    );
    // The limitations are the honest reason a record says what it says.
    if (record.limitations?.length) {
      row.title = record.limitations.join('\n');
    }
    return row;
  }

  function recordListNode(records, emptyText) {
    if (records.length === 0) {
      return el('p', 'group-empty', emptyText);
    }
    const list = el('ul', 'records');
    for (const record of records) list.append(recordNode(record));
    return list;
  }

  // A layout map, not a preview. Only normalized rectangles are available to
  // this window, and that is the whole point — it shows what the segmenter
  // found without showing what is on the user's screen.
  function regionMapNode(observation) {
    const figure = el('figure', 'obs-map');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute(
      'aria-label',
      `${observation.regions.length} bound regions in this frame`
    );
    figure.style.aspectRatio = String(observation.aspect);

    const frameRect = document.createElementNS(
      'http://www.w3.org/2000/svg',
      'rect'
    );
    frameRect.setAttribute('class', 'map-frame');
    frameRect.setAttribute('x', '0');
    frameRect.setAttribute('y', '0');
    frameRect.setAttribute('width', '100');
    frameRect.setAttribute('height', '100');
    svg.append(frameRect);

    for (const region of observation.regions) {
      const rect = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'rect'
      );
      const reported = region.records.length > 0;
      rect.setAttribute('class', `map-region${reported ? ' reported' : ''}`);
      rect.setAttribute('x', String(region.bounds.x * 100));
      rect.setAttribute('y', String(region.bounds.y * 100));
      rect.setAttribute('width', String(region.bounds.width * 100));
      rect.setAttribute('height', String(region.bounds.height * 100));
      svg.append(rect);

      const label = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'text'
      );
      label.setAttribute('class', 'map-label');
      label.setAttribute('x', String(region.bounds.x * 100 + 1.5));
      label.setAttribute('y', String(region.bounds.y * 100 + 7));
      label.textContent = String(region.index);
      svg.append(label);
    }

    figure.append(svg);
    figure.append(
      el(
        'figcaption',
        'map-caption',
        observation.regions.length === 0
          ? 'no regions bound'
          : `${observation.regions.length} bound region${observation.regions.length === 1 ? '' : 's'} · positions only`
      )
    );
    return figure;
  }

  function claimNode(claim) {
    const node = el('div', `claim-block tone-${claim.status}`);
    const head = el('div', 'claim-head');
    head.append(el('span', 'claim-name', humanizeClaim(claim.claim)));
    head.append(el('span', `claim-status tone-${claim.status}`, claim.status.replaceAll('_', ' ')));
    node.append(head);

    node.append(
      el(
        'p',
        'claim-rule',
        BASIS_TEXT[claim.basis] || claim.basis || 'no basis recorded'
      )
    );

    const tally = Object.entries(claim.counts)
      .map(([evidenceClass, count]) => `${count} ${evidenceClass.replaceAll('_', ' ')}`)
      .join(' · ');
    if (tally) {
      const independence =
        claim.independentSourceCount > 0
          ? ` · ${claim.independentSourceCount} independent source${claim.independentSourceCount === 1 ? '' : 's'}`
          : '';
      node.append(el('p', 'claim-tally', `${tally}${independence}`));
    }

    for (const contradiction of claim.contradictions) {
      node.append(
        el(
          'p',
          'claim-sub muted',
          `contradiction: ${humanize(contradiction.reason).toLowerCase()}`
        )
      );
    }

    // What did not count, and why. An excluded record is withheld rather than
    // downweighted, so naming it is the only way a reader can see it happened.
    if (claim.excluded.length > 0) {
      node.append(el('p', 'claim-sub', 'withheld from fusion'));
      const list = el('ul', 'records deciding');
      for (const entry of claim.excluded) {
        const row = entry.record
          ? recordNode(entry.record)
          : el('li', 'record tone-insufficient');
        row.append(
          el(
            'span',
            'rec-conf',
            EXCLUSION_TEXT[entry.reason] || entry.reason
          )
        );
        list.append(row);
      }
      node.append(list);
    }

    return node;
  }

  function observationNode(observation) {
    const article = el('article', `obs${observation.isProbe ? ' probe' : ''}`);

    const head = el('header', 'obs-head');
    head.append(el('span', 'obs-time', stamp(observation.time)));
    head.append(
      el(
        'span',
        'obs-source',
        observation.isProbe
          ? `probe "${observation.probeScenario}" — synthetic input, the screen was not read`
          : observation.isFile
            ? `file · ${observation.sourceName}`
            : observation.sourceName
      )
    );
    head.append(el('span', 'obs-badge', observation.assurance));
    head.append(el('span', 'obs-badge', observation.intent));
    if (observation.action) {
      head.append(
        el(
          'span',
          `obs-badge tone-${observation.actionTone}`,
          observation.action.replaceAll('_', ' ')
        )
      );
    }
    article.append(head);

    if (observation.meta) article.append(el('p', 'obs-meta', observation.meta));

    // What is actually analysing right now, stated per provider.
    const strip = el('div', 'model-strip');
    for (const provider of observation.providers) {
      const chip = el(
        'span',
        `model-chip${provider.connected ? ' connected' : ''}`,
        `${provider.tag} ${provider.name} — ${provider.connected ? 'result supplied' : 'no model connected'}`
      );
      strip.append(chip);
    }
    article.append(strip);

    if (state.filter === 'all' || state.filter === 'models' || state.filter === 'evidence') {
      const split = el('div', 'obs-split');
      if (!observation.isFile) split.append(regionMapNode(observation));

      const groups = el('div', 'obs-groups');

      if (state.filter !== 'models') {
        const frameGroup = el('section', 'group');
        frameGroup.append(
          el('h4', 'group-head', `Whole observation · ${observation.frameRecords.length} records`)
        );
        frameGroup.append(
          recordListNode(observation.frameRecords, 'no records for this observation')
        );
        groups.append(frameGroup);
      }

      if (observation.regions.length === 0 && !observation.isFile) {
        groups.append(
          el('p', 'group-empty', 'no candidate content regions were bound in this frame')
        );
      }

      for (const region of observation.regions) {
        const group = el('section', 'group region');
        const heading = el('h4', 'group-head');
        heading.append(el('span', 'region-chip', String(region.index)));
        heading.append(el('span', 'region-label', region.label));
        heading.append(
          el(
            'span',
            'region-bounds',
            `${formatPercent(region.bounds.x)},${formatPercent(region.bounds.y)} · ` +
              `${formatPercent(region.bounds.width)}×${formatPercent(region.bounds.height)} · ` +
              `conf ${region.confidence}`
          )
        );
        group.append(heading);
        group.append(
          recordListNode(
            region.records,
            'no provider reported on this region'
          )
        );
        groups.append(group);
      }

      split.append(groups);
      article.append(split);
    }

    if (state.filter === 'all' || state.filter === 'claims') {
      const claims = el('section', 'claims-section');
      claims.append(el('h4', 'group-head', 'Why these scores'));
      const grid = el('div', 'claims-grid');
      for (const claim of observation.claims) grid.append(claimNode(claim));
      claims.append(grid);
      if (observation.actionMessage) {
        claims.append(el('p', 'obs-action', observation.actionMessage));
      }
      article.append(claims);
    }

    return article;
  }

  function matches(observation) {
    return !state.search || observation.haystack.includes(state.search);
  }

  function renderStatus(visible) {
    const regionCount = state.observations.reduce(
      (total, observation) => total + observation.regions.length,
      0
    );
    elements.status.textContent =
      `${visible} of ${state.observations.length} observations · ${regionCount} regions bound`;
    elements.modelStatus.textContent =
      state.modelResultsSeen > 0
        ? `${state.modelResultsSeen} model results supplied`
        : 'No forensic model has supplied a result this session';
  }

  function render() {
    const visible = state.observations.filter(matches);
    clear(elements.rows);

    if (visible.length === 0) {
      elements.rows.append(
        el(
          'p',
          'empty-note',
          state.observations.length === 0
            ? 'Waiting for observations. Start monitoring in the overlay, or run a probe from the pipeline monitor.'
            : 'No observations match this filter.'
        )
      );
      renderStatus(0);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const observation of visible) fragment.append(observationNode(observation));
    elements.rows.append(fragment);
    renderStatus(visible.length);

    if (elements.follow.checked) {
      elements.rows.scrollTop = elements.rows.scrollHeight;
    }
  }

  function addTrace(trace) {
    state.observations = [...state.observations, observationFrom(trace)].slice(
      -MAX_OBSERVATIONS
    );
    render();
  }

  function asText(observation) {
    const lines = [
      `${stamp(observation.time)}  ${observation.sourceName}  ${observation.assurance}  ${observation.intent}`,
      `  ${observation.meta}`,
      `  whole observation:`,
      ...observation.frameRecords.map(
        (record) =>
          `    L${record.layer} ${record.method} -> ${record.result} [${record.evidenceClass}]`
      ),
    ];
    for (const region of observation.regions) {
      lines.push(`  region ${region.index} (${region.label}):`);
      if (region.records.length === 0) {
        lines.push('    no provider reported on this region');
      }
      for (const record of region.records) {
        lines.push(
          `    L${record.layer} ${record.method} -> ${record.result} [${record.evidenceClass}]`
        );
      }
    }
    lines.push('  why these scores:');
    for (const claim of observation.claims) {
      lines.push(
        `    ${claim.claim} -> ${claim.status}  (${BASIS_TEXT[claim.basis] || claim.basis})`
      );
    }
    if (observation.action) lines.push(`  action: ${observation.action}`);
    return lines.join('\n');
  }

  for (const button of elements.filterButtons) {
    button.addEventListener('click', () => {
      state.filter = button.dataset.filter;
      for (const other of elements.filterButtons) {
        other.classList.toggle('active', other === button);
      }
      render();
    });
  }

  elements.search.addEventListener('input', () => {
    state.search = elements.search.value.trim().toLowerCase();
    render();
  });

  elements.clearButton.addEventListener('click', () => {
    state.observations = [];
    state.modelResultsSeen = 0;
    render();
  });

  elements.copyButton.addEventListener('click', async () => {
    const text = state.observations.filter(matches).map(asText).join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      elements.status.textContent = 'Copied the filtered log to the clipboard.';
    } catch {
      elements.status.textContent = 'The clipboard is not available here.';
    }
  });

  whenReady((bootstrap) => {
    for (const trace of bootstrap.history || []) addTrace(trace);
    render();
  });

  bridge.onTrace(addTrace);
})();
