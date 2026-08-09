(() => {
  const {
    bridge,
    clear,
    el,
    formatClock,
    formatConfidence,
    formatMs,
    humanize,
    humanizeClaim,
    reportError,
    whenReady,
  } = window.Lab;

  const HISTORY_LIMIT = 25;

  const WAVE_TITLES = [
    'Gate & boundary · sequential',
    'Evidence providers · run concurrently',
    'Fusion · the only stage that combines evidence',
    'Response & audit',
  ];

  const elements = {
    liveDot: document.querySelector('#liveDot'),
    streamCount: document.querySelector('#streamCount'),
    observationList: document.querySelector('#observationList'),
    probeScenario: document.querySelector('#probeScenario'),
    probeSummary: document.querySelector('#probeSummary'),
    runProbeButton: document.querySelector('#runProbeButton'),
    clearHistoryButton: document.querySelector('#clearHistoryButton'),
    traceEyebrow: document.querySelector('#traceEyebrow'),
    traceTitle: document.querySelector('#traceTitle'),
    traceMeta: document.querySelector('#traceMeta'),
    timeline: document.querySelector('#timeline'),
    timelineScale: document.querySelector('#timelineScale'),
    waveStack: document.querySelector('#waveStack'),
    stageDetail: document.querySelector('#stageDetail'),
    claimPanel: document.querySelector('#claimPanel'),
  };

  const state = {
    traces: [],
    scenarios: [],
    selectedTraceId: null,
    selectedStageId: null,
    liveTimer: null,
  };

  function selectedTrace() {
    return state.traces.find((trace) => trace.traceId === state.selectedTraceId);
  }

  function evidenceIndex(trace) {
    return new Map(trace.evidence.map((item) => [item.evidenceId, item]));
  }

  function traceLabel(trace) {
    return trace.probe
      ? `Probe · ${humanize(trace.probe.scenario)}`
      : trace.source?.name || 'Observation';
  }

  function pulseLive() {
    elements.liveDot.classList.add('live');
    window.clearTimeout(state.liveTimer);
    state.liveTimer = window.setTimeout(() => {
      elements.liveDot.classList.remove('live');
    }, 1200);
  }

  /* ---------- observation stream ---------- */

  function renderStream() {
    clear(elements.observationList);
    elements.streamCount.textContent = String(state.traces.length);

    if (state.traces.length === 0) {
      elements.observationList.append(
        el('li', 'empty-row', 'Start monitoring in the overlay, or run a probe.')
      );
      return;
    }

    for (const trace of [...state.traces].reverse()) {
      const item = document.createElement('li');
      const button = el('button', 'observation-row');
      button.type = 'button';
      button.classList.toggle(
        'selected',
        trace.traceId === state.selectedTraceId
      );

      const top = el('div', 'row-top');
      top.append(el('span', 'row-time', formatClock(trace.startedAt)));

      const tone = trace.probe ? 'probe' : trace.response?.tone || 'unresolved';
      top.append(el('span', `tone-tag ${tone}`, trace.probe ? 'probe' : tone));
      button.append(top);
      button.append(el('span', 'row-source', traceLabel(trace)));
      button.append(
        el(
          'span',
          'row-source',
          `${trace.evidence.length} records · ${formatMs(trace.durationMs)}`
        )
      );

      button.addEventListener('click', () => {
        state.selectedTraceId = trace.traceId;
        state.selectedStageId = null;
        renderAll();
      });

      item.append(button);
      elements.observationList.append(item);
    }
  }

  /* ---------- timeline ---------- */

  function renderTimeline(trace) {
    clear(elements.timeline);

    const ran = trace.stages.filter((stage) => Number.isFinite(stage.startedAt));
    if (ran.length === 0) {
      elements.timelineScale.textContent = '';
      return;
    }

    const origin = Math.min(...ran.map((stage) => stage.startedAt));
    const end = Math.max(...ran.map((stage) => stage.endedAt ?? stage.startedAt));
    const span = Math.max(end - origin, 1);
    elements.timelineScale.textContent = `${formatMs(span)} total · bars show real start and duration`;

    for (const stage of ran) {
      const row = el('div', 'timeline-row');
      row.append(el('span', 'tl-name', `${stage.layer} · ${stage.name}`));

      const track = el('div', 'timeline-track');
      const bar = el('div', `timeline-bar ${stage.group}`);
      const offset = Math.max(0, Math.min(99, ((stage.startedAt - origin) / span) * 100));
      const width = ((stage.durationMs || 0) / span) * 100;
      bar.style.left = `${offset}%`;
      bar.style.width = `${Math.max(1.5, Math.min(100 - offset, width))}%`;
      track.append(bar);

      row.append(track);
      row.append(el('span', 'tl-ms', formatMs(stage.durationMs)));
      elements.timeline.append(row);
    }
  }

  /* ---------- stage cards ---------- */

  function stageCard(stage, index) {
    const card = el('button', `stage-card ${stage.group} ${stage.status}`);
    card.type = 'button';
    card.classList.toggle('selected', stage.id === state.selectedStageId);

    const top = el('div', 'stage-top');
    top.append(el('span', 'layer-badge', stage.layer));
    top.append(el('span', 'stage-name', stage.name));
    top.append(el('span', `status-dot ${stage.status}`));
    card.append(top);

    const meta = el('div', 'stage-meta');
    meta.append(
      el(
        'span',
        null,
        stage.status === 'not_reached'
          ? 'not reached'
          : `${formatMs(stage.durationMs)} · ${stage.evidenceIds.length} rec`
      )
    );
    card.append(meta);

    const chips = el('div', 'chip-row');
    const classes = stage.evidenceIds
      .map((id) => index.get(id)?.evidenceClass)
      .filter(Boolean);
    for (const evidenceClass of [...new Set(classes)]) {
      chips.append(el('span', `chip ${evidenceClass}`, humanize(evidenceClass)));
    }
    if (stage.status === 'error') {
      chips.append(el('span', 'chip determinate_negative', 'error'));
    }
    card.append(chips);

    card.addEventListener('click', () => {
      state.selectedStageId = stage.id;
      renderAll();
    });

    return card;
  }

  function renderWaves(trace) {
    clear(elements.waveStack);
    const index = evidenceIndex(trace);

    for (const [wave, title] of WAVE_TITLES.entries()) {
      const stages = trace.stages.filter((stage) => stage.wave === wave);
      if (stages.length === 0) continue;

      const section = el('section', 'wave');
      section.append(el('div', 'wave-head', title));

      const grid = el('div', 'stage-grid');
      for (const stage of stages) grid.append(stageCard(stage, index));
      section.append(grid);
      elements.waveStack.append(section);
    }
  }

  /* ---------- detail rail ---------- */

  function keyValue(label, value) {
    const row = el('div', 'kv');
    row.append(el('span', null, label));
    row.append(el('strong', null, value));
    return row;
  }

  function evidenceCard(record) {
    const card = el('div', 'evidence-card');
    card.append(el('div', 'ev-result', record.result));

    const chips = el('div', 'chip-row');
    chips.append(
      el('span', `chip ${record.evidenceClass}`, humanize(record.evidenceClass))
    );
    chips.append(el('span', 'chip', humanizeClaim(record.claim)));
    card.append(chips);

    card.append(keyValue('method', record.method));
    card.append(keyValue('confidence', formatConfidence(record.confidence)));
    card.append(keyValue('assurance', record.assuranceLevel));
    card.append(keyValue('scope', record.scope));
    card.append(keyValue('source', record.source));
    card.append(keyValue('independence', record.independenceGroup));
    card.append(
      keyValue(
        'freshness',
        record.freshnessMs ? `${record.freshnessMs}ms window` : 'no window'
      )
    );
    card.append(keyValue('verifier', record.verifierVersion));

    if (record.limitations.length > 0) {
      const list = el('ul', 'limitations');
      for (const limitation of record.limitations) {
        list.append(el('li', null, limitation));
      }
      card.append(list);
    }

    if (Object.keys(record.details || {}).length > 0) {
      card.append(
        el('pre', 'detail-json', JSON.stringify(record.details, null, 2))
      );
    }

    return card;
  }

  function renderStageDetail(trace) {
    clear(elements.stageDetail);

    const stage = trace.stages.find((item) => item.id === state.selectedStageId);
    if (!stage) {
      elements.stageDetail.append(
        el('p', 'empty-note', 'Select a layer to read the evidence it emitted.')
      );
      return;
    }

    const head = el('div', 'detail-head');
    head.append(el('p', 'eyebrow', `Layer ${stage.layer} · ${stage.status}`));
    head.append(el('h2', null, stage.name));
    head.append(el('p', 'detail-role', stage.role));
    elements.stageDetail.append(head);

    if (stage.error) {
      const box = el('div', 'evidence-card');
      box.append(el('div', 'ev-result', stage.error.message));
      elements.stageDetail.append(box);
    }

    const index = evidenceIndex(trace);
    const records = stage.evidenceIds.map((id) => index.get(id)).filter(Boolean);

    if (records.length === 0) {
      elements.stageDetail.append(
        el(
          'p',
          'empty-note',
          stage.status === 'not_reached'
            ? 'This stage did not run for this observation.'
            : 'This stage produced no evidence record of its own.'
        )
      );
      return;
    }

    for (const record of records) {
      elements.stageDetail.append(evidenceCard(record));
    }
  }

  function renderClaims(trace) {
    clear(elements.claimPanel);
    elements.claimPanel.append(el('h3', null, 'Fused claims (Layer 10)'));

    for (const assessment of trace.assessments) {
      const line = el('div', 'claim-line');
      const name = el('span', null, humanizeClaim(assessment.claim));
      name.title = assessment.explanation || '';
      line.append(name);
      line.append(
        el(
          'span',
          `claim-status ${assessment.status}`,
          assessment.status.replaceAll('_', ' ')
        )
      );
      elements.claimPanel.append(line);
    }

    if (trace.response) {
      const box = el('div', 'response-box');
      box.append(el('div', 'action', `action: ${trace.response.action}`));
      box.append(el('p', null, trace.response.message));
      elements.claimPanel.append(box);
    }
  }

  /* ---------- head ---------- */

  function renderHead(trace) {
    elements.traceEyebrow.textContent = trace.probe
      ? 'Probe observation · synthetic input, no capture'
      : `Observed ${formatClock(trace.startedAt)}`;
    elements.traceTitle.textContent = traceLabel(trace);

    clear(elements.traceMeta);
    const chips = [
      `${formatMs(trace.durationMs)}`,
      `intent ${trace.policy?.intent || '—'}`,
      `assurance ${trace.policy?.assuranceRequired || '—'}`,
      `${trace.evidence.length} records`,
      `${trace.pointsOfInterest.length} POI`,
    ];

    // A file observation has no visual telemetry to report, so it shows what it
    // does hold instead of a row of nulls.
    if (trace.asset) {
      chips.push(`container ${trace.asset.containerLabel || 'unrecognised'}`);
      chips.push(`${trace.asset.byteLength} bytes`);
      chips.push(`digest ${String(trace.asset.digest).slice(0, 10)}…`);
      if (trace.asset.containerMatchesExtension === false) {
        chips.push(`declared ${trace.asset.declaredExtension} contradicts bytes`);
      }
    } else if (trace.frame) {
      chips.push(`luma ${trace.frame.lumaMean}`);
      chips.push(`edges ${trace.frame.edgeDensity}`);
      chips.push(`fp ${String(trace.frame.fingerprint).slice(0, 10)}…`);
    }

    const connected = Object.entries(trace.connectedProviders || {})
      .filter(([, value]) => value)
      .map(([key]) => key);
    chips.push(
      connected.length > 0
        ? `models: ${connected.join(', ')}`
        : 'no model connected'
    );

    for (const chip of chips) {
      elements.traceMeta.append(el('span', 'meta-chip', chip));
    }
  }

  function renderEmpty() {
    elements.traceEyebrow.textContent = 'Nothing observed yet';
    elements.traceTitle.textContent = 'Pipeline';
    clear(elements.traceMeta);
    clear(elements.timeline);
    clear(elements.waveStack);
    clear(elements.claimPanel);
    elements.timelineScale.textContent = '';
    clear(elements.stageDetail).append(
      el(
        'p',
        'empty-note',
        'Start monitoring in the overlay, or run a probe observation, to see the layers execute.'
      )
    );
  }

  function renderAll() {
    renderStream();
    const trace = selectedTrace();
    if (!trace) {
      renderEmpty();
      return;
    }
    renderHead(trace);
    renderTimeline(trace);
    renderWaves(trace);
    renderStageDetail(trace);
    renderClaims(trace);
  }

  function addTrace(trace) {
    const wasFollowingLatest =
      state.traces.length === 0 ||
      state.selectedTraceId === state.traces[state.traces.length - 1].traceId;

    state.traces = [...state.traces, trace].slice(-HISTORY_LIMIT);
    if (wasFollowingLatest) state.selectedTraceId = trace.traceId;
    pulseLive();
    renderAll();
  }

  /* ---------- probes ---------- */

  function renderProbeSummary() {
    const scenario = state.scenarios.find(
      (item) => item.id === elements.probeScenario.value
    );
    elements.probeSummary.textContent = scenario ? scenario.summary : '';
  }

  elements.probeScenario.addEventListener('change', renderProbeSummary);

  elements.runProbeButton.addEventListener('click', async () => {
    elements.runProbeButton.disabled = true;
    try {
      await bridge.runProbe({ scenario: elements.probeScenario.value });
    } catch (error) {
      reportError(elements.probeSummary, error);
    } finally {
      elements.runProbeButton.disabled = false;
    }
  });

  elements.clearHistoryButton.addEventListener('click', async () => {
    await bridge.clearHistory().catch(() => {});
    state.traces = [];
    state.selectedTraceId = null;
    state.selectedStageId = null;
    renderAll();
  });

  whenReady((bootstrap) => {
    state.scenarios = bootstrap.scenarios || [];
    for (const scenario of state.scenarios) {
      elements.probeScenario.append(new Option(scenario.name, scenario.id));
    }
    renderProbeSummary();

    state.traces = (bootstrap.history || []).slice(-HISTORY_LIMIT);
    if (state.traces.length > 0) {
      state.selectedTraceId = state.traces[state.traces.length - 1].traceId;
    }
    renderAll();
  });

  bridge.onTrace(addTrace);
})();
