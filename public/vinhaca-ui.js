/* Interface 3D Realista — Usina de Açúcar & Álcool (Fundo 25) · Posto 901/906 · Base Fundo 14 · Scania Branco 9 Eixos · Tratores Azuis T8 (32268, 32270, 32271)
 * Otimizado para TV, Computador, Tablet e Celular com sincronização em tempo real via BroadcastChannel. */
(function () {
  'use strict';

  var TrackerMod = window.MonitoramentoVinhacaTracker;
  if (!TrackerMod) return;

  var LIVE_CHANNEL = 'bp-vinhaca-live-v2';
  var LIVE_STORAGE_KEY = 'bp_vinhaca_live_feed_v2';

  var trackerReal = TrackerMod.criarTracker({ persistir: true });
  var simulador = null;
  var modoSimulacao = false;
  var modoTv = false;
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
      nome: e.nome || e.descEquipamento || '',
      descEquipamento: e.descEquipamento || e.nome || '',
      tipo: e.tipo || '',
      tipoCompleto: e.tipoCompleto || '',
      grupoEquipamento: e.grupoEquipamento || '',
      descGrupoEquipamento: e.descGrupoEquipamento || e.grupoEquipamento || '',
      frente: e.frente || '',
      descFrente: e.descFrente || e.frente || '',
      operacao: e.operacao || e.descOperacao || '',
      cdOperacao: e.cdOperacao != null ? String(e.cdOperacao) : '',
      operador: e.operador || '',
      velocidade: e.velocidade != null && Number.isFinite(Number(e.velocidade))
        ? Number(e.velocidade)
        : (e.vlVelocidade != null && Number.isFinite(Number(e.vlVelocidade)) ? Number(e.vlVelocidade) : 0),
      motor: e.motor === true ? true : (e.motor === false ? false : null),
      rpm: e.rpm != null && Number.isFinite(Number(e.rpm)) ? Number(e.rpm) : (Number(e.vlParametro4) || 0),
      atraso: e.atraso != null && Number.isFinite(Number(e.atraso)) ? Number(e.atraso) : null,
      ativo: e.ativo != null ? String(e.ativo) : 'T',
      cdEstado: e.cdEstado != null ? String(e.cdEstado) : '',
      estadoTxt: e.estadoTxt || e.descEstado || '',
      grupoOperacao: e.grupoOperacao || e.descGrupoOperacao || '',
      tsEquipamento: Number(e.tsEquipamento) || 0,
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
    div.setAttribute('aria-label', 'Monitoramento 3D dos Caminhões da Vinhaça e Usina');
    div.innerHTML = [
      '<header class="vh-head">',
      '  <div class="vh-title-wrap">',
      '    <span id="vh-modo-badge" class="vh-badge-live"><span class="vh-dot"></span><span id="vh-modo-txt">AO VIVO · MAPA</span></span>',
      '    <div>',
      '      <h1 class="vh-title">🧪 Monitoramento Vinhaça 3D · Usina · Base 14 · Scania 9 Eixos &amp; T8</h1>',
      '      <p class="vh-sub" id="vh-sync-sub">Usina Açúcar &amp; Álcool (Fundo 25 · Chuva/Posto 901-906) ↔ Base Fundo 14 ↔ Rodovia ↔ Roça (T8 32268 · 32270 · 32271)</p>',
      '    </div>',
      '  </div>',
      '  <div class="vh-controls">',
      '    <button type="button" id="vh-btn-real" class="vh-btn ativo">📡 Telemetria Real</button>',
      '    <button type="button" id="vh-btn-sim" class="vh-btn">🎮 Simular 3D</button>',
      '    <button type="button" id="vh-btn-vel" class="vh-btn hide">⏩ 20x</button>',
      '    <button type="button" id="vh-btn-tv" class="vh-btn" title="Otimizar layout para Televisão / Videowall">📺 Modo TV</button>',
      '    <button type="button" id="vh-btn-fs" class="vh-btn" title="Alternar tela cheia">⛶ Tela Cheia</button>',
      (modoPaginaDedicada ? '' : '    <button type="button" id="vh-btn-fechar" class="vh-btn vh-btn-close" aria-label="Fechar">✕ Fechar</button>'),
      '  </div>',
      '</header>',
      '<div class="vh-kpis" id="vh-kpis"></div>',
      '<div class="vh-body">',
      '  <div class="vh-filter-pill">',
      '    <span>🎯 Filtro estrito: <b>Caminhões [Transporte de Vinhaça]</b> · <b>Tratores T8 Aplicadores [32268, 32270, 32271]</b></span>',
      '    <span id="vh-tratores-detectados">Tratores T8 online: —</span>',
      '  </div>',
      '  <div class="vh-loading-popups" id="vh-loading-popups"></div>',
      '  <!-- FAIXA 1: COMPLEXO USINA DE CANA-DE-AÇÚCAR (FUNDO 25) + POSTO DE COMBUSTÍVEL / LUBRIFICAÇÃO (901/906) -->',
      '  <div class="vh-usina-complex">',
      '    <section class="vh-usina-panel" id="vh-usina-panel">',
      '      <div class="vh-rain-layer" aria-hidden="true"></div>',
      '      <div class="vh-zone-header">',
      '        <span class="vh-zone-title">🏭 Usina de Cana-de-Açúcar — Açúcar &amp; Álcool (Fundo 25)</span>',
      '        <span class="vh-zone-badge usina" id="vh-usina-status-badge">MOAGEM ATIVA</span>',
      '      </div>',
      '      <div class="vh-usina-grid">',
      '        <div class="vh-usina-visual">',
      '          <span class="vh-steam s1" aria-hidden="true"></span>',
      '          <span class="vh-steam s2" aria-hidden="true"></span>',
      '          <span class="vh-steam s3" aria-hidden="true"></span>',
      '          <img class="vh-usina-img" src="assets/vinhaca/usina-acucar-etanol.webp" alt="Usina de Açúcar e Álcool 3D">',
      '          <div class="vh-usina-prod-chips">',
      '            <span class="vh-tag destaque">🍬 Açúcar</span>',
      '            <span class="vh-tag trator">⚗️ Etanol / Álcool</span>',
      '            <span class="vh-tag alerta">🧪 Vinhaça</span>',
      '          </div>',
      '        </div>',
      '        <div class="vh-usina-yard">',
      '          <div class="vh-wait-head"><span>🚛 Caminhões na Usina (Fundo 25 · Apontamento Atual)</span><span id="vh-usina-count">0</span></div>',
      '          <div class="vh-usina-trucks" id="vh-usina-trucks"></div>',
      '        </div>',
      '      </div>',
      '    </section>',
      '    <section class="vh-posto-panel" id="vh-posto-panel">',
      '      <div class="vh-zone-header">',
      '        <span class="vh-zone-title">⛽ Posto de Combustível &amp; Lubrificação (901 / 906)</span>',
      '        <span class="vh-zone-badge" id="vh-posto-badge">BAIA LIVRE</span>',
      '      </div>',
      '      <div id="vh-posto-hud-slot"></div>',
      '      <div class="vh-posto-scene">',
      '        <img class="vh-posto-img" src="assets/vinhaca/posto-combustivel.webp" alt="Posto de Combustível e Lubrificação da Usina 3D">',
      '        <div id="vh-posto-truck-container"></div>',
      '      </div>',
      '      <div>',
      '        <div class="vh-wait-head" style="margin-bottom:5px;"><span>📋 Passaram no Posto (901 / 906) no Turno</span><span id="vh-posto-log-count">0</span></div>',
      '        <div class="vh-posto-log" id="vh-posto-log"></div>',
      '      </div>',
      '    </section>',
      '  </div>',
      '  <!-- FAIXA 2: CIRCUITO PRODUTIVO 3D (BASE FUNDO 14 ↔ RODOVIA ↔ ROÇA / TRATOR AZUL T8) -->',
      '  <div class="vh-world">',
      '    <aside class="vh-zone-base">',
      '      <div class="vh-zone-header">',
      '        <span class="vh-zone-title">🧪 Base Fundo 14 — Carregamento</span>',
      '        <span class="vh-zone-badge">ORIGEM</span>',
      '      </div>',
      '      <div class="vh-bay-stage" id="vh-bay-stage">',
      '        <div class="vh-bay-status-bar">',
      '          <span class="vh-bay-pill" id="vh-bay-pill">BAIA LIVRE</span>',
      '          <span class="vh-bay-pill">Limite SGPA: 40 min</span>',
      '        </div>',
      '        <div id="vh-bay-hud-slot"></div>',
      '        <div class="vh-bay-scene">',
      '          <img class="vh-base-building" src="assets/vinhaca/base-fundo14.webp" alt="Estação Real de Carregamento Base Fundo 14">',
      '          <div id="vh-bay-truck-container"></div>',
      '        </div>',
      '      </div>',
      '      <div class="vh-wait-yard" id="vh-wait-carreg-yard">',
      '        <div class="vh-wait-head"><span>⏳ Aguarde de Carregamento</span><span id="vh-wait-carreg-count">0</span></div>',
      '        <div class="vh-wait-list" id="vh-wait-carreg-list"></div>',
      '      </div>',
      '    </aside>',
      '    <div class="vh-highway">',
      '      <div class="vh-lane ida" id="vh-lane-ida">',
      '        <span class="vh-lane-label">Base Fundo 14 ━━━▶ Ida Carregado para a Roça</span>',
      '        <div class="vh-road-bed"><div class="vh-dashes"></div></div>',
      '        <div id="vh-trucks-ida"></div>',
      '      </div>',
      '      <div class="vh-lane volta" id="vh-lane-volta">',
      '        <span class="vh-lane-label">◀━━━ Volta Vazio para Base Fundo 14</span>',
      '        <div class="vh-road-bed"><div class="vh-dashes"></div></div>',
      '        <div id="vh-trucks-volta"></div>',
      '      </div>',
      '    </div>',
      '    <aside class="vh-zone-roca" id="vh-zone-roca">',
      '      <div class="vh-rain-layer" aria-hidden="true"></div>',
      '      <div class="vh-zone-header">',
      '        <span class="vh-zone-title">🌾 Roça · Tratores Azuis T8 (32268 · 32270 · 32271)</span>',
      '        <span class="vh-zone-badge roca" id="vh-roca-status-badge">CAMPO</span>',
      '      </div>',
      '      <div class="vh-unload-stage" id="vh-unload-stage">',
      '        <div id="vh-unload-content"></div>',
      '        <div class="vh-t8-strip" id="vh-t8-status-grid"></div>',
      '      </div>',
      '      <div class="vh-wait-yard chuva-roca-wait hide" id="vh-parado-roca-yard">',
      '        <div class="vh-wait-head"><span>🌧️ Parados por Chuva / Offline na Roça</span><span id="vh-parado-roca-count">0</span></div>',
      '        <div class="vh-wait-list" id="vh-parado-roca-list"></div>',
      '      </div>',
      '      <div class="vh-wait-yard roca-wait" id="vh-wait-desc-yard">',
      '        <div class="vh-wait-head"><span>⏱ Aguarde de Descarregamento</span><span id="vh-wait-desc-count">0</span></div>',
      '        <div class="vh-wait-list" id="vh-wait-desc-list"></div>',
      '      </div>',
      '    </aside>',
      '  </div>',
      '  <div class="vh-grid-bottom">',
      '    <section class="vh-card">',
      '      <h3>🚛 Frota Transporte de Vinhaça em Ciclo <span id="vh-ativos-count">0</span></h3>',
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
    div.querySelector('#vh-btn-tv').addEventListener('click', function () {
      modoTv = !modoTv;
      overlayEl.classList.toggle('modo-tv', modoTv);
      div.querySelector('#vh-btn-tv').classList.toggle('ativo', modoTv);
      if (modoTv && !document.fullscreenElement) alternarTelaCheia();
    });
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
    var agora = Date.now();
    return {
      ativos: trackerReal.obterAtivos(agora),
      historico: trackerReal.obterHistorico(),
      historicoPosto: trackerReal.obterHistoricoPosto(),
      tratores: ultimaFrotaReal.filter(TrackerMod.ehTratorVinhaca).map(function (t) {
        return TrackerMod.resumirTrator(t, agora);
      })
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
    if (c.fase === F.AGUARDANDO_CARREGAMENTO || c.fase === F.NA_USINA || c.fase === F.POSTO_COMBUSTIVEL) return 8;
    if (c.fase === F.CARREGANDO) return Math.round(10 + (c.progressoFase || 0.5) * 90);
    if (c.fase === F.IDA_CARREGADO || c.fase === F.AGUARDANDO_DESCARREGAMENTO) return 100;
    if (c.fase === F.DESCARREGANDO) return Math.round(Math.max(8, 100 - (c.progressoFase || 0.5) * 92));
    return 8;
  }

  function montarTagsHud(c) {
    var tv = c.temposVivos || c.tempos || {};
    var F = TrackerMod.FASES;
    var tags = [];
    if (c.fase === F.POSTO_COMBUSTIVEL && c.postoAtual) {
      tags.push('<span class="vh-tag posto">' + esc(c.postoAtual.rotulo) + ' · ' + esc(TrackerMod.formatarCronometro(tv.posto_combustivel || 0)) + '</span>');
    } else if (c.passouPosto) {
      tags.push('<span class="vh-tag posto">⛽ Passou Posto (' + esc(c.passouPosto.codigo) + ' · ' + esc(TrackerMod.formatarMin(c.passouPosto.duracaoMs || tv.posto_combustivel)) + ')</span>');
    }
    if (tv.aguardando_carregamento > 0) {
      var lblAgC = c.fase === F.AGUARDANDO_CARREGAMENTO
        ? '⏳ Ag. Carreg: ' + TrackerMod.formatarCronometro(tv.aguardando_carregamento)
        : '⏳ Ag. Carreg: ' + TrackerMod.formatarMin(tv.aguardando_carregamento);
      tags.push('<span class="vh-tag alerta">' + esc(lblAgC) + '</span>');
    }
    if (tv.carregando > 0) {
      var lblCar = c.fase === F.CARREGANDO
        ? '🧪 Carregando: ' + TrackerMod.formatarCronometro(tv.carregando)
        : '🧪 Carregamento: ' + TrackerMod.formatarMin(tv.carregando);
      tags.push('<span class="vh-tag destaque">' + esc(lblCar) + '</span>');
    }
    if (tv.ida_carregado > 0) {
      tags.push('<span class="vh-tag">🚛 Ida: ' + esc(TrackerMod.formatarMin(tv.ida_carregado)) + '</span>');
    }
    if (tv.aguardando_descarregamento > 0) {
      var lblAgD = c.fase === F.AGUARDANDO_DESCARREGAMENTO
        ? '⏱ Ag. Desc: ' + TrackerMod.formatarCronometro(tv.aguardando_descarregamento)
        : '⏱ Fila Desc: ' + TrackerMod.formatarMin(tv.aguardando_descarregamento);
      tags.push('<span class="vh-tag alerta">' + esc(lblAgD) + '</span>');
    }
    if (tv.descarregando > 0 || c.fase === F.DESCARREGANDO) {
      var lblDesc = c.fase === F.DESCARREGANDO
        ? '💧 Desc: ' + TrackerMod.formatarCronometro(tv.descarregando)
        : '💧 Desc: ' + TrackerMod.formatarMin(tv.descarregando);
      tags.push('<span class="vh-tag trator">' + esc(lblDesc) + '</span>');
    }
    if (c.fundoDestino) {
      tags.push('<span class="vh-tag trator">🌾 ' + esc(c.fundoDestino) + '</span>');
    }
    if (c.tratorFrota) {
      tags.push('<span class="vh-tag trator">🚜 T8 ' + esc(c.tratorFrota) + '</span>');
    }
    if (tv.volta_vazio > 0) {
      tags.push('<span class="vh-tag">↩ Volta: ' + esc(TrackerMod.formatarMin(tv.volta_vazio)) + '</span>');
    }
    if ((c.fase === F.IDA_CARREGADO || c.fase === F.VOLTA_VAZIO) && typeof c.distanciaBaseKm === 'number' && c.distanciaBaseKm > 0.05) {
      tags.push('<span class="vh-tag">📍 ' + esc(c.distanciaBaseKm.toFixed(1)) + ' km Base 14</span>');
    }
    return tags.join('');
  }

  function renderizarHudBubble(c, compacto) {
    var velTxt = c.velocidade > 0 ? c.velocidade + ' km/h' : (c.metaFase ? c.metaFase.curto : '');
    return [
      '<div class="vh-hud-bubble fase-' + esc(c.fase) + (compacto ? ' compact' : '') + '">',
      '  <div class="vh-hud-top">',
      '    <span class="vh-hud-frota">Frota ' + esc(c.numero) + ' · Ciclo #' + esc(c.cicloNumero || 1) + '</span>',
      '    <span class="vh-hud-vel">' + esc(velTxt) + '</span>',
      '  </div>',
      '  <div class="vh-hud-tags">' + montarTagsHud(c) + '</div>',
      '</div>'
    ].join('');
  }

  function calcularPosicaoRodovia(c, idx, total, direcao) {
    var espalhamento = total > 1 ? ((idx / (total - 1)) - 0.5) * 18 : 0;
    if (direcao === 'ida') {
      var pIda = 6 + (c.progressoFase || 0.5) * 58 + espalhamento * 0.4;
      return Math.max(3, Math.min(66, pIda));
    }
    var pVolta = 66 - (c.progressoFase || 0.5) * 58 + espalhamento * 0.4;
    return Math.max(3, Math.min(66, pVolta));
  }

  function renderizarTruckRodoviaHtml(c, leftPct, direcao) {
    var movendo = c.velocidade > 3 || c.fase === TrackerMod.FASES.IDA_CARREGADO || c.fase === TrackerMod.FASES.VOLTA_VAZIO;
    var nivel = calcularNivelTanque(c);
    return [
      '<div class="vh-truck-actor dir-' + direcao + (movendo ? ' movendo' : '') + '" style="left:' + leftPct.toFixed(1) + '%" data-eq="' + esc(c.idEquipamento || c.numero) + '" title="Clique para focar no mapa principal">',
      renderizarHudBubble(c, false),
      '  <div class="vh-truck-sprite-wrap">',
      (movendo ? '    <span class="vh-headlight"></span><span class="vh-dust"></span>' : ''),
      '    <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco 9 Eixos Vinhaça ' + esc(c.numero) + '">',
      '  </div>',
      '  <div class="vh-tank-meter" title="Nível do tanque: ' + nivel + '%"><div class="vh-tank-fill" style="width:' + nivel + '%"></div></div>',
      '</div>'
    ].join('');
  }

  function renderizar() {
    if (!aberto || !overlayEl) return;
    var dados = obterDadosAtuais();
    var ativos = dados.ativos || [];
    var historico = dados.historico || [];
    var historicoPosto = dados.historicoPosto || [];
    var tratoresLista = dados.tratores || [];
    var F = TrackerMod.FASES;

    var syncSub = overlayEl.querySelector('#vh-sync-sub');
    if (syncSub) {
      if (modoSimulacao) {
        syncSub.textContent = 'Modo Simulação 3D (' + velocidadeSim + 'x) · Clique em "📡 Telemetria Real" para acompanhar o mapa ao vivo';
      } else if (ultimaSincroniaMapaTs) {
        var atrasoSeg = Math.max(0, Math.round((Date.now() - ultimaSincroniaMapaTs) / 1000));
        syncSub.textContent = '🟢 Sincronizado em tempo real com o mapa principal (há ' + atrasoSeg + 's) · Usina · Posto 901/906 · Base 14 ↔ Roça';
      } else {
        syncSub.textContent = '🟡 Aguardando sinal da aba do mapa principal · Mantenha o Monitoramento BP aberto para receber a telemetria ao vivo';
      }
    }

    var tratEl = overlayEl.querySelector('#vh-tratores-detectados');
    if (tratEl) {
      if (tratoresLista.length) {
        var t8Resumo = tratoresLista.map(function (t) {
          var numT = t.numero || t.id;
          var flags = [];
          if (t.emChuva) flags.push('🌧️');
          if (t.offline) flags.push('🔌Off');
          return numT + (flags.length ? ' (' + flags.join(' ') + ')' : '');
        }).join(' · ');
        tratEl.innerHTML = '🚜 Tratores T8: <b>' + esc(t8Resumo) + '</b>';
      } else {
        tratEl.innerHTML = '🚜 Tratores T8 oficiais: <b>32268 · 32270 · 32271</b>';
      }
    }

    var naUsinaLista = ativos.filter(function (c) { return c.fase === F.NA_USINA; });
    var noPostoLista = ativos.filter(function (c) { return c.fase === F.POSTO_COMBUSTIVEL; });
    var filaBase = ativos.filter(function (c) { return c.fase === F.AGUARDANDO_CARREGAMENTO; });
    var carregandoLista = ativos.filter(function (c) { return c.fase === F.CARREGANDO; });
    var pistaIda = ativos.filter(function (c) { return c.fase === F.IDA_CARREGADO; });
    var paradoRocaLista = ativos.filter(function (c) { return c.fase === F.PARADO_ROCA; });
    var filaDescarga = ativos.filter(function (c) { return c.fase === F.AGUARDANDO_DESCARREGAMENTO; });
    var descarregandoLista = ativos.filter(function (c) { return c.fase === F.DESCARREGANDO; });
    var pistaVolta = ativos.filter(function (c) { return c.fase === F.VOLTA_VAZIO; });
    var chovendoNaUsina = naUsinaLista.some(function (c) { return c.emChuva; });
    var chovendoNaRoca = paradoRocaLista.some(function (c) { return c.emChuva; }) ||
      tratoresLista.some(function (t) { return !t.naUsina && t.emChuva; });

    var mediaCicloMs = historico.length
      ? historico.reduce(function (a, b) { return a + (b.totalMs || 0); }, 0) / historico.length
      : 0;

    // 1) KPIs
    overlayEl.querySelector('#vh-kpis').innerHTML = [
      '<div class="vh-kpi"><div class="vh-kpi-label">Frota Vinhaça</div><div class="vh-kpi-val">' + ativos.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Na Usina (Fundo 25)</div><div class="vh-kpi-val chuva">' + naUsinaLista.length + (chovendoNaUsina ? ' 🌧️' : '') + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Posto 901/906</div><div class="vh-kpi-val ouro">' + noPostoLista.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Base 14 (Ag/Carreg)</div><div class="vh-kpi-val verde">' + filaBase.length + ' / ' + carregandoLista.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Rodovia (Ida/Volta)</div><div class="vh-kpi-val azul">' + pistaIda.length + ' / ' + pistaVolta.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Roça (Chuva/Fila/Desc)</div><div class="vh-kpi-val ouro">' + paradoRocaLista.length + ' / ' + filaDescarga.length + ' / ' + descarregandoLista.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Ciclos Fechados</div><div class="vh-kpi-val verde">' + historico.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Média Ciclo</div><div class="vh-kpi-val">' + (mediaCicloMs ? esc(TrackerMod.formatarMin(mediaCicloMs)) : '—') + '</div></div>'
    ].join('');

    // 2) Pop-ups em tempo real (Carregamento Base 14 + Posto de Combustível/Lubrificação 901/906)
    var popupsHtml = carregandoLista.map(function (c) {
      var ms = (c.temposVivos && c.temposVivos.carregando) || 0;
      var pct = Math.min(100, (ms / (TrackerMod.LIMITE_CARREGAMENTO_MIN * 60 * 1000)) * 100);
      var alerta = c.alertaCarregamento;
      return [
        '<div class="vh-load-popup' + (alerta ? ' alerta' : '') + '">',
        '  <div class="vh-load-crono">' + esc(TrackerMod.formatarCronometro(ms)) + '</div>',
        '  <div class="vh-load-info">',
        '    <div class="vh-load-title">🧪 CARREGANDO NA BASE FUNDO 14 — Frota ' + esc(c.numero) + (alerta ? ' · ⚠️ EXCEDEU 40 MIN' : '') + '</div>',
        '    <div class="vh-load-meta">' + esc(c.operacao || '800 - ABAST VINHACA BASE') + (c.operador ? ' · Motorista: ' + esc(c.operador) : '') + ' · Tanque: ' + calcularNivelTanque(c) + '%</div>',
        '    <div class="vh-load-bar"><div class="vh-load-bar-fill" style="width:' + pct.toFixed(1) + '%"></div></div>',
        '  </div>',
        '</div>'
      ].join('');
    });

    noPostoLista.forEach(function (c) {
      var msP = (c.temposVivos && c.temposVivos.posto_combustivel) || 0;
      var limP = (c.postoAtual && c.postoAtual.limiteMin) || 10;
      var pctP = Math.min(100, (msP / (limP * 60 * 1000)) * 100);
      var titP = c.postoAtual ? c.postoAtual.rotulo : '⛽ Posto de Combustível';
      popupsHtml.push([
        '<div class="vh-load-popup posto' + (c.alertaPosto ? ' alerta' : '') + '">',
        '  <div class="vh-load-crono">' + esc(TrackerMod.formatarCronometro(msP)) + '</div>',
        '  <div class="vh-load-info">',
        '    <div class="vh-load-title">' + esc(titP) + ' NA USINA — Frota ' + esc(c.numero) + (c.alertaPosto ? ' · ⚠️ EXCEDEU ' + limP + ' MIN' : '') + '</div>',
        '    <div class="vh-load-meta">' + esc(c.operacao || titP) + (c.operador ? ' · Motorista: ' + esc(c.operador) : '') + ' · Limite FLOW: ' + limP + ' min</div>',
        '    <div class="vh-load-bar"><div class="vh-load-bar-fill" style="width:' + pctP.toFixed(1) + '%"></div></div>',
        '  </div>',
        '</div>'
      ].join(''));
    });
    overlayEl.querySelector('#vh-loading-popups').innerHTML = popupsHtml.join('');

    // 3) FAIXA SUPERIOR ESQUERDA: Usina de Açúcar & Álcool (Fundo 25) + Chuva + Apontamentos + Offline Chave Geral
    var usinaPanel = overlayEl.querySelector('#vh-usina-panel');
    var usinaBadge = overlayEl.querySelector('#vh-usina-status-badge');
    usinaPanel.classList.toggle('chovendo', chovendoNaUsina);
    usinaBadge.className = 'vh-zone-badge ' + (chovendoNaUsina ? 'chuva' : 'usina');
    usinaBadge.textContent = chovendoNaUsina ? '🌧️ CHUVA NA USINA (902)' : '🔥 AÇÚCAR & ÁLCOOL · ATIVA';

    overlayEl.querySelector('#vh-usina-count').textContent = String(naUsinaLista.length);
    overlayEl.querySelector('#vh-usina-trucks').innerHTML = naUsinaLista.length
      ? naUsinaLista.map(function (c) {
        var ap = c.apontamentoParada || c.apontamentoUsina || { icone: '🏭', rotulo: c.operacao || 'Na Usina' };
        var tempoU = c.offline && c.atrasoSeg >= 60
          ? '🔌 Off há ' + TrackerMod.formatarMin(c.atrasoSeg * 1000)
          : '⏱ ' + TrackerMod.formatarCronometro((c.temposVivos && c.temposVivos.na_usina) || 0);
        var offlineTxt = c.offline
          ? '🔌 Offline · Chave Geral' + (c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : '')
          : '';
        return [
          '<div class="vh-usina-truck-card' + (c.emChuva ? ' chuva' : '') + '" data-eq="' + esc(c.idEquipamento || c.numero) + '" title="Clique para focar no mapa">',
          '  <div class="vh-hud-top" style="width:100%">',
          '    <span class="vh-hud-frota">Frota ' + esc(c.numero) + '</span>',
          '    <span class="vh-hud-vel">' + esc(tempoU) + '</span>',
          '  </div>',
          '  <div class="vh-apont-badge">' + esc(ap.icone + ' ' + ap.rotulo) + '</div>',
          '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco na Usina ' + esc(c.numero) + '">',
          '  <div class="vh-hud-tags" style="justify-content:center">',
          '    <span class="vh-tag">📍 ' + esc(c.localAtual || 'Fundo 25 — Usina') + '</span>',
          (offlineTxt ? '    <span class="vh-tag offline">' + esc(offlineTxt) + '</span>' : ''),
          (c.passouPosto ? '    <span class="vh-tag posto">⛽ Posto ' + esc(c.passouPosto.codigo) + '</span>' : ''),
          '  </div>',
          '</div>'
        ].join('');
      }).join('')
      : '<div class="vh-wait-empty">Nenhum caminhão parado no pátio da Usina (Fundo 25) agora.</div>';

    // 4) FAIXA SUPERIOR DIREITA: Posto de Combustível & Lubrificação da Usina (901 / 906)
    var postoPanel = overlayEl.querySelector('#vh-posto-panel');
    var postoBadge = overlayEl.querySelector('#vh-posto-badge');
    var postoHudSlot = overlayEl.querySelector('#vh-posto-hud-slot');
    var postoTruckContainer = overlayEl.querySelector('#vh-posto-truck-container');
    postoPanel.classList.toggle('ativo-posto', noPostoLista.length > 0);
    if (noPostoLista.length > 0) {
      var cP = noPostoLista[0];
      var corFluxo = cP.postoAtual && cP.postoAtual.codigo === '906' ? '#38bdf8' : '#fbbf24';
      postoBadge.textContent = (cP.postoAtual ? cP.postoAtual.rotulo : 'ABASTECENDO') + ' · FROTA ' + cP.numero;
      postoHudSlot.innerHTML = renderizarHudBubble(cP, true);
      postoTruckContainer.innerHTML = [
        '<svg class="vh-fuel-hose-fx" viewBox="0 0 90 60" fill="none" aria-hidden="true">',
        '  <path d="M8 12 C28 52, 58 52, 82 28" stroke="#1e293b" stroke-width="8" stroke-linecap="round"/>',
        '  <path d="M8 12 C28 52, 58 52, 82 28" stroke="' + corFluxo + '" stroke-width="4" stroke-linecap="round" class="vh-hose-flow"/>',
        '</svg>',
        '<div class="vh-posto-truck-slot" data-eq="' + esc(cP.idEquipamento || cP.numero) + '" title="Caminhão no Posto de Combustível / Lubrificação">',
        '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco no Posto da Usina ' + esc(cP.numero) + '">',
        '</div>'
      ].join('');
    } else {
      postoBadge.textContent = '🟢 POSTO LIVRE (901 / 906)';
      postoHudSlot.innerHTML = '';
      postoTruckContainer.innerHTML = '';
    }

    var passagens = noPostoLista.map(function (c) {
      return {
        numero: c.numero,
        codigo: (c.postoAtual && c.postoAtual.codigo) || '901',
        rotulo: (c.postoAtual && c.postoAtual.codigo === '906') ? '🛢️ 906 Lubrif.' : '⛽ 901 Diesel',
        duracaoMs: (c.temposVivos && c.temposVivos.posto_combustivel) || 0,
        ativo: true
      };
    }).concat(historicoPosto.slice(0, 10));

    overlayEl.querySelector('#vh-posto-log-count').textContent = String(passagens.length);
    overlayEl.querySelector('#vh-posto-log').innerHTML = passagens.length
      ? passagens.map(function (p) {
        return '<span class="vh-posto-chip">' +
          esc((p.ativo ? '🟢 ' : '✅ ') + 'Frota ' + p.numero + ' · ' + (p.codigo === '906' ? '906 Lubrif.' : '901 Abast.') + ' (' + TrackerMod.formatarMin(p.duracaoMs) + ')') +
          '</span>';
      }).join('')
      : '<span class="vh-wait-empty" style="padding:6px;">Nenhuma passagem registrada em 901/906 neste turno.</span>';

    // 5) ZONA ESQUERDA: Baia Base Fundo 14 + Pátio de Aguarde
    var bayStage = overlayEl.querySelector('#vh-bay-stage');
    var bayPill = overlayEl.querySelector('#vh-bay-pill');
    var bayHudSlot = overlayEl.querySelector('#vh-bay-hud-slot');
    var bayContainer = overlayEl.querySelector('#vh-bay-truck-container');
    bayStage.classList.toggle('carregando-ativo', carregandoLista.length > 0);
    if (carregandoLista.length > 0) {
      var cBay = carregandoLista[0];
      var nivelBay = calcularNivelTanque(cBay);
      bayPill.textContent = '🧪 CARREGANDO FROTA ' + cBay.numero + ' · ' + nivelBay + '%';
      if (bayHudSlot) bayHudSlot.innerHTML = renderizarHudBubble(cBay, true);
      bayContainer.innerHTML = [
        '<svg class="vh-pour-fx" viewBox="0 0 80 120" fill="none" aria-hidden="true">',
        '  <path d="M20 8 L24 84" stroke="#10b981" stroke-width="5" stroke-linecap="round" class="vh-pour-stream"/>',
        '  <path d="M50 14 L48 88" stroke="#f59e0b" stroke-width="5" stroke-linecap="round" class="vh-pour-stream"/>',
        '  <ellipse cx="24" cy="86" rx="10" ry="4" fill="#34d399" class="vh-pour-splash"/>',
        '  <ellipse cx="48" cy="90" rx="10" ry="4" fill="#fbbf24" class="vh-pour-splash"/>',
        '</svg>',
        '<div class="vh-bay-truck-slot" data-eq="' + esc(cBay.idEquipamento || cBay.numero) + '" title="Caminhão carregando dentro da Base Fundo 14">',
        '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Carregando na Base Fundo 14">',
        '  <div class="vh-tank-meter"><div class="vh-tank-fill" style="width:' + nivelBay + '%"></div></div>',
        '</div>'
      ].join('');
    } else {
      bayPill.textContent = '🟢 BAIA LIVRE · AGUARDANDO CAMINHÃO';
      if (bayHudSlot) bayHudSlot.innerHTML = '';
      bayContainer.innerHTML = '';
    }

    overlayEl.querySelector('#vh-wait-carreg-count').textContent = String(filaBase.length);
    overlayEl.querySelector('#vh-wait-carreg-list').innerHTML = filaBase.length
      ? filaBase.map(function (c) {
        return '<div class="vh-wait-truck-item" data-eq="' + esc(c.idEquipamento || c.numero) + '">' +
          renderizarHudBubble(c, true) +
          (c.emChuva ? '<span class="vh-tag trator" style="margin-bottom:3px">🌧️ Chuva (902)</span>' : '') +
          (c.offline ? '<span class="vh-tag offline" style="margin-bottom:3px">🔌 Offline · Chave Geral' + (c.atrasoSeg >= 60 ? ' (' + esc(TrackerMod.formatarMin(c.atrasoSeg * 1000)) + ')' : '') + '</span>' : '') +
          '<img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Aguardando Carregamento ' + esc(c.numero) + '">' +
          '</div>';
      }).join('')
      : '<div class="vh-wait-empty">Nenhum caminhão na fila de carregamento.</div>';

    // 6) ZONA CENTRAL: Rodovia Real (SOMENTE caminhões ONLINE em deslocamento real!)
    overlayEl.querySelector('#vh-trucks-ida').innerHTML = pistaIda.map(function (c, i) {
      return renderizarTruckRodoviaHtml(c, calcularPosicaoRodovia(c, i, pistaIda.length, 'ida'), 'ida');
    }).join('');

    overlayEl.querySelector('#vh-trucks-volta').innerHTML = pistaVolta.map(function (c, i) {
      return renderizarTruckRodoviaHtml(c, calcularPosicaoRodovia(c, i, pistaVolta.length, 'volta'), 'volta');
    }).join('');

    // 7) ZONA DIREITA: Roça — Chuva animada + Descarga Lado a Lado + Status dos 3 T8 + Parados por Chuva/Offline na Roça + Fila Descarga
    var rocaZone = overlayEl.querySelector('#vh-zone-roca');
    var rocaBadge = overlayEl.querySelector('#vh-roca-status-badge');
    if (rocaZone) rocaZone.classList.toggle('chovendo-roca', chovendoNaRoca);
    if (rocaBadge) {
      rocaBadge.className = 'vh-zone-badge ' + (chovendoNaRoca ? 'chuva' : 'roca');
      rocaBadge.textContent = chovendoNaRoca ? '🌧️ CHUVA NA ROÇA' : 'CAMPO';
    }

    var unloadStage = overlayEl.querySelector('#vh-unload-stage');
    var unloadContent = overlayEl.querySelector('#vh-unload-content');
    unloadStage.classList.toggle('descarga-ativa', descarregandoLista.length > 0);
    if (descarregandoLista.length > 0) {
      unloadContent.innerHTML = descarregandoLista.map(function (c) {
        var nivelDesc = calcularNivelTanque(c);
        var tratorTxt = c.tratorFrota ? 'Trator Azul T8 · Frota ' + c.tratorFrota : 'Trator Azul T8 Aplicador';
        return [
          '<div class="vh-unload-pair" data-eq="' + esc(c.idEquipamento || c.numero) + '">',
          renderizarHudBubble(c, true),
          '  <div class="vh-unload-visual">',
          '    <span class="vh-beacon-glow" aria-hidden="true"></span>',
          '    <img class="vh-unload-truck-img" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Descarregando ' + esc(c.numero) + '">',
          '    <svg class="vh-transfer-hose" viewBox="0 0 120 48" fill="none" aria-hidden="true">',
          '      <path d="M6 26 C35 44, 85 44, 114 22" stroke="#1e293b" stroke-width="8" stroke-linecap="round"/>',
          '      <path d="M6 26 C35 44, 85 44, 114 22" stroke="#fbbf24" stroke-width="4" stroke-linecap="round" class="vh-hose-flow"/>',
          '    </svg>',
          '    <img class="vh-unload-tractor-img" src="assets/vinhaca/trator-vinhaca.webp" alt="Trator Azul New Holland T8 Aplicador de Vinhaça">',
          '  </div>',
          '  <div class="vh-hud-tags" style="justify-content:space-between">',
          '    <span class="vh-tag destaque">🚛 Tanque: ' + nivelDesc + '%</span>',
          '    <span class="vh-tag trator">🚜 ' + esc(tratorTxt) + '</span>',
          '  </div>',
          '</div>'
        ].join('');
      }).join('');
    } else {
      var lblT8 = chovendoNaRoca
        ? '🌧️ Tratores T8 parados por chuva na roça'
        : 'Tratores T8 Aplicadores (32268 · 32270 · 32271)';
      unloadContent.innerHTML = [
        '<div class="vh-standby-tractor">',
        '  <img src="assets/vinhaca/trator-vinhaca.webp" alt="Trator Azul New Holland T8 com Aplicador de Vinhaça">',
        '  <span class="vh-standby-label">🚜 ' + esc(lblT8) + '</span>',
        '</div>'
      ].join('');
    }

    // Strip de status em tempo real dos 3 tratores oficiais T8 (32268, 32270, 32271)
    var t8Grid = overlayEl.querySelector('#vh-t8-status-grid');
    if (t8Grid) {
      t8Grid.innerHTML = tratoresLista.length
        ? tratoresLista.map(function (t) {
          var cls = 'vh-t8-pill' + (t.emChuva ? ' chuva' : '') + (t.offline ? ' offline' : '');
          var stTxt = t.emChuva
            ? '🌧️ Chuva (902)'
            : (t.apontamento && t.apontamento.rotulo ? (t.apontamento.icone + ' ' + t.apontamento.rotulo) : (t.operacao || 'Online'));
          if (t.offline) {
            var durOffT = t.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(t.atrasoSeg * 1000) + ')' : '';
            if (t.apontamento && t.apontamento.tipo === 'offline_chave_geral') {
              stTxt += durOffT;
            } else {
              stTxt += ' · 🔌 Off' + durOffT;
            }
          }
          return '<div class="' + cls + '" data-eq="' + esc(t.id || t.numero) + '">' +
            '<b>🚜 T8 ' + esc(t.numero) + '</b>' +
            '<span>' + esc(t.local || 'Campo') + '</span>' +
            '<span>' + esc(stTxt) + '</span>' +
            '</div>';
        }).join('')
        : '';
    }

    // Painel de caminhões Parados por Chuva / Offline na Roça (ex.: 4616 e 4618)
    var paradoRocaYard = overlayEl.querySelector('#vh-parado-roca-yard');
    if (paradoRocaYard) {
      paradoRocaYard.classList.toggle('hide', paradoRocaLista.length === 0);
      overlayEl.querySelector('#vh-parado-roca-count').textContent = String(paradoRocaLista.length);
      overlayEl.querySelector('#vh-parado-roca-list').innerHTML = paradoRocaLista.map(function (c) {
        var apR = c.apontamentoParada || { icone: '🌧️', rotulo: c.operacao || 'Parado na Roça' };
        var tempoR = c.offline && c.atrasoSeg >= 60
          ? '🔌 Off há ' + TrackerMod.formatarMin(c.atrasoSeg * 1000)
          : '⏱ ' + TrackerMod.formatarCronometro((c.temposVivos && c.temposVivos.parado_roca) || 0);
        var offR = c.offline
          ? '🔌 Offline · Chave Geral' + (c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : '')
          : '';
        return [
          '<div class="vh-usina-truck-card' + (c.emChuva ? ' chuva' : '') + '" data-eq="' + esc(c.idEquipamento || c.numero) + '" title="Clique para focar no mapa">',
          '  <div class="vh-hud-top" style="width:100%">',
          '    <span class="vh-hud-frota">Frota ' + esc(c.numero) + '</span>',
          '    <span class="vh-hud-vel">' + esc(tempoR) + '</span>',
          '  </div>',
          '  <div class="vh-apont-badge">' + esc(apR.icone + ' ' + apR.rotulo) + '</div>',
          '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Parado na Roça ' + esc(c.numero) + '">',
          '  <div class="vh-hud-tags" style="justify-content:center">',
          '    <span class="vh-tag trator">🌾 ' + esc(c.fundoDestino || c.localAtual || 'Na Roça') + '</span>',
          (offR ? '    <span class="vh-tag offline">' + esc(offR) + '</span>' : ''),
          (c.tratorFrota ? '    <span class="vh-tag trator">🚜 T8 ' + esc(c.tratorFrota) + '</span>' : ''),
          '  </div>',
          '</div>'
        ].join('');
      }).join('');
    }

    overlayEl.querySelector('#vh-wait-desc-count').textContent = String(filaDescarga.length);
    overlayEl.querySelector('#vh-wait-desc-list').innerHTML = filaDescarga.length
      ? filaDescarga.map(function (c) {
        return '<div class="vh-wait-truck-item" data-eq="' + esc(c.idEquipamento || c.numero) + '">' +
          renderizarHudBubble(c, true) +
          '<img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Aguardando Descarregamento ' + esc(c.numero) + '">' +
          '</div>';
      }).join('')
      : '<div class="vh-wait-empty">Nenhum caminhão aguardando descarregamento na roça.</div>';

    overlayEl.querySelectorAll('[data-eq]').forEach(function (elTruck) {
      elTruck.addEventListener('click', function () {
        if (!modoSimulacao) focarNoMapa(elTruck.getAttribute('data-eq'));
      });
    });

    // 8) Tabela de Frota Ativa (reflete com precisão Chuva na Usina, Chuva na Roça, Offline Chave Geral e Posto 901/906)
    overlayEl.querySelector('#vh-ativos-count').textContent = String(ativos.length);
    if (!ativos.length) {
      overlayEl.querySelector('#vh-tabela-ativos').innerHTML =
        '<div class="vh-empty">Nenhum caminhão do grupo <b>Transporte de Vinhaça</b> transmitindo agora.<br>Assim que os caminhões da Vinhaça aparecerem no mapa, entrarão aqui em tempo real.<br>Ou clique em <b>🎮 Simular 3D</b> acima para testar toda a animação!</div>';
    } else {
      overlayEl.querySelector('#vh-tabela-ativos').innerHTML = [
        '<table class="vh-table"><thead><tr>',
        '<th>Frota</th><th>Fase</th><th>Apontamento / Status</th><th>Ag. Carreg.</th><th>Carregamento</th><th>Ida</th><th>Ag. Desc.</th><th>Descarga</th><th>Local / T8</th><th>Volta</th>',
        '</tr></thead><tbody>',
        ativos.map(function (c) {
          var tv = c.temposVivos || {};
          var localTxt = c.fase === F.NA_USINA
            ? (c.localAtual || 'Fundo 25 — Usina')
            : (c.fundoDestino || c.localAtual || '—');
          var dest = localTxt + (c.fase !== F.NA_USINA && c.tratorFrota ? ' · T8 ' + c.tratorFrota : '');
          var ap = c.apontamentoParada || c.apontamentoUsina;
          var offSuf = c.offline
            ? ' · 🔌 Offline' + (c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : '')
            : '';
          var apontTxt = '';
          if (c.fase === F.POSTO_COMBUSTIVEL && c.postoAtual) {
            apontTxt = c.postoAtual.rotulo + ' (' + TrackerMod.formatarMin(tv.posto_combustivel) + ')';
          } else if ((c.fase === F.NA_USINA || c.fase === F.PARADO_ROCA) && ap) {
            apontTxt = ap.icone + ' ' + ap.rotulo + (ap.tipo === 'offline_chave_geral' && c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : (ap.tipo !== 'offline_chave_geral' ? offSuf : ''));
          } else if (c.passouPosto) {
            apontTxt = '⛽ Posto ' + c.passouPosto.codigo + ' (' + TrackerMod.formatarMin(c.passouPosto.duracaoMs || tv.posto_combustivel) + ')';
          } else {
            apontTxt = (c.operacao || '—') + offSuf;
          }
          return '<tr>' +
            '<td><b>' + esc(c.numero) + '</b> #' + esc(c.cicloNumero || 1) + '</td>' +
            '<td>' + esc((c.metaFase && c.metaFase.icone ? c.metaFase.icone + ' ' : '') + (c.metaFase ? c.metaFase.curto : c.fase)) + '</td>' +
            '<td>' + esc(apontTxt) + '</td>' +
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

    // 9) Tabela de Ciclos Fechados
    overlayEl.querySelector('#vh-hist-count').textContent = String(historico.length);
    if (!historico.length) {
      overlayEl.querySelector('#vh-tabela-hist').innerHTML =
        '<div class="vh-empty">Os ciclos completos aparecerão aqui assim que um caminhão retornar à Base Fundo 14.</div>';
    } else {
      overlayEl.querySelector('#vh-tabela-hist').innerHTML = [
        '<table class="vh-table"><thead><tr>',
        '<th>Frota</th><th>Ciclo</th><th>Posto</th><th>Carreg.</th><th>Ida</th><th>Ag. Desc.</th><th>Descarga</th><th>Fundo / T8</th><th>Volta</th><th>Total</th>',
        '</tr></thead><tbody>',
        historico.slice(0, 30).map(function (h) {
          var t = h.tempos || {};
          var pTxt = h.passouPosto ? ('⛽ ' + h.passouPosto.codigo) : '—';
          return '<tr>' +
            '<td><b>' + esc(h.numero) + '</b></td>' +
            '<td>#' + esc(h.cicloNumero) + '</td>' +
            '<td>' + esc(pTxt) + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.carregando)) + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.ida_carregado)) + '</td>' +
            '<td>' + (t.aguardando_descarregamento ? esc(TrackerMod.formatarMin(t.aguardando_descarregamento)) : '0s') + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.descarregando)) + '</td>' +
            '<td>' + esc((h.fundoDestino || '—') + (h.tratorFrota && h.tratorFrota !== '—' ? ' · T8 ' + h.tratorFrota : '')) + '</td>' +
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
    modoSimulacao = false;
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
    if (!win) abrir();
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
    if (!modoPaginaDedicada) {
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
