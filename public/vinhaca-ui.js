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
  var POLL_DIRETO_MS = 25000;

  var trackerReal = TrackerMod.criarTracker({ persistir: true });
  var simulador = null;
  var modoSimulacao = false;
  var modoTv = false;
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
     evitando que uma leitura de /estatistica/monitoramento sem coordenadas apague a posição real! */
  function mesclarListaNaFrotaReal(listaNorm) {
    var listaFinal = [];
    for (var i = 0; i < listaNorm.length; i += 1) {
      var novo = listaNorm[i];
      var chave = chaveMapaEq(novo);
      if (!chave) continue;
      var ant = mapaFrotaReal.get(chave) || null;
      var geo = geoStreamCache.get(chave) || null;
      var mesclado = Object.assign({}, novo);
      if (!mesclado.geohash) {
        if (geo && geo.geohash) mesclado.geohash = geo.geohash;
        else if (ant && ant.geohash) mesclado.geohash = ant.geohash;
      }
      if (mesclado.lat == null || mesclado.lon == null) {
        if (geo && geo.lat != null && geo.lon != null) {
          mesclado.lat = geo.lat;
          mesclado.lon = geo.lon;
        } else if (ant && ant.lat != null && ant.lon != null) {
          mesclado.lat = ant.lat;
          mesclado.lon = ant.lon;
        }
      }
      if (!mesclado.cdFazenda && geo && geo.cdFazenda) mesclado.cdFazenda = geo.cdFazenda;
      if (!mesclado.descFazenda && geo && geo.descFazenda) mesclado.descFazenda = geo.descFazenda;
      if (!mesclado.operador && ant && ant.operador && !novo.operador) {
        // Só reaproveita operador se veio de quadro sem campo de motorista
        if (geo && geo.operador) mesclado.operador = geo.operador;
      }
      if (mesclado.geohash || (mesclado.lat != null && mesclado.lon != null)) {
        geoStreamCache.set(chave, Object.assign({}, geo || {}, {
          geohash: mesclado.geohash || (geo && geo.geohash) || '',
          lat: mesclado.lat != null ? mesclado.lat : (geo ? geo.lat : null),
          lon: mesclado.lon != null ? mesclado.lon : (geo ? geo.lon : null)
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
      var opQ = q.descOperador != null ? TrackerMod.formatarNomeMotorista(q.descOperador) : '';
      var geoAnt = geoStreamCache.get(id) || {};
      geoStreamCache.set(id, {
        geohash: h || geoAnt.geohash || '',
        lat: latQ !== null ? latQ : (geoAnt.lat != null ? geoAnt.lat : null),
        lon: lonQ !== null ? lonQ : (geoAnt.lon != null ? geoAnt.lon : null),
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
      if (h) existente.geohash = h;
      if (latQ !== null && lonQ !== null) {
        existente.lat = latQ;
        existente.lon = lonQ;
      }
      if (q.descOperacao !== undefined || (q.cdOperacao !== undefined && q.cdOperacao !== null)) {
        existente.operacao = q.descOperacao != null ? String(q.descOperacao).trim() : '';
        existente.cdOperacao = String(q.cdOperacao || '');
      }
      if (q.descOperador !== undefined && q.descOperador !== null) {
        existente.operador = TrackerMod.formatarNomeMotorista(q.descOperador);
      }
      if (q.cdEstado !== undefined) existente.cdEstado = String(q.cdEstado);
      if (q.descEstado) existente.estadoTxt = String(q.descEstado);
      if (cfQ) existente.cdFazenda = cfQ;
      if (descFazQ) existente.descFazenda = descFazQ;
      var tsQ = parseDataHorarioSgpa(q.dtHrLocal);
      if (tsQ) existente.tsEquipamento = tsQ;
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

  function iniciarTelemetriaDireta() {
    if (!modoPaginaDedicada) return;
    buscarTelemetriaSgpaDireta(true);
    if (timerPollDireto) return;
    timerPollDireto = setInterval(function () {
      if (!aberto || modoSimulacao) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      buscarTelemetriaSgpaDireta(false);
    }, POLL_DIRETO_MS);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible' && aberto && !modoSimulacao) {
          buscarTelemetriaSgpaDireta(false);
        }
      });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', encerrarStreamDireto);
    }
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
    div.setAttribute('aria-label', 'Monitoramento Transporte Vinhaça');
    div.innerHTML = [
      '<header class="vh-head">',
      '  <div class="vh-title-wrap">',
      '    <span id="vh-modo-badge" class="vh-badge-live"><span class="vh-dot"></span><span id="vh-modo-txt">AO VIVO · SGPA</span></span>',
      '    <div>',
      '      <h1 class="vh-title">🧪 Monitoramento Transporte Vinhaça</h1>',
      '      <p class="vh-sub" id="vh-sync-sub">Usina (Fundo 25 · Oficina 986 · Lavador 929 · Posto 901/906) ↔ Base 14 ↔ Rodovia ↔ Roça</p>',
      '    </div>',
      '  </div>',
      '  <div class="vh-controls">',
      '    <button type="button" id="vh-btn-real" class="vh-btn ativo">📡 Telemetria Real</button>',
      '    <button type="button" id="vh-btn-refresh" class="vh-btn" title="Buscar leitura ao vivo do SGPA agora">🔄 Atualizar</button>',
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
      '    <span>🎯 Filtro estrito: <b>Caminhões [Transporte de Vinhaça]</b> · <b>Tratores [32268, 32270, 32271]</b></span>',
      '    <span id="vh-tratores-detectados">Tratores online: —</span>',
      '  </div>',
      '  <div class="vh-loading-popups" id="vh-loading-popups"></div>',
      '  <!-- FAIXA 1: COMPLEXO INDUSTRIAL USINA (FUNDO 25) · PÁTIO + OFICINA 986 + LAVADOR 929 + POSTO 901/906 -->',
      '  <div class="vh-usina-complex">',
      '    <section class="vh-usina-panel" id="vh-usina-panel">',
      '      <div class="vh-rain-layer" aria-hidden="true"></div>',
      '      <div class="vh-rain-layer fast" aria-hidden="true"></div>',
      '      <div class="vh-zone-header">',
      '        <span class="vh-zone-title">🏭 Usina de Cana-de-Açúcar — Açúcar &amp; Álcool (Fundo 25)</span>',
      '        <span class="vh-zone-badge usina" id="vh-usina-status-badge">MOAGEM ATIVA</span>',
      '      </div>',
      '      <div class="vh-usina-grid">',
      '        <div class="vh-usina-visual">',
      '          <span class="vh-steam s1" aria-hidden="true"></span>',
      '          <span class="vh-steam s2" aria-hidden="true"></span>',
      '          <span class="vh-steam s3" aria-hidden="true"></span>',
      '          <span class="vh-furnace-glow" aria-hidden="true"></span>',
      '          <img class="vh-usina-img" src="assets/vinhaca/usina-acucar-etanol.webp" alt="Usina de Açúcar e Álcool 3D">',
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
      '    <div class="vh-usina-stations-grid">',
      '      <section class="vh-oficina-panel" id="vh-oficina-panel">',
      '        <div class="vh-zone-header">',
      '          <span class="vh-zone-title">🔧 Oficina Mecânica da Usina (986 · 903 · 938)</span>',
      '          <span class="vh-zone-badge" id="vh-oficina-badge">BAIA LIVRE</span>',
      '        </div>',
      '        <div id="vh-oficina-hud-slot"></div>',
      '        <div class="vh-station-scene vh-oficina-scene">',
      '          <img class="vh-station-img" src="assets/vinhaca/oficina-usina.webp" alt="Oficina Mecânica da Usina 3D">',
      '          <div id="vh-oficina-truck-container"></div>',
      '        </div>',
      '        <div>',
      '          <div class="vh-wait-head" style="margin-bottom:5px;"><span>🔧 Em Manutenção na Oficina</span><span id="vh-oficina-count">0</span></div>',
      '          <div class="vh-station-log" id="vh-oficina-list"></div>',
      '        </div>',
      '      </section>',
      '      <section class="vh-lavador-panel" id="vh-lavador-panel">',
      '        <div class="vh-zone-header">',
      '          <span class="vh-zone-title">🚿 Lavador da Usina (929)</span>',
      '          <span class="vh-zone-badge" id="vh-lavador-badge">BAIA LIVRE</span>',
      '        </div>',
      '        <div id="vh-lavador-hud-slot"></div>',
      '        <div class="vh-station-scene vh-lavador-scene">',
      '          <img class="vh-station-img" src="assets/vinhaca/lavador-usina.webp" alt="Lavador de Caminhões da Usina 3D">',
      '          <div id="vh-lavador-truck-container"></div>',
      '        </div>',
      '        <div>',
      '          <div class="vh-wait-head" style="margin-bottom:5px;"><span>📋 Passaram no Lavador (929) no Turno</span><span id="vh-lavador-log-count">0</span></div>',
      '          <div class="vh-station-log" id="vh-lavador-log"></div>',
      '        </div>',
      '      </section>',
      '      <section class="vh-posto-panel" id="vh-posto-panel">',
      '        <div class="vh-zone-header">',
      '          <span class="vh-zone-title">⛽ Posto de Combustível &amp; Lubrificação (901 / 906)</span>',
      '          <span class="vh-zone-badge" id="vh-posto-badge">BAIA LIVRE</span>',
      '        </div>',
      '        <div id="vh-posto-hud-slot"></div>',
      '        <div class="vh-posto-scene">',
      '          <img class="vh-posto-img" src="assets/vinhaca/posto-combustivel.webp" alt="Posto de Combustível e Lubrificação da Usina 3D">',
      '          <div id="vh-posto-truck-container"></div>',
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
      '        <span class="vh-city-lamp l1" aria-hidden="true"></span>',
      '        <span class="vh-city-lamp l2" aria-hidden="true"></span>',
      '        <span class="vh-city-lamp l3" aria-hidden="true"></span>',
      '        <img class="vh-cidade-img" src="assets/vinhaca/oficina-externa-cidade.webp" alt="Cidade e Oficina Externa de Terceiros 3D">',
      '        <div id="vh-cidade-truck-container"></div>',
      '      </div>',
      '      <div class="vh-cidade-yard">',
      '        <div class="vh-wait-head"><span>🏙️ Equipamentos em Oficina de Terceiro na Cidade (948)</span><span id="vh-cidade-count">0</span></div>',
      '        <div class="vh-cidade-cards" id="vh-cidade-cards"></div>',
      '      </div>',
      '    </div>',
      '  </section>',
      '  <!-- FAIXA 2: CIRCUITO PRODUTIVO 3D (BASE FUNDO 14 ↔ RODOVIA ↔ ROÇA / TRATORES) -->',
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
      '        <div class="vh-cane-horizon" aria-hidden="true"></div>',
      '        <span class="vh-lane-label">Base Fundo 14 ━━━▶ Ida Carregado para a Roça</span>',
      '        <div class="vh-road-bed"><div class="vh-dashes"></div></div>',
      '        <div id="vh-trucks-ida"></div>',
      '      </div>',
      '      <div class="vh-lane volta" id="vh-lane-volta">',
      '        <div class="vh-cane-horizon" aria-hidden="true"></div>',
      '        <span class="vh-lane-label">◀━━━ Volta Vazio para Base Fundo 14</span>',
      '        <div class="vh-road-bed"><div class="vh-dashes"></div></div>',
      '        <div id="vh-trucks-volta"></div>',
      '      </div>',
      '    </div>',
      '    <aside class="vh-zone-roca" id="vh-zone-roca">',
      '      <div class="vh-rain-layer" aria-hidden="true"></div>',
      '      <div class="vh-rain-layer fast" aria-hidden="true"></div>',
      '      <div class="vh-zone-header">',
      '        <span class="vh-zone-title">🌾 Roça · Tratores (32268 · 32270 · 32271)</span>',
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
      tags.push('<span class="vh-tag lavagem">🚿 Lavando (929) · ' + esc(TrackerMod.formatarCronometro(tv.lavagem || 0)) + '</span>');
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
      tags.push('<span class="vh-tag">📍 ' + esc(c.distanciaBaseKm.toFixed(1)) + ' km Base 14</span>');
    }
    return tags.join('');
  }

  function renderizarHudBubble(c, compacto) {
    var velTxt = c.velocidade > 0 ? c.velocidade + ' km/h' : (c.metaFase ? c.metaFase.curto : '');
    return [
      renderizarAlertaManutencaoTopo(c),
      '<div class="vh-hud-bubble fase-' + esc(c.fase) + (c.alertaManutencaoForaUsina ? ' manut-alerta' : '') + (compacto ? ' compact' : '') + '">',
      '  <div class="vh-hud-top">',
      '    <span class="vh-hud-frota">Frota ' + esc(c.numero) + ' · Ciclo #' + esc(c.cicloNumero || 1) + '</span>',
      '    <span class="vh-hud-vel">' + esc(velTxt) + '</span>',
      '  </div>',
      '  ' + renderizarMotoristaPill(c.operador, compacto),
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
      (movendo ? '    <span class="vh-headlight"></span><span class="vh-taillight"></span><span class="vh-exhaust"></span><span class="vh-dust"></span><span class="vh-dust d2"></span>' : ''),
      '    <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco 9 Eixos Tanques de Fibra Vinhaça ' + esc(c.numero) + '">',
      '  </div>',
      '  <div class="vh-tank-meter" title="Nível do tanque: ' + nivel + '%"><div class="vh-tank-fill" style="width:' + nivel + '%"></div></div>',
      '</div>'
    ].join('');
  }

  function renderizarCardUsina(c, extraClasse) {
    var ap = c.apontamentoParada || c.apontamentoUsina || { icone: '🏭', rotulo: c.operacao || 'Na Usina' };
    var tempoU = c.offline && c.atrasoSeg >= 60
      ? '🔌 Off há ' + TrackerMod.formatarMin(c.atrasoSeg * 1000)
      : '⏱ ' + TrackerMod.formatarCronometro((c.temposVivos && c.temposVivos.na_usina) || 0);
    var offlineTxt = c.offline
      ? '🔌 Offline · Chave Geral' + (c.atrasoSeg >= 60 ? ' (' + TrackerMod.formatarMin(c.atrasoSeg * 1000) + ')' : '')
      : '';
    var clsCard = 'vh-usina-truck-card' + (c.emChuva ? ' chuva' : '') + (extraClasse ? ' ' + extraClasse : '');
    return [
      '<div class="' + clsCard + '" data-eq="' + esc(c.idEquipamento || c.numero) + '" title="Clique para focar no mapa">',
      '  <div class="vh-hud-top" style="width:100%">',
      '    <span class="vh-hud-frota">Frota ' + esc(c.numero) + '</span>',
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
        '    <div class="vh-load-title">🚨 ALERTA MANUTENÇÃO FORA DA USINA — Frota ' + esc(c.numero) + '</div>',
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
        '    <div class="vh-load-title">🚨 ALERTA MANUTENÇÃO FORA DA USINA — Trator ' + esc(t.numero) + '</div>',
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
        '    <div class="vh-load-title">🧪 CARREGANDO NA BASE FUNDO 14 — Frota ' + esc(c.numero) + (alerta ? ' · ⚠️ EXCEDEU 40 MIN' : '') + '</div>',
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
        '    <div class="vh-load-title">' + esc(titP) + ' NA USINA — Frota ' + esc(c.numero) + (c.alertaPosto ? ' · ⚠️ EXCEDEU ' + limP + ' MIN' : '') + '</div>',
        '    ' + renderizarMotoristaPill(c.operador, true),
        '    <div class="vh-load-meta">' + esc(c.operacao || titP) + ' · Limite FLOW: ' + limP + ' min</div>',
        '    <div class="vh-load-bar"><div class="vh-load-bar-fill" style="width:' + pctP.toFixed(1) + '%"></div></div>',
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
        oficinaBadge.className = 'vh-zone-badge manut';
        oficinaBadge.textContent = '🔧 MANUTENÇÃO · FROTA ' + cOf.numero + (oficinaLista.length > 1 ? ' (+' + (oficinaLista.length - 1) + ')' : '');
        oficinaHudSlot.innerHTML = renderizarHudBubble(cOf, true);
        oficinaTruckContainer.innerHTML = [
          '<span class="vh-oficina-beacon" aria-hidden="true"></span>',
          '<svg class="vh-oficina-spark-fx" viewBox="0 0 80 60" fill="none" aria-hidden="true">',
          '  <path d="M40 28 L30 14 M40 28 L52 16 M40 28 L56 32 M40 28 L26 36 M40 28 L42 10" stroke="#fbbf24" stroke-width="2.6" stroke-linecap="round" class="vh-spark-burst"/>',
          '  <circle cx="40" cy="28" r="5" fill="#fef08a" class="vh-spark-core"/>',
          '</svg>',
          '<div class="vh-station-truck-slot vh-oficina-truck-slot" data-eq="' + esc(cOf.idEquipamento || cOf.numero) + '" title="Caminhão em manutenção dentro da Oficina Mecânica da Usina">',
          '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco na Oficina da Usina ' + esc(cOf.numero) + '">',
          '</div>'
        ].join('');
      } else {
        oficinaBadge.className = 'vh-zone-badge';
        oficinaBadge.textContent = '🟢 OFICINA LIVRE (986)';
        oficinaHudSlot.innerHTML = '';
        oficinaTruckContainer.innerHTML = '';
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
        lavadorBadge.className = 'vh-zone-badge lavagem';
        lavadorBadge.textContent = '🚿 LAVANDO (929) · FROTA ' + cLav.numero + (lavadorLista.length > 1 ? ' (+' + (lavadorLista.length - 1) + ')' : '');
        lavadorHudSlot.innerHTML = renderizarHudBubble(cLav, true);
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
          '<div class="vh-station-truck-slot vh-lavador-truck-slot" data-eq="' + esc(cLav.idEquipamento || cLav.numero) + '" title="Caminhão em lavagem dentro do Lavador da Usina">',
          '  <img class="vh-truck-img-raw" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco no Lavador da Usina ' + esc(cLav.numero) + '">',
          '</div>'
        ].join('');
      } else {
        lavadorBadge.className = 'vh-zone-badge';
        lavadorBadge.textContent = '🟢 LAVADOR LIVRE (929)';
        lavadorHudSlot.innerHTML = '';
        lavadorTruckContainer.innerHTML = '';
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

    // 4D) CIDADE — OFICINA EXTERNA / TERCEIROS (948): OCULTA por padrão, aparece automaticamente quando houver apontamento 948!
    var cidadePanel = overlayEl.querySelector('#vh-cidade-panel');
    if (cidadePanel) {
      cidadePanel.classList.toggle('hide', totalOficinaExterna === 0);
      if (totalOficinaExterna > 0) {
        var cidadeBadge = overlayEl.querySelector('#vh-cidade-badge');
        var cidadeTruckContainer = overlayEl.querySelector('#vh-cidade-truck-container');
        var cidadeCardsEl = overlayEl.querySelector('#vh-cidade-cards');
        overlayEl.querySelector('#vh-cidade-count').textContent = String(totalOficinaExterna);

        var destaqueCam = oficinaExternaLista[0] || null;
        var destaqueTr = !destaqueCam ? tratoresOficinaExterna[0] : null;
        var destaqueNum = destaqueCam ? ('Frota ' + destaqueCam.numero) : ('Trator ' + destaqueTr.numero);
        var destaqueEqId = destaqueCam ? (destaqueCam.idEquipamento || destaqueCam.numero) : (destaqueTr.id || destaqueTr.numero);
        var destaqueImg = destaqueCam ? 'assets/vinhaca/scania-9eixos.webp' : 'assets/vinhaca/trator-vinhaca.webp';
        var destaqueAlt = destaqueCam
          ? ('Scania Branco na Oficina Externa na Cidade ' + destaqueCam.numero)
          : ('Trator na Oficina Externa na Cidade ' + destaqueTr.numero);

        if (cidadeBadge) {
          cidadeBadge.textContent = '🏙️ OFICINA TERCEIRO (948) · ' + destaqueNum.toUpperCase() + (totalOficinaExterna > 1 ? ' (+' + (totalOficinaExterna - 1) + ')' : '');
        }
        if (cidadeTruckContainer) {
          cidadeTruckContainer.innerHTML = [
            '<span class="vh-cidade-beacon" aria-hidden="true"></span>',
            '<svg class="vh-cidade-spark-fx" viewBox="0 0 80 60" fill="none" aria-hidden="true">',
            '  <path d="M40 28 L30 14 M40 28 L52 16 M40 28 L56 32 M40 28 L26 36 M40 28 L42 10" stroke="#fbbf24" stroke-width="2.6" stroke-linecap="round" class="vh-spark-burst"/>',
            '  <circle cx="40" cy="28" r="5" fill="#fef08a" class="vh-spark-core"/>',
            '</svg>',
            '<div class="vh-cidade-truck-slot" data-eq="' + esc(destaqueEqId) + '" title="Equipamento em Manutenção Oficina de Terceiro na Cidade (948)">',
            '  <img class="vh-truck-img-raw" src="' + destaqueImg + '" alt="' + esc(destaqueAlt) + '">',
            '</div>'
          ].join('');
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
              '<div class="vh-usina-truck-card cidade-card" data-eq="' + esc(c.idEquipamento || c.numero) + '" title="Clique para focar no mapa">',
              '  <div class="vh-hud-top" style="width:100%">',
              '    <span class="vh-hud-frota">Frota ' + esc(c.numero) + '</span>',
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
              '<div class="vh-usina-truck-card cidade-card" data-eq="' + esc(t.id || t.numero) + '" title="Clique para focar no mapa">',
              '  <div class="vh-hud-top" style="width:100%">',
              '    <span class="vh-hud-frota">🚜 Trator ' + esc(t.numero) + '</span>',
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
      bayPill.textContent = '🧪 CARREGANDO FROTA ' + cBay.numero + ' · ' + nivelBay + '%';
      if (bayHudSlot) bayHudSlot.innerHTML = renderizarHudBubble(cBay, true);
      bayContainer.innerHTML = [
        '<span class="vh-tank-vapor v1" aria-hidden="true"></span>',
        '<span class="vh-tank-vapor v2" aria-hidden="true"></span>',
        '<svg class="vh-pour-fx" viewBox="0 0 80 120" fill="none" aria-hidden="true">',
        '  <path d="M20 8 L24 84" stroke="#d97706" stroke-width="5" stroke-linecap="round" class="vh-pour-stream"/>',
        '  <path d="M50 14 L48 88" stroke="#f59e0b" stroke-width="5" stroke-linecap="round" class="vh-pour-stream"/>',
        '  <ellipse cx="24" cy="86" rx="10" ry="4" fill="#fbbf24" class="vh-pour-splash"/>',
        '  <ellipse cx="48" cy="90" rx="10" ry="4" fill="#fcd34d" class="vh-pour-splash"/>',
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
        return '<div class="vh-wait-truck-item' + (c.alertaManutencaoForaUsina ? ' vh-card-manut-alerta' : '') + '" data-eq="' + esc(c.idEquipamento || c.numero) + '">' +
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
      unloadContent.innerHTML = descarregandoLista.map(function (c) {
        var nivelDesc = calcularNivelTanque(c);
        var tratorTxt = c.tratorFrota
          ? 'Trator ' + c.tratorFrota + (c.tratorOperador ? ' (' + c.tratorOperador + ')' : '')
          : 'Trator Aplicador';
        return [
          '<div class="vh-unload-pair" data-eq="' + esc(c.idEquipamento || c.numero) + '">',
          renderizarHudBubble(c, true),
          '  <div class="vh-unload-visual">',
          '    <span class="vh-beacon-glow" aria-hidden="true"></span>',
          '    <span class="vh-tma-spray" aria-hidden="true"></span>',
          '    <img class="vh-unload-truck-img" src="assets/vinhaca/scania-9eixos.webp" alt="Scania Branco Descarregando ' + esc(c.numero) + '">',
          '    <svg class="vh-transfer-hose" viewBox="0 0 120 48" fill="none" aria-hidden="true">',
          '      <path d="M6 26 C35 44, 85 44, 114 22" stroke="#1e293b" stroke-width="8" stroke-linecap="round"/>',
          '      <path d="M6 26 C35 44, 85 44, 114 22" stroke="#f59e0b" stroke-width="4" stroke-linecap="round" class="vh-hose-flow"/>',
          '    </svg>',
          '    <img class="vh-unload-tractor-img" src="assets/vinhaca/trator-vinhaca.webp" alt="Trator com Aplicador de Vinhaça TMA">',
          '  </div>',
          '  <div class="vh-hud-tags" style="justify-content:space-between">',
          '    <span class="vh-tag destaque">🚛 Tanque: ' + nivelDesc + '%</span>',
          '    <span class="vh-tag trator">🚜 ' + esc(tratorTxt) + '</span>',
          '  </div>',
          '</div>'
        ].join('');
      }).join('');
    } else {
      var lblTratores = chovendoNaRoca
        ? '🌧️ Tratores parados por chuva na roça'
        : 'Tratores (32268 · 32270 · 32271)';
      unloadContent.innerHTML = [
        '<div class="vh-standby-tractor">',
        '  <img src="assets/vinhaca/trator-vinhaca.webp" alt="Trator com Aplicador de Vinhaça">',
        '  <span class="vh-standby-label">🚜 ' + esc(lblTratores) + '</span>',
        '</div>'
      ].join('');
    }

    // Strip de status em tempo real dos 3 tratores oficiais (32268, 32270, 32271) com nome do operador e alerta se manutenção fora da Usina
    var t8Grid = overlayEl.querySelector('#vh-t8-status-grid');
    if (t8Grid) {
      t8Grid.innerHTML = tratoresLista.length
        ? tratoresLista.map(function (t) {
          var cls = 'vh-t8-pill' + (t.emOficinaExterna ? ' cidade' : '') + (t.alertaManutencaoForaUsina ? ' manut-alerta' : '') + (t.emChuva ? ' chuva' : '') + (t.offline ? ' offline' : '');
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
          return '<div class="' + cls + '" data-eq="' + esc(t.id || t.numero) + '">' +
            (t.alertaManutencaoForaUsina ? renderizarAlertaManutencaoTopo(t) : '') +
            '<div class="vh-t8-row">' +
            '<b>🚜 Trator ' + esc(t.numero) + '</b>' +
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
        var clsRocaCard = 'vh-usina-truck-card' + (c.alertaManutencaoForaUsina ? ' manutencao vh-card-manut-alerta' : (c.emChuva ? ' chuva' : ''));
        return [
          '<div class="' + clsRocaCard + '" data-eq="' + esc(c.idEquipamento || c.numero) + '" title="Clique para focar no mapa">',
          renderizarAlertaManutencaoTopo(c),
          '  <div class="vh-hud-top" style="width:100%">',
          '    <span class="vh-hud-frota">Frota ' + esc(c.numero) + '</span>',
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
        return '<div class="vh-wait-truck-item' + (c.alertaManutencaoForaUsina ? ' vh-card-manut-alerta' : '') + '" data-eq="' + esc(c.idEquipamento || c.numero) + '">' +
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

    // 8) Tabela de Frota Ativa (com Motorista, Fase, Oficina/Lavador/Cidade 948, Alerta Manut. Fora, Tempos e Local/Trator)
    overlayEl.querySelector('#vh-ativos-count').textContent = String(ativos.length);
    if (!ativos.length) {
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
        '<th>Frota</th><th>Motorista</th><th>Fase</th><th>Apontamento / Status</th><th>Ag. Carreg.</th><th>Carregamento</th><th>Ida</th><th>Ag. Desc.</th><th>Descarga</th><th>Local / Trator</th><th>Volta</th>',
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
          var drvCell = c.operador
            ? '<span class="vh-table-driver">' + DRIVER_SVG + '<span>' + esc(c.operador) + '</span></span>'
            : '<span class="vh-table-driver vazio">Sem motorista</span>';
          var rowCls = c.alertaManutencaoForaUsina ? ' class="vh-row-manut-alerta"' : (naCidade ? ' class="vh-row-cidade"' : '');
          return '<tr' + rowCls + '>' +
            '<td><b>' + esc(c.numero) + '</b> #' + esc(c.cicloNumero || 1) + '</td>' +
            '<td>' + drvCell + '</td>' +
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

    // 9) Tabela de Ciclos Fechados (com Motorista)
    overlayEl.querySelector('#vh-hist-count').textContent = String(historico.length);
    if (!historico.length) {
      overlayEl.querySelector('#vh-tabela-hist').innerHTML =
        '<div class="vh-empty">Os ciclos completos aparecerão aqui assim que um caminhão retornar à Base Fundo 14.</div>';
    } else {
      overlayEl.querySelector('#vh-tabela-hist').innerHTML = [
        '<table class="vh-table"><thead><tr>',
        '<th>Frota</th><th>Motorista</th><th>Ciclo</th><th>Posto</th><th>Carreg.</th><th>Ida</th><th>Ag. Desc.</th><th>Descarga</th><th>Fundo / Trator</th><th>Volta</th><th>Total</th>',
        '</tr></thead><tbody>',
        historico.slice(0, 30).map(function (h) {
          var t = h.tempos || {};
          var pTxt = h.passouPosto ? ('⛽ ' + h.passouPosto.codigo) : '—';
          var hDrv = h.operador
            ? '<span class="vh-table-driver">' + DRIVER_SVG + '<span>' + esc(h.operador) + '</span></span>'
            : '<span class="vh-table-driver vazio">—</span>';
          return '<tr>' +
            '<td><b>' + esc(h.numero) + '</b></td>' +
            '<td>' + hDrv + '</td>' +
            '<td>#' + esc(h.cicloNumero) + '</td>' +
            '<td>' + esc(pTxt) + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.carregando)) + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.ida_carregado)) + '</td>' +
            '<td>' + (t.aguardando_descarregamento ? esc(TrackerMod.formatarMin(t.aguardando_descarregamento)) : '0s') + '</td>' +
            '<td>' + esc(TrackerMod.formatarMin(t.descarregando)) + '</td>' +
            '<td>' + esc((h.fundoDestino || '—') + (h.tratorFrota && h.tratorFrota !== '—' ? ' · Trator ' + h.tratorFrota : '')) + '</td>' +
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
    if (canalLegado) {
      try { canalLegado.postMessage({ type: 'pedir-frota' }); } catch (_err) { /* ignore */ }
    }
    iniciarTelemetriaDireta();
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
    var mesclados = mesclarListaNaFrotaReal(relevantes);
    ultimaFrotaReal = mesclados;
    var temVinhaca = mesclados.some(TrackerMod.ehCaminhaoVinhaca);
    if (temVinhaca) {
      origemTelemetria = origemTelemetria || 'mapa';
      estadoTelemetriaDireta = 'ok';
      erroTelemetriaDireta = '';
      trackerReal.processarFrota(mesclados, ultimoTsReal);
    }
    if (!modoPaginaDedicada) {
      transmitirFrotaAoVivo(mesclados, ultimoTsReal);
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
    estaAberto: function () { return aberto; },
    trackerReal: trackerReal
  };
})();
