/* Interface 3D Realista — Monitoramento Transporte Vinhaça · Usina (Fundo 25) · Oficina (986) · Lavador (929) · Posto (901/906) · Cidade Oficina Externa (948) · Base Fundo 14 · Scania 9 Eixos · Tratores (32268, 32270, 32271)
 * Otimizado para TV, Computador, Tablet e Celular com sincronização em tempo real via BroadcastChannel. */
(function () {
  'use strict';

  var TrackerMod = window.MonitoramentoVinhacaTracker;
  if (!TrackerMod) return;

  var LIVE_CHANNEL = 'bp-vinhaca-live-v2';
  var LIVE_CHANNEL_LEGADO = 'bp-vinhaca-live-v1';
  var LIVE_STORAGE_KEY = 'bp_vinhaca_live_feed_v2';
  var LIVE_STORAGE_KEY_LEGADO = 'bp_vinhaca_live_feed_v1';
  var SESSION_ENDPOINT = '/.netlify/functions/session';
  var MONITORAMENTO_STREAM_API = 'https://api-usa.saas-solinftec.com/monitoramento/v2';
  var POLL_DIRETO_MS = 15000;

  var trackerReal = TrackerMod.criarTracker({ persistir: true });
  var simulador = null;
  var modoSimulacao = false;
  var modoTv = false;
  var modoAmbiente = 'auto'; // 'auto' | 'dia' | 'entardecer' | 'noite'
  var estacoesExpandidasManual = { usina: false, oficina: false, lavador: false, posto: false };
  var tabelaAtivosMinimizada = false;
  var tabelaHistMinimizada = false;
  var cockpitAberto = true;
  var focoTelemetriaNum = ''; // número da frota selecionada no Cockpit 3D (ex.: '4617' ou '32268')
  var CAPACIDADE_RODOTREM_M3 = 60; // 2 tanques de fibra × 30 m³ (Scania 9 Eixos)
  var CAPACIDADE_TMA_M3 = 22.5;    // Aplicador TMA CVX-22500 (New Holland T8)
  var modoPaginaDedicada = false;
  var velocidadeSim = 20;
  var aberto = false;
  var timerTick = null;
  var timerPollDireto = null;
  var mapaFrotaReal = new Map();
  var geoStreamCache = new Map();
  var ultimaFrotaReal = [];
  var ultimoTsReal = 0;
  var ultimaSincroniaMapaTs = 0;
  var ultimaSincroniaCanalTs = 0;
  var totalLinhasSgpa = 0;
  var origemTelemetria = '';
  var estadoTelemetriaDireta = 'ocioso'; // ocioso | carregando | ok | erro
  var erroTelemetriaDireta = '';
  var sessaoDireta = null;
  var sessaoDiretaTs = 0;
  var buscaDiretaEmCurso = null;
  var workerStream = null;
  var streamVivo = false;
  var streamRetryTimer = null;
  var streamTokenAtual = '';
  var overlayEl = null;
  var canal = null;
  var canalLegado = null;

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      canal = new BroadcastChannel(LIVE_CHANNEL);
      canalLegado = new BroadcastChannel(LIVE_CHANNEL_LEGADO);
    }
  } catch (_err) {
    canal = null;
    canalLegado = null;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function extrairCoordNum(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(String(v).replace(',', '.').trim());
    return Number.isFinite(n) && n !== 0 ? n : null;
  }

  function partirEquipamentoSgpa(desc, id) {
    var s = String(desc || '').trim();
    var m = s.match(/^(\d{3,6})\s*[-–]\s*(.*)$/);
    if (m) return { numero: m[1], nome: m[2] || s };
    return { numero: String(id || s), nome: s || String(id || '—') };
  }

  function segundosAtrasoSgpa(txt) {
    if (typeof txt === 'number' && Number.isFinite(txt)) return Math.max(0, txt);
    var s = String(txt || '');
    var d = Number((s.match(/(\d+)\s*DIA/i) || [])[1] || 0);
    var hms = s.match(/(\d{1,2}):\s*(\d{1,2}):\s*(\d{1,2})/);
    if (!hms && !d) return null;
    var seg = hms ? Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]) : 0;
    return d * 86400 + seg;
  }

  function parseDataHorarioSgpa(txt) {
    var s = String(txt || '').trim();
    if (!s) return 0;
    var m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
    if (m) {
      // Horário operacional do tenant (UTC-03:00 América/São_Paulo)
      var utc = Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
      return utc + 3 * 3600 * 1000;
    }
    var isoLocal = s.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2}):(\d{2})/);
    if (isoLocal && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
      var utcIso = Date.UTC(Number(isoLocal[1]), Number(isoLocal[2]) - 1, Number(isoLocal[3]), Number(isoLocal[4]), Number(isoLocal[5]), Number(isoLocal[6]));
      return utcIso + 3 * 3600 * 1000;
    }
    var parsed = Date.parse(s);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function normalizarLinhaSgpa(row) {
    if (!row || typeof row !== 'object') return null;
    var id = String(row.cdEquipamento || row.idEquipamento || row.id || '').trim();
    if (!id) return null;
    var p = partirEquipamentoSgpa(row.descEquipamento, id);
    var rawVel = row.vlVelocidade;
    var velNum = (rawVel !== null && rawVel !== undefined && String(rawVel).trim() !== '' && Number.isFinite(Number(rawVel)))
      ? Number(rawVel)
      : 0;
    var cf = row.cdFazenda != null && String(row.cdFazenda).trim() !== '' && String(row.cdFazenda).trim() !== '0'
      ? String(row.cdFazenda).trim()
      : (row.cdFundo != null && String(row.cdFundo).trim() !== '' && String(row.cdFundo).trim() !== '0' ? String(row.cdFundo).trim() : '');
    var loc = [row.cdFazenda, row.cdZona, row.cdTalhao]
      .map(function (v) { return v && String(v) !== '0' ? String(v) : ''; })
      .filter(Boolean)
      .join(' / ');
    var lat = extrairCoordNum(row.vlLatitude != null ? row.vlLatitude : (row.nrLatitude != null ? row.nrLatitude : (row.latitude != null ? row.latitude : row.lat)));
    var lon = extrairCoordNum(row.vlLongitude != null ? row.vlLongitude : (row.nrLongitude != null ? row.nrLongitude : (row.longitude != null ? row.longitude : (row.lng != null ? row.lng : row.lon))));
    return {
      id: id,
      numero: p.numero,
      nome: p.nome || String(row.descEquipamento || ''),
      descEquipamento: String(row.descEquipamento || p.nome || ''),
      tipo: String(row.descTpEquipamento || ''),
      tipoCompleto: String(row.descFullTpEquipamento || ''),
      grupoEquipamento: String(row.descGrupoEquipamento || '').trim(),
      descGrupoEquipamento: String(row.descGrupoEquipamento || '').trim(),
      frente: String(row.descFrente || '').trim(),
      descFrente: String(row.descFrente || '').trim(),
      operacao: String(row.descOperacao || '').trim(),
      cdOperacao: row.cdOperacao != null ? String(row.cdOperacao) : '',
      operador: TrackerMod.formatarNomeMotorista(row.descFuncionario || row.descOperador || ''),
      velocidade: velNum,
      motor: row.vlEd1 !== undefined && row.vlEd1 !== null ? String(row.vlEd1) === '1' : null,
      rpm: Number(row.vlParametro4) || 0,
      atraso: segundosAtrasoSgpa(row.vlTempoSemComunicacao),
      ativo: row.fgMonitoramentoAtivo != null ? String(row.fgMonitoramentoAtivo) : 'T',
      cdEstado: row.cdEstado != null ? String(row.cdEstado) : '',
      estadoTxt: String(row.descEstado || ''),
      grupoOperacao: String(row.descGrupoOperacao || ''),
      tsEquipamento: parseDataHorarioSgpa(row.dtHrLocal),
      vlTempoSec: Number(row.vlTempoSec) || 0,
      operacaoDuracaoMs: (Number(row.vlTempoSec) || 0) * 1000,
      cdFazenda: cf,
      descFazenda: String(row.descFazenda || row.nmFazenda || row.descFundo || '').trim(),
      local: loc,
      lat: lat,
      lon: lon,
      geohash: String(row.geohash || '').trim().toLowerCase()
    };
  }

  function compactarEquipamento(e) {
    var lat = extrairCoordNum(e.lat != null ? e.lat : (e.latitude != null ? e.latitude : (e.vlLatitude != null ? e.vlLatitude : e.nrLatitude)));
    var lon = extrairCoordNum(e.lon != null ? e.lon : (e.lng != null ? e.lng : (e.longitude != null ? e.longitude : (e.vlLongitude != null ? e.vlLongitude : e.nrLongitude))));
    var vlTSec = Number(e.vlTempoSec) || 0;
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
      operador: TrackerMod.formatarNomeMotorista(e.operador || e.descFuncionario || e.descOperador || ''),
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
      vlTempoSec: vlTSec,
      operacaoDuracaoMs: Number(e.operacaoDuracaoMs) || (vlTSec * 1000),
      cdFazenda: e.cdFazenda != null ? String(e.cdFazenda) : '',
      descFazenda: e.descFazenda || '',
      local: e.local || '',
      lat: lat,
      lon: lon,
      geohash: String(e.geohash || '').trim().toLowerCase()
    };
  }

  function chaveMapaEq(eq) {
    if (!eq || typeof eq !== 'object') return '';
    return String(eq.id || eq.cdEquipamento || eq.numero || '').trim();
  }

  /* Mescla cada equipamento preservando GPS (geohash/lat/lon) já recebido do stream ou do mapa principal,
     evitando que uma leitura antiga ou sem coordenadas apague ou congele a posição real! */
  function mesclarListaNaFrotaReal(listaNorm) {
    var listaFinal = [];
    for (var i = 0; i < listaNorm.length; i += 1) {
      var novo = listaNorm[i];
      var chave = chaveMapaEq(novo);
      if (!chave) continue;
      var ant = mapaFrotaReal.get(chave) || null;
      var geo = geoStreamCache.get(chave) || null;
      var mesclado = Object.assign({}, novo);

      // Bloqueia regressão temporal caso snapshot/localStorage antigo chegue após quadro stream mais recente
      if (ant && ant.tsEquipamento > 0 && novo.tsEquipamento > 0 && novo.tsEquipamento < ant.tsEquipamento) {
        mesclado.operacao = ant.operacao;
        mesclado.cdOperacao = ant.cdOperacao;
        mesclado.velocidade = ant.velocidade;
        mesclado.motor = ant.motor;
        mesclado.rpm = ant.rpm;
        mesclado.atraso = ant.atraso;
        mesclado.geohash = ant.geohash;
        mesclado.lat = ant.lat;
        mesclado.lon = ant.lon;
        mesclado.tsEquipamento = ant.tsEquipamento;
        mesclado.estadoTxt = ant.estadoTxt;
        mesclado.cdEstado = ant.cdEstado;
        if (ant.operador) mesclado.operador = ant.operador;
      }

      if (!mesclado.geohash) {
        if (geo && geo.geohash) mesclado.geohash = geo.geohash;
        else if (ant && ant.geohash) mesclado.geohash = ant.geohash;
      }
      var geoMudouSemCoordAnt = !!(mesclado.geohash && novo.lat == null && novo.lon == null && ant && ant.geohash && mesclado.geohash !== ant.geohash);
      var geoMudouSemCoordCache = !!(mesclado.geohash && novo.lat == null && novo.lon == null && geo && geo.geohash && mesclado.geohash !== geo.geohash);
      if ((mesclado.lat == null || mesclado.lon == null) && !geoMudouSemCoordAnt && !geoMudouSemCoordCache) {
        if (geo && geo.lat != null && geo.lon != null) {
          mesclado.lat = geo.lat;
          mesclado.lon = geo.lon;
        } else if (ant && ant.lat != null && ant.lon != null && (!mesclado.geohash || mesclado.geohash === (ant.geohash || ''))) {
          mesclado.lat = ant.lat;
          mesclado.lon = ant.lon;
        }
      }
      if (!mesclado.cdFazenda && geo && geo.cdFazenda) mesclado.cdFazenda = geo.cdFazenda;
      if (!mesclado.descFazenda && geo && geo.descFazenda) mesclado.descFazenda = geo.descFazenda;
      if (!mesclado.operador && ant && ant.operador && !novo.operador) {
        if (geo && geo.operador) mesclado.operador = geo.operador;
      }
      if (mesclado.geohash || (mesclado.lat != null && mesclado.lon != null)) {
        geoStreamCache.set(chave, Object.assign({}, geo || {}, {
          geohash: mesclado.geohash || (geo && geo.geohash) || '',
          lat: novo.lat != null ? novo.lat : (geoMudouSemCoordCache ? null : (mesclado.lat != null ? mesclado.lat : (geo ? geo.lat : null))),
          lon: novo.lon != null ? novo.lon : (geoMudouSemCoordCache ? null : (mesclado.lon != null ? mesclado.lon : (geo ? geo.lon : null)))
        }));
      }
      mapaFrotaReal.set(chave, mesclado);
      listaFinal.push(mesclado);
    }
    return listaFinal;
  }

  function transmitirFrotaAoVivo(listaRelevante, ts) {
    var payload = { type: 'frota', ts: ts, lista: listaRelevante };
    if (canal) {
      try { canal.postMessage(payload); } catch (_err) { /* ignore */ }
    }
    if (canalLegado) {
      try { canalLegado.postMessage(payload); } catch (_err) { /* ignore */ }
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
      var raw = localStorage.getItem(LIVE_STORAGE_KEY) || localStorage.getItem(LIVE_STORAGE_KEY_LEGADO);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!data || !Array.isArray(data.lista)) return;
      if (data.ts && Date.now() - Number(data.ts) > 15 * 60 * 1000) return;
      var normalizados = mesclarListaNaFrotaReal(data.lista.map(compactarEquipamento));
      ultimaFrotaReal = normalizados;
      ultimoTsReal = Number(data.ts) || Date.now();
      ultimaSincroniaMapaTs = ultimoTsReal;
      origemTelemetria = origemTelemetria || 'mapa';
      if (normalizados.some(TrackerMod.ehCaminhaoVinhaca)) {
        trackerReal.processarFrota(normalizados, ultimoTsReal);
      }
    } catch (_err) { /* ignore */ }
  }

  function tratarMensagemCanal(ev) {
    var msg = ev && ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'frota' && Array.isArray(msg.lista)) {
      var listaNorm = mesclarListaNaFrotaReal(msg.lista.map(compactarEquipamento));
      ultimaFrotaReal = listaNorm;
      ultimoTsReal = Number(msg.ts) || Date.now();
      ultimaSincroniaMapaTs = Date.now();
      ultimaSincroniaCanalTs = ultimaSincroniaMapaTs;
      origemTelemetria = 'mapa';
      estadoTelemetriaDireta = 'ok';
      erroTelemetriaDireta = '';
      if (listaNorm.some(TrackerMod.ehCaminhaoVinhaca)) {
        trackerReal.processarFrota(listaNorm, ultimoTsReal);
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
  }

  if (canal) canal.onmessage = tratarMensagemCanal;
  if (canalLegado) canalLegado.onmessage = tratarMensagemCanal;

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', function (ev) {
      if ((ev.key === LIVE_STORAGE_KEY || ev.key === LIVE_STORAGE_KEY_LEGADO) && ev.newValue && modoPaginaDedicada) {
        carregarSnapshotArmazenado();
        if (aberto && !modoSimulacao) renderizar();
      }
    });
  }

  /* ==================== MOTOR DIRETO DE TELEMETRIA REAL SGPA + STREAM AO VIVO ==================== */
  function fetchJsonTimeout(url, opcoes, timeoutMs) {
    var ms = timeoutMs || 15000;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = null;
    var opts = Object.assign({}, opcoes || {});
    if (ctrl) opts.signal = ctrl.signal;
    var req = fetch(url, opts).then(function (res) {
      return res.text().then(function (txt) {
        var json = null;
        try { json = txt ? JSON.parse(txt) : null; } catch (_e) { /* ignore */ }
        return { res: res, json: json };
      });
    });
    var lim = new Promise(function (_resolve, reject) {
      timer = setTimeout(function () {
        if (ctrl) try { ctrl.abort(); } catch (_e) {}
        reject(new Error('tempo esgotado ao consultar SGPA'));
      }, ms);
    });
    return Promise.race([req, lim]).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function obterSessaoDireta(forcar) {
    if (!forcar && sessaoDireta && sessaoDireta.props && sessaoDireta.props.token && (Date.now() - sessaoDiretaTs) < 3 * 3600 * 1000) {
      return Promise.resolve(sessaoDireta);
    }
    var headers = { accept: 'application/json' };
    if (typeof window !== 'undefined' && window.__APP_KEY) headers['x-app-key'] = String(window.__APP_KEY);
    return fetchJsonTimeout(SESSION_ENDPOINT + (forcar ? '?fresh=1' : ''), { method: 'GET', headers: headers, cache: 'no-store' }, 15000)
      .then(function (r) {
        if (r.res.ok && r.json && r.json.props && r.json.props.token) {
          sessaoDireta = r.json;
          sessaoDiretaTs = Date.now();
          return sessaoDireta;
        }
        var msg = (r.json && (r.json.detalhe || r.json.error)) || ('sessão HTTP ' + r.res.status);
        throw new Error(msg);
      })
      .catch(function (errSrv) {
        if (typeof window !== 'undefined' && window.MonitoramentoLocal && typeof window.MonitoramentoLocal.temCredencial === 'function' && window.MonitoramentoLocal.temCredencial()) {
          return window.MonitoramentoLocal.sessaoLocal(!!forcar).then(function (loc) {
            sessaoDireta = loc;
            sessaoDiretaTs = Date.now();
            return loc;
          });
        }
        throw errSrv;
      });
  }

  function processarQuadrosStreamVinhaca(itens) {
    if (!Array.isArray(itens) || !itens.length) return;
    var atualizouConhecido = false;
    for (var i = 0; i < itens.length; i += 1) {
      var q = itens[i];
      if (!q || q.type === 'alarme') continue;
      var id = String(q.cdEquipamento || q.idEquipamento || '').trim();
      if (!id) continue;
      var h = q.geohash != null ? String(q.geohash).trim().toLowerCase() : '';
      var latQ = extrairCoordNum(q.vlLatitude != null ? q.vlLatitude : (q.nrLatitude != null ? q.nrLatitude : (q.latitude != null ? q.latitude : q.lat)));
      var lonQ = extrairCoordNum(q.vlLongitude != null ? q.vlLongitude : (q.nrLongitude != null ? q.nrLongitude : (q.longitude != null ? q.longitude : (q.lng != null ? q.lng : q.lon))));
      var cfQ = q.cdFazenda != null && String(q.cdFazenda).trim() !== '' && String(q.cdFazenda).trim() !== '0'
        ? String(q.cdFazenda).trim()
        : '';
      var descFazQ = String(q.descFazenda || q.nmFazenda || q.descFundo || '').trim();
      var rawOpQ = (q.descFuncionario !== undefined && q.descFuncionario !== null) ? q.descFuncionario : q.descOperador;
      var opQ = rawOpQ != null ? TrackerMod.formatarNomeMotorista(rawOpQ) : '';
      var geoAnt = geoStreamCache.get(id) || {};
      var geoQSemCoord = !!(h && latQ === null && lonQ === null && h !== (geoAnt.geohash || ''));
      geoStreamCache.set(id, {
        geohash: h || geoAnt.geohash || '',
        lat: latQ !== null ? latQ : (geoQSemCoord ? null : (geoAnt.lat != null ? geoAnt.lat : null)),
        lon: lonQ !== null ? lonQ : (geoQSemCoord ? null : (geoAnt.lon != null ? geoAnt.lon : null)),
        cdFazenda: cfQ || geoAnt.cdFazenda || '',
        descFazenda: descFazQ || geoAnt.descFazenda || '',
        operador: opQ || geoAnt.operador || ''
      });

      var existente = mapaFrotaReal.get(id);
      if (!existente) continue;
      if (q.deleted === true) {
        mapaFrotaReal.delete(id);
        atualizouConhecido = true;
        continue;
      }
      var hMudouEmEx = !!(h && latQ === null && lonQ === null && h !== (existente.geohash || ''));
      if (latQ !== null && lonQ !== null) {
        existente.lat = latQ;
        existente.lon = lonQ;
      } else if (geoQSemCoord || hMudouEmEx) {
        existente.lat = null;
        existente.lon = null;
      }
      if (h) existente.geohash = h;
      if (q.descOperacao !== undefined || (q.cdOperacao !== undefined && q.cdOperacao !== null)) {
        var novaOpQ = q.descOperacao != null ? String(q.descOperacao).trim() : '';
        if (novaOpQ !== String(existente.operacao || '').trim()) {
          existente.operacaoDuracaoMs = 0;
        }
        existente.operacao = novaOpQ;
        existente.cdOperacao = String(q.cdOperacao || '');
      }
      if (rawOpQ !== undefined && rawOpQ !== null) {
        existente.operador = opQ;
      }
      if (q.vlVelocidade !== undefined && q.vlVelocidade !== null && String(q.vlVelocidade).trim() !== '') {
        var vStream = Number(q.vlVelocidade);
        if (Number.isFinite(vStream)) existente.velocidade = vStream;
      }
      if (q.vlEd1 !== undefined && q.vlEd1 !== null && String(q.vlEd1).trim() !== '') {
        existente.motor = String(q.vlEd1) === '1';
      }
      if (q.vlParametro4 !== undefined && q.vlParametro4 !== null && String(q.vlParametro4).trim() !== '') {
        var rStream = Number(q.vlParametro4);
        if (Number.isFinite(rStream)) existente.rpm = rStream;
      }
      if (q.vlTempoSec !== undefined && q.vlTempoSec !== null && Number.isFinite(Number(q.vlTempoSec)) && Number(q.vlTempoSec) > 0) {
        existente.vlTempoSec = Number(q.vlTempoSec);
        existente.operacaoDuracaoMs = Number(q.vlTempoSec) * 1000;
      }
      if (q.cdEstado !== undefined) existente.cdEstado = String(q.cdEstado);
      if (q.descEstado) existente.estadoTxt = String(q.descEstado);
      if (cfQ) existente.cdFazenda = cfQ;
      if (descFazQ) existente.descFazenda = descFazQ;
      var tsQ = parseDataHorarioSgpa(q.dtHrLocal);
      if (tsQ) existente.tsEquipamento = tsQ;
      if (q.vlTempoSemComunicacao !== undefined && q.vlTempoSemComunicacao !== null && String(q.vlTempoSemComunicacao).trim() !== '') {
        existente.atraso = segundosAtrasoSgpa(q.vlTempoSemComunicacao);
      } else if (tsQ > 0 && Math.abs(Date.now() - tsQ) <= 180000) {
        existente.atraso = Math.max(0, Math.floor((Date.now() - tsQ) / 1000));
      }
      atualizouConhecido = true;
    }

    if (atualizouConhecido) {
      var agoraTs = Date.now();
      var lista = Array.from(mapaFrotaReal.values());
      ultimaFrotaReal = lista;
      ultimoTsReal = agoraTs;
      ultimaSincroniaMapaTs = agoraTs;
      if (lista.some(TrackerMod.ehCaminhaoVinhaca)) {
        trackerReal.processarFrota(lista, agoraTs);
      }
      agendarPublicacaoVinhacaSync(lista, true);
      if (aberto && !modoSimulacao) renderizar();
    }
  }

  function encerrarStreamDireto() {
    if (streamRetryTimer) {
      clearTimeout(streamRetryTimer);
      streamRetryTimer = null;
    }
    var w = workerStream;
    workerStream = null;
    streamVivo = false;
    streamTokenAtual = '';
    if (w) {
      try { w.postMessage({ type: 'fechar' }); } catch (_e) {}
      try { w.terminate(); } catch (_e) {}
    }
  }

  function iniciarStreamDireto(sess) {
    if (!modoPaginaDedicada || typeof Worker === 'undefined') return;
    var p = sess && sess.props ? sess.props : null;
    if (!p || !p.token) return;
    if (workerStream && streamTokenAtual === p.token) return;
    encerrarStreamDireto();
    var bu = Array.isArray(p.cdUnidadeRegional) && p.cdUnidadeRegional.length ? Number(p.cdUnidadeRegional[0]) || 1 : 1;
    var cli = Number(p.cdCliente) || 204;
    var url = MONITORAMENTO_STREAM_API + '/subscribe-live?buId=' + encodeURIComponent(bu) + '&language=pt-br';
    try {
      var w = new Worker('/alerts-stream.js');
      workerStream = w;
      streamTokenAtual = p.token;
      w.onmessage = function (ev) {
        if (w !== workerStream) return;
        var m = (ev && ev.data) || {};
        if (m.type === 'quadros') {
          streamVivo = true;
          processarQuadrosStreamVinhaca(m.itens);
        } else if (m.type === 'estado') {
          if (m.status === 'ao vivo') {
            streamVivo = true;
          } else if (m.status === 'erro' || m.status === 'fechado') {
            streamVivo = false;
            if (!streamRetryTimer && modoPaginaDedicada) {
              streamRetryTimer = setTimeout(function () {
                streamRetryTimer = null;
                if (sessaoDireta) iniciarStreamDireto(sessaoDireta);
              }, 30000);
            }
          }
        }
      };
      w.onerror = function () {
        if (w !== workerStream) return;
        streamVivo = false;
      };
      w.postMessage({
        type: 'abrir',
        url: url,
        token: p.token,
        corpo: { cdCliente: [cli], cdUnidade: [bu] }
      });
    } catch (_err) {
      streamVivo = false;
    }
  }

  function buscarViaProxySgpa(rotaLimpa, tentarRenovar) {
    var headers = { accept: 'application/json' };
    if (typeof window !== 'undefined' && window.__APP_KEY) headers['x-app-key'] = String(window.__APP_KEY);
    // Passa sempre a rota limpa (/estatistica/monitoramento) pois session.mjs anexa ?buId=...&language=pt-br
    var caminho = String(rotaLimpa || '/estatistica/monitoramento').split('?')[0];
    return fetchJsonTimeout(SESSION_ENDPOINT + '?acao=dados&rota=' + encodeURIComponent(caminho), { method: 'GET', headers: headers, cache: 'no-store' }, 18000)
      .then(function (r) {
        if (r.res.status === 401 && tentarRenovar) {
          return obterSessaoDireta(true).then(function () { return buscarViaProxySgpa(caminho, false); });
        }
        if (!r.res.ok) throw new Error('proxy SGPA HTTP ' + r.res.status);
        if (r.json && r.json.erro) throw new Error(r.json.erro);
        return r.json && r.json.dados !== undefined ? r.json.dados : r.json;
      });
  }

  function buscarTelemetriaSgpaDireta(forcar) {
    if (typeof fetch !== 'function') return Promise.resolve(false);
    if (!forcar && ultimaSincroniaCanalTs && (Date.now() - ultimaSincroniaCanalTs) < 18000) {
      return Promise.resolve(true);
    }
    if (buscaDiretaEmCurso) return buscaDiretaEmCurso;

    estadoTelemetriaDireta = 'carregando';
    if (aberto && !modoSimulacao) renderizar();

    buscaDiretaEmCurso = obterSessaoDireta(false)
      .then(function (sess) {
        if (modoPaginaDedicada) iniciarStreamDireto(sess);
        var p = sess && sess.props ? sess.props : {};
        var bu = Array.isArray(p.cdUnidadeRegional) && p.cdUnidadeRegional.length ? p.cdUnidadeRegional[0] : 1;
        var rotaProxy = '/estatistica/monitoramento';
        var rotaDireta = rotaProxy + '?buId=' + encodeURIComponent(bu) + '&language=pt-br';
        var api = String(p.urlSgpa || '').replace(/\/$/, '');
        if (!api) return buscarViaProxySgpa(rotaProxy, true);

        var url = api + rotaDireta;
        var headers = { accept: 'application/json', locale: '1', 'X-Auth-Token': p.token || '' };
        return fetchJsonTimeout(url, { method: 'GET', headers: headers, cache: 'no-store' }, 16000)
          .then(function (r) {
            if (r.res.status === 401) {
              return obterSessaoDireta(true).then(function (nova) {
                if (modoPaginaDedicada) iniciarStreamDireto(nova);
                var np = nova && nova.props ? nova.props : {};
                var nh = { accept: 'application/json', locale: '1', 'X-Auth-Token': np.token || '' };
                return fetchJsonTimeout(url, { method: 'GET', headers: nh, cache: 'no-store' }, 16000)
                  .then(function (r2) {
                    if (!r2.res.ok) throw new Error('SGPA HTTP ' + r2.res.status);
                    return r2.json;
                  });
              });
            }
            if (r.res.status === 429) throw new Error('limite de consultas do portal (aguarde alguns segundos)');
            if (!r.res.ok) throw new Error('SGPA HTTP ' + r.res.status);
            return r.json;
          })
          .catch(function (errDireto) {
            // Fallback automático pelo proxy Netlify (rota limpa, sem duplicar buId/language)
            if (sess && sess.modo !== 'local') {
              return buscarViaProxySgpa(rotaProxy, true);
            }
            throw errDireto;
          });
      })
      .then(function (payload) {
        var linhas = Array.isArray(payload)
          ? payload
          : (payload && Array.isArray(payload.dados) ? payload.dados : (payload && Array.isArray(payload.data) ? payload.data : []));
        totalLinhasSgpa = linhas.length;
        var relevantes = [];
        for (var i = 0; i < linhas.length; i += 1) {
          var normEq = normalizarLinhaSgpa(linhas[i]);
          if (normEq && (TrackerMod.ehCaminhaoVinhaca(normEq) || TrackerMod.ehTratorVinhaca(normEq))) {
            relevantes.push(normEq);
          }
        }
        var mesclados = mesclarListaNaFrotaReal(relevantes);
        var agoraTs = Date.now();
        ultimaFrotaReal = mesclados;
        ultimoTsReal = agoraTs;
        ultimaSincroniaMapaTs = agoraTs;
        origemTelemetria = 'sgpa';
        estadoTelemetriaDireta = 'ok';
        erroTelemetriaDireta = '';
        if (mesclados.some(TrackerMod.ehCaminhaoVinhaca)) {
          trackerReal.processarFrota(mesclados, agoraTs);
        }
        agendarPublicacaoVinhacaSync(mesclados, false);
        try {
          if (typeof localStorage !== 'undefined' && mesclados.length) {
            localStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify({ ts: agoraTs, lista: mesclados }));
          }
        } catch (_e) { /* ignore */ }
        if (aberto && !modoSimulacao) renderizar();
        return true;
      })
      .catch(function (err) {
        estadoTelemetriaDireta = 'erro';
        erroTelemetriaDireta = (err && err.message) ? String(err.message) : 'falha ao conectar no SGPA';
        if (aberto && !modoSimulacao) renderizar();
        return false;
      })
      .finally(function () {
        buscaDiretaEmCurso = null;
      });

    return buscaDiretaEmCurso;
  }

  /* ------------------------------------------------------------------ */
  /* sincronização em tempo real da Vinhaça via Supabase (1 linha Free) */
  /* ------------------------------------------------------------------ */
  var SYNC_VH_VISIVEL_MS = 4000;
  var SYNC_VH_OCULTO_MS = 15000;
  var SYNC_VH_PAUSA_OCULTO_MS = 5 * 60 * 1000;
  var syncVhDeviceId = (function () {
    try {
      var id = localStorage.getItem('bp_vinhaca_sync_dev_v1');
      if (!id) {
        id = 'vh-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
        localStorage.setItem('bp_vinhaca_sync_dev_v1', id);
      }
      return id;
    } catch (_e) {
      return 'vh-' + Math.random().toString(36).slice(2, 9);
    }
  })();
  var syncVhAtivo = false;
  var syncVhCursor = 0;
  var syncVhTimer = null;
  var syncVhPubTimer = null;
  var syncVhEmVoo = false;
  var syncVhFalhas = 0;
  var syncVhConectado = false;
  var syncVhOcultoDesde = 0;
  var syncVhUltimoHash = '';
  var syncVhUltimoEnvioTs = 0;
  var syncVhListaPendente = null;

  function compactarFrotaParaSyncSupabase(lista) {
    if (!Array.isArray(lista) || !lista.length) return [];
    var out = [];
    for (var i = 0; i < lista.length && out.length < 30; i += 1) {
      var e = lista[i];
      if (!e || (!TrackerMod.ehCaminhaoVinhaca(e) && !TrackerMod.ehTratorVinhaca(e))) continue;
      out.push({
        id: e.id != null ? String(e.id) : String(e.numero || ''),
        numero: String(e.numero || ''),
        nome: e.nome ? String(e.nome).slice(0, 60) : '',
        tipo: e.tipo ? String(e.tipo).slice(0, 40) : '',
        grupoEquipamento: e.grupoEquipamento ? String(e.grupoEquipamento).slice(0, 48) : '',
        cdOperacao: e.cdOperacao != null ? String(e.cdOperacao).slice(0, 12) : '',
        operacao: e.operacao ? String(e.operacao).slice(0, 64) : '',
        grupoOperacao: e.grupoOperacao ? String(e.grupoOperacao).slice(0, 48) : '',
        operador: e.operador ? String(e.operador).slice(0, 48) : '',
        estadoTxt: e.estadoTxt ? String(e.estadoTxt).slice(0, 40) : '',
        cdEstado: e.cdEstado != null ? String(e.cdEstado).slice(0, 12) : '',
        ativo: e.ativo != null ? String(e.ativo).slice(0, 8) : '',
        cdFazenda: e.cdFazenda ? String(e.cdFazenda).slice(0, 12) : '',
        descFazenda: e.descFazenda ? String(e.descFazenda).slice(0, 48) : '',
        local: e.local ? String(e.local).slice(0, 56) : '',
        velocidade: Number(e.velocidade) || 0,
        rpm: Number(e.rpm) || 0,
        motor: e.motor === false ? false : (e.motor === true ? true : null),
        atraso: e.atraso != null && Number.isFinite(Number(e.atraso)) ? Math.round(Number(e.atraso)) : null,
        tsEquipamento: Number(e.tsEquipamento) || 0,
        vlTempoSec: Number(e.vlTempoSec) || 0,
        operacaoDuracaoMs: Number(e.operacaoDuracaoMs) || 0,
        lat: typeof e.lat === 'number' && Number.isFinite(e.lat) ? Number(e.lat.toFixed(5)) : null,
        lon: typeof e.lon === 'number' && Number.isFinite(e.lon) ? Number(e.lon.toFixed(5)) : null,
        geohash: e.geohash ? String(e.geohash).slice(0, 14) : ''
      });
    }
    return out;
  }

  /* ── Persistência Real no Banco Supabase (?acao=vinhaca_db) ───────────────────────────────
   * Só dispara quando o painel da Vinhaça está ABERTO e em Telemetria Real (jamais passivo no boot
   * do index.html e jamais envia dados em Modo Simulação). */
  var vhDbRev = 0;
  var vhDbVia = 'local';
  var vhDbMigracaoPendente = false;
  var vhDbUltimoEnvioTs = 0;
  var vhDbEnvioTimer = null;
  var vhDbPollTimer = null;
  var vhDbFalhas = 0;
  var vhDbUltimoSyncTxt = 'Aguardando banco';
  var vhSupervisaoFiltroTurno = 'ao_vivo'; // 'ao_vivo' | 'T1' | 'T2' | 'T3' | 'dia'
  var vhSupervisaoData = (TrackerMod && typeof TrackerMod.obterTurnoVinhaca === 'function')
    ? TrackerMod.obterTurnoVinhaca(Date.now()).dataOperacional
    : new Date().toISOString().slice(0, 10);
  var vhRelatorioRemoto = null;
  var vhRelatorioRemotoChave = '';
  var vhRelatorioCarregando = false;

  function headersApiVinhaca(comJson) {
    var h = { accept: 'application/json' };
    if (comJson) h['content-type'] = 'application/json';
    if (typeof window !== 'undefined' && window.__APP_KEY) h['x-app-key'] = String(window.__APP_KEY);
    return h;
  }

  function atualizarBadgeDbSync() {
    if (!overlayEl) return;
    var pill = overlayEl.querySelector('#vh-db-sync-pill');
    if (!pill) return;
    pill.className = 'vh-db-pill ' + (vhDbVia === 'supabase_rpc' ? 'ok' : (vhDbVia === 'memoria_borda' ? 'warn' : 'local'));
    if (modoSimulacao) {
      pill.textContent = '🎮 Banco pausado (Simulação)';
      pill.title = 'Modo Simulação 3D não grava no banco de dados de produção.';
      return;
    }
    if (vhDbVia === 'supabase_rpc') {
      pill.textContent = '🗄️ Supabase 24h · ' + vhDbUltimoSyncTxt;
      pill.title = 'Coleta automática 24h ativa no servidor (mesmo com navegadores fechados) + ciclos, paradas com fundo e passos salvos no Supabase.';
    } else if (vhDbVia === 'memoria_borda') {
      pill.textContent = vhDbMigracaoPendente ? '🗄️ Borda (aplicar SQL)' : ('🗄️ Borda Ativa · ' + vhDbUltimoSyncTxt);
      pill.title = vhDbMigracaoPendente
        ? 'Funcionando em cache de borda — aplique a migração SQL pwa_vinhaca_rpc no Supabase para persistência permanente.'
        : 'Sincronizado via cache de borda.';
    } else {
      pill.textContent = '💾 Local · ' + vhDbUltimoSyncTxt;
      pill.title = 'Armazenamento local ativo; sincronizará com o banco assim que disponível.';
    }
  }

  function enviarLoteVinhacaDb(forcarTodos) {
    if (vhDbEnvioTimer) {
      clearTimeout(vhDbEnvioTimer);
      vhDbEnvioTimer = null;
    }
    if (!aberto || modoSimulacao || typeof fetch !== 'function' || vhDbFalhas >= 4) return;
    if (typeof trackerReal.extrairLoteBanco !== 'function') return;
    var lote = trackerReal.extrairLoteBanco({ todos: Boolean(forcarTodos) });
    if (!lote || (!lote.ciclos.length && !lote.passos.length)) return;
    lote.origem = syncVhDeviceId;
    vhDbUltimoEnvioTs = Date.now();

    fetch(SESSION_ENDPOINT + '?acao=vinhaca_db', {
      method: 'POST',
      headers: headersApiVinhaca(true),
      body: JSON.stringify(lote)
    }).then(function (r) {
      if (r.status === 404) { vhDbFalhas = 5; return null; }
      return r.ok ? r.json().catch(function () { return null; }) : null;
    }).then(function (j) {
      if (j && j.ok) {
        vhDbFalhas = 0;
        vhDbVia = j.via || 'memoria_borda';
        vhDbMigracaoPendente = Boolean(j.migracaoPendente);
        if (Number(j.rev) > vhDbRev) vhDbRev = Number(j.rev);
        if (typeof trackerReal.marcarLoteSincronizado === 'function') {
          trackerReal.marcarLoteSincronizado(lote);
        }
        var dNow = new Date();
        vhDbUltimoSyncTxt = (dNow.getHours() < 10 ? '0' : '') + dNow.getHours() + ':' + (dNow.getMinutes() < 10 ? '0' : '') + dNow.getMinutes();
        atualizarBadgeDbSync();
      }
    }).catch(function () {
      vhDbFalhas += 1;
      atualizarBadgeDbSync();
    });
  }

  function agendarGravacaoVinhacaDb(urgente) {
    if (!aberto || modoSimulacao || vhDbFalhas >= 4) return;
    var elapsed = Date.now() - vhDbUltimoEnvioTs;
    var espera = urgente ? 1500 : Math.max(4000, 45000 - elapsed);
    if (vhDbEnvioTimer && !urgente) return;
    if (vhDbEnvioTimer) clearTimeout(vhDbEnvioTimer);
    vhDbEnvioTimer = setTimeout(function () { enviarLoteVinhacaDb(false); }, espera);
  }

  function puxarTurnoVinhacaDb(forcar) {
    if (!aberto || modoSimulacao || typeof fetch !== 'function' || vhDbFalhas >= 4) return;
    var turnoAtual = TrackerMod.obterTurnoVinhaca(Date.now());
    var url = SESSION_ENDPOINT + '?acao=vinhaca_db&op=turno&turnoChave=' + encodeURIComponent(turnoAtual.chave) +
      '&sinceRev=' + encodeURIComponent(String(forcar ? 0 : vhDbRev));
    fetch(url, { method: 'GET', headers: headersApiVinhaca(false) })
      .then(function (r) {
        if (r.status === 404) { vhDbFalhas = 5; return null; }
        return r.ok ? r.json().catch(function () { return null; }) : null;
      })
      .then(function (j) {
        if (!j || !j.ok) return;
        vhDbFalhas = 0;
        vhDbVia = j.via || 'memoria_borda';
        vhDbMigracaoPendente = Boolean(j.migracaoPendente);
        if (Number(j.rev) > vhDbRev) vhDbRev = Number(j.rev);
        if (!j.unchanged && typeof trackerReal.hidratarDoBanco === 'function') {
          var mudouH = trackerReal.hidratarDoBanco(j);
          if (mudouH && aberto) renderizar();
        }
        var dNow = new Date();
        vhDbUltimoSyncTxt = (dNow.getHours() < 10 ? '0' : '') + dNow.getHours() + ':' + (dNow.getMinutes() < 10 ? '0' : '') + dNow.getMinutes();
        atualizarBadgeDbSync();
      })
      .catch(function () { vhDbFalhas += 1; });
  }

  function iniciarSyncVinhacaDb() {
    if (modoSimulacao || !aberto) return;
    puxarTurnoVinhacaDb(true);
    if (vhDbPollTimer) clearInterval(vhDbPollTimer);
    vhDbPollTimer = setInterval(function () {
      if (!aberto || modoSimulacao || (typeof document !== 'undefined' && document.hidden)) return;
      puxarTurnoVinhacaDb(false);
      agendarGravacaoVinhacaDb(false);
    }, 30000);
  }

  function pararSyncVinhacaDb() {
    if (vhDbPollTimer) { clearInterval(vhDbPollTimer); vhDbPollTimer = null; }
    if (vhDbEnvioTimer) { clearTimeout(vhDbEnvioTimer); vhDbEnvioTimer = null; }
  }

  function buscarRelatorioSupervisaoAsync(opcoesRel) {
    var o = opcoesRel && typeof opcoesRel === 'object' ? opcoesRel : {};
    var hojeOp = TrackerMod.obterTurnoVinhaca(Date.now()).dataOperacional;
    var dIni = o.dataInicio || vhSupervisaoData || hojeOp;
    var dFim = o.dataFim || dIni;
    var turnoFil = o.turno || 'todos';
    var incluirPassos = Boolean(o.incluirPassos);

    function gerarLocal() {
      var trk = modoSimulacao && simulador ? null : trackerReal;
      if (trk && typeof trk.gerarRelatorioSupervisao === 'function') {
        return trk.gerarRelatorioSupervisao({
          dataInicio: dIni,
          dataFim: dFim,
          turnoFiltro: turnoFil,
          incluirPassos: incluirPassos,
          incluirEmAndamento: true,
          via: modoSimulacao ? 'simulacao_3d' : 'local_tracker',
          origemRotulo: modoSimulacao ? 'Simulação 3D (Demonstração)' : 'Telemetria Local'
        });
      }
      var estSim = simulador ? simulador.obterEstado() : { ativos: [], historico: [], incompletos: [] };
      return TrackerMod.calcularResumoTurnos(estSim.historico || [], estSim.incompletos || [], {
        dataInicio: dIni,
        dataFim: dFim,
        turnoFiltro: turnoFil,
        via: 'simulacao_3d',
        origemRotulo: 'Simulação 3D'
      });
    }

    if (modoSimulacao || typeof fetch !== 'function' || vhDbFalhas >= 4) {
      return Promise.resolve(gerarLocal());
    }

    var url = SESSION_ENDPOINT + '?acao=vinhaca_db&op=relatorio' +
      '&dataInicio=' + encodeURIComponent(dIni) +
      '&dataFim=' + encodeURIComponent(dFim) +
      '&turno=' + encodeURIComponent(turnoFil) +
      '&passos=' + (incluirPassos ? '1' : '0');

    return fetch(url, { method: 'GET', headers: headersApiVinhaca(false) })
      .then(function (r) { return r.ok ? r.json().catch(function () { return null; }) : null; })
      .then(function (j) {
        if (j && j.ok && j.kpisGerais) {
          // Se o banco ainda não tem dados do dia atual mas o tracker local tem, faz fallback para o local
          var localRel = gerarLocal();
          if ((j.kpisGerais.ciclosFechados || 0) === 0 && (j.kpisGerais.viagensIncompletas || 0) === 0 &&
              ((localRel.kpisGerais.ciclosFechados || 0) > 0 || (localRel.kpisGerais.viagensIncompletas || 0) > 0)) {
            return localRel;
          }
          return j;
        }
        return gerarLocal();
      })
      .catch(function () { return gerarLocal(); });
  }

  function agendarPublicacaoVinhacaSync(lista, urgente) {
    if (modoSimulacao || !Array.isArray(lista) || !lista.length) return;
    if (syncVhFalhas >= 3) return; // evita insistir em ambiente offline/estático sem Netlify Functions
    var compacta = compactarFrotaParaSyncSupabase(lista);
    if (!compacta.length) return;
    var hash = compacta.map(function (x) {
      return x.numero + '|' + x.operacao + '|' + x.velocidade + '|' + (x.lat || '') + ',' + (x.lon || '') + '|' + x.geohash + '|' + (x.atraso || '');
    }).join(';');
    if (hash === syncVhUltimoHash && Date.now() - syncVhUltimoEnvioTs < 30000) return;
    syncVhListaPendente = { compacta: compacta, hash: hash };
    var espera = urgente ? 1200 : Math.max(1200, 6000 - (Date.now() - syncVhUltimoEnvioTs));
    if (syncVhPubTimer) return;
    syncVhPubTimer = setTimeout(enviarPublicacaoVinhacaSync, espera);
  }

  function enviarPublicacaoVinhacaSync() {
    if (syncVhPubTimer) {
      clearTimeout(syncVhPubTimer);
      syncVhPubTimer = null;
    }
    if (!syncVhListaPendente || modoSimulacao || typeof fetch !== 'function') return;
    var pack = syncVhListaPendente;
    syncVhListaPendente = null;
    syncVhUltimoHash = pack.hash;
    syncVhUltimoEnvioTs = Date.now();

    var headers = { 'content-type': 'application/json' };
    if (typeof window !== 'undefined' && window.__APP_KEY) headers['x-app-key'] = String(window.__APP_KEY);
    fetch(SESSION_ENDPOINT + '?acao=sync_sala', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        eventos: [{
          chaveEvento: 'vinhaca|frota_atual',
          tipo: 'vinhaca',
          origem: syncVhDeviceId,
          setor: 'FLOW',
          numero: 'VINHACA',
          regra: 'frota_vinhaca',
          payload: { ts: Date.now(), frota: pack.compacta }
        }]
      })
    }).then(function (r) {
      if (r.ok) return r.json().catch(function () { return null; });
      if (r.status === 404) syncVhFalhas = 4;
      return null;
    }).then(function (j) {
      if (j && j.ok) {
        syncVhFalhas = 0;
        syncVhConectado = true;
        if (Number(j.seq) > syncVhCursor) syncVhCursor = Number(j.seq);
      }
    }).catch(function () { /* fallback silencioso */ });
  }

  function agendarProximoSyncVinhaca() {
    if (syncVhTimer) {
      clearTimeout(syncVhTimer);
      syncVhTimer = null;
    }
    if (!syncVhAtivo || !aberto || modoSimulacao) return;
    var oculto = typeof document !== 'undefined' && document.hidden;
    if (oculto) {
      if (!syncVhOcultoDesde) syncVhOcultoDesde = Date.now();
      if (Date.now() - syncVhOcultoDesde > SYNC_VH_PAUSA_OCULTO_MS) return;
    } else {
      syncVhOcultoDesde = 0;
    }
    var baseMs = oculto ? SYNC_VH_OCULTO_MS : SYNC_VH_VISIVEL_MS;
    var backoffMs = syncVhFalhas > 0 ? Math.min(300000, 30000 * Math.pow(2, syncVhFalhas - 1)) : baseMs;
    syncVhTimer = setTimeout(puxarFrotaVinhacaSync, Math.max(baseMs, backoffMs));
  }

  function puxarFrotaVinhacaSync() {
    if (syncVhEmVoo || !syncVhAtivo || !aberto || modoSimulacao || typeof fetch !== 'function') return;
    syncVhEmVoo = true;
    fetch(SESSION_ENDPOINT + '?acao=sync_sala&tipo=vinhaca&since=' + encodeURIComponent(String(syncVhCursor)) + '&limit=2', {
      method: 'GET',
      headers: { accept: 'application/json' }
    }).then(function (r) {
      if (!r.ok) {
        syncVhFalhas = r.status === 404 ? 4 : Math.min(4, syncVhFalhas + 1);
        return null;
      }
      return r.json().catch(function () { return null; });
    }).then(function (j) {
      if (!j || !j.ok) return;
      syncVhFalhas = 0;
      syncVhConectado = true;
      if (Number(j.seq) > syncVhCursor) syncVhCursor = Number(j.seq);
      var evs = Array.isArray(j.eventos) ? j.eventos : [];
      for (var i = 0; i < evs.length; i += 1) {
        var ev = evs[i];
        if (!ev || ev.origem === syncVhDeviceId || !ev.payload || !Array.isArray(ev.payload.frota)) continue;
        var tsEv = Number(ev.payload.ts) || Date.now();
        var mesclados = mesclarListaNaFrotaReal(ev.payload.frota, tsEv);
        if (mesclados.length) {
          ultimaFrotaReal = mesclados;
          ultimoTsReal = tsEv;
          if (!origemTelemetria) origemTelemetria = 'sgpa';
          if (mesclados.some(TrackerMod.ehCaminhaoVinhaca)) {
            trackerReal.processarFrota(mesclados, tsEv);
          }
          if (aberto && !modoSimulacao) renderizar();
        }
      }
    }).catch(function () {
      syncVhFalhas = Math.min(4, syncVhFalhas + 1);
    }).finally(function () {
      syncVhEmVoo = false;
      agendarProximoSyncVinhaca();
    });
  }

  function iniciarSyncVinhacaSupabase() {
    if (syncVhAtivo) return;
    syncVhAtivo = true;
    syncVhFalhas = 0;
    puxarFrotaVinhacaSync();
  }

  function pararSyncVinhacaSupabase() {
    syncVhAtivo = false;
    if (syncVhTimer) { clearTimeout(syncVhTimer); syncVhTimer = null; }
    if (syncVhPubTimer) { clearTimeout(syncVhPubTimer); syncVhPubTimer = null; }
  }

  function iniciarTelemetriaDireta() {
    if (!modoPaginaDedicada) return;
    buscarTelemetriaSgpaDireta(true);
    iniciarSyncVinhacaSupabase();
    if (timerPollDireto) return;
    timerPollDireto = setInterval(function () {
      if (!aberto || modoSimulacao) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      buscarTelemetriaSgpaDireta(false);
    }, POLL_DIRETO_MS);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible' && aberto && !modoSimulacao) {
          syncVhOcultoDesde = 0;
          buscarTelemetriaSgpaDireta(false);
          puxarFrotaVinhacaSync();
        }
      });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', encerrarStreamDireto);
    }
  }

  function sincronizarEstadoTelaCheia() {
    if (!overlayEl) return;
    var fsAtivo = !!(document.fullscreenElement || document.webkitFullscreenElement);
    overlayEl.classList.toggle('em-tela-cheia', fsAtivo);
    var btnFs = overlayEl.querySelector('#vh-btn-fs');
    if (btnFs) {
      btnFs.classList.toggle('ativo', fsAtivo);
      btnFs.textContent = fsAtivo ? '🗗 Sair Tela Cheia' : '⛶ Tela Cheia';
    }
  }

  function alternarTelaCheia() {
    try {
      var fsAtual = document.fullscreenElement || document.webkitFullscreenElement;
      if (!fsAtual) {
        var el = document.documentElement;
        if (el.requestFullscreen) el.requestFullscreen();
        else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
      } else {
        if (document.exitFullscreen) document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      }
    } catch (_err) { /* ignore */ }
  }

  function obterHoraBrasiliaParts() {
    var agora = new Date();
    try {
      if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
        var fmt = new Intl.DateTimeFormat('pt-BR', {
          timeZone: 'America/Sao_Paulo',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false
        });
        var txt = fmt.format(agora);
        var m = txt.match(/(\d{1,2}):(\d{2})/);
        if (m) {
          return { hora: Number(m[1]) % 24, relogioTxt: m[1].padStart(2, '0') + ':' + m[2] };
        }
      }
    } catch (_err) { /* fallback abaixo */ }
    var utcBr = new Date(agora.getTime() - 3 * 3600 * 1000);
    var hh = String(utcBr.getUTCHours()).padStart(2, '0');
    var mm = String(utcBr.getUTCMinutes()).padStart(2, '0');
    return { hora: utcBr.getUTCHours(), relogioTxt: hh + ':' + mm };
  }

  function resolverPeriodoAmbiente(hora) {
    if (modoAmbiente === 'dia' || modoAmbiente === 'entardecer' || modoAmbiente === 'noite') {
      return modoAmbiente;
    }
    if (hora >= 6 && hora < 17) return 'dia';
    if (hora === 5 || (hora >= 17 && hora < 19)) return 'entardecer';
    return 'noite';
  }

  function aplicarAmbienteVisual() {
    if (!overlayEl) return;
    var parts = obterHoraBrasiliaParts();
    var periodo = resolverPeriodoAmbiente(parts.hora);
    overlayEl.classList.toggle('periodo-dia', periodo === 'dia');
    overlayEl.classList.toggle('periodo-entardecer', periodo === 'entardecer');
    overlayEl.classList.toggle('periodo-noite', periodo === 'noite');

    var iconePer = periodo === 'dia' ? '☀️' : (periodo === 'entardecer' ? '🌅' : '🌙');
    var nomePer = periodo === 'dia' ? 'Dia' : (periodo === 'entardecer' ? 'Entardecer' : 'Noite');
    var btnAmb = overlayEl.querySelector('#vh-btn-amb');
    if (btnAmb) {
      btnAmb.textContent = modoAmbiente === 'auto' ? (iconePer + ' Auto (' + nomePer + ')') : (iconePer + ' ' + nomePer);
      btnAmb.classList.toggle('ativo', modoAmbiente !== 'auto');
    }
    var clockPill = overlayEl.querySelector('#vh-clock-pill');
    if (clockPill) {
      var linkTxt = modoSimulacao
        ? '🎮 Simulador'
        : (streamVivo
          ? (syncVhConectado ? '⚡ Stream + Sync' : '📡 Stream GPS')
          : (syncVhConectado ? '🔗 Sync Sala' : (origemTelemetria === 'sgpa' ? '🔄 SGPA' : '🗺️ Mapa')));
      clockPill.textContent = iconePer + ' ' + parts.relogioTxt + ' · ' + linkTxt;
    }
  }

  function criarOverlay() {
    if (overlayEl) return overlayEl;
    var div = document.createElement('section');
    div.id = 'vinhaca-overlay';
    div.className = modoPaginaDedicada ? 'vh-standalone' : 'hide';
    div.setAttribute('role', modoPaginaDedicada ? 'main' : 'dialog');
    if (!modoPaginaDedicada) div.setAttribute('aria-modal', 'true');
    div.setAttribute('aria-label', 'Monitoramento Transporte Vinhaça');
    div.innerHTML = [
      '<header class="vh-head">',
      '  <div class="vh-title-wrap">',
      '    <img class="vh-brand-logo" src="/logo-branco-peres.png" alt="Branco Peres" onerror="this.src=\'/icons/logo.png\';this.onerror=null">',
      '    <span id="vh-modo-badge" class="vh-badge-live"><span class="vh-dot"></span><span id="vh-modo-txt">AO VIVO · SGPA</span></span>',
      '    <span id="vh-db-sync-pill" class="vh-db-pill local" title="Status de persistência de ciclos, paradas e passos no banco de dados">💾 Local</span>',
      '    <span id="vh-clock-pill" class="vh-clock-pill" title="Horário de Brasília (Usina Branco Peres) e status da telemetria">🕒 --:--</span>',
      '    <div>',
      '      <h1 class="vh-title">🧪 Monitoramento Transporte Vinhaça</h1>',
      '      <p class="vh-sub" id="vh-sync-sub">Usina (Fundo 25 · Oficina 986 · Lavador 929 · Posto 901/906) ↔ Base 14 ↔ Rodovia ↔ Roça</p>',
      '    </div>',
      '  </div>',
      '  <div class="vh-controls">',
      '    <button type="button" id="vh-btn-relatorio-pdf" class="vh-btn vh-btn-pdf" title="Exportar Relatório Executivo de Supervisão em PDF com logotipo Branco Peres">📄 Relatório PDF</button>',
      '    <button type="button" id="vh-btn-real" class="vh-btn ativo">📡 Telemetria Real</button>',
      '    <button type="button" id="vh-btn-refresh" class="vh-btn" title="Buscar leitura ao vivo do SGPA agora">🔄 Atualizar</button>',
      '    <button type="button" id="vh-btn-sim" class="vh-btn">🎮 Simular 3D</button>',
      '    <button type="button" id="vh-btn-vel" class="vh-btn hide">⏩ 20x</button>',
      '    <button type="button" id="vh-btn-cockpit" class="vh-btn ativo" title="Exibir ou ocultar o Cockpit de Telemetria Avançada 3D">📊 Cockpit</button>',
      '    <button type="button" id="vh-btn-amb" class="vh-btn" title="Alternar iluminação 3D (Automático Brasília / Dia / Entardecer / Noite)">☀️ Auto</button>',
      '    <button type="button" id="vh-btn-tv" class="vh-btn" title="Otimizar layout para Televisão / Videowall">📺 Modo TV</button>',
      '    <button type="button" id="vh-btn-fs" class="vh-btn" title="Alternar tela cheia">⛶ Tela Cheia</button>',
      (modoPaginaDedicada ? '' : '    <button type="button" id="vh-btn-fechar" class="vh-btn vh-btn-close" aria-label="Fechar">✕ Fechar</button>'),
      '  </div>',
      '</header>',
      '<div class="vh-kpis" id="vh-kpis"></div>',
      '<div class="vh-body">',
      '  <div class="vh-filter-pill">',
      '    <span>🎯 Filtro estrito: <b>Caminhões [Transporte de Vinhaça]</b> · <b>Tratores [32268, 32270, 32271]</b></span>',
      '    <span id="vh-tratores-detectados">Tratores online: —</span>',
      '  </div>',
      '  <section class="vh-adv-telemetry" id="vh-adv-telemetry" aria-label="Telemetria avançada em tempo real da operação de vinhaça"></section>',
      '  <div class="vh-loading-popups" id="vh-loading-popups"></div>',
      '  <!-- FAIXA 1: COMPLEXO INDUSTRIAL USINA (FUNDO 25) · PÁTIO + OFICINA 986 + LAVADOR 929 + POSTO 901/906 -->',
      '  <div class="vh-usina-complex hide" id="vh-usina-complex">',
      '    <section class="vh-usina-panel station-minimizada" id="vh-usina-panel">',
      '      <div class="vh-rain-layer" aria-hidden="true"></div>',
      '      <div class="vh-rain-layer fast" aria-hidden="true"></div>',
      '      <div class="vh-zone-header">',
      '        <span class="vh-zone-title">🏭 Usina de Cana-de-Açúcar — Açúcar &amp; Álcool (Fundo 25)</span>',
      '        <span class="vh-station-header-right"><span class="vh-zone-badge usina" id="vh-usina-status-badge">MOAGEM ATIVA</span><button type="button" class="vh-station-min-btn hide" id="vh-usina-min-btn" data-station-min="usina" title="Minimizar Usina para o dock flutuante" aria-label="Minimizar Usina">—</button></span>',
      '      </div>',
      '      <div class="vh-usina-grid">',
      '        <div class="vh-usina-visual">',
      '          <div class="vh-diorama-stage vh-stage-usina">',
      '            <span class="vh-steam s1" aria-hidden="true"></span>',
      '            <span class="vh-steam s2" aria-hidden="true"></span>',
      '            <span class="vh-steam s3" aria-hidden="true"></span>',
      '            <span class="vh-furnace-glow" aria-hidden="true"></span>',
      '            <img class="vh-usina-img" src="assets/vinhaca/usina-acucar-etanol.webp" alt="Usina de Açúcar e Álcool 3D">',
      '          </div>',
      '          <div class="vh-usina-prod-chips">',
      '            <span class="vh-tag destaque">🍬 Açúcar</span>',
      '            <span class="vh-tag trator">⚗️ Etanol / Álcool</span>',
      '            <span class="vh-tag alerta">🧪 Vinhaça</span>',
      '          </div>',
      '        </div>',
      '        <div class="vh-usina-yard">',
      '          <div class="vh-wait-head"><span>🚛 Pátio da Usina (Chuva · Ag. Sequência · Pátio 995)</span><span id="vh-usina-count">0</span></div>',
      '          <div class="vh-usina-trucks" id="vh-usina-trucks"></div>',
      '        </div>',
      '      </div>',
      '    </section>',
      '    <div class="vh-usina-stations-grid hide" id="vh-usina-stations-grid">',
      '      <section class="vh-oficina-panel station-minimizada" id="vh-oficina-panel">',
      '        <div class="vh-zone-header">',
      '          <span class="vh-zone-title">🔧 Oficina Mecânica da Usina (986 · 903 · 938)</span>',
      '          <span class="vh-station-header-right"><span class="vh-zone-badge" id="vh-oficina-badge">BAIA LIVRE</span><button type="button" class="vh-station-min-btn hide" id="vh-oficina-min-btn" data-station-min="oficina" title="Minimizar para o dock flutuante" aria-label="Minimizar Oficina">—</button></span>',
      '        </div>',
      '        <div id="vh-oficina-hud-slot"></div>',
      '        <div class="vh-station-scene vh-oficina-scene">',
      '          <div class="vh-diorama-stage vh-stage-oficina">',
      '            <img class="vh-station-img" src="assets/vinhaca/oficina-usina.webp" alt="Oficina Mecânica da Usina 3D">',
      '            <div class="vh-diorama-overlay" id="vh-oficina-truck-container"></div>',
      '          </div>',
      '        </div>',
      '        <div>',
      '          <div class="vh-wait-head" style="margin-bottom:5px;"><span>🔧 Em Manutenção na Oficina</span><span id="vh-oficina-count">0</span></div>',
      '          <div class="vh-station-log" id="vh-oficina-list"></div>',
      '        </div>',
      '      </section>',
      '      <section class="vh-lavador-panel station-minimizada" id="vh-lavador-panel">',
      '        <div class="vh-zone-header">',
      '          <span class="vh-zone-title">🚿 Lavador da Usina (929)</span>',
      '          <span class="vh-station-header-right"><span class="vh-zone-badge" id="vh-lavador-badge">BAIA LIVRE</span><button type="button" class="vh-station-min-btn hide" id="vh-lavador-min-btn" data-station-min="lavador" title="Minimizar para o dock flutuante" aria-label="Minimizar Lavador">—</button></span>',
      '        </div>',
      '        <div id="vh-lavador-hud-slot"></div>',
      '        <div class="vh-station-scene vh-lavador-scene">',
      '          <div class="vh-diorama-stage vh-stage-lavador">',
      '            <img class="vh-station-img" src="assets/vinhaca/lavador-usina.webp" alt="Lavador de Caminhões da Usina 3D">',
      '            <div class="vh-diorama-overlay" id="vh-lavador-truck-container"></div>',
      '          </div>',
      '        </div>',
      '        <div>',
      '          <div class="vh-wait-head" style="margin-bottom:5px;"><span>📋 Passaram no Lavador (929) no Turno</span><span id="vh-lavador-log-count">0</span></div>',
      '          <div class="vh-station-log" id="vh-lavador-log"></div>',
      '        </div>',
      '      </section>',
      '      <section class="vh-posto-panel station-minimizada" id="vh-posto-panel">',
      '        <div class="vh-zone-header">',
      '          <span class="vh-zone-title">⛽ Posto de Combustível &amp; Lubrificação (901 / 906)</span>',
      '          <span class="vh-station-header-right"><span class="vh-zone-badge" id="vh-posto-badge">BAIA LIVRE</span><button type="button" class="vh-station-min-btn hide" id="vh-posto-min-btn" data-station-min="posto" title="Minimizar para o dock flutuante" aria-label="Minimizar Posto">—</button></span>',
      '        </div>',
      '        <div id="vh-posto-hud-slot"></div>',
      '        <div class="vh-posto-scene">',
      '          <div class="vh-diorama-stage vh-stage-posto">',
      '            <img class="vh-posto-img" src="assets/vinhaca/posto-combustivel.webp" alt="Posto de Combustível e Lubrificação da Usina 3D">',
      '            <div class="vh-diorama-overlay" id="vh-posto-truck-container"></div>',
      '          </div>',
      '        </div>',
      '        <div>',
      '          <div class="vh-wait-head" style="margin-bottom:5px;"><span>📋 Passaram no Posto (901 / 906) no Turno</span><span id="vh-posto-log-count">0</span></div>',
      '          <div class="vh-posto-log" id="vh-posto-log"></div>',
      '        </div>',
      '      </section>',
      '    </div>',
      '  </div>',
      '  <!-- FAIXA DINÂMICA OCULTA: CIDADE · OFICINA EXTERNA / TERCEIROS (948) — APARECE AUTOMATICAMENTE QUANDO HOUVER APONTAMENTO -->',
      '  <section class="vh-cidade-panel hide" id="vh-cidade-panel" aria-live="polite">',
      '    <div class="vh-zone-header">',
      '      <span class="vh-zone-title">🏙️ Cidade — Oficina Externa / Terceiros (948 · Fora da Usina)</span>',
      '      <span class="vh-zone-badge cidade" id="vh-cidade-badge">MANUTENÇÃO EXTERNA ATIVA</span>',
      '    </div>',
      '    <div class="vh-cidade-grid">',
      '      <div class="vh-cidade-scene">',
      '        <div class="vh-diorama-stage vh-stage-cidade">',
      '          <span class="vh-city-lamp l1" aria-hidden="true"></span>',
      '          <span class="vh-city-lamp l2" aria-hidden="true"></span>',
      '          <span class="vh-city-lamp l3" aria-hidden="true"></span>',
      '          <img class="vh-cidade-img" src="assets/vinhaca/oficina-externa-cidade.webp" alt="Cidade e Oficina Externa de Terceiros 3D">',
      '          <div class="vh-diorama-overlay" id="vh-cidade-truck-container"></div>',
      '        </div>',
      '      </div>',
      '      <div class="vh-cidade-yard">',
      '        <div class="vh-wait-head"><span>🏙️ Equipamentos em Oficina de Terceiro na Cidade (948)</span><span id="vh-cidade-count">0</span></div>',
      '        <div class="vh-cidade-cards" id="vh-cidade-cards"></div>',
      '      </div>',
      '    </div>',
      '  </section>',
      '  <!-- FAIXA 2: CIRCUITO PRODUTIVO 3D (ROÇA / TRATORES [ESQUERDA] ↔ RODOVIA ↔ BASE FUNDO 14 [DIREITA]) -->',
      '  <div class="vh-world">',
      '    <aside class="vh-zone-roca" id="vh-zone-roca">',
      '      <div class="vh-rain-layer" aria-hidden="true"></div>',
      '      <div class="vh-rain-layer fast" aria-hidden="true"></div>',
      '      <div class="vh-zone-header">',
      '        <span class="vh-zone-title">🌾 Roça · Tratores (32268 · 32270 · 32271)</span>',
      '        <span class="vh-zone-badge roca" id="vh-roca-status-badge">CAMPO</span>',
      '      </div>',
      '      <div class="vh-unload-stage" id="vh-unload-stage">',
      '        <div class="vh-roca-backdrop" aria-hidden="true"></div>',
      '        <div class="vh-roca-ground-track" aria-hidden="true"></div>',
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
      '    <div class="vh-highway">',
      '      <div class="vh-lane ida" id="vh-lane-ida">',
      '        <div class="vh-scene-backdrop" aria-hidden="true"></div>',
      '        <div class="vh-atmo-glare" aria-hidden="true"></div>',
      '        <div class="vh-cane-horizon" aria-hidden="true"></div>',
      '        <span class="vh-lane-label">◀━━━ Ida Carregado (60 m³) para a Roça (Base Fundo 14 ━━━ Roça)</span>',
      '        <div class="vh-road-bed"><div class="vh-asphalt-sheen" aria-hidden="true"></div><div class="vh-dashes"></div><div class="vh-road-studs" aria-hidden="true"></div><div class="vh-km-markers" aria-hidden="true"><span>KM 15 · Roça</span><span>KM 10</span><span>KM 5</span><span>KM 0 · Base 14</span></div></div>',
      '        <div id="vh-trucks-ida"></div>',
      '      </div>',
      '      <div class="vh-lane volta" id="vh-lane-volta">',
      '        <div class="vh-scene-backdrop" aria-hidden="true"></div>',
      '        <div class="vh-atmo-glare" aria-hidden="true"></div>',
      '        <div class="vh-cane-horizon" aria-hidden="true"></div>',
      '        <span class="vh-lane-label">Volta Vazio para Base Fundo 14 ━━━▶</span>',
      '        <div class="vh-road-bed"><div class="vh-asphalt-sheen" aria-hidden="true"></div><div class="vh-dashes"></div><div class="vh-road-studs" aria-hidden="true"></div><div class="vh-km-markers" aria-hidden="true"><span>KM 15 · Roça</span><span>KM 10</span><span>KM 5</span><span>KM 0 · Base 14</span></div></div>',
      '        <div id="vh-trucks-volta"></div>',
      '      </div>',
      '    </div>',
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
      '          <div class="vh-diorama-stage vh-stage-base14">',
      '            <img class="vh-base-building" src="assets/vinhaca/base-fundo14.webp" alt="Estação Real de Carregamento Base Fundo 14">',
      '            <div class="vh-diorama-overlay" id="vh-bay-truck-container"></div>',
      '          </div>',
      '        </div>',
      '      </div>',
      '      <div class="vh-wait-yard" id="vh-wait-carreg-yard">',
      '        <div class="vh-wait-head"><span>⏳ Aguarde de Carregamento</span><span id="vh-wait-carreg-count">0</span></div>',
      '        <div class="vh-wait-list" id="vh-wait-carreg-list"></div>',
      '      </div>',
      '    </aside>',
      '  </div>',
      '  <!-- FAIXA 2.5: COCKPIT DE TELEMETRIA AVANÇADA EM TEMPO REAL (MODO SIMULAÇÃO / SGPA REAL) -->',
      '  <section class="vh-cockpit-panel" id="vh-cockpit-panel" aria-label="Cockpit de Telemetria Avançada do Veículo Selecionado"></section>',
      '  <!-- FAIXA 2.8: BARRA DE SUPERVISÃO POR TURNO (T1/T2/T3) E MÉDIAS LÍQUIDAS -->',
      '  <section class="vh-supervisao-bar" id="vh-supervisao-bar" aria-label="Supervisão por Turno e Médias de Viagem">',
      '    <div class="vh-sup-controls">',
      '      <span class="vh-sup-label">📊 Supervisão por Turno</span>',
      '      <input type="date" id="vh-sup-data" class="vh-sup-date" value="' + esc(vhSupervisaoData) + '" aria-label="Data operacional">',
      '      <div class="vh-sup-pills" role="group" aria-label="Filtro de Turno">',
      '        <button type="button" class="vh-sup-pill ativo" data-sup-turno="ao_vivo">⚡ Ao Vivo</button>',
      '        <button type="button" class="vh-sup-pill" data-sup-turno="T1">T1 (07h–15h)</button>',
      '        <button type="button" class="vh-sup-pill" data-sup-turno="T2">T2 (15h–23h)</button>',
      '        <button type="button" class="vh-sup-pill" data-sup-turno="T3">T3 (23h–07h)</button>',
      '        <button type="button" class="vh-sup-pill" data-sup-turno="dia">📅 Dia Completo</button>',
      '      </div>',
      '      <button type="button" class="vh-btn vh-btn-pdf sm" id="vh-btn-abrir-pdf-bar">📄 Exportar PDF</button>',
      '    </div>',
      '    <div class="vh-turno-resumo-grid" id="vh-turno-resumo-grid"></div>',
      '  </section>',
      '  <div class="vh-grid-bottom" id="vh-grid-bottom">',
      '    <section class="vh-card" id="vh-card-ativos">',
      '      <h3><span>🚛 Frota Transporte de Vinhaça em Ciclo</span><span class="vh-card-head-actions"><span id="vh-ativos-count">0</span><button type="button" class="vh-card-min-btn" id="vh-btn-min-ativos" data-toggle-ativos="1" title="Minimizar ou expandir tabela de Frota em Ciclo">— Minimizar</button></span></h3>',
      '      <div class="vh-table-wrap" id="vh-tabela-ativos"></div>',
      '    </section>',
      '    <section class="vh-card" id="vh-card-hist">',
      '      <h3><span>🏁 Ciclos Fechados no Turno (Líquido s/ Paradas)</span><span class="vh-card-head-actions"><span id="vh-hist-count">0</span><button type="button" class="vh-card-min-btn" id="vh-btn-min-hist" data-toggle-hist="1" title="Minimizar ou expandir tabela de Ciclos Fechados">— Minimizar</button></span></h3>',
      '      <div class="vh-table-wrap" id="vh-tabela-hist"></div>',
      '    </section>',
      '  </div>',
      '  <!-- FAIXA 3: VIAGENS INCOMPLETAS POR TURNO & ANÁLISE DE PARADAS POR FUNDO -->',
      '  <div class="vh-supervisao-panel" id="vh-supervisao-panel">',
      '    <section class="vh-card" id="vh-card-incompletos">',
      '      <h3><span>⏳ Viagens Incompletas nos Turnos</span><span class="vh-card-head-actions"><span id="vh-incompletos-count">0</span></span></h3>',
      '      <div class="vh-table-wrap" id="vh-tabela-incompletos"></div>',
      '    </section>',
      '    <section class="vh-card" id="vh-card-paradas-analise">',
      '      <h3><span>📍 Paradas por Motivo e por Fundo / Local (Descontadas do Ciclo)</span><span class="vh-card-head-actions"><span id="vh-paradas-total-badge">0m</span></span></h3>',
      '      <div class="vh-table-wrap" id="vh-tabela-paradas-analise"></div>',
      '    </section>',
      '  </div>',
      '</div>',
      '<!-- MODAL DE PASSOS CRONOLÓGICOS DA TELEMETRIA REAL -->',
      '<div class="vh-modal-backdrop hide" id="vh-modal-passos" role="dialog" aria-modal="true" aria-label="Passos Cronológicos da Viagem">',
      '  <div class="vh-modal-box">',
      '    <div class="vh-modal-head">',
      '      <h3 id="vh-modal-passos-titulo">🧭 Passo a Passo da Telemetria</h3>',
      '      <button type="button" class="vh-btn vh-btn-close" data-close-modal="vh-modal-passos">✕ Fechar</button>',
      '    </div>',
      '    <div class="vh-modal-body" id="vh-modal-passos-body"></div>',
      '  </div>',
      '</div>',
      '<!-- MODAL DE EXPORTAÇÃO DO RELATÓRIO EXECUTIVO PDF -->',
      '<div class="vh-modal-backdrop hide" id="vh-modal-relatorio" role="dialog" aria-modal="true" aria-label="Exportar Relatório Executivo PDF">',
      '  <div class="vh-modal-box vh-modal-pdf">',
      '    <div class="vh-modal-head">',
      '      <div class="vh-modal-brand"><img src="/logo-branco-peres.png" alt="Branco Peres" onerror="this.src=\'/icons/logo.png\';this.onerror=null"><div><h3>📄 Relatório Executivo de Supervisão — Vinhaça</h3><small>Branco Peres Agronegócio · PDF Corporativo com Médias por Turno, Viagens Incompletas e Paradas c/ Fundo</small></div></div>',
      '      <button type="button" class="vh-btn vh-btn-close" data-close-modal="vh-modal-relatorio">✕ Fechar</button>',
      '    </div>',
      '    <div class="vh-modal-body">',
      '      <div class="vh-pdf-form-grid">',
      '        <label><span>Data Inicial</span><input type="date" id="vh-pdf-data-ini" value="' + esc(vhSupervisaoData) + '"></label>',
      '        <label><span>Data Final</span><input type="date" id="vh-pdf-data-fim" value="' + esc(vhSupervisaoData) + '"></label>',
      '        <label><span>Turno</span><select id="vh-pdf-turno"><option value="todos">Todos os Turnos (T1 / T2 / T3)</option><option value="T1">Turno 1 (07h–15h)</option><option value="T2">Turno 2 (15h–23h)</option><option value="T3">Turno 3 (23h–07h)</option></select></label>',
      '        <label class="vh-pdf-check"><input type="checkbox" id="vh-pdf-incluir-passos" checked><span>Incluir auditoria passo a passo (cada etapa/parada)</span></label>',
      '      </div>',
      '      <div class="vh-pdf-preview" id="vh-pdf-preview">Carregando prévia executiva...</div>',
      '      <div class="vh-pdf-actions">',
      '        <button type="button" class="vh-btn vh-btn-pdf" id="vh-btn-gerar-pdf-confirm">📥 Baixar PDF Corporativo</button>',
      '        <button type="button" class="vh-btn" id="vh-btn-imprimir-rel">🖨️ Imprimir Prévia</button>',
      '      </div>',
      '    </div>',
      '  </div>',
      '</div>',
      '<!-- DOCK FLUTUANTE AUTOMATIZADO: Usina (25), Oficina (986), Lavador (929) e Posto (901/906) minimizados até houver apontamento -->',
      '<div class="vh-floating-dock" id="vh-floating-dock" role="region" aria-label="Estações da Usina minimizadas (modo automatizado)">',
      '  <span class="vh-dock-auto-tag" title="Modo automatizado: abre sozinho quando houver caminhão apontado">AUTO</span>',
      '  <button type="button" class="vh-dock-pill usina" id="vh-dock-usina" data-station-toggle="usina" title="Usina (Fundo 25) — abre automaticamente quando houver caminhão no pátio da Usina. Clique para abrir manualmente.">',
      '    <span class="vh-dock-dot" aria-hidden="true"></span>',
      '    <span class="vh-dock-ico" aria-hidden="true">🏭</span>',
      '    <span class="vh-dock-info"><b>Usina 25</b><small id="vh-dock-usina-sub">Livre</small></span>',
      '  </button>',
      '  <button type="button" class="vh-dock-pill oficina" id="vh-dock-oficina" data-station-toggle="oficina" title="Oficina Mecânica (986) — abre automaticamente ao apontar manutenção na Usina. Clique para abrir manualmente.">',
      '    <span class="vh-dock-dot" aria-hidden="true"></span>',
      '    <span class="vh-dock-ico" aria-hidden="true">🔧</span>',
      '    <span class="vh-dock-info"><b>Oficina 986</b><small id="vh-dock-oficina-sub">Livre</small></span>',
      '  </button>',
      '  <button type="button" class="vh-dock-pill lavador" id="vh-dock-lavador" data-station-toggle="lavador" title="Lavador da Usina (929) — abre automaticamente ao apontar lavagem. Clique para abrir manualmente.">',
      '    <span class="vh-dock-dot" aria-hidden="true"></span>',
      '    <span class="vh-dock-ico" aria-hidden="true">🚿</span>',
      '    <span class="vh-dock-info"><b>Lavador 929</b><small id="vh-dock-lavador-sub">Livre</small></span>',
      '  </button>',
      '  <button type="button" class="vh-dock-pill posto" id="vh-dock-posto" data-station-toggle="posto" title="Posto de Combustível & Lubrificação (901/906) — abre automaticamente ao apontar abastecimento. Clique para abrir manualmente.">',
      '    <span class="vh-dock-dot" aria-hidden="true"></span>',
      '    <span class="vh-dock-ico" aria-hidden="true">⛽</span>',
      '    <span class="vh-dock-info"><b>Posto 901/906</b><small id="vh-dock-posto-sub">Livre</small></span>',
      '  </button>',
      '</div>'
    ].join('');

    document.body.appendChild(div);
    overlayEl = div;

    div.addEventListener('change', function (ev) {
      if (!ev.target || !ev.target.id) return;
      if (ev.target.id === 'vh-sup-data') {
        vhSupervisaoData = ev.target.value || vhSupervisaoData;
        atualizarRelatorioSupervisaoTela(true);
      } else if (ev.target.id === 'vh-pdf-data-ini' || ev.target.id === 'vh-pdf-data-fim' || ev.target.id === 'vh-pdf-turno' || ev.target.id === 'vh-pdf-incluir-passos') {
        atualizarPreviaPdfModal();
      }
    });

    // Delegação única para dock automatizado, cockpit 3D, minimizar tabelas e foco no mapa sem recriar listeners a cada 1s
    div.addEventListener('click', function (ev) {
      if (!ev.target || typeof ev.target.closest !== 'function') return;
      var btnFocusMap = ev.target.closest('[data-focus-map]');
      if (btnFocusMap) {
        if (!modoSimulacao) {
          focarNoMapa(btnFocusMap.getAttribute('data-focus-map'));
        }
        return;
      }
      var btnCockpitToggle = ev.target.closest('[data-cockpit-toggle]');
      if (btnCockpitToggle) {
        cockpitAberto = !cockpitAberto;
        var bTop = overlayEl.querySelector('#vh-btn-cockpit');
        if (bTop) bTop.classList.toggle('ativo', cockpitAberto);
        renderizar();
        return;
      }
      var btnCockpitSel = ev.target.closest('[data-cockpit-select]');
      if (btnCockpitSel) {
        focoTelemetriaNum = String(btnCockpitSel.getAttribute('data-cockpit-select') || '');
        cockpitAberto = true;
        var bTopSel = overlayEl.querySelector('#vh-btn-cockpit');
        if (bTopSel) bTopSel.classList.add('ativo');
        renderizar();
        return;
      }
      var btnAtivosToggle = ev.target.closest('[data-toggle-ativos]');
      if (btnAtivosToggle) {
        tabelaAtivosMinimizada = !tabelaAtivosMinimizada;
        renderizar();
        return;
      }
      var btnHistToggle = ev.target.closest('[data-toggle-hist]');
      if (btnHistToggle) {
        tabelaHistMinimizada = !tabelaHistMinimizada;
        renderizar();
        return;
      }
      var btnToggle = ev.target.closest('[data-station-toggle]');
      if (btnToggle) {
        var stKey = btnToggle.getAttribute('data-station-toggle');
        if (stKey && Object.prototype.hasOwnProperty.call(estacoesExpandidasManual, stKey)) {
          estacoesExpandidasManual[stKey] = true;
          renderizar();
          var alvoScroll = stKey === 'usina'
            ? overlayEl.querySelector('#vh-usina-panel')
            : overlayEl.querySelector('#vh-usina-stations-grid');
          if (alvoScroll && typeof alvoScroll.scrollIntoView === 'function') {
            alvoScroll.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }
        return;
      }
      var btnMin = ev.target.closest('[data-station-min]');
      if (btnMin) {
        var minKey = btnMin.getAttribute('data-station-min');
        if (minKey && Object.prototype.hasOwnProperty.call(estacoesExpandidasManual, minKey)) {
          estacoesExpandidasManual[minKey] = false;
          renderizar();
        }
        return;
      }
      var btnCloseModal = ev.target.closest('[data-close-modal]');
      if (btnCloseModal) {
        var mId = btnCloseModal.getAttribute('data-close-modal');
        var mEl = mId ? overlayEl.querySelector('#' + mId) : null;
        if (mEl) mEl.classList.add('hide');
        return;
      }
      var btnVerPassos = ev.target.closest('[data-ver-passos]');
      if (btnVerPassos) {
        abrirModalPassos(btnVerPassos.getAttribute('data-ver-passos'), btnVerPassos.getAttribute('data-frota-label') || '');
        return;
      }
      var btnSupTurno = ev.target.closest('[data-sup-turno]');
      if (btnSupTurno) {
        vhSupervisaoFiltroTurno = btnSupTurno.getAttribute('data-sup-turno') || 'ao_vivo';
        overlayEl.querySelectorAll('[data-sup-turno]').forEach(function (b) {
          b.classList.toggle('ativo', b.getAttribute('data-sup-turno') === vhSupervisaoFiltroTurno);
        });
        atualizarRelatorioSupervisaoTela(true);
        return;
      }
      if (ev.target.closest('#vh-btn-relatorio-pdf') || ev.target.closest('#vh-btn-abrir-pdf-bar')) {
        abrirModalRelatorioPdf();
        return;
      }
      if (ev.target.closest('#vh-btn-gerar-pdf-confirm')) {
        executarDownloadPdfModal();
        return;
      }
      if (ev.target.closest('#vh-btn-imprimir-rel')) {
        executarImpressaoModal();
        return;
      }
      var alvo = ev.target.closest('[data-eq]');
      if (alvo) {
        var eqAttr = String(alvo.getAttribute('data-eq') || '');
        var numFoco = String(alvo.getAttribute('data-frota-num') || eqAttr).replace(/^SIM-|^TR-/, '');
        if (numFoco) {
          focoTelemetriaNum = numFoco;
          cockpitAberto = true;
          var bTopEq = overlayEl.querySelector('#vh-btn-cockpit');
          if (bTopEq) bTopEq.classList.add('ativo');
          renderizar();
          var cpEl = overlayEl.querySelector('#vh-cockpit-panel');
          if (cpEl && typeof cpEl.scrollIntoView === 'function') {
            cpEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }
      }
    });

    var btnCockpitHeader = div.querySelector('#vh-btn-cockpit');
    if (btnCockpitHeader) {
      btnCockpitHeader.addEventListener('click', function () {
        cockpitAberto = !cockpitAberto;
        btnCockpitHeader.classList.toggle('ativo', cockpitAberto);
        renderizar();
      });
    }

    var btnFechar = div.querySelector('#vh-btn-fechar');
    if (btnFechar) btnFechar.addEventListener('click', fechar);
    div.querySelector('#vh-btn-fs').addEventListener('click', alternarTelaCheia);
    document.addEventListener('fullscreenchange', sincronizarEstadoTelaCheia);
    document.addEventListener('webkitfullscreenchange', sincronizarEstadoTelaCheia);
    sincronizarEstadoTelaCheia();
    div.querySelector('#vh-btn-tv').addEventListener('click', function () {
      modoTv = !modoTv;
      overlayEl.classList.toggle('modo-tv', modoTv);
      div.querySelector('#vh-btn-tv').classList.toggle('ativo', modoTv);
      if (modoTv && !document.fullscreenElement) alternarTelaCheia();
    });
    div.querySelector('#vh-btn-amb').addEventListener('click', function () {
      var ordem = ['auto', 'dia', 'entardecer', 'noite'];
      var idx = ordem.indexOf(modoAmbiente);
      modoAmbiente = ordem[(idx + 1) % ordem.length];
      aplicarAmbienteVisual();
    });
    div.querySelector('#vh-btn-real').addEventListener('click', function () {
      modoSimulacao = false;
      atualizarBotoesModo();
      renderizar();
      if (modoPaginaDedicada) {
        if (canal) try { canal.postMessage({ type: 'pedir-frota' }); } catch (_e) {}
        if (canalLegado) try { canalLegado.postMessage({ type: 'pedir-frota' }); } catch (_e) {}
        buscarTelemetriaSgpaDireta(true);
      }
    });
    var btnRefresh = div.querySelector('#vh-btn-refresh');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', function () {
        modoSimulacao = false;
        atualizarBotoesModo();
        if (canal) try { canal.postMessage({ type: 'pedir-frota' }); } catch (_e) {}
        if (canalLegado) try { canalLegado.postMessage({ type: 'pedir-frota' }); } catch (_e) {}
        buscarTelemetriaSgpaDireta(true);
      });
    }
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

    aplicarAmbienteVisual();
    return overlayEl;
  }

  function atualizarBotoesModo() {
    if (!overlayEl) return;
    var badge = overlayEl.querySelector('#vh-modo-badge');
    var txt = overlayEl.querySelector('#vh-modo-txt');
    var btnReal = overlayEl.querySelector('#vh-btn-real');
    var btnRefresh = overlayEl.querySelector('#vh-btn-refresh');
    var btnSim = overlayEl.querySelector('#vh-btn-sim');
    var btnVel = overlayEl.querySelector('#vh-btn-vel');
    badge.classList.toggle('sim', modoSimulacao);
    txt.textContent = modoSimulacao
      ? 'SIMULAÇÃO 3D'
      : (origemTelemetria === 'sgpa' ? 'AO VIVO · SGPA' : 'AO VIVO · MAPA');
    btnReal.classList.toggle('ativo', !modoSimulacao);
    if (btnRefresh) {
      btnRefresh.classList.toggle('hide', modoSimulacao);
      btnRefresh.textContent = estadoTelemetriaDireta === 'carregando' ? '⏳ Lendo...' : '🔄 Atualizar';
    }
    btnSim.classList.toggle('ativo', modoSimulacao);
    btnVel.classList.toggle('hide', !modoSimulacao);
    btnVel.textContent = '⏩ ' + velocidadeSim + 'x';
    aplicarAmbienteVisual();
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
      historicoLavador: trackerReal.obterHistoricoLavador ? trackerReal.obterHistoricoLavador() : [],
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
      if (canalLegado) {
        try { canalLegado.postMessage({ type: 'focar-mapa', idEquipamento: idEquipamento }); } catch (_err) { /* ignore */ }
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
    if (
      c.fase === F.AGUARDANDO_CARREGAMENTO ||
      c.fase === F.NA_USINA ||
      c.fase === F.POSTO_COMBUSTIVEL ||
      c.fase === F.LAVAGEM ||
      c.fase === F.OFICINA_USINA ||
      c.fase === F.OFICINA_EXTERNA
    ) return 8;
    if (c.fase === F.CARREGANDO) return Math.round(10 + (c.progressoFase || 0.5) * 90);
    if (c.fase === F.IDA_CARREGADO || c.fase === F.AGUARDANDO_DESCARREGAMENTO) return 100;
    if (c.fase === F.DESCARREGANDO) return Math.round(Math.max(8, 100 - (c.progressoFase || 0.5) * 92));
    return 8;
  }

  var DRIVER_SVG = '<svg class="vh-driver-ico" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.2"/><path d="M12 3v6.8"/><path d="m4.5 16.5 5.6-3.3"/><path d="m19.5 16.5-5.6-3.3"/></svg>';

  function renderizarMotoristaPill(operador, compacto) {
    var nome = TrackerMod.formatarNomeMotorista ? TrackerMod.formatarNomeMotorista(operador) : String(operador || '').trim();
    if (!nome) {
      return '<div class="vh-driver-pill vazio' + (compacto ? ' compact' : '') + '">' +
        DRIVER_SVG +
        '<span class="vh-driver-name">Sem motorista logado</span>' +
        '</div>';
    }
    var isOficina = nome === 'Pátio Oficina';
    return '<div class="vh-driver-pill' + (isOficina ? ' oficina' : '') + (compacto ? ' compact' : '') + '" title="Motorista operando agora: ' + esc(nome) + '">' +
      DRIVER_SVG +
      '<span class="vh-driver-label">' + (isOficina ? 'Setor:' : 'Motorista:') + '</span>' +
      '<span class="vh-driver-name">' + esc(nome) + '</span>' +
      '</div>';
  }

  function renderizarAlertaManutencaoTopo(c) {
    if (!c || !c.alertaManutencaoForaUsina) return '';
    var local = c.alertaManutencaoLocal || c.fundoDestino || c.localAtual || c.local || 'Fora da Usina';
    return '<div class="vh-maint-alert-banner" role="alert" title="Equipamento apontou manutenção fora da Usina (' + esc(local) + ')">' +
      '<span class="vh-maint-siren" aria-hidden="true">🚨</span>' +
      '<span class="vh-maint-alert-txt">ALERTA MANUTENÇÃO · FORA DA USINA</span>' +
      '</div>';
  }

  function montarTagsHud(c) {
    var tv = c.temposVivos || c.tempos || {};
    var F = TrackerMod.FASES;
    var tags = [];
    if (c.alertaManutencaoForaUsina) {
      var apM = c.apontamentoParada || {};
      tags.push('<span class="vh-tag manut-alerta">🔧 ' + esc(apM.rotulo || c.operacao || '986 - Equip. Manutenção') + '</span>');
    }
    if (c.alertaVelocidade) {
      tags.push('<span class="vh-tag manut-alerta">⚡ Vel. Limite (' + esc(c.velocidade) + '/' + esc(c.limiteVelocidadeKmh || 44) + ' km/h)</span>');
    }
    if (c.paradaCurtaTransito && (c.fase === F.IDA_CARREGADO || c.fase === F.VOLTA_VAZIO)) {
      tags.push('<span class="vh-tag alerta">🚦 Redução / Cruzamento</span>');
    }
    if (c.fase === F.OFICINA_EXTERNA) {
      tags.push('<span class="vh-tag cidade">🏙️ Oficina Terceiro (948) · ' + esc(TrackerMod.formatarCronometro(tv.oficina_externa || 0)) + '</span>');
      if (c.offline) {
        tags.push('<span class="vh-tag offline">🔌 Off' + (c.atrasoSeg >= 60 ? ' (' + esc(TrackerMod.formatarMin(c.atrasoSeg * 1000)) + ')' : '') + '</span>');
      }
    }
    if (c.fase === F.OFICINA_USINA) {
      var apO = c.apontamentoParada || {};
      tags.push('<span class="vh-tag oficina">🔧 ' + esc(apO.rotulo || c.operacao || 'Manutenção') + ' · ' + esc(TrackerMod.formatarCronometro(tv.oficina_usina || 0)) + '</span>');
      if (c.offline) {
        tags.push('<span class="vh-tag offline">🔌 Off' + (c.atrasoSeg >= 60 ? ' (' + esc(TrackerMod.formatarMin(c.atrasoSeg * 1000)) + ')' : '') + '</span>');
      }
    }
    if (c.fase === F.LAVAGEM) {
      tags.push('<span class="vh-tag lavagem">🚿 Lavando (929) · ' + esc(TrackerMod.formatarCronometro(tv.lavagem || 0)) + (c.alertaLavagem ? ' · ⚠️ >40m' : '') + '</span>');
      if (c.offline) {
        tags.push('<span class="vh-tag offline">🔌 Off' + (c.atrasoSeg >= 60 ? ' (' + esc(TrackerMod.formatarMin(c.atrasoSeg * 1000)) + ')' : '') + '</span>');
      }
    } else if (c.passouLavador) {
      tags.push('<span class="vh-tag lavagem">🚿 Lavou (929 · ' + esc(TrackerMod.formatarMin(c.passouLavador.duracaoMs || tv.lavagem)) + ')</span>');
    }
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
    var emEstacaoFixa = c.fase === F.OFICINA_USINA || c.fase === F.OFICINA_EXTERNA || c.fase === F.LAVAGEM;
    if (c.fundoDestino && !emEstacaoFixa) {
      tags.push('<span class="vh-tag trator">🌾 ' + esc(c.fundoDestino) + '</span>');
    }
    if (c.tratorFrota && !emEstacaoFixa) {
      tags.push('<span class="vh-tag trator">🚜 Trator ' + esc(c.tratorFrota) + '</span>');
    }
    if (tv.volta_vazio > 0) {
      tags.push('<span class="vh-tag">↩ Volta: ' + esc(TrackerMod.formatarMin(tv.volta_vazio)) + '</span>');
    }
    if ((c.fase === F.IDA_CARREGADO || c.fase === F.VOLTA_VAZIO) && typeof c.distanciaBaseKm === 'number' && c.distanciaBaseKm > 0.05) {
      var rumoTxt = c.rumoCardeal ? (' · Rumo ' + c.rumoCardeal) : '';
      tags.push('<span class="vh-tag">📍 ' + esc(c.distanciaBaseKm.toFixed(1)) + ' km Base 14' + esc(rumoTxt) + '</span>');
    }
    if ((c.fase === F.IDA_CARREGADO || c.fase === F.VOLTA_VAZIO) && typeof c.etaMin === 'number') {
      tags.push('<span class="vh-tag destaque">🏁 ETA ' + (c.fase === F.IDA_CARREGADO ? 'Roça' : 'Base 14') + ': ~' + esc(c.etaMin) + ' min</span>');
    }
    return tags.join('');
  }

  function inferirTelemetriaPowertrain(v, ehTrator) {
    var F = TrackerMod.FASES;
    var vel = Math.max(0, Number(v && v.velocidade) || 0);
    var offline = !!(v && v.offline);
    var motorOn = !offline && (v && v.motor !== false);
    var rpmReal = Math.max(0, Number(v && v.rpm) || 0);
    var rpmEstimado = false;
    var rpm = rpmReal;

    if (!motorOn) {
      rpm = 0;
    } else if (rpm < 300) {
      rpmEstimado = true;
      if (ehTrator) {
        rpm = (v.emChuva || v.emManutencao) ? 780 : (vel >= 3 ? Math.min(2100, 1580 + vel * 34) : 1680);
      } else if (v.fase === F.DESCARREGANDO) {
        rpm = 1190;
      } else if (v.fase === F.IDA_CARREGADO && vel >= 5) {
        rpm = Math.min(1850, Math.round(1160 + vel * 11.5));
      } else if (v.fase === F.VOLTA_VAZIO && vel >= 5) {
        rpm = Math.min(1760, Math.round(1080 + vel * 10));
      } else {
        rpm = 650;
      }
    }

    var marcha = 'OFF';
    var regime = 'CHAVE GERAL OFF';
    var cargaPct = 0;
    var vazaoM3h = 0;

    if (ehTrator) {
      var aplicando = motorOn && !v.emChuva && !v.emManutencao && !v.emOficinaExterna && !v.naUsina;
      if (!motorOn) {
        marcha = 'OFF';
        regime = offline ? 'TELEMETRIA OFFLINE' : 'MOTOR DESLIGADO';
        cargaPct = 0;
      } else if (aplicando) {
        marcha = vel >= 4 ? ('F' + Math.min(12, Math.max(5, Math.round(vel + 1))) + ' · TMA') : 'PTO · TMA';
        regime = 'APLICAÇÃO LOCALIZADA';
        cargaPct = vel >= 4 ? 78 : 62;
        vazaoM3h = 54;
      } else {
        marcha = 'N · IDLE';
        regime = v.emChuva ? 'AGUARDO CHUVA (902)' : 'MARCHA LENTA';
        cargaPct = 18;
      }
      var nivelTma = aplicando ? 68 : (v.naUsina || v.emOficinaExterna ? 0 : 42);
      var volTma = Number(((nivelTma / 100) * CAPACIDADE_TMA_M3).toFixed(1));
      return {
        vel: vel,
        limVel: 30,
        rpm: rpm,
        maxRpm: 2200,
        rpmEstimado: rpmEstimado,
        motorOn: motorOn,
        marcha: marcha,
        regime: regime,
        cargaPct: cargaPct,
        nivelPct: nivelTma,
        volTotalM3: volTma,
        capTotalM3: CAPACIDADE_TMA_M3,
        t1M3: volTma,
        t2M3: 0,
        pesoCargaTon: Number((volTma * 1.03).toFixed(1)),
        vazaoM3h: vazaoM3h
      };
    }

    var nivel = calcularNivelTanque(v);
    var volM3 = Number(((nivel / 100) * CAPACIDADE_RODOTREM_M3).toFixed(1));
    var t1 = Number(Math.min(30, volM3 * 0.5).toFixed(1));
    var t2 = Number(Math.max(0, volM3 - t1).toFixed(1));

    if (!motorOn) {
      marcha = 'OFF';
      regime = offline ? 'CHAVE GERAL / OFFLINE' : 'MOTOR DESLIGADO';
      cargaPct = 0;
    } else if (v.fase === F.CARREGANDO) {
      marcha = 'N · FREIO ESTAC.';
      regime = 'ENCHIMENTO BASE 14';
      cargaPct = 22;
      vazaoM3h = 165;
    } else if (v.fase === F.DESCARREGANDO) {
      marcha = 'PTO · BOMBA';
      regime = 'RECALQUE PARA TMA';
      cargaPct = 64;
      vazaoM3h = 195;
    } else if (vel >= 5) {
      var gNum = Math.min(12, Math.max(4, Math.round(3 + (vel / 42) * 9)));
      marcha = gNum + 'ª OPTICRUISE';
      regime = v.fase === F.IDA_CARREGADO ? 'CRUZEIRO CARREGADO' : 'RETORNO VAZIO';
      cargaPct = Math.min(98, Math.round((v.fase === F.IDA_CARREGADO ? 56 : 34) + (vel / 45) * 36));
    } else if (v.paradaCurtaTransito) {
      marcha = 'D1 · FREIO';
      regime = 'REDUÇÃO / CRUZAMENTO';
      cargaPct = 24;
    } else {
      marcha = 'N · IDLE';
      regime = 'MARCHA LENTA';
      cargaPct = 16;
    }

    return {
      vel: vel,
      limVel: Number(v.limiteVelocidadeKmh) || 44,
      rpm: rpm,
      maxRpm: 2200,
      rpmEstimado: rpmEstimado,
      motorOn: motorOn,
      marcha: marcha,
      regime: regime,
      cargaPct: cargaPct,
      nivelPct: nivel,
      volTotalM3: volM3,
      capTotalM3: CAPACIDADE_RODOTREM_M3,
      t1M3: t1,
      t2M3: t2,
      pesoCargaTon: Number((volM3 * 1.03).toFixed(1)),
      vazaoM3h: vazaoM3h
    };
  }

  function montarArcoSvgGauge(pct, limPct, corArco, valorTxt, unidTxt, rotuloTopo, subTxt, alertaAtivo) {
    var p = Math.max(0, Math.min(1, Number(pct) || 0));
    var lp = Math.max(0, Math.min(1, Number(limPct) || 0.8));
    var r = 46;
    var compArco = Math.PI * r; // ~144.51
    var dashVal = (p * compArco).toFixed(1);
    var angLim = Math.PI * (1 - lp);
    var lx1 = (64 + (r - 6) * Math.cos(angLim)).toFixed(1);
    var ly1 = (62 - (r - 6) * Math.sin(angLim)).toFixed(1);
    var lx2 = (64 + (r + 5) * Math.cos(angLim)).toFixed(1);
    var ly2 = (62 - (r + 5) * Math.sin(angLim)).toFixed(1);
    var angNeedle = (-90 + p * 180).toFixed(1);
    return [
      '<div class="vh-gauge-card' + (alertaAtivo ? ' alerta' : '') + '">',
      '  <div class="vh-gauge-head"><span>' + esc(rotuloTopo) + '</span><b>' + esc(subTxt) + '</b></div>',
      '  <div class="vh-gauge-svg-wrap">',
      '    <svg class="vh-gauge-svg" viewBox="0 0 128 76" aria-hidden="true">',
      '      <path d="M 18 62 A 46 46 0 0 1 110 62" fill="none" stroke="rgba(30,41,59,0.95)" stroke-width="9" stroke-linecap="round"/>',
      '      <path d="M 18 62 A 46 46 0 0 1 110 62" fill="none" stroke="' + corArco + '" stroke-width="9" stroke-linecap="round" stroke-dasharray="' + dashVal + ' 200"/>',
      '      <line x1="' + lx1 + '" y1="' + ly1 + '" x2="' + lx2 + '" y2="' + ly2 + '" stroke="#ef4444" stroke-width="2.4" stroke-linecap="round"/>',
      '      <g transform="translate(64,62) rotate(' + angNeedle + ')">',
      '        <line x1="0" y1="2" x2="0" y2="-38" stroke="#f8fafc" stroke-width="2.2" stroke-linecap="round"/>',
      '        <circle cx="0" cy="0" r="4" fill="' + corArco + '" stroke="#0f172a" stroke-width="1.5"/>',
      '      </g>',
      '    </svg>',
      '    <div class="vh-gauge-readout"><strong>' + esc(valorTxt) + '</strong><small>' + esc(unidTxt) + '</small></div>',
      '  </div>',
      '</div>'
    ].join('');
  }

  function renderizarTelemetriaAvancada(ativos, tratoresLista, historico) {
    if (!overlayEl) return;
    var advEl = overlayEl.querySelector('#vh-adv-telemetry');
    var cpEl = overlayEl.querySelector('#vh-cockpit-panel');
    var F = TrackerMod.FASES;

    var onlineCaminhoes = ativos.filter(function (c) { return !c.offline; });
    var emRota = ativos.filter(function (c) { return c.fase === F.IDA_CARREGADO || c.fase === F.VOLTA_VAZIO; });
    var velSoma = 0;
    var velPico = 0;
    var rpmSoma = 0;
    var rpmCount = 0;
    var pingSoma = 0;
    var volEmTransitoM3 = 0;

    ativos.forEach(function (c) {
      var niv = calcularNivelTanque(c);
      if (niv > 12) volEmTransitoM3 += (niv / 100) * CAPACIDADE_RODOTREM_M3;
      if (!c.offline) pingSoma += Math.min(300, Number(c.atrasoSeg) || 0);
      var pt = inferirTelemetriaPowertrain(c, false);
      if (pt.motorOn && pt.rpm > 0) {
        rpmSoma += pt.rpm;
        rpmCount += 1;
      }
    });
    emRota.forEach(function (c) {
      var v = Number(c.velocidade) || 0;
      velSoma += v;
      if (v > velPico) velPico = v;
    });

    var velMediaRota = emRota.length ? Math.round(velSoma / emRota.length) : 0;
    var rpmMedioFrota = rpmCount ? Math.round(rpmSoma / rpmCount) : 0;
    var pingMedioSeg = onlineCaminhoes.length ? Math.round(pingSoma / onlineCaminhoes.length) : 0;
    var volAplicadoTurnoM3 = historico.length * CAPACIDADE_RODOTREM_M3;
    var somaLiquidoMs = 0;
    var somaBrutoMs = 0;
    historico.forEach(function (h) {
      var liq = typeof h.totalLiquidoMs === 'number' ? h.totalLiquidoMs : (Number(h.totalMs) || 0);
      var par = Number(h.totalParadasMs) || 0;
      somaLiquidoMs += liq;
      somaBrutoMs += (typeof h.totalBrutoMs === 'number' ? h.totalBrutoMs : (liq + par));
    });
    var eficLiquidaPct = somaBrutoMs > 0 ? Math.round((somaLiquidoMs / somaBrutoMs) * 100) : 100;
    var vazaoTurnoM3h = somaBrutoMs > 60000
      ? Math.round((volAplicadoTurnoM3 / (somaBrutoMs / 3600000)) * Math.max(1, Math.min(4, emRota.length || 1)))
      : (ativos.some(function (c) { return c.fase === F.DESCARREGANDO; }) ? 195 : (emRota.length * 60));

    // Escolha automática inteligente do veículo em foco no Cockpit se nenhum estiver travado
    var todosSelecionaveis = [];
    ativos.forEach(function (c) { todosSelecionaveis.push({ tipo: 'caminhao', num: String(c.numero), obj: c }); });
    tratoresLista.forEach(function (t) { todosSelecionaveis.push({ tipo: 'trator', num: String(t.numero), obj: t }); });

    var itemFoco = null;
    if (focoTelemetriaNum) {
      itemFoco = todosSelecionaveis.find(function (x) { return x.num === String(focoTelemetriaNum); }) || null;
    }
    if (!itemFoco && todosSelecionaveis.length) {
      itemFoco =
        todosSelecionaveis.find(function (x) { return x.tipo === 'caminhao' && x.obj.fase === F.DESCARREGANDO; }) ||
        todosSelecionaveis.find(function (x) { return x.tipo === 'caminhao' && x.obj.fase === F.IDA_CARREGADO; }) ||
        todosSelecionaveis.find(function (x) { return x.tipo === 'caminhao' && x.obj.fase === F.CARREGANDO; }) ||
        todosSelecionaveis.find(function (x) { return x.tipo === 'caminhao' && x.obj.fase === F.VOLTA_VAZIO; }) ||
        todosSelecionaveis[0];
      if (itemFoco) focoTelemetriaNum = itemFoco.num;
    }

    if (advEl) {
      var chipsHtml = todosSelecionaveis.map(function (it) {
        var sel = itemFoco && itemFoco.num === it.num;
        var off = !!it.obj.offline;
        var ico = it.tipo === 'trator' ? '🚜' : '🚛';
        var velChip = (Number(it.obj.velocidade) || 0) >= 3 ? (' · ' + it.obj.velocidade + 'km/h') : '';
        return '<button type="button" class="vh-cam-chip' + (sel ? ' ativo' : '') + (off ? ' off' : '') + '" data-cockpit-select="' + esc(it.num) + '" title="Inspecionar telemetria ao vivo de ' + esc(it.num) + '">' +
          '<span class="vh-cam-dot"></span>' + ico + ' <b>' + esc(it.num) + '</b>' + esc(velChip) +
          '</button>';
      }).join('');

      advEl.innerHTML = [
        '<div class="vh-adv-metrics">',
        '  <div class="vh-adv-cell">',
        '    <span class="vh-adv-lbl">🧪 Volume Turno / Em Rota</span>',
        '    <strong class="vh-adv-val ouro">' + volAplicadoTurnoM3 + ' m³ <small>entregues · +' + Math.round(volEmTransitoM3) + ' m³ nos tanques</small></strong>',
        '  </div>',
        '  <div class="vh-adv-cell">',
        '    <span class="vh-adv-lbl">⚡ Vazão Operacional</span>',
        '    <strong class="vh-adv-val verde">~' + vazaoTurnoM3h + ' m³/h <small>rodotrem 2×30 m³ fibra</small></strong>',
        '  </div>',
        '  <div class="vh-adv-cell">',
        '    <span class="vh-adv-lbl">🏎️ Cinemática Rodovia</span>',
        '    <strong class="vh-adv-val azul">' + velMediaRota + ' km/h <small>pico ' + velPico + ' km/h · ' + (rpmMedioFrota ? rpmMedioFrota + ' RPM' : 'lim. 44 km/h') + '</small></strong>',
        '  </div>',
        '  <div class="vh-adv-cell">',
        '    <span class="vh-adv-lbl">📡 Link GPS &amp; Eficiência</span>',
        '    <strong class="vh-adv-val">' + onlineCaminhoes.length + '/' + ativos.length + ' on <small>ping ~' + pingMedioSeg + 's · ciclo líq. ' + eficLiquidaPct + '%</small></strong>',
        '  </div>',
        '</div>',
        '<div class="vh-cam-bar">',
        '  <span class="vh-cam-title">🎮 Câmera Telemetria 3D:</span>',
        '  <div class="vh-cam-list">' + (chipsHtml || '<span class="vh-cam-empty">Aguardando frota SGPA ou ative 🎮 Simular 3D</span>') + '</div>',
        '</div>'
      ].join('');
    }

    if (!cpEl) return;
    cpEl.classList.toggle('hide', !cockpitAberto || !itemFoco);
    if (!cockpitAberto || !itemFoco) return;

    var ehTr = itemFoco.tipo === 'trator';
    var vObj = itemFoco.obj;
    var ptFoco = inferirTelemetriaPowertrain(vObj, ehTr);
    var eqMapId = String(vObj.idEquipamento || vObj.id || vObj.numero);
    var posGps = ehTr ? vObj.pos : vObj.ultimaPos;
    var coordsTxt = (posGps && typeof posGps.lat === 'number' && typeof posGps.lon === 'number')
      ? (posGps.lat.toFixed(5) + ', ' + posGps.lon.toFixed(5))
      : 'Aguardando fix GPS';
    var rumoDeg = (!ehTr && typeof vObj.rumoGraus === 'number') ? Math.round(vObj.rumoGraus) : 0;
    var rumoCard = (!ehTr && vObj.rumoCardeal) ? vObj.rumoCardeal : (ptFoco.vel >= 3 ? 'ROTA' : 'ESTAC.');
    var distBaseTxt = (!ehTr && typeof vObj.distanciaBaseKm === 'number') ? (vObj.distanciaBaseKm.toFixed(2) + ' km') : '—';
    var odoCicloTxt = (!ehTr && typeof vObj.distanciaPercorridaKm === 'number') ? (vObj.distanciaPercorridaKm.toFixed(2) + ' km') : '0.00 km';
    var etaFocoTxt = (!ehTr && typeof vObj.etaMin === 'number') ? ('~' + vObj.etaMin + ' min') : (ehTr ? 'Em Talhão' : (vObj.metaFase ? vObj.metaFase.curto : '—'));
    var pingFocoTxt = vObj.offline ? ('OFF (' + TrackerMod.formatarMin((vObj.atrasoSeg || 0) * 1000) + ')') : ((Number(vObj.atrasoSeg) || 0) + 's');
    var spriteFoco = ehTr ? 'assets/vinhaca/trator-vinhaca.webp' : 'assets/vinhaca/scania-9eixos.webp';
    var modeloTitulo = ehTr
      ? ('New Holland T8 · TMA CVX-22500 — Frota ' + vObj.numero)
      : ('Scania P420 6x4 · Rodotrem 9 Eixos Fibra — Frota ' + vObj.numero);
    var faseRotulo = ehTr
      ? (vObj.operacao || 'Aplicação de Vinhaça Localizada')
      : ((vObj.metaFase ? vObj.metaFase.icone + ' ' + vObj.metaFase.rotulo : vObj.fase) + (vObj.operacao ? ' · ' + vObj.operacao : ''));

    var corVel = (!ehTr && vObj.alertaVelocidade) ? '#ef4444' : (ptFoco.vel >= 5 ? '#38bdf8' : '#64748b');
    var corRpm = ptFoco.rpm >= 1750 ? '#f59e0b' : (ptFoco.motorOn ? '#10b981' : '#64748b');
    var gaugeVelHtml = montarArcoSvgGauge(
      ptFoco.vel / 60,
      ptFoco.limVel / 60,
      corVel,
      String(ptFoco.vel),
      'km/h (lim. ' + ptFoco.limVel + ')',
      'VELOCÍMETRO GPS',
      ptFoco.marcha,
      !ehTr && vObj.alertaVelocidade
    );
    var gaugeRpmHtml = montarArcoSvgGauge(
      ptFoco.rpm / ptFoco.maxRpm,
      0.86,
      corRpm,
      String(ptFoco.rpm),
      (ptFoco.rpmEstimado ? 'RPM (regime est.)' : 'RPM ECU SGPA') + ' · Carga ' + ptFoco.cargaPct + '%',
      ehTr ? 'MOTOR FPT CURSOR 9' : 'MOTOR SCANIA DC13',
      ptFoco.regime,
      false
    );

    var tanquesHtml = ehTr
      ? [
        '<div class="vh-tank-twin-card">',
        '  <div class="vh-gauge-head"><span>TANQUE TMA CVX-22500</span><b>' + ptFoco.volTotalM3 + ' / ' + CAPACIDADE_TMA_M3 + ' m³ (' + ptFoco.nivelPct + '%)</b></div>',
        '  <div class="vh-fibertanks-wrap single">',
        '    <div class="vh-fibertank tma">',
        '      <div class="vh-fibertank-liquid" style="height:' + ptFoco.nivelPct + '%"><span class="vh-liquid-wave"></span></div>',
        '      <span class="vh-fibertank-lbl">TMA Injetor · ' + ptFoco.volTotalM3 + ' m³</span>',
        '    </div>',
        '  </div>',
        '  <div class="vh-tank-submeta"><span>Massa líq.: <b>' + ptFoco.pesoCargaTon + ' t</b></span><span>Vazão: <b>' + (ptFoco.vazaoM3h ? '~' + ptFoco.vazaoM3h + ' m³/h' : 'Standby') + '</b></span></div>',
        '</div>'
      ].join('')
      : [
        '<div class="vh-tank-twin-card">',
        '  <div class="vh-gauge-head"><span>GÊMEO TANQUES DE FIBRA (2×30 m³)</span><b>' + ptFoco.volTotalM3 + ' / 60 m³ (' + ptFoco.nivelPct + '%)</b></div>',
        '  <div class="vh-fibertanks-wrap">',
        '    <div class="vh-fibertank">',
        '      <span class="vh-tank-dome" aria-hidden="true"></span>',
        '      <div class="vh-fibertank-liquid" style="height:' + ptFoco.nivelPct + '%"><span class="vh-liquid-wave"></span></div>',
        '      <span class="vh-fibertank-lbl">Tanque 1 · ' + ptFoco.t1M3 + ' m³</span>',
        '    </div>',
        '    <div class="vh-fibertank">',
        '      <span class="vh-tank-dome" aria-hidden="true"></span>',
        '      <div class="vh-fibertank-liquid" style="height:' + ptFoco.nivelPct + '%"><span class="vh-liquid-wave w2"></span></div>',
        '      <span class="vh-fibertank-lbl">Tanque 2 · ' + ptFoco.t2M3 + ' m³</span>',
        '    </div>',
        '  </div>',
        '  <div class="vh-tank-submeta"><span>Carga líquida: <b>' + ptFoco.pesoCargaTon + ' t</b></span><span>Fluxo: <b>' + (ptFoco.vazaoM3h ? '⚡ ~' + ptFoco.vazaoM3h + ' m³/h' : (ptFoco.nivelPct >= 90 ? 'Cheio · Lacrado' : 'Vazio')) + '</b></span></div>',
        '</div>'
      ].join('');

    var tvFoco = (!ehTr && vObj.temposVivos) ? vObj.temposVivos : {};
    var splitsHtml = ehTr ? '' : [
      '<div class="vh-cockpit-splits">',
      '  <div class="vh-split-pill' + (vObj.fase === F.AGUARDANDO_CARREGAMENTO ? ' on' : '') + '"><span>⏳ Ag. Base 14</span><b>' + esc(TrackerMod.formatarCronometro(tvFoco.aguardando_carregamento || 0)) + '</b></div>',
      '  <div class="vh-split-pill' + (vObj.fase === F.CARREGANDO ? ' on' : '') + '"><span>🧪 Carregamento</span><b>' + esc(TrackerMod.formatarCronometro(tvFoco.carregando || 0)) + '</b></div>',
      '  <div class="vh-split-pill' + (vObj.fase === F.IDA_CARREGADO ? ' on' : '') + '"><span>🚛 Ida Carregado</span><b>' + esc(TrackerMod.formatarCronometro(tvFoco.ida_carregado || 0)) + '</b></div>',
      '  <div class="vh-split-pill' + (vObj.fase === F.AGUARDANDO_DESCARREGAMENTO ? ' on' : '') + '"><span>⏱ Fila na Roça</span><b>' + esc(TrackerMod.formatarCronometro(tvFoco.aguardando_descarregamento || 0)) + '</b></div>',
      '  <div class="vh-split-pill' + (vObj.fase === F.DESCARREGANDO ? ' on' : '') + '"><span>💧 Descarga PTO</span><b>' + esc(TrackerMod.formatarCronometro(tvFoco.descarregando || 0)) + '</b></div>',
      '  <div class="vh-split-pill' + (vObj.fase === F.VOLTA_VAZIO ? ' on' : '') + '"><span>↩ Volta Vazio</span><b>' + esc(TrackerMod.formatarCronometro(tvFoco.volta_vazio || 0)) + '</b></div>',
      '</div>'
    ].join('');

    cpEl.innerHTML = [
      '<div class="vh-cockpit-head">',
      '  <div class="vh-cockpit-id">',
      '    <img class="vh-cockpit-thumb" src="' + spriteFoco + '" alt="' + esc(modeloTitulo) + '">',
      '    <div>',
      '      <div class="vh-cockpit-title-row">',
      '        ' + renderizarPlacaFrota(vObj.numero, { trator: ehTr, tamanho: 'xl', prefixo: ehTr ? 'TRATOR T8' : 'FROTA' }),
      '        <span class="vh-cockpit-live-tag">' + (vObj.offline ? '🔌 OFFLINE' : '🟢 TELEMETRIA VIVA') + '</span>',
      '        <strong>' + esc(ehTr ? 'New Holland T8 · TMA CVX-22500' : 'Scania P420 6x4 · Rodotrem 9 Eixos Fibra') + '</strong>',
      (!ehTr ? '        <span class="vh-tag destaque">Ciclo #' + esc(vObj.cicloNumero || 1) + '</span>' : ''),
      '      </div>',
      '      <div class="vh-cockpit-sub">' + esc(faseRotulo) + ' · 📍 ' + esc(ehTr ? (vObj.local || 'Campo') : (vObj.fundoDestino || vObj.localAtual || 'Circuito Base 14')) + '</div>',
      '    </div>',
      '  </div>',
      '  <div class="vh-cockpit-actions">',
      renderizarMotoristaPill(vObj.operador, true),
      (!modoSimulacao ? '    <button type="button" class="vh-btn vh-btn-map-focus" data-focus-map="' + esc(eqMapId) + '" title="Centralizar este veículo no mapa principal SGPA">📍 Ver no Mapa</button>' : ''),
      '    <button type="button" class="vh-card-min-btn" data-cockpit-toggle="1" title="Recolher Cockpit de Telemetria">— Ocultar</button>',
      '  </div>',
      '</div>',
      '<div class="vh-cockpit-grid">',
      gaugeVelHtml,
      gaugeRpmHtml,
      tanquesHtml,
      '  <div class="vh-gps-vector-card">',
      '    <div class="vh-gauge-head"><span>VETOR GPS &amp; NAVEGAÇÃO</span><b>Ping: ' + esc(pingFocoTxt) + '</b></div>',
      '    <div class="vh-gps-body">',
      '      <div class="vh-compass-box" title="Rumo magnético GPS">',
      '        <svg class="vh-compass-svg" viewBox="0 0 64 64" aria-hidden="true">',
      '          <circle cx="32" cy="32" r="27" fill="rgba(15,23,42,0.92)" stroke="rgba(56,189,248,0.45)" stroke-width="2"/>',
      '          <text x="32" y="13" text-anchor="middle" fill="#7dd3fc" font-size="8" font-weight="800">N</text>',
      '          <g transform="translate(32,32) rotate(' + rumoDeg + ')">',
      '            <polygon points="0,-16 5,8 0,4 -5,8" fill="#34d399"/>',
      '          </g>',
      '        </svg>',
      '        <span>' + (rumoDeg ? rumoDeg + '° ' : '') + esc(rumoCard) + '</span>',
      '      </div>',
      '      <div class="vh-gps-kv">',
      '        <div><span>Dist. Base 14:</span><b>' + esc(distBaseTxt) + '</b></div>',
      '        <div><span>Odômetro Ciclo:</span><b>' + esc(odoCicloTxt) + '</b></div>',
      '        <div><span>ETA Destino:</span><b>' + esc(etaFocoTxt) + '</b></div>',
      '        <div><span>Coord. GPS:</span><b>' + esc(coordsTxt) + '</b></div>',
      '      </div>',
      '    </div>',
      '  </div>',
      '</div>',
      splitsHtml
    ].join('');
  }

  function renderizarPlacaFrota(numero, opcoes) {
    var opt = opcoes && typeof opcoes === 'object' ? opcoes : {};
    var ehTrator = !!opt.trator;
    var tam = opt.tamanho ? (' tam-' + opt.tamanho) : '';
    var cicloHtml = opt.ciclo ? '<span class="vh-plate-cycle">#' + esc(opt.ciclo) + '</span>' : '';
    var pref = opt.prefixo !== undefined ? opt.prefixo : (ehTrator ? 'T8' : '');
    return '<span class="vh-fleet-plate' + (ehTrator ? ' trator' : '') + tam + '">' +
      (pref ? '<span class="vh-plate-pref">' + esc(pref) + '</span>' : '') +
      '<strong class="vh-plate-num">' + esc(numero) + '</strong>' +
      cicloHtml +
      '</span>';
  }

  function renderizarHudBubble(c, compacto) {
    var pt = inferirTelemetriaPowertrain(c, false);
    var velTxt = c.velocidade > 0
      ? (c.velocidade + ' km/h' + (!compacto && pt.rpm >= 400 ? ' · ' + pt.rpm + ' rpm' : ''))
      : (c.paradaCurtaTransito ? '0 km/h (Freio)' : (c.metaFase ? c.metaFase.curto : ''));
    var gearPill = (!compacto && pt.motorOn)
      ? '<span class="vh-hud-gear">' + esc(pt.marcha) + ' · ' + pt.volTotalM3 + 'm³</span>'
      : '';
    return [
      renderizarAlertaManutencaoTopo(c),
      '<div class="vh-hud-bubble fase-' + esc(c.fase) + (c.alertaManutencaoForaUsina ? ' manut-alerta' : '') + (compacto ? ' compact' : '') + '">',
      '  <div class="vh-hud-top">',
      '    <span class="vh-hud-frota">' + renderizarPlacaFrota(c.numero, { ciclo: c.cicloNumero || 1, tamanho: compacto ? 'md' : 'lg' }) + '</span>',
      '    <span class="vh-hud-vel' + (c.alertaVelocidade ? ' vel-alerta' : '') + '">' + esc(velTxt) + '</span>',
      '  </div>',
      (gearPill ? '  <div class="vh-hud-powertrain-row">' + gearPill + '</div>' : ''),
      '  ' + renderizarMotoristaPill(c.operador, compacto),
      '  <div class="vh-hud-tags">' + montarTagsHud(c) + '</div>',
      '</div>'
    ].join('');
  }

  function calcularPosicaoRodovia(c, idx, total, direcao) {
    var espalhamento = total > 1 ? ((idx / (total - 1)) - 0.5) * 18 : 0;
    if (direcao === 'ida') {
      // Base Fundo 14 (DIREITA) ---> Roça (ESQUERDA)
      var pIda = 66 - (c.progressoFase || 0.5) * 58 + espalhamento * 0.4;
      return Math.max(3, Math.min(66, pIda));
    }
    // Roça (ESQUERDA) ---> Base Fundo 14 (DIREITA)
    var pVolta = 6 + (c.progressoFase || 0.5) * 58 + espalhamento * 0.4;
    return Math.max(3, Math.min(66, pVolta));
  }

  /* Reconciliação DOM chaveada na rodovia (preserva o elemento do Scania e partículas para transição contínua a 60fps
     + anti-colisão automática dos balões HUD quando 2+ caminhões ficam próximos). */
  function atualizarFaixaRodoviaDom(container, lista, direcao) {
    if (!container) return;
    var itens = [];
    for (var i = 0; i < lista.length; i += 1) {
      var c = lista[i];
      itens.push({
        c: c,
        chave: String(c.numero || c.idEquipamento || i),
        leftPct: calcularPosicaoRodovia(c, i, lista.length, direcao),
        hudElevado: false
      });
    }

    // Anti-colisão horizontal de balões HUD na mesma faixa
    var ordenados = itens.slice().sort(function (a, b) { return a.leftPct - b.leftPct; });
    var ultBaixo = -100;
    var ultAlto = -100;
    for (var j = 0; j < ordenados.length; j += 1) {
      var it = ordenados[j];
      var gapBaixo = it.leftPct - ultBaixo;
      var gapAlto = it.leftPct - ultAlto;
      if (gapBaixo >= 19) {
        it.hudElevado = false;
        ultBaixo = it.leftPct;
      } else if (gapAlto >= 19) {
        it.hudElevado = true;
        ultAlto = it.leftPct;
      } else if (gapAlto > gapBaixo) {
        it.hudElevado = true;
        ultAlto = it.leftPct;
      } else {
        it.hudElevado = false;
        ultBaixo = it.leftPct;
      }
    }

    var existentes = new Map();
    var filhos = container.children;
    for (var f = 0; f < filhos.length; f += 1) {
      var el = filhos[f];
      var k = el.getAttribute && el.getAttribute('data-truck-key');
      if (k) existentes.set(k, el);
    }

    var ativosChaves = new Set();
    for (var n = 0; n < itens.length; n += 1) {
      var item = itens[n];
      var cam = item.c;
      var chave = item.chave;
      ativosChaves.add(chave);
      var nivel = calcularNivelTanque(cam);
      var velNum = Math.max(0, Number(cam.velocidade) || 0);
      var movendo = !cam.paradaCurtaTransito && (velNum >= 5 || cam.fase === TrackerMod.FASES.IDA_CARREGADO || cam.fase === TrackerMod.FASES.VOLTA_VAZIO);
      var motorLigado = cam.motor !== false && !cam.offline;
      var emFoco = focoTelemetriaNum && String(cam.numero) === String(focoTelemetriaNum);
      var clsActor = 'vh-truck-actor dir-' + direcao +
        (movendo ? ' movendo' : '') +
        (motorLigado ? ' motor-ligado' : '') +
        (cam.paradaCurtaTransito ? ' parada-curta' : '') +
        (cam.alertaVelocidade ? ' vel-alerta' : '') +
        (item.hudElevado ? ' hud-elevado' : '') +
        (emFoco ? ' foco-cockpit' : '') +
        (cam.offline ? ' offline' : '');

      var actor = existentes.get(chave);
      if (!actor) {
        actor = document.createElement('div');
        actor.setAttribute('data-truck-key', chave);
        actor.innerHTML = [
          '<div class="vh-hud-slot"></div>',
          '<span class="vh-hud-stem" aria-hidden="true"></span>',
          '  <div class="vh-truck-sprite-wrap">',
          '    <span class="vh-sprite-plate">' + esc(cam.numero) + '</span>',
          '    <span class="vh-target-ring" aria-hidden="true"></span>',
          '    <span class="vh-headlight" aria-hidden="true"></span>',
          '    <span class="vh-roof-leds" aria-hidden="true"></span>',
          '    <span class="vh-taillight" aria-hidden="true"></span>',
          '    <span class="vh-brakelight" aria-hidden="true"></span>',
          '    <span class="vh-exhaust" aria-hidden="true"></span>',
          '    <span class="vh-dust" aria-hidden="true"></span>',
          '    <span class="vh-dust d2" aria-hidden="true"></span>',
          '    <span class="vh-dust d3" aria-hidden="true"></span>',
          '    <span class="vh-wheel-blur w1" aria-hidden="true"></span>',
          '    <span class="vh-wheel-blur w2" aria-hidden="true"></span>',
          '    <span class="vh-wheel-blur w3" aria-hidden="true"></span>',
          '    <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco 9 Eixos Tanques de Fibra Vinhaça ' + esc(cam.numero) + '">',
          '  </div>',
          '  <div class="vh-tank-meter"><div class="vh-tank-fill"></div></div>'
        ].join('');
        container.appendChild(actor);
      }

      if (actor.className !== clsActor) actor.className = clsActor;
      var eqId = String(cam.idEquipamento || cam.numero);
      if (actor.getAttribute('data-eq') !== eqId) actor.setAttribute('data-eq', eqId);
      if (actor.getAttribute('data-frota-num') !== String(cam.numero)) actor.setAttribute('data-frota-num', String(cam.numero));
      if (actor.getAttribute('title') !== 'Clique para inspecionar telemetria ao vivo no Cockpit 3D') {
        actor.setAttribute('title', 'Clique para inspecionar telemetria ao vivo no Cockpit 3D');
      }
      var leftStr = item.leftPct.toFixed(1) + '%';
      if (actor.style.left !== leftStr) actor.style.left = leftStr;

      // Física proporcional à velocidade real (suspensão pneumática, rotação das rodas e pluma de terra roxa)
      var velFis = Math.max(12, Math.min(55, velNum || 32));
      var suspDur = (0.64 - ((velFis - 12) / 43) * 0.28).toFixed(2) + 's';
      var wheelDur = (0.34 - ((velFis - 12) / 43) * 0.19).toFixed(2) + 's';
      var dustScale = ((direcao === 'ida' ? 0.92 : 0.72) + ((velFis - 12) / 43) * 0.48).toFixed(2);
      actor.style.setProperty('--vh-susp-dur', suspDur);
      actor.style.setProperty('--vh-wheel-dur', wheelDur);
      actor.style.setProperty('--vh-dust-scale', dustScale);

      var hudHtml = renderizarHudBubble(cam, false);
      if (actor._lastHud !== hudHtml) {
        var hudSlot = actor.querySelector('.vh-hud-slot');
        if (hudSlot) hudSlot.innerHTML = hudHtml;
        actor._lastHud = hudHtml;
      }

      var tankFill = actor.querySelector('.vh-tank-fill');
      var tankMeter = actor.querySelector('.vh-tank-meter');
      var wStr = nivel + '%';
      if (tankFill && tankFill.style.width !== wStr) tankFill.style.width = wStr;
      if (tankMeter) {
        var tTitle = 'Nível dos tanques de fibra: ' + nivel + '% (' + ((nivel / 100) * CAPACIDADE_RODOTREM_M3).toFixed(1) + ' m³)';
        if (tankMeter.getAttribute('title') !== tTitle) tankMeter.setAttribute('title', tTitle);
      }
    }

    existentes.forEach(function (elExist, kExist) {
      if (!ativosChaves.has(kExist) && elExist.parentNode === container) {
        container.removeChild(elExist);
      }
    });
  }

  function renderizarCardUsina(c, extraClasse) {
    var ap = c.apontamentoParada || c.apontamentoUsina || { icone: '🏭', rotulo: c.operacao || 'Na Usina' };
    var tempoU = c.offline && c.atrasoSeg >= 60
      ? '🔌 Off há ' + TrackerMod.formatarMin(c.atrasoSeg * 1000)
      : '⏱ ' + TrackerMod.formatarCronometro((c.temposVivos && c.temposVivos.na_usina) || 0);
    var offlineTxt = c.offline
      ? '🔌 Offline · Chave Geral' + (c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : '')
      : '';
    var emFocoU = focoTelemetriaNum && String(c.numero) === String(focoTelemetriaNum);
    var clsCard = 'vh-usina-truck-card' + (c.emChuva ? ' chuva' : '') + (c.offline ? ' offline' : '') + (emFocoU ? ' foco-cockpit' : '') + (extraClasse ? ' ' + extraClasse : '');
    return [
      '<div class="' + clsCard + '" data-eq="' + esc(c.idEquipamento || c.numero) + '" data-frota-num="' + esc(c.numero) + '" title="Clique para inspecionar telemetria no Cockpit 3D">',
      '  <div class="vh-hud-top" style="width:100%">',
      '    <span class="vh-hud-frota">' + renderizarPlacaFrota(c.numero, { tamanho: 'md' }) + '</span>',
      '    <span class="vh-hud-vel">' + esc(tempoU) + '</span>',
      '  </div>',
      '  ' + renderizarMotoristaPill(c.operador, true),
      '  <div class="vh-apont-badge">' + esc(ap.icone + ' ' + ap.rotulo) + '</div>',
      '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco na Usina ' + esc(c.numero) + '">',
      '  <div class="vh-hud-tags" style="justify-content:center">',
      '    <span class="vh-tag">📍 ' + esc(c.localAtual || 'Fundo 25 — Usina') + '</span>',
      (offlineTxt ? '    <span class="vh-tag offline">' + esc(offlineTxt) + '</span>' : ''),
      (c.passouPosto ? '    <span class="vh-tag posto">⛽ Posto ' + esc(c.passouPosto.codigo) + '</span>' : ''),
      '  </div>',
      '</div>'
    ].join('');
  }

  function renderizar() {
    if (!aberto || !overlayEl) return;
    var dados = obterDadosAtuais();
    var ativos = dados.ativos || [];
    var historico = dados.historico || [];
    var historicoPosto = dados.historicoPosto || [];
    var historicoLavador = dados.historicoLavador || [];
    var tratoresLista = dados.tratores || [];
    var F = TrackerMod.FASES;

    atualizarBotoesModo();

    var syncSub = overlayEl.querySelector('#vh-sync-sub');
    if (syncSub) {
      if (modoSimulacao) {
        syncSub.textContent = 'Modo Simulação 3D (' + velocidadeSim + 'x) · Clique em "📡 Telemetria Real" para acompanhar a frota SGPA ao vivo';
      } else if (estadoTelemetriaDireta === 'carregando' && !ultimaSincroniaMapaTs) {
        syncSub.textContent = '⏳ Conectando à telemetria real SGPA (Transporte de Vinhaça e Tratores)...';
      } else if (ultimaSincroniaMapaTs) {
        var atrasoSeg = Math.max(0, Math.round((Date.now() - ultimaSincroniaMapaTs) / 1000));
        var fonteTxt = origemTelemetria === 'sgpa'
          ? (streamVivo ? 'Telemetria SGPA + GPS ao vivo' : 'Telemetria SGPA ao vivo')
          : 'Sincronizado com o mapa principal';
        var diagExtra = (ativos.length === 0 && totalLinhasSgpa > 0)
          ? ' (SGPA retornou ' + totalLinhasSgpa + ' equip., 0 em Transporte de Vinhaça)'
          : '';
        syncSub.textContent = '🟢 ' + fonteTxt + ' (há ' + atrasoSeg + 's) · ' + ativos.length + ' caminhões Vinhaça · ' + tratoresLista.length + ' Tratores' + diagExtra;
      } else if (estadoTelemetriaDireta === 'erro') {
        syncSub.textContent = '⚠️ Telemetria SGPA: ' + (erroTelemetriaDireta || 'sem conexão') + ' · Clique em "🔄 Atualizar" ou mantenha o Monitoramento BP aberto';
      } else {
        syncSub.textContent = '🟡 Aguardando primeira leitura da telemetria real SGPA · Clique em "🔄 Atualizar" para consultar agora';
      }
    }

    var tratEl = overlayEl.querySelector('#vh-tratores-detectados');
    if (tratEl) {
      if (tratoresLista.length) {
        var trResumo = tratoresLista.map(function (t) {
          var numT = t.numero || t.id;
          var flags = [];
          if (t.emOficinaExterna) flags.push('🏙️948');
          else if (t.alertaManutencaoForaUsina) flags.push('🚨Manut');
          else if (t.emManutencao) flags.push('🔧');
          if (t.emChuva) flags.push('🌧️');
          if (t.offline) flags.push('🔌Off');
          return 'Trator ' + numT + (flags.length ? ' (' + flags.join(' ') + ')' : '');
        }).join(' · ');
        tratEl.innerHTML = '🚜 Tratores: <b>' + esc(trResumo) + '</b>';
      } else {
        tratEl.innerHTML = '🚜 Tratores: <b>32268 · 32270 · 32271</b>';
      }
    }

    var naUsinaLista = ativos.filter(function (c) { return c.fase === F.NA_USINA; });
    var oficinaLista = ativos.filter(function (c) { return c.fase === F.OFICINA_USINA; });
    var oficinaExternaLista = ativos.filter(function (c) { return c.fase === F.OFICINA_EXTERNA; });
    var tratoresOficinaExterna = tratoresLista.filter(function (t) { return t.emOficinaExterna; });
    var totalOficinaExterna = oficinaExternaLista.length + tratoresOficinaExterna.length;
    var lavadorLista = ativos.filter(function (c) { return c.fase === F.LAVAGEM; });
    var noPostoLista = ativos.filter(function (c) { return c.fase === F.POSTO_COMBUSTIVEL; });
    var filaBase = ativos.filter(function (c) { return c.fase === F.AGUARDANDO_CARREGAMENTO; });
    var carregandoLista = ativos.filter(function (c) { return c.fase === F.CARREGANDO; });
    var pistaIda = ativos.filter(function (c) { return c.fase === F.IDA_CARREGADO; });
    var paradoRocaLista = ativos.filter(function (c) { return c.fase === F.PARADO_ROCA; });
    var filaDescarga = ativos.filter(function (c) { return c.fase === F.AGUARDANDO_DESCARREGAMENTO; });
    var descarregandoLista = ativos.filter(function (c) { return c.fase === F.DESCARREGANDO; });
    var pistaVolta = ativos.filter(function (c) { return c.fase === F.VOLTA_VAZIO; });

    var alertasManutFora = ativos.filter(function (c) { return c.alertaManutencaoForaUsina; });
    var trAlertasManut = tratoresLista.filter(function (t) { return t.alertaManutencaoForaUsina; });
    var totalAlertasManutFora = alertasManutFora.length + trAlertasManut.length;

    // Agrupamento organizado dos caminhões no Pátio da Usina (Chuva / Ag. Sequência / Pátio 995 · Offline)
    var usinaChuva = [];
    var usinaSeq = [];
    var usinaManut = [];
    var usinaOutras = [];
    naUsinaLista.forEach(function (c) {
      var apU = c.apontamentoParada || c.apontamentoUsina || {};
      var cat = apU.categoriaUsina || (c.emChuva ? 'chuva' : (apU.tipo === 'ag_sequencia' ? 'ag_sequencia' : (apU.tipo === 'manutencao' ? 'manutencao' : 'outras')));
      if (cat === 'chuva') usinaChuva.push(c);
      else if (cat === 'ag_sequencia') usinaSeq.push(c);
      else if (cat === 'manutencao') usinaManut.push(c);
      else usinaOutras.push(c);
    });

    var chovendoNaUsina = usinaChuva.length > 0;
    var chovendoNaRoca = paradoRocaLista.some(function (c) { return c.emChuva; }) ||
      tratoresLista.some(function (t) { return !t.naUsina && !t.emOficinaExterna && t.emChuva; });

    var mediaCicloMs = historico.length
      ? historico.reduce(function (a, b) { return a + (b.totalMs || 0); }, 0) / historico.length
      : 0;

    // 1) KPIs
    overlayEl.querySelector('#vh-kpis').innerHTML = [
      '<div class="vh-kpi"><div class="vh-kpi-label">Frota Vinhaça</div><div class="vh-kpi-val">' + ativos.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Usina (Pátio / Ofic / Lav)</div><div class="vh-kpi-val chuva">' + naUsinaLista.length + ' / ' + oficinaLista.length + ' / ' + lavadorLista.length + (chovendoNaUsina ? ' 🌧️' : '') + '</div></div>',
      (totalOficinaExterna > 0 ? '<div class="vh-kpi kpi-cidade"><div class="vh-kpi-label">Cidade · Ofic. Terc. (948)</div><div class="vh-kpi-val roxo">🏙️ ' + totalOficinaExterna + '</div></div>' : ''),
      '<div class="vh-kpi"><div class="vh-kpi-label">Posto 901/906</div><div class="vh-kpi-val ouro">' + noPostoLista.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Base 14 (Ag/Carreg)</div><div class="vh-kpi-val verde">' + filaBase.length + ' / ' + carregandoLista.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Rodovia (Ida/Volta)</div><div class="vh-kpi-val azul">' + pistaIda.length + ' / ' + pistaVolta.length + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Roça (Parado/Fila/Desc)</div><div class="vh-kpi-val ouro">' + paradoRocaLista.length + ' / ' + filaDescarga.length + ' / ' + descarregandoLista.length + '</div></div>',
      '<div class="vh-kpi' + (totalAlertasManutFora > 0 ? ' kpi-alerta-manut' : '') + '"><div class="vh-kpi-label">Manut. Fora Usina</div><div class="vh-kpi-val ' + (totalAlertasManutFora > 0 ? 'vermelho' : 'verde') + '">' + (totalAlertasManutFora > 0 ? '🚨 ' + totalAlertasManutFora : '0') + '</div></div>',
      '<div class="vh-kpi"><div class="vh-kpi-label">Ciclos / Média</div><div class="vh-kpi-val verde">' + historico.length + (mediaCicloMs ? ' · ' + esc(TrackerMod.formatarMin(mediaCicloMs)) : '') + '</div></div>'
    ].join('');

    // 2) Pop-ups em tempo real (1º Alertas Críticos de Manutenção Fora da Usina · 2º Carregamento Base 14 · 3º Posto 901/906)
    var popupsHtml = [];

    alertasManutFora.forEach(function (c) {
      var msM = (c.temposVivos && (c.temposVivos[c.fase] || c.temposVivos.parado_roca)) || 0;
      var apM = c.apontamentoParada || {};
      var localM = c.alertaManutencaoLocal || c.fundoDestino || c.localAtual || 'Fora da Usina';
      popupsHtml.push([
        '<div class="vh-load-popup manut-externa" data-eq="' + esc(c.idEquipamento || c.numero) + '" role="alert" title="Clique para focar a frota em manutenção no mapa">',
        '  <div class="vh-load-crono">🚨 ' + esc(TrackerMod.formatarCronometro(msM)) + '</div>',
        '  <div class="vh-load-info">',
        '    <div class="vh-load-title">🚨 ALERTA MANUTENÇÃO FORA DA USINA ' + renderizarPlacaFrota(c.numero, { tamanho: 'md' }) + '</div>',
        '    ' + renderizarMotoristaPill(c.operador, true),
        '    <div class="vh-load-meta">🔧 ' + esc(apM.rotulo || c.operacao || '986 - Equip. em Manutenção') + ' · 📍 ' + esc(localM) + (c.offline ? ' · 🔌 Offline' : '') + '</div>',
        '  </div>',
        '</div>'
      ].join(''));
    });

    trAlertasManut.forEach(function (t) {
      var apT = t.apontamento || {};
      popupsHtml.push([
        '<div class="vh-load-popup manut-externa" data-eq="' + esc(t.id || t.numero) + '" role="alert" title="Clique para focar o Trator em manutenção no mapa">',
        '  <div class="vh-load-crono">🚨 ' + esc(t.numero) + '</div>',
        '  <div class="vh-load-info">',
        '    <div class="vh-load-title">🚨 ALERTA MANUTENÇÃO FORA DA USINA ' + renderizarPlacaFrota(t.numero, { trator: true, tamanho: 'md' }) + '</div>',
        '    ' + renderizarMotoristaPill(t.operador, true),
        '    <div class="vh-load-meta">🔧 ' + esc(apT.rotulo || t.operacao || 'Equipamento em Manutenção') + ' · 📍 ' + esc(t.local || 'Campo') + (t.offline ? ' · 🔌 Offline' : '') + '</div>',
        '  </div>',
        '</div>'
      ].join(''));
    });

    carregandoLista.forEach(function (c) {
      var ms = (c.temposVivos && c.temposVivos.carregando) || 0;
      var pct = Math.min(100, (ms / (TrackerMod.LIMITE_CARREGAMENTO_MIN * 60 * 1000)) * 100);
      var alerta = c.alertaCarregamento;
      popupsHtml.push([
        '<div class="vh-load-popup' + (alerta ? ' alerta' : '') + '">',
        '  <div class="vh-load-crono">' + esc(TrackerMod.formatarCronometro(ms)) + '</div>',
        '  <div class="vh-load-info">',
        '    <div class="vh-load-title">🧪 CARREGANDO NA BASE FUNDO 14 ' + renderizarPlacaFrota(c.numero, { tamanho: 'md' }) + (alerta ? ' · ⚠️ EXCEDEU 40 MIN' : '') + '</div>',
        '    ' + renderizarMotoristaPill(c.operador, true),
        '    <div class="vh-load-meta">' + esc(c.operacao || '800 - CARREG.VINHACA') + ' · Tanque: ' + calcularNivelTanque(c) + '%</div>',
        '    <div class="vh-load-bar"><div class="vh-load-bar-fill" style="width:' + pct.toFixed(1) + '%"></div></div>',
        '  </div>',
        '</div>'
      ].join(''));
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
        '    <div class="vh-load-title">' + esc(titP) + ' NA USINA ' + renderizarPlacaFrota(c.numero, { tamanho: 'md' }) + (c.alertaPosto ? ' · ⚠️ EXCEDEU ' + limP + ' MIN' : '') + '</div>',
        '    ' + renderizarMotoristaPill(c.operador, true),
        '    <div class="vh-load-meta">' + esc(c.operacao || titP) + ' · Limite FLOW: ' + limP + ' min</div>',
        '    <div class="vh-load-bar"><div class="vh-load-bar-fill" style="width:' + pctP.toFixed(1) + '%"></div></div>',
        '  </div>',
        '</div>'
      ].join(''));
    });

    lavadorLista.forEach(function (c) {
      var msL = (c.temposVivos && c.temposVivos.lavagem) || 0;
      var limL = TrackerMod.LIMITE_LAVAGEM_MIN || 40;
      var pctL = Math.min(100, (msL / (limL * 60 * 1000)) * 100);
      popupsHtml.push([
        '<div class="vh-load-popup lavagem' + (c.alertaLavagem ? ' alerta' : '') + '">',
        '  <div class="vh-load-crono">🚿 ' + esc(TrackerMod.formatarCronometro(msL)) + '</div>',
        '  <div class="vh-load-info">',
        '    <div class="vh-load-title">🚿 LAVADOR DA USINA (929) ' + renderizarPlacaFrota(c.numero, { tamanho: 'md' }) + (c.alertaLavagem ? ' · ⚠️ EXCEDEU ' + limL + ' MIN' : '') + '</div>',
        '    ' + renderizarMotoristaPill(c.operador, true),
        '    <div class="vh-load-meta">' + esc(c.operacao || '929 - LAVAGEM') + ' · Limite SGPA: ' + limL + ' min</div>',
        '    <div class="vh-load-bar"><div class="vh-load-bar-fill" style="width:' + pctL.toFixed(1) + '%"></div></div>',
        '  </div>',
        '</div>'
      ].join(''));
    });
    overlayEl.querySelector('#vh-loading-popups').innerHTML = popupsHtml.join('');

    // 3) FAIXA SUPERIOR: Usina de Açúcar & Álcool (Fundo 25) — Pátio (Chuva · Ag. Sequência · Pátio 995)
    var usinaPanel = overlayEl.querySelector('#vh-usina-panel');
    var usinaBadge = overlayEl.querySelector('#vh-usina-status-badge');
    usinaPanel.classList.toggle('chovendo', chovendoNaUsina);
    if (chovendoNaUsina) {
      usinaBadge.className = 'vh-zone-badge chuva';
      usinaBadge.textContent = '🌧️ CHUVA NA USINA (902)';
    } else if (usinaSeq.length > 0) {
      usinaBadge.className = 'vh-zone-badge seq';
      usinaBadge.textContent = '⏸️ AG. SEQUÊNCIA NA USINA';
    } else if (oficinaLista.length > 0 || usinaManut.length > 0) {
      usinaBadge.className = 'vh-zone-badge manut';
      usinaBadge.textContent = '🔧 MANUTENÇÃO NA OFICINA';
    } else if (lavadorLista.length > 0) {
      usinaBadge.className = 'vh-zone-badge lavagem';
      usinaBadge.textContent = '🚿 LAVADOR EM OPERAÇÃO (929)';
    } else {
      usinaBadge.className = 'vh-zone-badge usina';
      usinaBadge.textContent = '🔥 AÇÚCAR & ÁLCOOL · ATIVA';
    }

    overlayEl.querySelector('#vh-usina-count').textContent = String(naUsinaLista.length);
    var usinaTrucksEl = overlayEl.querySelector('#vh-usina-trucks');
    var resumoChips = [
      '<div class="vh-usina-summary">',
      '  <span class="vh-usina-chip chuva' + (usinaChuva.length ? ' ativo' : '') + '">🌧️ Chuva <b>' + usinaChuva.length + '</b></span>',
      '  <span class="vh-usina-chip seq' + (usinaSeq.length ? ' ativo' : '') + '">⏸️ Ag. Sequência <b>' + usinaSeq.length + '</b></span>',
      '  <span class="vh-usina-chip manut' + ((oficinaLista.length + usinaManut.length) ? ' ativo' : '') + '">🔧 Oficina (986) <b>' + (oficinaLista.length + usinaManut.length) + '</b></span>',
      '  <span class="vh-usina-chip lavagem' + (lavadorLista.length ? ' ativo' : '') + '">🚿 Lavador (929) <b>' + lavadorLista.length + '</b></span>',
      (totalOficinaExterna ? '  <span class="vh-usina-chip cidade ativo">🏙️ Cidade · Terc. (948) <b>' + totalOficinaExterna + '</b></span>' : ''),
      (usinaOutras.length ? '  <span class="vh-usina-chip outras ativo">🏭 Pátio Usina (995) <b>' + usinaOutras.length + '</b></span>' : ''),
      '</div>'
    ].join('');

    if (naUsinaLista.length) {
      var baias = [
        { chave: 'chuva', titulo: '🌧️ Baia Chuva (902)', cls: 'bay-chuva', cardCls: 'chuva', lista: usinaChuva },
        { chave: 'seq', titulo: '⏸️ Baia Aguardando Sequência (964)', cls: 'bay-sequencia', cardCls: 'sequencia', lista: usinaSeq },
        { chave: 'manut', titulo: '🔧 Baia Manutenção (Pátio)', cls: 'bay-manutencao', cardCls: 'manutencao', lista: usinaManut },
        { chave: 'outras', titulo: '🏭 Baia Pátio Usina (995 · Offline)', cls: 'bay-outras', cardCls: '', lista: usinaOutras }
      ];

      var baiasHtml = baias
        .filter(function (b) { return b.lista.length > 0; })
        .map(function (b) {
          return [
            '<div class="vh-usina-bay ' + b.cls + '" data-bay="' + b.chave + '">',
            '  <div class="vh-usina-bay-head">',
            '    <span>' + esc(b.titulo) + '</span>',
            '    <span class="vh-usina-bay-count">' + b.lista.length + ' ' + (b.lista.length === 1 ? 'caminhão' : 'caminhões') + '</span>',
            '  </div>',
            '  <div class="vh-usina-bay-grid">' + b.lista.map(function (c) { return renderizarCardUsina(c, b.cardCls); }).join('') + '</div>',
            '</div>'
          ].join('');
        }).join('');

      usinaTrucksEl.innerHTML = resumoChips + '<div class="vh-usina-bays-wrap">' + baiasHtml + '</div>';
    } else {
      usinaTrucksEl.innerHTML = resumoChips + '<div class="vh-wait-empty">Nenhum caminhão parado no pátio da Usina (Fundo 25) agora.</div>';
    }

    // 4A) ESTAÇÃO 3D DA USINA: Oficina Mecânica (986 · 903 · 938)
    var oficinaPanel = overlayEl.querySelector('#vh-oficina-panel');
    var oficinaBadge = overlayEl.querySelector('#vh-oficina-badge');
    var oficinaHudSlot = overlayEl.querySelector('#vh-oficina-hud-slot');
    var oficinaTruckContainer = overlayEl.querySelector('#vh-oficina-truck-container');
    if (oficinaPanel) {
      oficinaPanel.classList.toggle('ativo-oficina', oficinaLista.length > 0);
      if (oficinaLista.length > 0) {
        var cOf = oficinaLista[0];
        var ofKey = String(cOf.numero) + (cOf.offline ? ':off' : ':on');
        oficinaBadge.className = 'vh-zone-badge manut';
        oficinaBadge.textContent = '🔧 MANUTENÇÃO · FROTA ' + cOf.numero + (oficinaLista.length > 1 ? ' (+' + (oficinaLista.length - 1) + ')' : '');
        oficinaHudSlot.innerHTML = renderizarHudBubble(cOf, true);
        if (oficinaTruckContainer.dataset.activeKey !== ofKey) {
          oficinaTruckContainer.dataset.activeKey = ofKey;
          oficinaTruckContainer.innerHTML = [
            '<span class="vh-oficina-beacon" aria-hidden="true"></span>',
            '<svg class="vh-oficina-spark-fx" viewBox="0 0 80 60" fill="none" aria-hidden="true">',
            '  <path d="M40 28 L30 14 M40 28 L52 16 M40 28 L56 32 M40 28 L26 36 M40 28 L42 10" stroke="#fbbf24" stroke-width="2.6" stroke-linecap="round" class="vh-spark-burst"/>',
            '  <circle cx="40" cy="28" r="5" fill="#fef08a" class="vh-spark-core"/>',
            '</svg>',
            '<div class="vh-station-truck-slot vh-oficina-truck-slot' + (cOf.offline ? ' offline' : '') + '" data-eq="' + esc(cOf.idEquipamento || cOf.numero) + '" data-frota-num="' + esc(cOf.numero) + '" title="Caminhão em manutenção dentro da Oficina Mecânica da Usina">',
            '  <span class="vh-sprite-plate bay">' + esc(cOf.numero) + '</span>',
            '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco na Oficina da Usina ' + esc(cOf.numero) + '">',
            '</div>'
          ].join('');
        }
      } else {
        oficinaBadge.className = 'vh-zone-badge';
        oficinaBadge.textContent = '🟢 OFICINA LIVRE (986)';
        oficinaHudSlot.innerHTML = '';
        if (oficinaTruckContainer.dataset.activeKey) {
          oficinaTruckContainer.dataset.activeKey = '';
          oficinaTruckContainer.innerHTML = '';
        }
      }
      overlayEl.querySelector('#vh-oficina-count').textContent = String(oficinaLista.length);
      overlayEl.querySelector('#vh-oficina-list').innerHTML = oficinaLista.length
        ? oficinaLista.map(function (c) {
          var apOf = c.apontamentoParada || {};
          var durOf = TrackerMod.formatarMin((c.temposVivos && c.temposVivos.oficina_usina) || 0);
          return '<span class="vh-station-chip oficina" data-eq="' + esc(c.idEquipamento || c.numero) + '" title="Clique para focar no mapa">' +
            esc('🔧 Frota ' + c.numero + ' · ' + (apOf.rotulo || c.operacao || '986 Manutenção') + ' (' + durOf + ')' + (c.offline ? ' · 🔌 Off' : '')) +
            '</span>';
        }).join('')
        : '<span class="vh-wait-empty" style="padding:6px;">Nenhum caminhão da Vinhaça em manutenção na Oficina agora.</span>';
    }

    // 4B) ESTAÇÃO 3D DA USINA: Lavador de Frota (929 - LAVAGEM)
    var lavadorPanel = overlayEl.querySelector('#vh-lavador-panel');
    var lavadorBadge = overlayEl.querySelector('#vh-lavador-badge');
    var lavadorHudSlot = overlayEl.querySelector('#vh-lavador-hud-slot');
    var lavadorTruckContainer = overlayEl.querySelector('#vh-lavador-truck-container');
    if (lavadorPanel) {
      lavadorPanel.classList.toggle('ativo-lavador', lavadorLista.length > 0);
      if (lavadorLista.length > 0) {
        var cLav = lavadorLista[0];
        var lavKey = String(cLav.numero) + (cLav.offline ? ':off' : ':on');
        lavadorBadge.className = 'vh-zone-badge lavagem';
        lavadorBadge.textContent = '🚿 LAVANDO (929) · FROTA ' + cLav.numero + (lavadorLista.length > 1 ? ' (+' + (lavadorLista.length - 1) + ')' : '');
        lavadorHudSlot.innerHTML = renderizarHudBubble(cLav, true);
        if (lavadorTruckContainer.dataset.activeKey !== lavKey) {
          lavadorTruckContainer.dataset.activeKey = lavKey;
          lavadorTruckContainer.innerHTML = [
            '<svg class="vh-wash-spray-fx" viewBox="0 0 180 110" fill="none" aria-hidden="true">',
            '  <path d="M36 10 L52 72" stroke="#38bdf8" stroke-width="3.2" stroke-linecap="round" class="vh-water-jet"/>',
            '  <path d="M62 8 L70 76" stroke="#bae6fd" stroke-width="3.2" stroke-linecap="round" class="vh-water-jet j2"/>',
            '  <path d="M98 10 L96 78" stroke="#38bdf8" stroke-width="3.2" stroke-linecap="round" class="vh-water-jet"/>',
            '  <path d="M128 14 L118 76" stroke="#7dd3fc" stroke-width="3.2" stroke-linecap="round" class="vh-water-jet j2"/>',
            '  <circle cx="52" cy="76" r="6" fill="rgba(224,242,254,0.75)" class="vh-foam-bubble"/>',
            '  <circle cx="88" cy="80" r="8" fill="rgba(186,230,253,0.72)" class="vh-foam-bubble b2"/>',
            '  <circle cx="120" cy="78" r="6.5" fill="rgba(224,242,254,0.75)" class="vh-foam-bubble b3"/>',
            '</svg>',
            '<div class="vh-station-truck-slot vh-lavador-truck-slot' + (cLav.offline ? ' offline' : '') + '" data-eq="' + esc(cLav.idEquipamento || cLav.numero) + '" data-frota-num="' + esc(cLav.numero) + '" title="Caminhão em lavagem dentro do Lavador da Usina">',
            '  <span class="vh-sprite-plate bay">' + esc(cLav.numero) + '</span>',
            '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco no Lavador da Usina ' + esc(cLav.numero) + '">',
            '</div>'
          ].join('');
        }
      } else {
        lavadorBadge.className = 'vh-zone-badge';
        lavadorBadge.textContent = '🟢 LAVADOR LIVRE (929)';
        lavadorHudSlot.innerHTML = '';
        if (lavadorTruckContainer.dataset.activeKey) {
          lavadorTruckContainer.dataset.activeKey = '';
          lavadorTruckContainer.innerHTML = '';
        }
      }

      var lavagens = lavadorLista.map(function (c) {
        return {
          idEquipamento: c.idEquipamento || c.numero,
          numero: c.numero,
          duracaoMs: (c.temposVivos && c.temposVivos.lavagem) || 0,
          ativo: true
        };
      }).concat(historicoLavador.slice(0, 10));

      overlayEl.querySelector('#vh-lavador-log-count').textContent = String(lavagens.length);
      overlayEl.querySelector('#vh-lavador-log').innerHTML = lavagens.length
        ? lavagens.map(function (l) {
          return '<span class="vh-station-chip lavagem"' + (l.idEquipamento ? ' data-eq="' + esc(l.idEquipamento) + '"' : '') + '>' +
            esc((l.ativo ? '🚿 ' : '✅ ') + 'Frota ' + l.numero + ' · 929 Lavagem (' + TrackerMod.formatarMin(l.duracaoMs) + ')') +
            '</span>';
        }).join('')
        : '<span class="vh-wait-empty" style="padding:6px;">Nenhuma lavagem (929) registrada neste turno.</span>';
    }

    // 4C) ESTAÇÃO 3D DA USINA: Posto de Combustível & Lubrificação (901 / 906)
    var postoPanel = overlayEl.querySelector('#vh-posto-panel');
    var postoBadge = overlayEl.querySelector('#vh-posto-badge');
    var postoHudSlot = overlayEl.querySelector('#vh-posto-hud-slot');
    var postoTruckContainer = overlayEl.querySelector('#vh-posto-truck-container');
    postoPanel.classList.toggle('ativo-posto', noPostoLista.length > 0);
    if (noPostoLista.length > 0) {
      var cP = noPostoLista[0];
      var corFluxo = cP.postoAtual && cP.postoAtual.codigo === '906' ? '#38bdf8' : '#fbbf24';
      var postoKey = String(cP.numero) + ':' + corFluxo + (cP.offline ? ':off' : ':on');
      postoBadge.textContent = (cP.postoAtual ? cP.postoAtual.rotulo : 'ABASTECENDO') + ' · FROTA ' + cP.numero;
      postoHudSlot.innerHTML = renderizarHudBubble(cP, true);
      if (postoTruckContainer.dataset.activeKey !== postoKey) {
        postoTruckContainer.dataset.activeKey = postoKey;
        postoTruckContainer.innerHTML = [
          '<svg class="vh-fuel-hose-fx" viewBox="0 0 90 60" fill="none" aria-hidden="true">',
          '  <path d="M8 12 C28 52, 58 52, 82 28" stroke="#1e293b" stroke-width="8" stroke-linecap="round"/>',
          '  <path d="M8 12 C28 52, 58 52, 82 28" stroke="' + corFluxo + '" stroke-width="4" stroke-linecap="round" class="vh-hose-flow"/>',
          '</svg>',
          '<div class="vh-posto-truck-slot' + (cP.offline ? ' offline' : '') + '" data-eq="' + esc(cP.idEquipamento || cP.numero) + '" data-frota-num="' + esc(cP.numero) + '" title="Caminhão no Posto de Combustível / Lubrificação">',
          '  <span class="vh-sprite-plate bay">' + esc(cP.numero) + '</span>',
          '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco no Posto da Usina ' + esc(cP.numero) + '">',
          '</div>'
        ].join('');
      }
    } else {
      postoBadge.textContent = '🟢 POSTO LIVRE (901 / 906)';
      postoHudSlot.innerHTML = '';
      if (postoTruckContainer.dataset.activeKey) {
        postoTruckContainer.dataset.activeKey = '';
        postoTruckContainer.innerHTML = '';
      }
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

    // 4C.1) MODO AUTOMATIZADO + DOCK FLUTUANTE (Usina 25 · Oficina 986 · Lavador 929 · Posto 901/906)
    // Usina e estações livres ficam minimizadas flutuando; assim que um caminhão entrar na Usina ou apontar 986/929/901/906, abrem automaticamente!
    var usinaComplex = overlayEl.querySelector('#vh-usina-complex');
    var stationsGrid = overlayEl.querySelector('#vh-usina-stations-grid');
    var floatingDock = overlayEl.querySelector('#vh-floating-dock');

    var usinaAtiva = naUsinaLista.length > 0;
    var usinaVisivel = usinaAtiva || !!estacoesExpandidasManual.usina;
    if (usinaPanel) {
      usinaPanel.classList.toggle('station-minimizada', !usinaVisivel);
      usinaPanel.classList.toggle('station-auto-open', usinaAtiva);
    }
    var usinaMinBtn = overlayEl.querySelector('#vh-usina-min-btn');
    if (usinaMinBtn) usinaMinBtn.classList.toggle('hide', usinaAtiva || !usinaVisivel);
    var dockUsinaBtn = overlayEl.querySelector('#vh-dock-usina');
    if (dockUsinaBtn) dockUsinaBtn.classList.toggle('hide', usinaVisivel);
    var dockUsinaSub = overlayEl.querySelector('#vh-dock-usina-sub');
    if (dockUsinaSub) dockUsinaSub.textContent = 'Livre';

    var cfgEstacoes = [
      {
        chave: 'oficina',
        panel: oficinaPanel,
        ativa: oficinaLista.length > 0,
        minBtn: overlayEl.querySelector('#vh-oficina-min-btn'),
        dockBtn: overlayEl.querySelector('#vh-dock-oficina'),
        dockSub: overlayEl.querySelector('#vh-dock-oficina-sub'),
        subTxt: 'Livre'
      },
      {
        chave: 'lavador',
        panel: lavadorPanel,
        ativa: lavadorLista.length > 0,
        minBtn: overlayEl.querySelector('#vh-lavador-min-btn'),
        dockBtn: overlayEl.querySelector('#vh-dock-lavador'),
        dockSub: overlayEl.querySelector('#vh-dock-lavador-sub'),
        subTxt: historicoLavador.length ? ('Livre · ' + historicoLavador.length + ' hoje') : 'Livre'
      },
      {
        chave: 'posto',
        panel: postoPanel,
        ativa: noPostoLista.length > 0,
        minBtn: overlayEl.querySelector('#vh-posto-min-btn'),
        dockBtn: overlayEl.querySelector('#vh-dock-posto'),
        dockSub: overlayEl.querySelector('#vh-dock-posto-sub'),
        subTxt: historicoPosto.length ? ('Livre · ' + historicoPosto.length + ' hoje') : 'Livre'
      }
    ];
    var qtdAbertas = 0;
    var qtdMinimizadas = usinaVisivel ? 0 : 1;
    for (var stIdx = 0; stIdx < cfgEstacoes.length; stIdx += 1) {
      var st = cfgEstacoes[stIdx];
      var visivel = st.ativa || !!estacoesExpandidasManual[st.chave];
      if (visivel) qtdAbertas += 1;
      else qtdMinimizadas += 1;
      if (st.panel) {
        st.panel.classList.toggle('station-minimizada', !visivel);
        st.panel.classList.toggle('station-auto-open', st.ativa);
      }
      if (st.minBtn) {
        st.minBtn.classList.toggle('hide', st.ativa || !visivel);
      }
      if (st.dockBtn) {
        st.dockBtn.classList.toggle('hide', visivel);
      }
      if (st.dockSub) {
        st.dockSub.textContent = st.subTxt;
      }
    }
    if (stationsGrid) {
      stationsGrid.classList.toggle('hide', qtdAbertas === 0);
      stationsGrid.dataset.abertas = String(qtdAbertas);
    }
    if (usinaComplex) {
      usinaComplex.classList.toggle('hide', !usinaVisivel && qtdAbertas === 0);
    }
    if (floatingDock) {
      floatingDock.classList.toggle('hide', qtdMinimizadas === 0);
    }

    // 4D) CIDADE — OFICINA EXTERNA / TERCEIROS (948): OCULTA por padrão, aparece automaticamente quando houver apontamento 948!
    var cidadePanel = overlayEl.querySelector('#vh-cidade-panel');
    if (cidadePanel) {
      var cidadeTruckContainer = overlayEl.querySelector('#vh-cidade-truck-container');
      cidadePanel.classList.toggle('hide', totalOficinaExterna === 0);
      if (totalOficinaExterna > 0) {
        var cidadeBadge = overlayEl.querySelector('#vh-cidade-badge');
        var cidadeCardsEl = overlayEl.querySelector('#vh-cidade-cards');
        overlayEl.querySelector('#vh-cidade-count').textContent = String(totalOficinaExterna);

        var destaqueCam = oficinaExternaLista[0] || null;
        var destaqueTr = !destaqueCam ? tratoresOficinaExterna[0] : null;
        var destaqueNum = destaqueCam ? ('Frota ' + destaqueCam.numero) : ('Trator ' + destaqueTr.numero);
        var destaqueEqId = destaqueCam ? (destaqueCam.idEquipamento || destaqueCam.numero) : (destaqueTr.id || destaqueTr.numero);
        var destaqueImg = destaqueCam ? 'assets/vinhaca/scania-9eixos.webp' : 'assets/vinhaca/trator-vinhaca.webp';
        var destaqueOff = (destaqueCam && destaqueCam.offline) || (destaqueTr && destaqueTr.offline);
        var destaqueAlt = destaqueCam
          ? ('Scania Branco na Oficina Externa na Cidade ' + destaqueCam.numero)
          : ('Trator na Oficina Externa na Cidade ' + destaqueTr.numero);

        if (cidadeBadge) {
          cidadeBadge.textContent = '🏙️ OFICINA TERCEIRO (948) · ' + destaqueNum.toUpperCase() + (totalOficinaExterna > 1 ? ' (+' + (totalOficinaExterna - 1) + ')' : '');
        }
        if (cidadeTruckContainer) {
          var cidKey = String(destaqueEqId) + ':' + destaqueImg + (destaqueOff ? ':off' : ':on');
          if (cidadeTruckContainer.dataset.activeKey !== cidKey) {
            cidadeTruckContainer.dataset.activeKey = cidKey;
            cidadeTruckContainer.innerHTML = [
              '<span class="vh-cidade-beacon" aria-hidden="true"></span>',
              '<svg class="vh-cidade-spark-fx" viewBox="0 0 80 60" fill="none" aria-hidden="true">',
              '  <path d="M40 28 L30 14 M40 28 L52 16 M40 28 L56 32 M40 28 L26 36 M40 28 L42 10" stroke="#fbbf24" stroke-width="2.6" stroke-linecap="round" class="vh-spark-burst"/>',
              '  <circle cx="40" cy="28" r="5" fill="#fef08a" class="vh-spark-core"/>',
              '</svg>',
              '<div class="vh-cidade-truck-slot' + (destaqueOff ? ' offline' : '') + '" data-eq="' + esc(destaqueEqId) + '" title="Equipamento em Manutenção Oficina de Terceiro na Cidade (948)">',
              '  <span class="vh-sprite-plate bay">' + esc(destaqueCam ? destaqueCam.numero : destaqueTr.numero) + '</span>',
              '  <img class="vh-truck-img-raw" src="' + destaqueImg + '" alt="' + esc(destaqueAlt) + '">',
              '</div>'
            ].join('');
          }
        }
        if (cidadeCardsEl) {
          var cardsCidade = oficinaExternaLista.map(function (c) {
            var tempoCid = c.offline && c.atrasoSeg >= 60
              ? '🔌 Off há ' + TrackerMod.formatarMin(c.atrasoSeg * 1000)
              : '⏱ ' + TrackerMod.formatarCronometro((c.temposVivos && c.temposVivos.oficina_externa) || 0);
            var offCid = c.offline
              ? '🔌 Offline · Chave Geral' + (c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : '')
              : '';
            return [
              '<div class="vh-usina-truck-card cidade-card' + (c.offline ? ' offline' : '') + '" data-eq="' + esc(c.idEquipamento || c.numero) + '" data-frota-num="' + esc(c.numero) + '" title="Clique para focar no mapa">',
              '  <div class="vh-hud-top" style="width:100%">',
              '    <span class="vh-hud-frota">' + renderizarPlacaFrota(c.numero, { tamanho: 'md' }) + '</span>',
              '    <span class="vh-hud-vel">' + esc(tempoCid) + '</span>',
              '  </div>',
              '  ' + renderizarMotoristaPill(c.operador, true),
              '  <div class="vh-apont-badge">🏙️ Manut. Oficina de Terceiro (948)</div>',
              '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco na Oficina Externa ' + esc(c.numero) + '">',
              '  <div class="vh-hud-tags" style="justify-content:center">',
              '    <span class="vh-tag cidade">📍 Cidade · Oficina Externa</span>',
              (offCid ? '    <span class="vh-tag offline">' + esc(offCid) + '</span>' : ''),
              '  </div>',
              '</div>'
            ].join('');
          }).concat(tratoresOficinaExterna.map(function (t) {
            var offT = t.offline
              ? '🔌 Offline' + (t.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(t.atrasoSeg * 1000) + ')' : '')
              : '';
            return [
              '<div class="vh-usina-truck-card cidade-card' + (t.offline ? ' offline' : '') + '" data-eq="' + esc(t.id || t.numero) + '" data-frota-num="' + esc(t.numero) + '" title="Clique para focar no mapa">',
              '  <div class="vh-hud-top" style="width:100%">',
              '    <span class="vh-hud-frota">' + renderizarPlacaFrota(t.numero, { trator: true, tamanho: 'md' }) + '</span>',
              '    <span class="vh-hud-vel">🏙️ Cidade</span>',
              '  </div>',
              '  ' + renderizarMotoristaPill(t.operador, true),
              '  <div class="vh-apont-badge">🏙️ Manut. Oficina de Terceiro (948)</div>',
              '  <img class="vh-truck-img-raw" src="assets/vinhaca/trator-vinhaca.webp" alt="Trator na Oficina Externa ' + esc(t.numero) + '">',
              '  <div class="vh-hud-tags" style="justify-content:center">',
              '    <span class="vh-tag cidade">📍 Cidade · Oficina Externa</span>',
              (offT ? '    <span class="vh-tag offline">' + esc(offT) + '</span>' : ''),
              '  </div>',
              '</div>'
            ].join('');
          }));
          cidadeCardsEl.innerHTML = cardsCidade.join('');
        }
      } else if (cidadeTruckContainer && cidadeTruckContainer.dataset.activeKey) {
        cidadeTruckContainer.dataset.activeKey = '';
        cidadeTruckContainer.innerHTML = '';
      }
    }

    // 5) ZONA ESQUERDA: Baia Base Fundo 14 + Pátio de Aguarde
    var bayStage = overlayEl.querySelector('#vh-bay-stage');
    var bayPill = overlayEl.querySelector('#vh-bay-pill');
    var bayHudSlot = overlayEl.querySelector('#vh-bay-hud-slot');
    var bayContainer = overlayEl.querySelector('#vh-bay-truck-container');
    bayStage.classList.toggle('carregando-ativo', carregandoLista.length > 0);
    if (carregandoLista.length > 0) {
      var cBay = carregandoLista[0];
      var nivelBay = calcularNivelTanque(cBay);
      var bayKey = String(cBay.numero);
      bayPill.textContent = '🧪 CARREGANDO FROTA ' + cBay.numero + ' · ' + nivelBay + '%';
      if (bayHudSlot) bayHudSlot.innerHTML = renderizarHudBubble(cBay, true);
      if (bayContainer.dataset.activeKey !== bayKey) {
        bayContainer.dataset.activeKey = bayKey;
        bayContainer.innerHTML = [
          '<span class="vh-tank-vapor v1" aria-hidden="true"></span>',
          '<span class="vh-tank-vapor v2" aria-hidden="true"></span>',
          '<svg class="vh-pour-fx" viewBox="0 0 120 120" fill="none" aria-hidden="true">',
          '  <path d="M36 6 L20 96" stroke="#d97706" stroke-width="5.2" stroke-linecap="round" class="vh-pour-stream"/>',
          '  <path d="M84 10 L96 94" stroke="#f59e0b" stroke-width="5.2" stroke-linecap="round" class="vh-pour-stream"/>',
          '  <ellipse cx="20" cy="98" rx="11" ry="4.2" fill="#fbbf24" class="vh-pour-splash"/>',
          '  <ellipse cx="96" cy="96" rx="11" ry="4.2" fill="#fcd34d" class="vh-pour-splash"/>',
          '</svg>',
          '<div class="vh-bay-truck-slot" data-eq="' + esc(cBay.idEquipamento || cBay.numero) + '" data-frota-num="' + esc(cBay.numero) + '" title="Caminhão carregando dentro da Base Fundo 14">',
          '  <span class="vh-sprite-plate bay">' + esc(cBay.numero) + '</span>',
          '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Carregando na Base Fundo 14">',
          '  <div class="vh-tank-meter"><div class="vh-tank-fill" style="width:' + nivelBay + '%"></div></div>',
          '</div>'
        ].join('');
      } else {
        var fillBay = bayContainer.querySelector('.vh-tank-fill');
        if (fillBay) fillBay.style.width = nivelBay + '%';
      }
    } else {
      bayPill.textContent = '🟢 BAIA LIVRE · AGUARDANDO CAMINHÃO';
      if (bayHudSlot) bayHudSlot.innerHTML = '';
      if (bayContainer.dataset.activeKey) {
        bayContainer.dataset.activeKey = '';
        bayContainer.innerHTML = '';
      }
    }

    overlayEl.querySelector('#vh-wait-carreg-count').textContent = String(filaBase.length);
    overlayEl.querySelector('#vh-wait-carreg-list').innerHTML = filaBase.length
      ? filaBase.map(function (c) {
        return '<div class="vh-wait-truck-item' + (c.alertaManutencaoForaUsina ? ' vh-card-manut-alerta' : '') + (c.offline ? ' offline' : '') + '" data-eq="' + esc(c.idEquipamento || c.numero) + '">' +
          renderizarHudBubble(c, true) +
          (c.emChuva ? '<span class="vh-tag trator" style="margin-bottom:3px">🌧️ Chuva (902)</span>' : '') +
          (c.offline ? '<span class="vh-tag offline" style="margin-bottom:3px">🔌 Offline · Chave Geral' + (c.atrasoSeg >= 60 ? ' (' + esc(TrackerMod.formatarMin(c.atrasoSeg * 1000)) + ')' : '') + '</span>' : '') +
          '<img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Aguardando Carregamento ' + esc(c.numero) + '">' +
          '</div>';
      }).join('')
      : '<div class="vh-wait-empty">Nenhum caminhão na fila de carregamento.</div>';

    // 6) ZONA CENTRAL: Rodovia Real com reconciliação DOM chaveada 60fps (SOMENTE caminhões ONLINE em trânsito!)
    atualizarFaixaRodoviaDom(overlayEl.querySelector('#vh-trucks-ida'), pistaIda, 'ida');
    atualizarFaixaRodoviaDom(overlayEl.querySelector('#vh-trucks-volta'), pistaVolta, 'volta');

    // 7) ZONA DIREITA: Roça — Chuva animada + Descarga Lado a Lado + Status dos 3 Tratores + Parados por Manutenção/Chuva/Offline na Roça + Fila Descarga
    var rocaZone = overlayEl.querySelector('#vh-zone-roca');
    var rocaBadge = overlayEl.querySelector('#vh-roca-status-badge');
    var temManutNaRoca = paradoRocaLista.some(function (c) { return c.alertaManutencaoForaUsina; }) || trAlertasManut.length > 0;
    if (rocaZone) rocaZone.classList.toggle('chovendo-roca', chovendoNaRoca);
    if (rocaBadge) {
      if (temManutNaRoca) {
        rocaBadge.className = 'vh-zone-badge manut';
        rocaBadge.textContent = '🚨 ALERTA MANUTENÇÃO NA ROÇA';
      } else {
        rocaBadge.className = 'vh-zone-badge ' + (chovendoNaRoca ? 'chuva' : 'roca');
        rocaBadge.textContent = chovendoNaRoca ? '🌧️ CHUVA NA ROÇA' : 'CAMPO';
      }
    }

    var unloadStage = overlayEl.querySelector('#vh-unload-stage');
    var unloadContent = overlayEl.querySelector('#vh-unload-content');
    unloadStage.classList.toggle('descarga-ativa', descarregandoLista.length > 0);
    if (descarregandoLista.length > 0) {
      var descKey = 'desc:' + descarregandoLista.map(function (c) {
        return String(c.numero) + ':' + String(c.tratorFrota || '') + ':' + String(c.tratorOperador || '');
      }).join('|');
      if (unloadContent.dataset.activeKey !== descKey) {
        unloadContent.dataset.activeKey = descKey;
        unloadContent.innerHTML = descarregandoLista.map(function (c) {
          var nivelDesc = calcularNivelTanque(c);
          var volRestM3 = ((nivelDesc / 100) * CAPACIDADE_RODOTREM_M3).toFixed(1);
          var tratorTxt = c.tratorFrota
            ? 'Trator ' + c.tratorFrota + (c.tratorOperador ? ' (' + c.tratorOperador + ')' : '')
            : 'Trator Aplicador';
          return [
            '<div class="vh-unload-pair" data-eq="' + esc(c.idEquipamento || c.numero) + '" data-frota-num="' + esc(c.numero) + '" title="Clique para abrir telemetria completa no Cockpit">',
            '  <div class="vh-unload-hud-slot">' + renderizarHudBubble(c, true) + '</div>',
            '  <div class="vh-unload-visual">',
            '    <span class="vh-beacon-glow" aria-hidden="true"></span>',
            '    <span class="vh-tma-spray" aria-hidden="true"></span>',
            '    <svg class="vh-tma-injectors-fx" viewBox="0 0 90 36" fill="none" aria-hidden="true">',
            '      <path d="M20 4 L18 32" stroke="#f59e0b" stroke-width="3" stroke-linecap="round" class="vh-inj-jet"/>',
            '      <path d="M45 4 L45 33" stroke="#fbbf24" stroke-width="3.2" stroke-linecap="round" class="vh-inj-jet j2"/>',
            '      <path d="M70 4 L72 32" stroke="#d97706" stroke-width="3" stroke-linecap="round" class="vh-inj-jet j3"/>',
            '    </svg>',
            '    <img class="vh-unload-truck-img" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Descarregando ' + esc(c.numero) + '">',
            '    <svg class="vh-transfer-hose" viewBox="0 0 120 48" fill="none" aria-hidden="true">',
            '      <path d="M6 26 C35 44, 85 44, 114 22" stroke="#0f172a" stroke-width="9.5" stroke-linecap="round"/>',
            '      <path d="M6 26 C35 44, 85 44, 114 22" stroke="#f59e0b" stroke-width="4.5" stroke-linecap="round" class="vh-hose-flow"/>',
            '      <circle cx="8" cy="26" r="4.5" fill="#fbbf24" stroke="#78350f" stroke-width="1.5"/>',
            '      <circle cx="112" cy="22" r="4.5" fill="#fbbf24" stroke="#78350f" stroke-width="1.5"/>',
            '    </svg>',
            '    <img class="vh-unload-tractor-img" src="assets/vinhaca/trator-vinhaca.webp" alt="Trator com Aplicador de Vinhaça TMA">',
            '  </div>',
            '  <div class="vh-hud-tags" style="justify-content:space-between">',
            '    <span class="vh-tag destaque vh-unload-tank-tag">🚛 ' + volRestM3 + ' m³ (' + nivelDesc + '%) · ⚡ PTO ~195 m³/h</span>',
            '    <span class="vh-tag trator">🚜 ' + esc(tratorTxt) + '</span>',
            '  </div>',
            '</div>'
          ].join('');
        }).join('');
      } else {
        var pairs = unloadContent.querySelectorAll('.vh-unload-pair');
        descarregandoLista.forEach(function (c, idxP) {
          var pair = pairs[idxP];
          if (!pair) return;
          var hudP = pair.querySelector('.vh-unload-hud-slot');
          if (hudP) hudP.innerHTML = renderizarHudBubble(c, true);
          var tankP = pair.querySelector('.vh-unload-tank-tag');
          if (tankP) {
            var nd = calcularNivelTanque(c);
            tankP.textContent = '🚛 ' + ((nd / 100) * CAPACIDADE_RODOTREM_M3).toFixed(1) + ' m³ (' + nd + '%) · ⚡ PTO ~195 m³/h';
          }
        });
      }
    } else {
      var standbyKey = 'standby:' + (chovendoNaRoca ? '1' : '0');
      if (unloadContent.dataset.activeKey !== standbyKey) {
        unloadContent.dataset.activeKey = standbyKey;
        var lblTratores = chovendoNaRoca
          ? '🌧️ Tratores parados por chuva na roça'
          : 'Tratores (32268 · 32270 · 32271) · Prontos no Talhão';
        unloadContent.innerHTML = [
          '<div class="vh-standby-tractor">',
          '  <span class="vh-beacon-glow standby" aria-hidden="true"></span>',
          '  <img src="assets/vinhaca/trator-vinhaca.webp" alt="Trator New Holland T8 com Aplicador TMA">',
          '  <span class="vh-standby-label">🚜 ' + esc(lblTratores) + '</span>',
          '</div>'
        ].join('');
      }
    }

    // Strip de status em tempo real dos 3 tratores oficiais (32268, 32270, 32271) com nome do operador, telemetria e alerta se manutenção fora da Usina
    var t8Grid = overlayEl.querySelector('#vh-t8-status-grid');
    if (t8Grid) {
      t8Grid.innerHTML = tratoresLista.length
        ? tratoresLista.map(function (t) {
          var ptTr = inferirTelemetriaPowertrain(t, true);
          var focoTr = focoTelemetriaNum && String(t.numero) === String(focoTelemetriaNum);
          var cls = 'vh-t8-pill' + (t.emOficinaExterna ? ' cidade' : '') + (t.alertaManutencaoForaUsina ? ' manut-alerta' : '') + (t.emChuva ? ' chuva' : '') + (t.offline ? ' offline' : '') + (focoTr ? ' foco-cockpit' : '');
          var stTxt = t.emOficinaExterna
            ? '🏙️ Oficina Terceiro (948)'
            : (t.emChuva
              ? '🌧️ Chuva (902)'
              : (t.apontamento && t.apontamento.rotulo ? (t.apontamento.icone + ' ' + t.apontamento.rotulo) : (t.operacao || 'Online')));
          if (t.offline) {
            var durOffT = t.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(t.atrasoSeg * 1000) + ')' : '';
            if (t.apontamento && t.apontamento.tipo === 'offline_chave_geral') {
              stTxt += durOffT;
            } else {
              stTxt += ' · 🔌 Off' + durOffT;
            }
          }
          var telTrTxt = ptTr.motorOn
            ? ((ptTr.vel > 0 ? ptTr.vel + ' km/h · ' : '') + ptTr.rpm + ' RPM')
            : 'Motor OFF';
          return '<div class="' + cls + '" data-eq="' + esc(t.id || t.numero) + '" data-frota-num="' + esc(t.numero) + '" title="Clique para inspecionar Trator ' + esc(t.numero) + ' no Cockpit 3D">' +
            (t.alertaManutencaoForaUsina ? renderizarAlertaManutencaoTopo(t) : '') +
            '<div class="vh-t8-row">' +
            renderizarPlacaFrota(t.numero, { trator: true, tamanho: 'md' }) +
            '<span class="vh-t8-rpm">' + esc(telTrTxt) + '</span>' +
            (t.operador ? '<span class="vh-t8-op">🧑‍✈️ ' + esc(t.operador) + '</span>' : '') +
            '<span>' + esc(t.local || 'Campo') + '</span>' +
            '<span>' + esc(stTxt) + '</span>' +
            '</div>' +
            '</div>';
        }).join('')
        : '';
    }

    // Painel de caminhões Parados na Roça (Manutenção fora da Usina com alerta em cima da frota + Chuva / Offline)
    var paradoRocaYard = overlayEl.querySelector('#vh-parado-roca-yard');
    if (paradoRocaYard) {
      paradoRocaYard.classList.toggle('hide', paradoRocaLista.length === 0);
      paradoRocaYard.classList.toggle('tem-alerta-manut', paradoRocaLista.some(function (c) { return c.alertaManutencaoForaUsina; }));
      var paradoRocaHead = paradoRocaYard.querySelector('.vh-wait-head span:first-child');
      if (paradoRocaHead) {
        paradoRocaHead.textContent = paradoRocaLista.some(function (c) { return c.alertaManutencaoForaUsina; })
          ? '🚨 Manutenção / Chuva / Offline na Roça'
          : '🌧️ Parados por Chuva / Offline na Roça';
      }
      overlayEl.querySelector('#vh-parado-roca-count').textContent = String(paradoRocaLista.length);
      overlayEl.querySelector('#vh-parado-roca-list').innerHTML = paradoRocaLista.map(function (c) {
        var apR = c.apontamentoParada || { icone: '🌧️', rotulo: c.operacao || 'Parado na Roça' };
        var tempoR = c.offline && c.atrasoSeg >= 60
          ? '🔌 Off há ' + TrackerMod.formatarMin(c.atrasoSeg * 1000)
          : '⏱ ' + TrackerMod.formatarCronometro((c.temposVivos && c.temposVivos.parado_roca) || 0);
        var offR = c.offline
          ? '🔌 Offline · Chave Geral' + (c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : '')
          : '';
        var clsRocaCard = 'vh-usina-truck-card' + (c.alertaManutencaoForaUsina ? ' manutencao vh-card-manut-alerta' : (c.emChuva ? ' chuva' : '')) + (c.offline ? ' offline' : '');
        return [
          '<div class="' + clsRocaCard + '" data-eq="' + esc(c.idEquipamento || c.numero) + '" data-frota-num="' + esc(c.numero) + '" title="Clique para inspecionar telemetria no Cockpit 3D">',
          renderizarAlertaManutencaoTopo(c),
          '  <div class="vh-hud-top" style="width:100%">',
          '    <span class="vh-hud-frota">' + renderizarPlacaFrota(c.numero, { tamanho: 'md' }) + '</span>',
          '    <span class="vh-hud-vel">' + esc(tempoR) + '</span>',
          '  </div>',
          '  ' + renderizarMotoristaPill(c.operador, true),
          '  <div class="vh-apont-badge">' + esc(apR.icone + ' ' + apR.rotulo) + '</div>',
          '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Parado na Roça ' + esc(c.numero) + '">',
          '  <div class="vh-hud-tags" style="justify-content:center">',
          '    <span class="vh-tag trator">🌾 ' + esc(c.fundoDestino || c.localAtual || 'Na Roça') + '</span>',
          (offR ? '    <span class="vh-tag offline">' + esc(offR) + '</span>' : ''),
          (c.tratorFrota ? '    <span class="vh-tag trator">🚜 Trator ' + esc(c.tratorFrota) + '</span>' : ''),
          '  </div>',
          '</div>'
        ].join('');
      }).join('');
    }

    overlayEl.querySelector('#vh-wait-desc-count').textContent = String(filaDescarga.length);
    overlayEl.querySelector('#vh-wait-desc-list').innerHTML = filaDescarga.length
      ? filaDescarga.map(function (c) {
        return '<div class="vh-wait-truck-item' + (c.alertaManutencaoForaUsina ? ' vh-card-manut-alerta' : '') + (c.offline ? ' offline' : '') + '" data-eq="' + esc(c.idEquipamento || c.numero) + '" data-frota-num="' + esc(c.numero) + '">' +
          renderizarHudBubble(c, true) +
          '<img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Aguardando Descarregamento ' + esc(c.numero) + '">' +
          '</div>';
      }).join('')
      : '<div class="vh-wait-empty">Nenhum caminhão aguardando descarregamento na roça.</div>';

    // 7.5) TELEMETRIA AVANÇADA + COCKPIT 3D DO VEÍCULO EM FOCO
    renderizarTelemetriaAvancada(ativos, tratoresLista, historico);

    // 8) Tabela de Frota Ativa (aberta por padrão, com opção de minimizar para ganhar espaço na TV)
    var gridBottom = overlayEl.querySelector('#vh-grid-bottom');
    var cardAtivos = overlayEl.querySelector('#vh-card-ativos');
    var btnMinAtivos = overlayEl.querySelector('#vh-btn-min-ativos');
    if (gridBottom) gridBottom.classList.toggle('ativos-minimizado', tabelaAtivosMinimizada);
    if (cardAtivos) cardAtivos.classList.toggle('card-minimizado', tabelaAtivosMinimizada);
    if (btnMinAtivos) {
      btnMinAtivos.textContent = tabelaAtivosMinimizada ? '➕ Expandir' : '— Minimizar';
    }
    overlayEl.querySelector('#vh-ativos-count').textContent = String(ativos.length);
    if (tabelaAtivosMinimizada) {
      // mantém tabela recolhida via CSS sem reescrever DOM desnecessariamente
    } else if (!ativos.length) {
      overlayEl.querySelector('#vh-tabela-ativos').innerHTML =
        '<div class="vh-empty">' +
        (estadoTelemetriaDireta === 'carregando'
          ? '⏳ Buscando telemetria real dos caminhões <b>Transporte de Vinhaça</b> no portal SGPA...'
          : (estadoTelemetriaDireta === 'erro'
            ? '⚠️ Não foi possível ler a telemetria real agora (' + esc(erroTelemetriaDireta) + ').<br>Clique em <b>🔄 Atualizar</b> acima ou abra o <b>Monitoramento BP</b> principal na outra aba.'
            : 'Nenhum caminhão do grupo <b>Transporte de Vinhaça</b> retornado na leitura atual.<br>Clique em <b>🔄 Atualizar</b> para consultar o SGPA novamente ou em <b>🎮 Simular 3D</b> para testar a animação.')) +
        '</div>';
    } else {
      overlayEl.querySelector('#vh-tabela-ativos').innerHTML = [
        '<table class="vh-table"><thead><tr>',
        '<th>Frota</th><th>Motorista</th><th>Fase</th><th>Apontamento / Paradas (c/ Fundo)</th><th>Ag. Carreg.</th><th>Carregamento</th><th>Ida</th><th>Ag. Desc.</th><th>Descarga</th><th>Local / Trator</th><th>Volta</th><th>Líquido</th><th>Passos</th>',
        '</tr></thead><tbody>',
        ativos.map(function (c) {
          var tv = c.temposVivos || {};
          var naAreaUsina = c.fase === F.NA_USINA || c.fase === F.OFICINA_USINA || c.fase === F.LAVAGEM || c.fase === F.POSTO_COMBUSTIVEL;
          var naCidade = c.fase === F.OFICINA_EXTERNA;
          var localTxt = naCidade
            ? 'Cidade · Oficina Externa'
            : (naAreaUsina
              ? (c.localAtual || 'Fundo 25 — Usina')
              : (c.fundoDestino || c.localAtual || '—'));
          var dest = localTxt + (!naAreaUsina && !naCidade && c.tratorFrota ? ' · Trator ' + c.tratorFrota : '');
          var ap = c.apontamentoParada || c.apontamentoUsina;
          var offSuf = c.offline
            ? ' · 🔌 Offline' + (c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : '')
            : '';
          var apontTxt = '';
          if (c.alertaManutencaoForaUsina) {
            apontTxt = '🚨 MANUT. FORA USINA · ' + (ap && ap.rotulo ? ap.rotulo : (c.operacao || '986 - Equip. Manutenção')) + offSuf;
          } else if (c.fase === F.OFICINA_EXTERNA) {
            apontTxt = '🏙️ Manut. Oficina Terceiro (948) (' + TrackerMod.formatarMin(tv.oficina_externa) + ')' + offSuf;
          } else if (c.fase === F.OFICINA_USINA) {
            apontTxt = '🔧 ' + (ap && ap.rotulo ? ap.rotulo : (c.operacao || 'Oficina Mecânica')) + ' (' + TrackerMod.formatarMin(tv.oficina_usina) + ')' + offSuf;
          } else if (c.fase === F.LAVAGEM) {
            apontTxt = '🚿 929 - Lavagem (' + TrackerMod.formatarMin(tv.lavagem) + ')' + offSuf;
          } else if (c.fase === F.POSTO_COMBUSTIVEL && c.postoAtual) {
            apontTxt = c.postoAtual.rotulo + ' (' + TrackerMod.formatarMin(tv.posto_combustivel) + ')';
          } else if ((c.fase === F.NA_USINA || c.fase === F.PARADO_ROCA) && ap) {
            apontTxt = ap.icone + ' ' + ap.rotulo + (ap.tipo === 'offline_chave_geral' && c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : (ap.tipo !== 'offline_chave_geral' ? offSuf : ''));
          } else if (c.passouPosto) {
            apontTxt = '⛽ Posto ' + c.passouPosto.codigo + ' (' + TrackerMod.formatarMin(c.passouPosto.duracaoMs || tv.posto_combustivel) + ')';
          } else if (c.passouLavador) {
            apontTxt = '🚿 Lavador 929 (' + TrackerMod.formatarMin(c.passouLavador.duracaoMs || tv.lavagem) + ')';
          } else {
            apontTxt = (c.operacao || '—') + offSuf;
          }
          var paradasAtivas = Array.isArray(c.paradas) ? c.paradas : [];
          var chipsParadaAtivo = paradasAtivas.length
            ? '<div class="vh-hist-paradas" style="margin-top:3px;">' + paradasAtivas.slice(0, 3).map(function (p) {
              return renderizarChipParadaComFundo(p);
            }).join('') + '</div>'
            : '';
          var drvCell = c.operador
            ? '<span class="vh-table-driver">' + DRIVER_SVG + '<span>' + esc(c.operador) + '</span></span>'
            : '<span class="vh-table-driver vazio">Sem motorista</span>';
          var rowCls = c.alertaManutencaoForaUsina ? ' class="vh-row-manut-alerta"' : (naCidade ? ' class="vh-row-cidade"' : '');
          var liqAtivo = Number(c.totalLiquidoMs != null ? c.totalLiquidoMs : c.totalMs) || 0;
          var parAtivo = Number(c.totalParadasMs) || 0;
          var chavePasso = c.cicloChave || c.numero;
          return '<tr' + rowCls + '>' +
            '<td>' + renderizarPlacaFrota(c.numero, { ciclo: c.cicloNumero || 1, tamanho: 'sm' }) + '</td>' +
            '<td>' + drvCell + '</td>' +
            '<td>' + esc((c.metaFase && c.metaFase.icone ? c.metaFase.icone + ' ' : '') + (c.metaFase ? c.metaFase.curto : c.fase)) + '</td>' +
            '<td><div>' + esc(apontTxt) + '</div>' + chipsParadaAtivo + '</td>' +
            '<td>' + (tv.aguardando_carregamento ? esc(TrackerMod.formatarMin(tv.aguardando_carregamento)) : '—') + '</td>' +
            '<td><b>' + (tv.carregando ? esc(TrackerMod.formatarMin(tv.carregando)) : '—') + '</b></td>' +
            '<td>' + (tv.ida_carregado ? esc(TrackerMod.formatarMin(tv.ida_carregado)) : '—') + '</td>' +
            '<td>' + (tv.aguardando_descarregamento ? esc(TrackerMod.formatarMin(tv.aguardando_descarregamento)) : '—') + '</td>' +
            '<td>' + (tv.descarregando ? esc(TrackerMod.formatarMin(tv.descarregando)) : '—') + '</td>' +
            '<td>' + esc(dest) + '</td>' +
            '<td>' + (tv.volta_vazio ? esc(TrackerMod.formatarMin(tv.volta_vazio)) : '—') + '</td>' +
            '<td title="Líquido s/ paradas' + (parAtivo > 0 ? (' · Paradas descontadas: ' + TrackerMod.formatarMin(parAtivo)) : '') + '"><b class="vh-ciclo-liquido">' + esc(TrackerMod.formatarMin(liqAtivo)) + '</b></td>' +
            '<td><button type="button" class="vh-step-btn" data-ver-passos="' + esc(chavePasso) + '" data-frota-label="Frota ' + esc(c.numero) + '">🧭 ' + ((c.passos && c.passos.length) || 1) + '</button></td>' +
            '</tr>';
        }).join(''),
        '</tbody></table>'
      ].join('');
    }

    // 9) Tabela de Ciclos Fechados (com TODAS as paradas detalhadas + Fundo + Total de Paradas + Ciclo Líquido descontando paradas)
    var relTela = obterRelatorioTelaAtual(historico, ativos);
    var histExibir = vhSupervisaoFiltroTurno === 'ao_vivo' ? historico : (relTela.viagensFechadas || []);
    var cardHist = overlayEl.querySelector('#vh-card-hist');
    var btnMinHist = overlayEl.querySelector('#vh-btn-min-hist');
    if (gridBottom) gridBottom.classList.toggle('hist-minimizado', tabelaHistMinimizada);
    if (cardHist) cardHist.classList.toggle('card-minimizado', tabelaHistMinimizada);
    if (btnMinHist) {
      btnMinHist.textContent = tabelaHistMinimizada ? '➕ Expandir' : '— Minimizar';
    }
    overlayEl.querySelector('#vh-hist-count').textContent = String(histExibir.length);
    if (tabelaHistMinimizada) {
      // mantém tabela recolhida via CSS sem reescrever DOM desnecessariamente
    } else if (!histExibir.length) {
      overlayEl.querySelector('#vh-tabela-hist').innerHTML =
        '<div class="vh-empty">Os ciclos completos aparecerão aqui assim que um caminhão retornar à Base Fundo 14.</div>';
    } else {
      overlayEl.querySelector('#vh-tabela-hist').innerHTML = [
        '<table class="vh-table"><thead><tr>',
        '<th>Turno</th><th>Frota</th><th>Motorista</th><th>Ciclo</th><th>Ag.Car.</th><th>Carreg.</th><th>Ida</th><th>Ag.Desc.</th><th>Descarga</th><th>Fundo / Trator</th><th>Volta</th><th>Paradas no Ciclo (c/ Fundo)</th><th>Total Paradas</th><th>Ciclo Líquido</th><th>Passos</th>',
        '</tr></thead><tbody>',
        histExibir.slice(0, 40).map(function (h) {
          var t = h.tempos || {};
          var hMot = h.motorista || h.operador || '';
          var hDrv = hMot
            ? '<span class="vh-table-driver">' + DRIVER_SVG + '<span>' + esc(hMot) + '</span></span>'
            : '<span class="vh-table-driver vazio">—</span>';
          var listaParadas = Array.isArray(h.paradas) ? h.paradas : [];
          var totalParadasMs = Number(h.totalParadasMs) || 0;
          var liquidoMs = typeof h.totalLiquidoMs === 'number' ? h.totalLiquidoMs : (Number(h.totalMs) || 0);
          var brutoMs = typeof h.totalBrutoMs === 'number' ? h.totalBrutoMs : (liquidoMs + totalParadasMs);
          var paradasHtml = listaParadas.length
            ? '<div class="vh-hist-paradas">' + listaParadas.map(renderizarChipParadaComFundo).join('') + '</div>'
            : '<span class="vh-stop-chip livre">✅ Sem paradas</span>';
          var totalParadasHtml = totalParadasMs > 0
            ? '<span class="vh-stop-total">' + esc(TrackerMod.formatarMin(totalParadasMs)) + '</span>'
            : '<span style="color:#64748b;">0s</span>';
          var tipLiq = totalParadasMs > 0
            ? 'Ciclo líquido (sem paradas): ' + TrackerMod.formatarMin(liquidoMs) + ' · Bruto: ' + TrackerMod.formatarMin(brutoMs) + ' · Descontado: ' + TrackerMod.formatarMin(totalParadasMs)
            : 'Ciclo completo sem paradas registradas';
          var turnoTag = h.turnoCodigo || (TrackerMod.obterTurnoVinhaca ? TrackerMod.obterTurnoVinhaca(h.encerradoEm || h.iniciadoEm).codigo : '—');
          var hNum = h.frota || h.numero;
          var hKey = h.cicloChave || h.id || hNum;
          return '<tr>' +
            '<td><span class="vh-turno-badge ' + esc(String(turnoTag).toLowerCase()) + '">' + esc(turnoTag) + '</span></td>' +
            '<td>' + renderizarPlacaFrota(hNum, { tamanho: 'sm' }) + '</td>' +
            '<td>' + hDrv + '</td>' +
            '<td>#' + esc(h.cicloNumero || 1) + '</td>' +
            '<td>' + (t.aguardando_carregamento ? esc(TrackerMod.formatarMin(t.aguardando_carregamento)) : '0s') + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.carregando)) + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.ida_carregado)) + '</td>' +
            '<td>' + (t.aguardando_descarregamento ? esc(TrackerMod.formatarMin(t.aguardando_descarregamento)) : '0s') + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.descarregando)) + '</td>' +
            '<td>' + esc((h.fundoDestino || '—') + (h.tratorFrota && h.tratorFrota !== '—' ? ' · Trator ' + h.tratorFrota : '')) + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.volta_vazio)) + '</td>' +
            '<td class="vh-td-paradas">' + paradasHtml + '</td>' +
            '<td>' + totalParadasHtml + '</td>' +
            '<td title="' + esc(tipLiq) + '"><b class="vh-ciclo-liquido">' + esc(TrackerMod.formatarMin(liquidoMs)) + '</b>' + (totalParadasMs > 0 ? '<div class="vh-bruto-sub">bruto ' + esc(TrackerMod.formatarMin(brutoMs)) + '</div>' : '') + '</td>' +
            '<td><button type="button" class="vh-step-btn" data-ver-passos="' + esc(hKey) + '" data-frota-label="Frota ' + esc(hNum) + ' · Ciclo #' + esc(h.cicloNumero || 1) + '">🧭 Passos</button></td>' +
            '</tr>';
        }).join(''),
        '</tbody></table>'
      ].join('');
    }

    // 10) Painéis de Supervisão: Cards T1/T2/T3, Viagens Incompletas e Paradas por Motivo / Fundo
    renderizarPaineisSupervisao(relTela);
    atualizarBadgeDbSync();
  }

  function renderizarChipParadaComFundo(p) {
    if (!p) return '';
    var clsP = 'vh-stop-chip';
    if (p.tipo === 'manutencao' || p.tipo === 'oficina_externa') clsP += ' manut';
    else if (p.tipo === 'abastecimento' || p.tipo === 'lubrificacao') clsP += ' posto';
    else if (p.tipo === 'lavagem') clsP += ' lavagem';
    else if (p.tipo === 'refeicao' || p.tipo === 'checklist') clsP += ' apoio';
    var fundoTxt = p.fundoRotulo || p.local || '';
    var fundoTag = fundoTxt ? ' <span class="vh-stop-fundo">📍 ' + esc(fundoTxt) + '</span>' : '';
    return '<span class="' + clsP + '">' + esc((p.icone ? p.icone + ' ' : '') + (p.rotulo || 'Parada') + ': ' + TrackerMod.formatarMin(p.duracaoMs)) + fundoTag + '</span>';
  }

  function obterRelatorioTelaAtual(historicoAtual, ativosAtual) {
    var chave = vhSupervisaoData + '|' + vhSupervisaoFiltroTurno;
    if (vhSupervisaoFiltroTurno !== 'ao_vivo' && vhRelatorioRemoto && vhRelatorioRemotoChave === chave) {
      return vhRelatorioRemoto;
    }
    var turnoFiltro = (vhSupervisaoFiltroTurno === 'T1' || vhSupervisaoFiltroTurno === 'T2' || vhSupervisaoFiltroTurno === 'T3')
      ? vhSupervisaoFiltroTurno
      : 'todos';
    var incs = !modoSimulacao && typeof trackerReal.obterIncompletos === 'function'
      ? trackerReal.obterIncompletos({ incluirAtivos: true })
      : (simulador ? (simulador.obterEstado().incompletos || []) : []);
    return TrackerMod.calcularResumoTurnos(historicoAtual || [], incs, {
      dataInicio: vhSupervisaoData,
      dataFim: vhSupervisaoData,
      turnoFiltro: turnoFiltro
    });
  }

  function atualizarRelatorioSupervisaoTela(forcarRemoto) {
    if (vhSupervisaoFiltroTurno === 'ao_vivo') {
      vhRelatorioRemoto = null;
      vhRelatorioRemotoChave = '';
      renderizar();
      return;
    }
    var chave = vhSupervisaoData + '|' + vhSupervisaoFiltroTurno;
    if (!forcarRemoto && vhRelatorioRemotoChave === chave) return;
    if (vhRelatorioCarregando) return;
    vhRelatorioCarregando = true;
    var turnoFil = (vhSupervisaoFiltroTurno === 'T1' || vhSupervisaoFiltroTurno === 'T2' || vhSupervisaoFiltroTurno === 'T3')
      ? vhSupervisaoFiltroTurno
      : 'todos';
    buscarRelatorioSupervisaoAsync({
      dataInicio: vhSupervisaoData,
      dataFim: vhSupervisaoData,
      turno: turnoFil,
      incluirPassos: false
    }).then(function (rel) {
      vhRelatorioRemoto = rel;
      vhRelatorioRemotoChave = chave;
      vhRelatorioCarregando = false;
      if (aberto) renderizar();
    }).catch(function () {
      vhRelatorioCarregando = false;
    });
  }

  function renderizarPaineisSupervisao(rel) {
    if (!overlayEl || !rel) return;
    var gridT = overlayEl.querySelector('#vh-turno-resumo-grid');
    if (gridT) {
      var turnos = Array.isArray(rel.mediasPorTurno) ? rel.mediasPorTurno : [];
      gridT.innerHTML = turnos.map(function (t) {
        var ativoCard = vhSupervisaoFiltroTurno === t.turnoCodigo ? ' ativo' : '';
        return '<div class="vh-turno-card' + ativoCard + '" data-sup-turno="' + esc(t.turnoCodigo) + '">' +
          '<div class="vh-turno-card-head"><strong>' + esc(t.turnoCodigo) + '</strong><span>' + esc(t.janela || '') + '</span></div>' +
          '<div class="vh-turno-card-kpis">' +
          '<div><small>Média Líq.</small><b>' + esc(t.mediaLiquidaMs ? TrackerMod.formatarMin(t.mediaLiquidaMs) : '—') + '</b></div>' +
          '<div><small>Fechados</small><b>' + esc(t.ciclosFechados || 0) + '</b></div>' +
          '<div><small>Incompl.</small><b class="' + ((t.viagensIncompletas || 0) > 0 ? 'warn' : '') + '">' + esc(t.viagensIncompletas || 0) + '</b></div>' +
          '<div><small>Paradas</small><b class="danger">' + esc(t.totalParadasMs ? TrackerMod.formatarMin(t.totalParadasMs) : '0s') + '</b></div>' +
          '</div>' +
          '</div>';
      }).join('');
    }

    var incs = Array.isArray(rel.viagensIncompletas) ? rel.viagensIncompletas : [];
    var cntInc = overlayEl.querySelector('#vh-incompletos-count');
    if (cntInc) cntInc.textContent = String(incs.length);
    var tabInc = overlayEl.querySelector('#vh-tabela-incompletos');
    if (tabInc) {
      if (!incs.length) {
        tabInc.innerHTML = '<div class="vh-empty">Nenhuma viagem incompleta nos turnos filtrados.</div>';
      } else {
        tabInc.innerHTML = [
          '<table class="vh-table"><thead><tr>',
          '<th>Turno</th><th>Frota</th><th>Motorista</th><th>Última Fase</th><th>Último Fundo / Local</th><th>Produtivo</th><th>Paradas (c/ Fundo)</th><th>Situação</th>',
          '</tr></thead><tbody>',
          incs.slice(0, 25).map(function (inc) {
            var ps = Array.isArray(inc.paradas) && inc.paradas.length
              ? '<div class="vh-hist-paradas">' + inc.paradas.map(renderizarChipParadaComFundo).join('') + '</div>'
              : '<span class="vh-stop-chip livre">Sem paradas</span>';
            return '<tr>' +
              '<td><span class="vh-turno-badge ' + esc(String(inc.turnoCodigo || '').toLowerCase()) + '">' + esc(inc.turnoCodigo || '—') + '</span></td>' +
              '<td>' + renderizarPlacaFrota(inc.frota || inc.numero, { tamanho: 'sm' }) + '</td>' +
              '<td>' + esc(inc.motorista || inc.operador || '—') + '</td>' +
              '<td>' + esc(inc.ultimaFase || '—') + '</td>' +
              '<td>' + esc(inc.ultimoFundo || inc.localAtual || '—') + '</td>' +
              '<td><b>' + esc(TrackerMod.formatarMin(inc.tempoProdutivoMs != null ? inc.tempoProdutivoMs : inc.totalLiquidoMs)) + '</b></td>' +
              '<td class="vh-td-paradas">' + ps + '</td>' +
              '<td><span class="vh-inc-badge">' + esc(inc.situacaoRotulo || inc.motivoIncompleto || 'Incompleta') + '</span></td>' +
              '</tr>';
          }).join(''),
          '</tbody></table>'
        ].join('');
      }
    }

    var pFundos = Array.isArray(rel.paradasPorFundo) ? rel.paradasPorFundo : [];
    var pMotivos = Array.isArray(rel.paradasPorMotivo) ? rel.paradasPorMotivo : [];
    var totBadge = overlayEl.querySelector('#vh-paradas-total-badge');
    if (totBadge) totBadge.textContent = TrackerMod.formatarMin((rel.kpisGerais && rel.kpisGerais.totalParadasMs) || 0);
    var tabPar = overlayEl.querySelector('#vh-tabela-paradas-analise');
    if (tabPar) {
      if (!pFundos.length && !pMotivos.length) {
        tabPar.innerHTML = '<div class="vh-empty">Nenhuma parada registrada no período.</div>';
      } else {
        tabPar.innerHTML = [
          '<table class="vh-table"><thead><tr>',
          '<th>📍 Fundo / Local da Parada</th><th>Ocorr.</th><th>Principais Motivos</th><th>Tempo Descontado</th><th>%</th>',
          '</tr></thead><tbody>',
          pFundos.slice(0, 15).map(function (f) {
            return '<tr>' +
              '<td><b>' + esc(f.fundoRotulo || 'Não identificado') + '</b></td>' +
              '<td>' + esc(f.qtd || 0) + '</td>' +
              '<td>' + esc(f.principaisMotivos || '—') + '</td>' +
              '<td><span class="vh-stop-total">' + esc(TrackerMod.formatarMin(f.duracaoMs)) + '</span></td>' +
              '<td>' + esc(f.pct || 0) + '%</td>' +
              '</tr>';
          }).join(''),
          '</tbody></table>'
        ].join('');
      }
    }
  }

  function formatarHoraSimplesBrt(ts) {
    var n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '--:--';
    var d = new Date(n - 3 * 3600 * 1000);
    var hh = d.getUTCHours();
    var mm = d.getUTCMinutes();
    return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
  }

  function abrirModalPassos(chaveOuFrota, tituloLabel) {
    if (!overlayEl) return;
    var modal = overlayEl.querySelector('#vh-modal-passos');
    var tit = overlayEl.querySelector('#vh-modal-passos-titulo');
    var body = overlayEl.querySelector('#vh-modal-passos-body');
    if (!modal || !body) return;
    if (tit) tit.textContent = '🧭 Passos Cronológicos — ' + (tituloLabel || chaveOuFrota);
    modal.classList.remove('hide');

    function renderListaPassos(passos) {
      if (!passos || !passos.length) {
        body.innerHTML = '<div class="vh-empty">Nenhum passo cronológico registrado para esta viagem ainda.</div>';
        return;
      }
      body.innerHTML = '<div class="vh-steps-timeline">' + passos.map(function (p) {
        var cls = p.ehParada ? 'parada' : 'produtivo';
        return '<div class="vh-step-item ' + cls + '">' +
          '<div class="vh-step-time">' + esc(formatarHoraSimplesBrt(p.inicioEm)) + ' – ' + esc(formatarHoraSimplesBrt(p.fimEm)) + '</div>' +
          '<div class="vh-step-main">' +
          '<div class="vh-step-title"><strong>' + esc(p.ehParada ? ('PARADA · ' + (p.paradaRotulo || p.fase)) : (p.fase || 'Etapa')) + '</strong><span>' + esc(TrackerMod.formatarMin(p.duracaoMs)) + '</span></div>' +
          '<div class="vh-step-meta">📍 ' + esc(p.fundoRotulo || p.localDesc || '—') +
          (p.tratorFrota ? (' · Trator ' + esc(p.tratorFrota)) : '') +
          (p.velMaxKmh ? (' · Máx ' + esc(p.velMaxKmh) + ' km/h') : '') +
          (p.ehParada ? ' · <b>Descontada do ciclo líquido</b>' : '') + '</div>' +
          '</div></div>';
      }).join('') + '</div>';
    }

    var locais = typeof trackerReal.obterPassosCiclo === 'function' ? trackerReal.obterPassosCiclo(chaveOuFrota) : [];
    if (locais.length || modoSimulacao || typeof fetch !== 'function') {
      renderListaPassos(locais);
      return;
    }
    body.innerHTML = '<div class="vh-empty">⏳ Buscando histórico passo a passo no banco de dados...</div>';
    fetch(SESSION_ENDPOINT + '?acao=vinhaca_db&op=detalhe&cicloChave=' + encodeURIComponent(String(chaveOuFrota)), {
      method: 'GET',
      headers: headersApiVinhaca(false)
    }).then(function (r) { return r.ok ? r.json().catch(function () { return null; }) : null; })
      .then(function (j) { renderListaPassos(j && Array.isArray(j.passos) ? j.passos : []); })
      .catch(function () { renderListaPassos([]); });
  }

  var ultimoRelatorioModalPdf = null;

  function abrirModalRelatorioPdf() {
    if (!overlayEl) return;
    var modal = overlayEl.querySelector('#vh-modal-relatorio');
    if (!modal) return;
    var iniEl = overlayEl.querySelector('#vh-pdf-data-ini');
    var fimEl = overlayEl.querySelector('#vh-pdf-data-fim');
    var turEl = overlayEl.querySelector('#vh-pdf-turno');
    if (iniEl) iniEl.value = vhSupervisaoData;
    if (fimEl) fimEl.value = vhSupervisaoData;
    if (turEl && (vhSupervisaoFiltroTurno === 'T1' || vhSupervisaoFiltroTurno === 'T2' || vhSupervisaoFiltroTurno === 'T3')) {
      turEl.value = vhSupervisaoFiltroTurno;
    } else if (turEl) {
      turEl.value = 'todos';
    }
    modal.classList.remove('hide');
    atualizarPreviaPdfModal();
  }

  function atualizarPreviaPdfModal() {
    if (!overlayEl) return;
    var prev = overlayEl.querySelector('#vh-pdf-preview');
    var ini = (overlayEl.querySelector('#vh-pdf-data-ini') || {}).value || vhSupervisaoData;
    var fim = (overlayEl.querySelector('#vh-pdf-data-fim') || {}).value || ini;
    var tur = (overlayEl.querySelector('#vh-pdf-turno') || {}).value || 'todos';
    var incPassos = Boolean((overlayEl.querySelector('#vh-pdf-incluir-passos') || {}).checked);
    if (prev) prev.innerHTML = '⏳ Consolidando médias por turno, viagens incompletas e paradas por fundo...';
    buscarRelatorioSupervisaoAsync({ dataInicio: ini, dataFim: fim, turno: tur, incluirPassos: incPassos })
      .then(function (rel) {
        ultimoRelatorioModalPdf = rel;
        if (!prev || !rel) return;
        var k = rel.kpisGerais || {};
        prev.innerHTML =
          '<div class="vh-pdf-prev-grid">' +
          '<div><span>Ciclos Fechados</span><strong>' + esc(k.ciclosFechados || 0) + '</strong></div>' +
          '<div><span>Viagens Incompletas</span><strong>' + esc(k.viagensIncompletas || 0) + '</strong></div>' +
          '<div><span>Média Líquida (s/ paradas)</span><strong>' + esc(TrackerMod.formatarMin(k.mediaLiquidaMs)) + '</strong></div>' +
          '<div><span>Total Paradas Descontadas</span><strong>' + esc(TrackerMod.formatarMin(k.totalParadasMs)) + '</strong></div>' +
          '<div><span>Fundos c/ Paradas</span><strong>' + esc((rel.paradasPorFundo || []).length) + '</strong></div>' +
          '<div><span>Eficiência Líquida</span><strong>' + esc(k.eficienciaLiquidaPct || 0) + '%</strong></div>' +
          '</div>' +
          '<p class="vh-pdf-prev-note">Fonte: <b>' + esc((rel.origem && rel.origem.rotulo) || 'Telemetria Real') + '</b> · Período: <b>' + esc((rel.periodo && rel.periodo.rotulo) || '') + '</b></p>';
      });
  }

  function executarDownloadPdfModal() {
    if (!window.MonitoramentoVinhacaPDF) return;
    var btn = overlayEl ? overlayEl.querySelector('#vh-btn-gerar-pdf-confirm') : null;
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Gerando PDF...'; }
    var ini = (overlayEl.querySelector('#vh-pdf-data-ini') || {}).value || vhSupervisaoData;
    var fim = (overlayEl.querySelector('#vh-pdf-data-fim') || {}).value || ini;
    var tur = (overlayEl.querySelector('#vh-pdf-turno') || {}).value || 'todos';
    var incPassos = Boolean((overlayEl.querySelector('#vh-pdf-incluir-passos') || {}).checked);
    var prom = ultimoRelatorioModalPdf
      ? Promise.resolve(ultimoRelatorioModalPdf)
      : buscarRelatorioSupervisaoAsync({ dataInicio: ini, dataFim: fim, turno: tur, incluirPassos: incPassos });
    prom.then(function (rel) {
      return window.MonitoramentoVinhacaPDF.baixarRelatorioPdf(rel, { incluirPassos: incPassos });
    }).finally(function () {
      if (btn) { btn.disabled = false; btn.textContent = '📥 Baixar PDF Corporativo'; }
    });
  }

  function executarImpressaoModal() {
    if (!window.MonitoramentoVinhacaPDF || !ultimoRelatorioModalPdf) return;
    var html = window.MonitoramentoVinhacaPDF.gerarHtmlImpressao(ultimoRelatorioModalPdf);
    var win = window.open('', '_blank', 'width=1100,height=780');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
      setTimeout(function () { try { win.print(); } catch (_e) { /* ignore */ } }, 350);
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
    if (!modoSimulacao) {
      iniciarSyncVinhacaSupabase();
      iniciarSyncVinhacaDb();
    }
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
    if (canalLegado) {
      try { canalLegado.postMessage({ type: 'pedir-frota' }); } catch (_err) { /* ignore */ }
    }
    iniciarTelemetriaDireta();
    iniciarSyncVinhacaDb();
  }

  function abrirNovaAba() {
    var win = window.open('/vinhaca.html', '_blank', 'noopener');
    if (!win) abrir();
  }

  function fechar() {
    if (modoPaginaDedicada) return;
    aberto = false;
    pararTicker();
    pararSyncVinhacaSupabase();
    pararSyncVinhacaDb();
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
    var mesclados = mesclarListaNaFrotaReal(relevantes);
    ultimaFrotaReal = mesclados;
    var temVinhaca = mesclados.some(TrackerMod.ehCaminhaoVinhaca);
    var resProc = null;
    if (temVinhaca) {
      origemTelemetria = origemTelemetria || 'mapa';
      estadoTelemetriaDireta = 'ok';
      erroTelemetriaDireta = '';
      resProc = trackerReal.processarFrota(mesclados, ultimoTsReal);
    }
    if (!modoPaginaDedicada) {
      transmitirFrotaAoVivo(mesclados, ultimoTsReal);
    }
    if (mesclados.length && aberto && !modoSimulacao) {
      agendarPublicacaoVinhacaSync(mesclados, false);
      agendarGravacaoVinhacaDb(Boolean(resProc && resProc.fechadosAgora && resProc.fechadosAgora.length));
    }
    if (aberto && !modoSimulacao) renderizar();
  }

  window.MonitoramentoVinhacaUI = {
    abrir: abrir,
    abrirNovaAba: abrirNovaAba,
    iniciarPaginaDedicada: iniciarPaginaDedicada,
    fechar: fechar,
    atualizarFrota: atualizarFrota,
    atualizarTelemetriaAgora: function () { return buscarTelemetriaSgpaDireta(true); },
    abrirRelatorioPdf: abrirModalRelatorioPdf,
    estaAberto: function () { return aberto; },
    trackerReal: trackerReal
  };
})();
