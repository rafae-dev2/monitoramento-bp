/* Interface 3D Animada — Monitoramento dos Caminhões da Vinhaça (Scania 9 Eixos · Base Fundo 14)
 * Suporta tanto modo overlay quanto aba dedicada multi-monitor (/vinhaca.html) sincronizada em tempo real
 * com o mapa principal via BroadcastChannel + localStorage. */
(function () {
  'use strict';

  var TrackerMod = window.MonitoramentoVinhacaTracker;
  if (!TrackerMod) return;

  var LIVE_CHANNEL = 'bp-vinhaca-live-v1';
  var LIVE_STORAGE_KEY = 'bp_vinhaca_live_feed_v1';

  var trackerReal = TrackerMod.criarTracker({ persistir: true });
  var simulador = null;
  var modoSimulacao = false;
  var modoPaginaDedicada = false;
  var velocidadeSim = 20;
  var aberto = false;
  var timerTick = null;
  var ultimaFrotaReal = [];
  var ultimoTsReal = 0;
  var ultimaSincroniaMapaTs = 0;
  var overlayEl = null;
  var canal = null;

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      canal = new BroadcastChannel(LIVE_CHANNEL);
    }
  } catch (_err) {
    canal = null;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function compactarEquipamento(e) {
    return {
      id: e.id != null ? String(e.id) : '',
      numero: e.numero != null ? String(e.numero) : '',
      nome: e.nome || '',
      tipo: e.tipo || '',
      tipoCompleto: e.tipoCompleto || '',
      grupoEquipamento: e.grupoEquipamento || '',
      descGrupoEquipamento: e.descGrupoEquipamento || '',
      frente: e.frente || '',
      operacao: e.operacao || e.descOperacao || '',
      cdOperacao: e.cdOperacao != null ? String(e.cdOperacao) : '',
      operador: e.operador || '',
      velocidade: Number(e.velocidade || e.vlVelocidade || 0) || 0,
      cdFazenda: e.cdFazenda != null ? String(e.cdFazenda) : '',
      descFazenda: e.descFazenda || '',
      local: e.local || '',
      lat: e.lat != null ? e.lat : e.latitude,
      lon: e.lon != null ? e.lon : (e.lng != null ? e.lng : e.longitude),
      geohash: e.geohash || ''
    };
  }

  function transmitirFrotaAoVivo(listaRelevante, ts) {
    var payload = { type: 'frota', ts: ts, lista: listaRelevante };
    if (canal) {
      try { canal.postMessage(payload); } catch (_err) { /* ignore */ }
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify({ ts: ts, lista: listaRelevante }));
      }
    } catch (_err) { /* ignore quota */ }
  }

  function carregarSnapshotArmazenado() {
    try {
      if (typeof localStorage === 'undefined') return;
      var raw = localStorage.getItem(LIVE_STORAGE_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!data || !Array.isArray(data.lista)) return;
      if (data.ts && Date.now() - Number(data.ts) > 15 * 60 * 1000) return;
      ultimaFrotaReal = data.lista;
      ultimoTsReal = Number(data.ts) || Date.now();
      ultimaSincroniaMapaTs = ultimoTsReal;
      if (data.lista.some(TrackerMod.ehCaminhaoVinhaca)) {
        trackerReal.processarFrota(data.lista, ultimoTsReal);
      }
    } catch (_err) { /* ignore */ }
  }

  if (canal) {
    canal.onmessage = function (ev) {
      var msg = ev && ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'frota' && Array.isArray(msg.lista)) {
        ultimaFrotaReal = msg.lista;
        ultimoTsReal = Number(msg.ts) || Date.now();
        ultimaSincroniaMapaTs = Date.now();
        if (msg.lista.some(TrackerMod.ehCaminhaoVinhaca)) {
          trackerReal.processarFrota(msg.lista, ultimoTsReal);
        }
        if (aberto && !modoSimulacao) renderizar();
      } else if (msg.type === 'pedir-frota' && !modoPaginaDedicada && ultimaFrotaReal.length) {
        transmitirFrotaAoVivo(ultimaFrotaReal, ultimoTsReal || Date.now());
      } else if (msg.type === 'focar-mapa' && !modoPaginaDedicada && msg.idEquipamento) {
        if (window.MonitoramentoMapa && typeof window.MonitoramentoMapa.focarEquipamento === 'function') {
          window.MonitoramentoMapa.focarEquipamento(msg.idEquipamento);
        } else if (window.MonitoramentoAlertas && typeof window.MonitoramentoAlertas.focarNoMapa === 'function') {
          window.MonitoramentoAlertas.focarNoMapa(msg.idEquipamento);
        }
      }
    };
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', function (ev) {
      if (ev.key === LIVE_STORAGE_KEY && ev.newValue && modoPaginaDedicada) {
        carregarSnapshotArmazenado();
        if (aberto && !modoSimulacao) renderizar();
      }
    });
  }

  function alternarTelaCheia() {
    try {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
      } else {
        document.exitFullscreen && document.exitFullscreen();
      }
    } catch (_err) { /* ignore */ }
  }

  function criarOverlay() {
    if (overlayEl) return overlayEl;
    var div = document.createElement('section');
    div.id = 'vinhaca-overlay';
    div.className = modoPaginaDedicada ? 'vh-standalone' : 'hide';
    div.setAttribute('role', modoPaginaDedicada ? 'main' : 'dialog');
    if (!modoPaginaDedicada) div.setAttribute('aria-modal', 'true');
    div.setAttribute('aria-label', 'Monitoramento 3D dos Caminhões da Vinhaça');
    div.innerHTML = [
      '<header class="vh-head">',
      '  <div class="vh-title-wrap">',
      '    <span id="vh-modo-badge" class="vh-badge-live"><span class="vh-dot"></span><span id="vh-modo-txt">AO VIVO SGPA</span></span>',
      '    <div>',
      '      <h1 class="vh-title">🧪 Monitoramento Vinhaça 3D · Scania 9 Eixos</h1>',
      '      <p class="vh-sub" id="vh-sync-sub">Ciclo completo em tempo real: Base Fundo 14 → Ida Carregado → Fila / Descarga (Fundo + Trator) → Volta Base</p>',
      '    </div>',
      '  </div>',
      '  <div class="vh-controls">',
      '    <button type="button" id="vh-btn-real" class="vh-btn ativo">📡 Telemetria Real</button>',
      '    <button type="button" id="vh-btn-sim" class="vh-btn">🎮 Simular 3D Ao Vivo</button>',
      '    <button type="button" id="vh-btn-vel" class="vh-btn hide">⏩ 20x</button>',
      '    <button type="button" id="vh-btn-fs" class="vh-btn" title="Alternar tela cheia (ideal para 2ª tela / TV)">⛶ Tela Cheia</button>',
      (modoPaginaDedicada ? '' : '    <button type="button" id="vh-btn-fechar" class="vh-btn vh-btn-close" aria-label="Fechar monitoramento Vinhaça">✕ Fechar</button>'),
      '  </div>',
      '</header>',
      '<div class="vh-kpis" id="vh-kpis"></div>',
      '<div class="vh-body">',
      '  <div class="vh-loading-popups" id="vh-loading-popups"></div>',
      '  <div class="vh-arena">',
      '    <aside class="vh-station base">',
      '      <div class="vh-station-head">',
      '        <span class="vh-station-tag">ORIGEM · USINA</span>',
      '        <span class="vh-station-name">Base Fundo 14</span>',
      '      </div>',
      '      <img class="vh-station-img" src="assets/vinhaca/base-fundo14.webp" alt="Base de carregamento de Vinhaça Fundo 14 3D" loading="lazy">',
      '      <div class="vh-station-list" id="vh-base-stats"></div>',
      '    </aside>',
      '    <div class="vh-highway">',
      '      <div class="vh-lane ida" id="vh-lane-ida">',
      '        <span class="vh-lane-label">Base Fundo 14 ━━━▶ Ida Carregado para a Roça</span>',
      '        <div class="vh-asphalt"><div class="vh-dashes"></div></div>',
      '        <div id="vh-trucks-ida"></div>',
      '      </div>',
      '      <div class="vh-lane volta" id="vh-lane-volta">',
      '        <span class="vh-lane-label">◀━━━ Volta Vazio para Base Fundo 14</span>',
      '        <div class="vh-asphalt"><div class="vh-dashes"></div></div>',
      '        <div id="vh-trucks-volta"></div>',
      '      </div>',
      '    </div>',
      '    <aside class="vh-station roca">',
      '      <div class="vh-station-head">',
      '        <span class="vh-station-tag">DESTINO · CAMPO</span>',
      '        <span class="vh-station-name">Roça &amp; Trator Aplicador</span>',
      '      </div>',
      '      <img class="vh-station-img" src="assets/vinhaca/trator-vinhaca.webp" alt="Trator Aplicador de Vinhaça 3D" loading="lazy">',
      '      <div class="vh-station-list" id="vh-roca-stats"></div>',
      '    </aside>',
      '  </div>',
      '  <div class="vh-grid-bottom">',
      '    <section class="vh-card">',
      '      <h3>🚛 Frota da Vinhaça em Ciclo <span id="vh-ativos-count">0</span></h3>',
      '      <div class="vh-table-wrap" id="vh-tabela-ativos"></div>',
      '    </section>',
      '    <section class="vh-card">',
      '      <h3>🏁 Ciclos Fechados no Turno <span id="vh-hist-count">0</span></h3>',
      '      <div class="vh-table-wrap" id="vh-tabela-hist"></div>',
      '    </section>',
      '  </div>',
      '</div>'
    ].join('');

    document.body.appendChild(div);
    overlayEl = div;

    var btnFechar = div.querySelector('#vh-btn-fechar');
    if (btnFechar) btnFechar.addEventListener('click', fechar);
    div.querySelector('#vh-btn-fs').addEventListener('click', alternarTelaCheia);
    div.querySelector('#vh-btn-real').addEventListener('click', function () {
      modoSimulacao = false;
      atualizarBotoesModo();
      renderizar();
    });
    div.querySelector('#vh-btn-sim').addEventListener('click', function () {
      if (!simulador) simulador = TrackerMod.criarSimulador();
      modoSimulacao = true;
      atualizarBotoesModo();
      renderizar();
    });
    div.querySelector('#vh-btn-vel').addEventListener('click', function () {
      velocidadeSim = velocidadeSim === 1 ? 5 : (velocidadeSim === 5 ? 20 : 1);
      atualizarBotoesModo();
    });

    if (!modoPaginaDedicada) {
      document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape' && aberto) fechar();
      });
    }

    return overlayEl;
  }

  function atualizarBotoesModo() {
    if (!overlayEl) return;
    var badge = overlayEl.querySelector('#vh-modo-badge');
    var txt = overlayEl.querySelector('#vh-modo-txt');
    var btnReal = overlayEl.querySelector('#vh-btn-real');
    var btnSim = overlayEl.querySelector('#vh-btn-sim');
    var btnVel = overlayEl.querySelector('#vh-btn-vel');
    badge.classList.toggle('sim', modoSimulacao);
    txt.textContent = modoSimulacao ? 'SIMULAÇÃO 3D' : 'AO VIVO · MAPA';
    btnReal.classList.toggle('ativo', !modoSimulacao);
    btnSim.classList.toggle('ativo', modoSimulacao);
    btnVel.classList.toggle('hide', !modoSimulacao);
    btnVel.textContent = '⏩ ' + velocidadeSim + 'x';
  }

  function obterDadosAtuais() {
    if (modoSimulacao) {
      if (!simulador) simulador = TrackerMod.criarSimulador();
      return simulador.obterEstado();
    }
    return {
      ativos: trackerReal.obterAtivos(Date.now()),
      historico: trackerReal.obterHistorico(),
      tratores: ultimaFrotaReal.filter(TrackerMod.ehTratorVinhaca)
    };
  }

  function focarNoMapa(idEquipamento) {
    if (!idEquipamento) return;
    if (modoPaginaDedicada) {
      if (canal) {
        try { canal.postMessage({ type: 'focar-mapa', idEquipamento: idEquipamento }); } catch (_err) { /* ignore */ }
      }
      return;
    }
    fechar();
    if (window.MonitoramentoMapa && typeof window.MonitoramentoMapa.focarEquipamento === 'function') {
      window.MonitoramentoMapa.focarEquipamento(idEquipamento);
    } else if (window.MonitoramentoAlertas && typeof window.MonitoramentoAlertas.focarNoMapa === 'function') {
      window.MonitoramentoAlertas.focarNoMapa(idEquipamento);
    }
  }

  function calcularNivelTanque(c) {
    var F = TrackerMod.FASES;
    if (c.fase === F.AGUARDANDO_CARREGAMENTO) return 6;
    if (c.fase === F.CARREGANDO) return Math.round(10 + (c.progressoFase || 0.5) * 90);
    if (c.fase === F.IDA_CARREGADO || c.fase === F.AGUARDANDO_DESCARREGAMENTO) return 100;
    if (c.fase === F.DESCARREGANDO) return Math.round(Math.max(8, 100 - (c.progressoFase || 0.5) * 92));
    return 8;
  }

  function calcularPosicaoPista(c, idxNaPista, totalNaPista) {
    var F = TrackerMod.FASES;
    var espalhamento = totalNaPista > 1 ? ((idxNaPista / (totalNaPista - 1)) - 0.5) * 14 : 0;
    if (c.fase === F.AGUARDANDO_CARREGAMENTO) return Math.max(1, Math.min(18, 2 + idxNaPista * 8));
    if (c.fase === F.CARREGANDO) return Math.max(4, Math.min(26, 8 + idxNaPista * 9));
    if (c.fase === F.IDA_CARREGADO) {
      var pIda = 20 + (c.progressoFase || 0.5) * 48 + espalhamento * 0.4;
      return Math.max(18, Math.min(68, pIda));
    }
    if (c.fase === F.AGUARDANDO_DESCARREGAMENTO) return Math.max(60, Math.min(76, 65 - idxNaPista * 7));
    if (c.fase === F.DESCARREGANDO) return Math.max(62, Math.min(78, 72 - idxNaPista * 7));
    var pVolta = 72 - (c.progressoFase || 0.5) * 60 + espalhamento * 0.4;
    return Math.max(6, Math.min(74, pVolta));
  }

  function renderizarTruckHtml(c, leftPct, direcao) {
    var tv = c.temposVivos || c.tempos || {};
    var tags = [];
    if (tv.aguardando_carregamento > 0) {
      tags.push('<span class="vh-tag alerta">⏳ Ag. Carreg: ' + esc(TrackerMod.formatarMin(tv.aguardando_carregamento)) + '</span>');
    }
    if (tv.carregando > 0) {
      var labelCarreg = c.fase === TrackerMod.FASES.CARREGANDO
        ? '⛽ Carregando: ' + TrackerMod.formatarCronometro(tv.carregando)
        : '⛽ Carregamento: ' + TrackerMod.formatarMin(tv.carregando);
      tags.push('<span class="vh-tag destaque">' + esc(labelCarreg) + '</span>');
    }
    if (tv.ida_carregado > 0) {
      tags.push('<span class="vh-tag">🚛 Ida: ' + esc(TrackerMod.formatarMin(tv.ida_carregado)) + '</span>');
    }
    if (tv.aguardando_descarregamento > 0) {
      tags.push('<span class="vh-tag alerta">⏱ Fila Desc: ' + esc(TrackerMod.formatarMin(tv.aguardando_descarregamento)) + '</span>');
    }
    if (tv.descarregando > 0 || c.fase === TrackerMod.FASES.DESCARREGANDO) {
      tags.push('<span class="vh-tag trator">💧 Desc: ' + esc(TrackerMod.formatarMin(tv.descarregando)) + '</span>');
    }
    if (c.fundoDestino) {
      tags.push('<span class="vh-tag trator">🌾 ' + esc(c.fundoDestino) + '</span>');
    }
    if (c.tratorFrota) {
      tags.push('<span class="vh-tag trator">🚜 Trator ' + esc(c.tratorFrota) + '</span>');
    }
    if (tv.volta_vazio > 0) {
      tags.push('<span class="vh-tag">↩ Volta: ' + esc(TrackerMod.formatarMin(tv.volta_vazio)) + '</span>');
    }
    if (typeof c.distanciaBaseKm === 'number' && c.distanciaBaseKm > 0.05) {
      tags.push('<span class="vh-tag">📍 ' + esc(c.distanciaBaseKm.toFixed(1)) + ' km da Base 14</span>');
    }

    var movendo = c.velocidade > 3 || c.fase === TrackerMod.FASES.IDA_CARREGADO || c.fase === TrackerMod.FASES.VOLTA_VAZIO;
    var nivel = calcularNivelTanque(c);
    var velTxt = c.velocidade > 0 ? c.velocidade + ' km/h' : (c.metaFase ? c.metaFase.curto : '');

    return [
      '<div class="vh-truck-actor dir-' + direcao + (movendo ? ' movendo' : '') + '" style="left:' + leftPct.toFixed(1) + '%" data-eq="' + esc(c.idEquipamento || c.numero) + '" title="Clique para focar no mapa principal">',
      '  <div class="vh-hud-bubble fase-' + esc(c.fase) + '">',
      '    <div class="vh-hud-top">',
      '      <span class="vh-hud-frota">Frota ' + esc(c.numero) + ' · Ciclo #' + esc(c.cicloNumero || 1) + '</span>',
      '      <span class="vh-hud-vel">' + esc(velTxt) + '</span>',
      '    </div>',
      '    <div class="vh-hud-tags">' + tags.join('') + '</div>',
      '  </div>',
      '  <div class="vh-truck-sprite-wrap">',
      '    <img class="vh-truck-img" src="assets/vinhaca/scania-9eixos.webp" alt="Caminhão Scania 9 Eixos Vinhaça ' + esc(c.numero) + '">',
      '  </div>',
      '  <div class="vh-tank-meter" title="Nível estimado do tanque: ' + nivel + '%"><div class="vh-tank-fill" style="width:' + nivel + '%"></div></div>',
      '</div>'
    ].join('');
  }

  function renderizar() {
    if (!aberto || !overlayEl) return;
    var dados = obterDadosAtuais();
    var ativos = dados.ativos || [];
    var historico = dados.historico || [];
    var F = TrackerMod.FASES;

    var syncSub = overlayEl.querySelector('#vh-sync-sub');
    if (syncSub) {
      if (modoSimulacao) {
        syncSub.textContent = 'Modo Simulação 3D (' + velocidadeSim + 'x) · Clique em "📡 Telemetria Real" para acompanhar o mapa ao vivo';
      } else if (ultimaSincroniaMapaTs) {
        var atrasoSeg = Math.max(0, Math.round((Date.now() - ultimaSincroniaMapaTs) / 1000));
        syncSub.textContent = '🟢 Sincronizado em tempo real com o mapa principal (atualizado há ' + atrasoSeg + 's) · Base Fundo 14 ↔ Roça';
      } else {
        syncSub.textContent = '🟡 Aguardando sinal da aba do mapa principal · Mantenha o Monitoramento BP aberto para receber a telemetria ao vivo';
      }
    }

    var carregandoLista = ativos.filter(function (c) { return c.fase === F.CARREGANDO; });
    var filaBase = ativos.filter(function (c) { return c.fase === F.AGUARDANDO_CARREGAMENTO; });
    var emTransito = ativos.filter(function (c) { return c.fase === F.IDA_CARREGADO || c.fase === F.VOLTA_VAZIO; });
    var naRoca = ativos.filter(function (c) { return c.fase === F.AGUARDANDO_DESCARREGAMENTO || c.fase === F.DESCARREGANDO; });
    var mediaCicloMs = historico.length
      ? historico.reduce(function (a, b) { return a + (b.totalMs || 0); }, 0) / historico.length
      : 0;

    overlayEl.querySelector('#vh-kpis').innerHTML = [
      '<div class="vh-kpi"><div class="vh-kpi-label">Frota Vinhaça Ativa</div><div class="vh-kpi-val">' + ativos.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Carregando Base 14</div><div class="vh-kpi-val verde">' + carregandoLista.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Em Trânsito (Ida/Volta)</div><div class="vh-kpi-val azul">' + emTransito.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Na Roça (Fila/Descarga)</div><div class="vh-kpi-val ouro">' + naRoca.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Ciclos Fechados</div><div class="vh-kpi-val verde">' + historico.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Tempo Médio Ciclo</div><div class="vh-kpi-val">' + (mediaCicloMs ? esc(TrackerMod.formatarMin(mediaCicloMs)) : '—') + '</div></div>'
    ].join('');

    overlayEl.querySelector('#vh-loading-popups').innerHTML = carregandoLista.map(function (c) {
      var ms = (c.temposVivos && c.temposVivos.carregando) || 0;
      var pct = Math.min(100, (ms / (TrackerMod.LIMITE_CARREGAMENTO_MIN * 60 * 1000)) * 100);
      var alerta = c.alertaCarregamento;
      return [
        '<div class="vh-load-popup' + (alerta ? ' alerta' : '') + '">',
        '  <div class="vh-load-crono">' + esc(TrackerMod.formatarCronometro(ms)) + '</div>',
        '  <div class="vh-load-info">',
        '    <div class="vh-load-title">⛽ Carregando na Base Fundo 14 — Frota ' + esc(c.numero) + (alerta ? ' · ⚠️ EXCEDEU 40 MIN' : '') + '</div>',
        '    <div class="vh-load-meta">' + esc(c.operacao || '800 - ABAST VINHACA BASE') + (c.operador ? ' · Operador: ' + esc(c.operador) : '') + ' · Limite SGPA: 40 min</div>',
        '    <div class="vh-load-bar"><div class="vh-load-bar-fill" style="width:' + pct.toFixed(1) + '%"></div></div>',
        '  </div>',
        '</div>'
      ].join('');
    }).join('');

    overlayEl.querySelector('#vh-base-stats').innerHTML = [
      '<div class="vh-chip-stat"><span>⏳ Aguardando Carreg.</span><b>' + filaBase.length + '</b></div>',
      '<div class="vh-chip-stat"><span>⛽ Carregando Agora</span><b>' + carregandoLista.length + '</b></div>',
      '<div class="vh-chip-stat"><span>⏱ Limite SGPA (800)</span><b>40 min</b></div>'
    ].join('');

    var fundosAtivos = [];
    var tratoresAtivos = [];
    ativos.forEach(function (c) {
      if (c.fundoDestino && fundosAtivos.indexOf(c.fundoDestino) === -1) fundosAtivos.push(c.fundoDestino);
      if (c.tratorFrota && tratoresAtivos.indexOf(c.tratorFrota) === -1) tratoresAtivos.push(c.tratorFrota);
    });
    overlayEl.querySelector('#vh-roca-stats').innerHTML = [
      '<div class="vh-chip-stat"><span>⏱ Fila Descarga</span><b>' + ativos.filter(function (c) { return c.fase === F.AGUARDANDO_DESCARREGAMENTO; }).length + '</b></div>',
      '<div class="vh-chip-stat"><span>💧 Descarregando</span><b>' + ativos.filter(function (c) { return c.fase === F.DESCARREGANDO; }).length + '</b></div>',
      '<div class="vh-chip-stat"><span>🌾 Fundo(s)</span><b>' + esc(fundosAtivos.length ? fundosAtivos.join(', ') : 'Aguardando') + '</b></div>',
      '<div class="vh-chip-stat"><span>🚜 Trator(es)</span><b>' + esc(tratoresAtivos.length ? tratoresAtivos.join(', ') : 'Auto-detect') + '</b></div>'
    ].join('');

    var pistaIda = ativos.filter(function (c) { return c.fase !== F.VOLTA_VAZIO; });
    var pistaVolta = ativos.filter(function (c) { return c.fase === F.VOLTA_VAZIO; });

    overlayEl.querySelector('#vh-trucks-ida').innerHTML = pistaIda.map(function (c, i) {
      return renderizarTruckHtml(c, calcularPosicaoPista(c, i, pistaIda.length), 'ida');
    }).join('');

    overlayEl.querySelector('#vh-trucks-volta').innerHTML = pistaVolta.map(function (c, i) {
      return renderizarTruckHtml(c, calcularPosicaoPista(c, i, pistaVolta.length), 'volta');
    }).join('');

    overlayEl.querySelectorAll('.vh-truck-actor').forEach(function (elTruck) {
      elTruck.addEventListener('click', function () {
        if (!modoSimulacao) focarNoMapa(elTruck.getAttribute('data-eq'));
      });
    });

    overlayEl.querySelector('#vh-ativos-count').textContent = String(ativos.length);
    if (!ativos.length) {
      overlayEl.querySelector('#vh-tabela-ativos').innerHTML =
        '<div class="vh-empty">Nenhum caminhão da Vinhaça transmitindo agora na telemetria SGPA.<br>Assim que um caminhão da Vinhaça se mover no mapa principal, ele aparecerá aqui em tempo real.<br>Ou clique em <b>🎮 Simular 3D Ao Vivo</b> acima para testar a animação dos Scania 9 eixos!</div>';
    } else {
      overlayEl.querySelector('#vh-tabela-ativos').innerHTML = [
        '<table class="vh-table"><thead><tr>',
        '<th>Frota</th><th>Fase</th><th>Ag. Carreg.</th><th>Carregamento</th><th>Ida</th><th>Ag. Desc.</th><th>Descarga</th><th>Fundo / Trator</th><th>Volta</th>',
        '</tr></thead><tbody>',
        ativos.map(function (c) {
          var tv = c.temposVivos || {};
          var dest = (c.fundoDestino || '—') + (c.tratorFrota ? ' · Trator ' + c.tratorFrota : '');
          return '<tr>' +
            '<td><b>' + esc(c.numero) + '</b> #' + esc(c.cicloNumero || 1) + '</td>' +
            '<td>' + esc((c.metaFase && c.metaFase.icone ? c.metaFase.icone + ' ' : '') + (c.metaFase ? c.metaFase.curto : c.fase)) + '</td>' +
            '<td>' + (tv.aguardando_carregamento ? esc(TrackerMod.formatarMin(tv.aguardando_carregamento)) : '—') + '</td>' +
            '<td><b>' + (tv.carregando ? esc(TrackerMod.formatarMin(tv.carregando)) : '—') + '</b></td>' +
            '<td>' + (tv.ida_carregado ? esc(TrackerMod.formatarMin(tv.ida_carregado)) : '—') + '</td>' +
            '<td>' + (tv.aguardando_descarregamento ? esc(TrackerMod.formatarMin(tv.aguardando_descarregamento)) : '—') + '</td>' +
            '<td>' + (tv.descarregando ? esc(TrackerMod.formatarMin(tv.descarregando)) : '—') + '</td>' +
            '<td>' + esc(dest) + '</td>' +
            '<td>' + (tv.volta_vazio ? esc(TrackerMod.formatarMin(tv.volta_vazio)) : '—') + '</td>' +
            '</tr>';
        }).join(''),
        '</tbody></table>'
      ].join('');
    }

    overlayEl.querySelector('#vh-hist-count').textContent = String(historico.length);
    if (!historico.length) {
      overlayEl.querySelector('#vh-tabela-hist').innerHTML =
        '<div class="vh-empty">Os ciclos completos aparecerão aqui assim que um caminhão retornar à Base Fundo 14.</div>';
    } else {
      overlayEl.querySelector('#vh-tabela-hist').innerHTML = [
        '<table class="vh-table"><thead><tr>',
        '<th>Frota</th><th>Ciclo</th><th>Carreg.</th><th>Ida</th><th>Fila Desc.</th><th>Descarga</th><th>Fundo / Trator</th><th>Volta</th><th>Total</th>',
        '</tr></thead><tbody>',
        historico.slice(0, 30).map(function (h) {
          var t = h.tempos || {};
          return '<tr>' +
            '<td><b>' + esc(h.numero) + '</b></td>' +
            '<td>#' + esc(h.cicloNumero) + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.carregando)) + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.ida_carregado)) + '</td>' +
            '<td>' + (t.aguardando_descarregamento ? esc(TrackerMod.formatarMin(t.aguardando_descarregamento)) : '0s') + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.descarregando)) + '</td>' +
            '<td>' + esc((h.fundoDestino || '—') + ' · Trator ' + (h.tratorFrota || '—')) + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.volta_vazio)) + '</td>' +
            '<td><b>' + esc(TrackerMod.formatarMin(h.totalMs)) + '</b></td>' +
            '</tr>';
        }).join(''),
        '</tbody></table>'
      ].join('');
    }
  }

  function iniciarTicker() {
    if (timerTick) return;
    timerTick = setInterval(function () {
      if (!aberto) return;
      if (modoSimulacao && simulador) {
        simulador.avancar(velocidadeSim);
      }
      renderizar();
    }, 1000);
  }

  function pararTicker() {
    if (timerTick) {
      clearInterval(timerTick);
      timerTick = null;
    }
  }

  function abrir(forcarSimulacao) {
    criarOverlay();
    aberto = true;
    var ativosReais = trackerReal.obterAtivos(Date.now());
    if (forcarSimulacao === true || (forcarSimulacao !== false && !ativosReais.length)) {
      if (!simulador) simulador = TrackerMod.criarSimulador();
      modoSimulacao = true;
    } else if (forcarSimulacao === false) {
      modoSimulacao = false;
    }
    overlayEl.classList.remove('hide');
    atualizarBotoesModo();
    renderizar();
    iniciarTicker();
  }

  function iniciarPaginaDedicada() {
    modoPaginaDedicada = true;
    carregarSnapshotArmazenado();
    criarOverlay();
    aberto = true;
    modoSimulacao = false; // Inicia sempre escutando a telemetria real do mapa
    overlayEl.classList.remove('hide');
    atualizarBotoesModo();
    renderizar();
    iniciarTicker();
    if (canal) {
      try { canal.postMessage({ type: 'pedir-frota' }); } catch (_err) { /* ignore */ }
    }
  }

  function abrirNovaAba() {
    var win = window.open('/vinhaca.html', '_blank', 'noopener');
    if (!win) {
      // Fallback caso o navegador bloqueie pop-up
      abrir();
    }
  }

  function fechar() {
    if (modoPaginaDedicada) return;
    aberto = false;
    pararTicker();
    if (overlayEl) overlayEl.classList.add('hide');
  }

  function atualizarFrota(frotaMapaOuLista, ts) {
    ultimoTsReal = Number(ts) || Date.now();
    ultimaSincroniaMapaTs = Date.now();
    var lista = [];
    if (frotaMapaOuLista instanceof Map) {
      frotaMapaOuLista.forEach(function (v) { if (v) lista.push(v); });
    } else if (Array.isArray(frotaMapaOuLista)) {
      lista = frotaMapaOuLista;
    }
    var relevantes = [];
    for (var i = 0; i < lista.length; i += 1) {
      var eq = lista[i];
      if (TrackerMod.ehCaminhaoVinhaca(eq) || TrackerMod.ehTratorVinhaca(eq)) {
        relevantes.push(compactarEquipamento(eq));
      }
    }
    ultimaFrotaReal = relevantes;
    var temVinhaca = relevantes.some(TrackerMod.ehCaminhaoVinhaca);
    if (temVinhaca) {
      trackerReal.processarFrota(relevantes, ultimoTsReal);
    }
    if (!modoPaginaDedicada && relevantes.length) {
      transmitirFrotaAoVivo(relevantes, ultimoTsReal);
    }
    if (aberto && !modoSimulacao) renderizar();
  }

  window.MonitoramentoVinhacaUI = {
    abrir: abrir,
    abrirNovaAba: abrirNovaAba,
    iniciarPaginaDedicada: iniciarPaginaDedicada,
    fechar: fechar,
    atualizarFrota: atualizarFrota,
    estaAberto: function () { return aberto; },
    trackerReal: trackerReal
  };
})();
