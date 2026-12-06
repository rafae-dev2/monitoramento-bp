/* Motor de rastreamento de ciclos de Caminhões da Vinhaça (Base Fundo 14 ↔ Roça/Trator).
 * Módulo puro (browser + Node) para classificação de fases, cronometragem, detecção automática
 * de Fundo/Fazenda e Trator aplicador mais próximo, fechamento de ciclo e simulador ao vivo. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MonitoramentoVinhacaTracker = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORAGE_KEY = 'bp_vinhaca_ciclos_v1';
  var LIMITE_CARREGAMENTO_MIN = 40; // Portal SGPA 862: APP_VINHACA_ABAST_40MIN (2400s)

  var FASES = {
    AGUARDANDO_CARREGAMENTO: 'aguardando_carregamento',
    CARREGANDO: 'carregando',
    IDA_CARREGADO: 'ida_carregado',
    AGUARDANDO_DESCARREGAMENTO: 'aguardando_descarregamento',
    DESCARREGANDO: 'descarregando',
    VOLTA_VAZIO: 'volta_vazio'
  };

  var FASE_META = {
    aguardando_carregamento: { rotulo: 'Ag. Carregamento', curto: 'Ag. Carreg.', cor: '#f59e0b', icone: '⏳', ordem: 0 },
    carregando: { rotulo: 'Carregando Base 14', curto: 'Carregamento', cor: '#10b981', icone: '⛽', ordem: 1 },
    ida_carregado: { rotulo: 'Ida Carregado', curto: 'Ida Carreg.', cor: '#22c55e', icone: '🚛', ordem: 2 },
    aguardando_descarregamento: { rotulo: 'Ag. Descarregamento', curto: 'Fila Desc.', cor: '#f97316', icone: '⏱', ordem: 3 },
    descarregando: { rotulo: 'Descarregando', curto: 'Descarga', cor: '#eab308', icone: '💧', ordem: 4 },
    volta_vazio: { rotulo: 'Volta para Base 14', curto: 'Volta', cor: '#38bdf8', icone: '↩', ordem: 5 }
  };

  function norm(txt) {
    var value = txt == null ? '' : String(txt);
    if (typeof value.normalize === 'function') value = value.normalize('NFD');
    return value.replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function numeroLimpo(e) {
    if (!e || typeof e !== 'object') return '';
    var bruto = e.numero != null && String(e.numero).trim() !== ''
      ? String(e.numero).trim()
      : String(e.cdEquipamento || e.id || '').trim();
    if (!bruto && e.nome) {
      var m = /^\s*(\d+)/.exec(String(e.nome));
      if (m) bruto = m[1];
    }
    return bruto;
  }

  function codigoOperacao(e) {
    if (!e || typeof e !== 'object') return '';
    var cod = String(e.cdOperacao == null ? '' : e.cdOperacao).trim();
    if (cod) return cod;
    var op = e.operacao != null && String(e.operacao).trim() !== '' ? e.operacao : e.descOperacao;
    var m = /^\s*(\d+)\s*[-–]/.exec(String(op || ''));
    return m ? m[1] : '';
  }

  function textoOperacao(e) {
    if (!e || typeof e !== 'object') return '';
    var op = e.operacao != null && String(e.operacao).trim() !== '' ? e.operacao : e.descOperacao;
    return norm(op).replace(/^\d+\s*[-–]\s*/, '').replace(/[._\-\/]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  var NAO_CAMINHAO_VINHACA_RE = /\b(?:bombeir\w*|pipa|comboio|melosa|oficina|munck|prancha|cacamb\w*|guindaste|canavieir\w*|canavareir\w*|veiculos?\s+leves?|utilitari\w*|camionet\w*|caminhonet\w*|strada|hilux|oroch|saveiro|carro|viatura|ambulancia|onibus|quadriciclo|colhedor\w*|colheitadeir\w*|transbord\w*|linha\s+amarela|motoniveladora|pa\s+carregadeira|escavadeira|retroescavadeira|trator\w*|plantad\w*|pulveriz\w*|aplicador\w*)\b/;
  var NAO_TRATOR_VINHACA_RE = /\b(?:bombeir\w*|caminh(?:ao|oes)|truck|scania|pipa|comboio|melosa|oficina|munck|prancha|cacamb\w*|guindaste|canavieir\w*|canavareir\w*|veiculos?\s+leves?|utilitari\w*|camionet\w*|caminhonet\w*|strada|hilux|oroch|saveiro|carro|viatura|ambulancia|onibus|quadriciclo|colhedor\w*|colheitadeir\w*|transbord\w*|linha\s+amarela|motoniveladora|pa\s+carregadeira|escavadeira|retroescavadeira|transporte\s+(?:de\s+)?vinhac\w*)\b/;
  var FROTAS_TRATOR_VINHACA_CONHECIDAS = { '32268': true, '32270': true };

  /* Aceita SOMENTE caminhões do grupo de Transporte de Vinhaça / Vinhaça.
     Bloqueia bombeiros, pipas, comboios, oficinas, canavieiros, veículos leves e tratores. */
  function ehCaminhaoVinhaca(e) {
    if (!e || typeof e !== 'object') return false;
    var grupo = norm([e.grupoEquipamento, e.descGrupoEquipamento].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var frente = norm([e.frente, e.descFrente].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var nome = norm([e.nome, e.descEquipamento].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var tipo = norm([e.tipo, e.tipoCompleto].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var contexto = (grupo + ' ' + frente + ' ' + nome + ' ' + tipo).trim();

    if (!contexto) return false;
    // Nunca aceita bombeiro, pipa, comboio, canavieiro, leve ou trator/aplicador
    if (NAO_CAMINHAO_VINHACA_RE.test(grupo) || NAO_CAMINHAO_VINHACA_RE.test(nome)) return false;
    if (/\b(?:aplicac(?:ao|oes)\s+(?:de\s+)?vinhac\w*|vinhac\w*\s+localizada|aplicador\w*)\b/.test(grupo)) return false;
    if (/\b(?:trator\w*|colhedor\w*|transbord\w*|quadriciclo|plantad\w*|pulveriz\w*|motoniveladora|escavadeira|pa\s+carregadeira)\b/.test(tipo) && !/\b(?:transporte\s+(?:de\s+)?vinhac\w*|caminh(?:ao|oes)\s+(?:de\s+)?vinhac\w*)\b/.test(grupo)) {
      return false;
    }

    // Se o grupo cadastral SGPA está presente, EXIGE que pertença ao grupo de Transporte de Vinhaça / Vinhaça
    if (grupo) {
      if (/\b(?:transporte\s+(?:de\s+)?vinhac\w*|caminh(?:ao|oes)\s+(?:de\s+)?vinhac\w*|vinhac\w*\s+transporte|frota\s+(?:de\s+)?vinhac\w*)\b/.test(grupo)) {
        return true;
      }
      if (/\bvinhac\w*\b/.test(grupo) && !/\b(?:aplicac\w*|localizada|trator\w*|tpl|fertirrig\w*)\b/.test(grupo)) {
        return true;
      }
      return false;
    }

    // Fallback apenas quando o quadro não trouxe grupo cadastral (ex.: frente ou nome explícito de transporte de vinhaça)
    if (/\b(?:transporte\s+(?:de\s+)?vinhac\w*|caminh(?:ao|oes)\s+(?:de\s+)?vinhac\w*)\b/.test(frente + ' ' + nome)) {
      return true;
    }
    return false;
  }

  /* Aceita SOMENTE tratores aplicadores de Vinhaça.
     Bloqueia expressamente caminhões bombeiros cadastrados como TPL / TRATOR DE PNEU LEVE,
     veículos leves, caminhões de transporte e tratores de outros grupos (plantio, preparo, soja, etc.). */
  function ehTratorVinhaca(e) {
    if (!e || typeof e !== 'object') return false;
    var grupo = norm([e.grupoEquipamento, e.descGrupoEquipamento].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var frente = norm([e.frente, e.descFrente].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var nome = norm([e.nome, e.descEquipamento].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var tipo = norm([e.tipo, e.tipoCompleto].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var op = textoOperacao(e);
    var num = numeroLimpo(e).replace(/^0+(?=\d)/, '');

    // Bloqueio absoluto: bombeiro (mesmo como TPL), caminhão, leve, pipa, comboio, canavieiro, transporte de vinhaça
    if (NAO_TRATOR_VINHACA_RE.test(grupo) || NAO_TRATOR_VINHACA_RE.test(frente) || NAO_TRATOR_VINHACA_RE.test(nome)) {
      return false;
    }
    if (/\b(?:caminh(?:ao|oes)|truck|tanque)\b/.test(tipo)) return false;

    var pareceTrator = /\b(?:trator\w*|tpl|aplicador\w*|t8\b|new\s+holland|mag\s*100)\b/.test(tipo + ' ' + nome + ' ' + grupo);
    if (!pareceTrator) return false;

    // 1) Grupo ou frente explícita de Aplicação de Vinhaça / Vinhaça Localizada / Fertirrigação
    if (/\b(?:vinhac\w*\s+localizada|aplicac(?:ao|oes)\s+(?:de\s+)?vinhac\w*|aplicador\w*\s+(?:de\s+)?vinhac\w*|trator\w*\s+(?:de\s+)?vinhac\w*|fertirrig\w*|vinhac\w*\s+aplic\w*)\b/.test(grupo + ' ' + frente)) {
      return true;
    }
    if (/\bvinhac\w*\b/.test(grupo) && !/\b(?:transporte|caminh\w*)\b/.test(grupo)) {
      return true;
    }
    // 2) Frotas oficiais conhecidas de Vinhaça Localizada (desde que não estejam bloqueadas acima)
    if (num && FROTAS_TRATOR_VINHACA_CONHECIDAS[num]) return true;

    // 3) Trator sem grupo exclusivo de vinhaça: só entra se estiver em operação explícita de aplicação de vinhaça
    if ((!grupo || /\b(?:trator\w*|tpl|tratos|vinha)\b/.test(grupo)) &&
        /\b(?:aplicac\w*\s+(?:de\s+)?vinhac\w*|vinhac\w*\s+localizada|fertirrig\w*|abast\w*\s+vinhac\w*\s+aplic)\b/.test(op)) {
      return true;
    }

    return false;
  }

  function extrairCodigoFundo(e) {
    if (!e || typeof e !== 'object') return '';
    var codBruto = e.cdFazenda != null && String(e.cdFazenda).trim() !== '' && String(e.cdFazenda).trim() !== '0'
      ? String(e.cdFazenda).trim()
      : (e.cdFundo != null && String(e.cdFundo).trim() !== '' && String(e.cdFundo).trim() !== '0' ? String(e.cdFundo).trim() : '');
    if (!codBruto && e.local) {
      var m = /^\s*0*(\d+)\s*(?:\/|-|$)/.exec(String(e.local));
      if (m && m[1] !== '0') codBruto = m[1];
    }
    if (codBruto) return codBruto.replace(/^0+(?=\d)/, '');
    var txt = norm([e.descFazenda, e.nmFazenda, e.descFundo, e.descLocal, e.local].filter(Boolean).join(' '));
    var mTxt = /\b(?:fundo|fazenda|base)\s*0*(\d+)\b/.exec(txt);
    return mTxt ? mTxt[1] : '';
  }

  function extrairFundoRotulo(e) {
    if (!e || typeof e !== 'object') return '';
    var cod = extrairCodigoFundo(e);
    var desc = String(e.descFazenda || e.nmFazenda || e.descFundo || '').trim();
    if (cod && desc && !new RegExp('\\b0*' + cod + '\\b').test(desc)) {
      return 'Fundo ' + cod + ' — ' + desc;
    }
    if (cod) return 'Fundo ' + cod;
    if (desc) return desc;
    if (e.local && String(e.local).trim()) return String(e.local).trim();
    return '';
  }

  function naBaseFundo14(e) {
    if (!e || typeof e !== 'object') return false;
    if (codigoOperacao(e) === '800') return true;
    var cod = extrairCodigoFundo(e);
    if (cod === '14') return true;
    var txt = norm([e.descFazenda, e.nmFazenda, e.descFundo, e.descLocal, e.local, e.operacao, e.descOperacao].filter(Boolean).join(' '));
    return /\b(?:base\s*(?:fundo\s*)?0*14|fundo\s*0*14|fazenda\s*0*14|vinhaca\s+base)\b/.test(txt);
  }

  function coordsDoEquipamento(e) {
    if (!e || typeof e !== 'object') return null;
    var lat = Number(e.lat != null ? e.lat : e.latitude);
    var lon = Number(e.lon != null ? e.lon : (e.lng != null ? e.lng : e.longitude));
    if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0)) {
      return { lat: lat, lon: lon };
    }
    if (e.geohash && typeof globalThis !== 'undefined' && globalThis.MonitoramentoPolicy && typeof globalThis.MonitoramentoPolicy.decodificarGeohash === 'function') {
      return globalThis.MonitoramentoPolicy.decodificarGeohash(e.geohash);
    }
    return null;
  }

  function distanciaKm(a, b) {
    if (!a || !b) return null;
    var R = 6371;
    var dLat = (b.lat - a.lat) * Math.PI / 180;
    var dLon = (b.lon - a.lon) * Math.PI / 180;
    var lat1 = a.lat * Math.PI / 180;
    var lat2 = b.lat * Math.PI / 180;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  /* Detecta automaticamente o trator aplicador de vinhaça mais próximo ou no mesmo fundo/talhão. */
  function encontrarTratorProximo(caminhao, listaEquipamentos) {
    if (!caminhao || !Array.isArray(listaEquipamentos) || !listaEquipamentos.length) return null;
    var cPos = coordsDoEquipamento(caminhao);
    var cFundo = extrairCodigoFundo(caminhao);
    var cFrente = norm(caminhao.frente || '');
    var melhor = null;
    var melhorScore = Infinity;

    for (var i = 0; i < listaEquipamentos.length; i += 1) {
      var t = listaEquipamentos[i];
      if (!ehTratorVinhaca(t)) continue;
      if (String(t.id || '') === String(caminhao.id || '')) continue;
      var tPos = coordsDoEquipamento(t);
      var tFundo = extrairCodigoFundo(t);
      var tFrente = norm(t.frente || '');
      var txtT = norm([t.grupoEquipamento, t.descGrupoEquipamento, t.operacao, t.descOperacao, t.nome].filter(Boolean).join(' '));
      var ehVinhacaExplicito = /\bvinhac/.test(txtT) || numeroLimpo(t) === '32268' || numeroLimpo(t) === '32270';

      var dist = cPos && tPos ? distanciaKm(cPos, tPos) : null;
      var mesmoFundo = !!(cFundo && tFundo && cFundo === tFundo);
      var mesmaFrente = !!(cFrente && tFrente && cFrente === tFrente);

      if (dist !== null && dist <= 1.2) {
        var scoreGps = dist - (ehVinhacaExplicito ? 0.25 : 0);
        if (scoreGps < melhorScore) {
          melhorScore = scoreGps;
          melhor = { numero: numeroLimpo(t), nome: t.nome || ('Trator ' + numeroLimpo(t)), distanciaKm: Number(dist.toFixed(2)), operacao: t.operacao || '' };
        }
      } else if (dist === null && (mesmoFundo || (mesmaFrente && ehVinhacaExplicito))) {
        var scoreLocal = (mesmoFundo ? 2 : 3) - (ehVinhacaExplicito ? 0.5 : 0);
        if (scoreLocal < melhorScore) {
          melhorScore = scoreLocal;
          melhor = { numero: numeroLimpo(t), nome: t.nome || ('Trator ' + numeroLimpo(t)), distanciaKm: null, operacao: t.operacao || '' };
        }
      }
    }
    return melhor;
  }

  /* Classifica a fase atual do caminhão de vinhaça dentro do ciclo Base Fundo 14 ↔ Roça. */
  function classificarFase(e, cicloAtual, tratorProximo) {
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    var vel = Number(e.velocidade || e.vlVelocidade || 0) || 0;
    var naBase = naBaseFundo14(e);
    var faseAnt = cicloAtual ? cicloAtual.fase : '';

    // 1) Aguardando carregamento (Base Fundo 14 ou código 908)
    if (cod === '908' || /\bag(?:uardando|uard)?\s+(?:carreg\w*|abast\w*\s+vinhac|base)\b|\bfila\s+(?:carreg\w*|base)\b/.test(op)) {
      return FASES.AGUARDANDO_CARREGAMENTO;
    }

    // 2) Carregando na Base Fundo 14 (800 - ABAST VINHACA BASE ou carregando na base)
    if (cod === '800' || (/\b(?:abast\w*\s+vinhac|carregando|carregamento)\b/.test(op) && (naBase || !/\bdescarg|descarreg/.test(op)))) {
      return FASES.CARREGANDO;
    }

    // 3) Aguardando descarregamento na roça (fila para descarregar)
    if (cod === '992' || /\bag(?:uardando|uard)?\s+(?:descarreg\w*|descarg\w*|trator|aplicad\w*)\b|\bfila\s+(?:descarg\w*|descarreg\w*|roca)\b/.test(op)) {
      return FASES.AGUARDANDO_DESCARREGAMENTO;
    }

    // 4) Descarregando no campo / transferindo vinhaça ao trator
    if (/\b(?:descarregando|descarregamento|descarga|transfer\w*\s+vinhac|abastec\w*\s+trator|aplicac\w*\s+vinhac)\b/.test(op)) {
      return FASES.DESCARREGANDO;
    }

    // 5) Volta vazio para a Base Fundo 14
    if (/\b(?:desloc\w*\s+vazio|retorno|voltando|volta\s+(?:para\s+)?base)\b/.test(op)) {
      return FASES.VOLTA_VAZIO;
    }

    // 6) Ida carregado para o campo (274 - TRANSPORTE DE VINHACA LOCALIZADA ou deslocamento carregado)
    if (cod === '274' || /\b(?:transporte\s+(?:de\s+)?vinhac|desloc\w*\s+carregado|ida\s+carregado)\b/.test(op)) {
      return FASES.IDA_CARREGADO;
    }

    // Inferência por contexto espacial + velocidade quando a operação SGPA é genérica ("Deslocamento", etc.)
    if (naBase && vel <= 3) {
      if (faseAnt === FASES.VOLTA_VAZIO || faseAnt === FASES.DESCARREGANDO) return FASES.AGUARDANDO_CARREGAMENTO;
      if (faseAnt === FASES.CARREGANDO) return FASES.CARREGANDO;
      return FASES.AGUARDANDO_CARREGAMENTO;
    }

    if (!naBase && vel <= 2 && tratorProximo && (tratorProximo.distanciaKm === null || tratorProximo.distanciaKm <= 0.18)) {
      if (faseAnt === FASES.IDA_CARREGADO || faseAnt === FASES.AGUARDANDO_DESCARREGAMENTO || faseAnt === FASES.DESCARREGANDO) {
        return FASES.DESCARREGANDO;
      }
    }

    if (vel > 3) {
      if (faseAnt === FASES.DESCARREGANDO || faseAnt === FASES.VOLTA_VAZIO) return FASES.VOLTA_VAZIO;
      if (faseAnt === FASES.CARREGANDO || faseAnt === FASES.AGUARDANDO_CARREGAMENTO || faseAnt === FASES.IDA_CARREGADO) {
        return FASES.IDA_CARREGADO;
      }
      return naBase ? FASES.IDA_CARREGADO : FASES.IDA_CARREGADO;
    }

    return faseAnt || (naBase ? FASES.AGUARDANDO_CARREGAMENTO : FASES.IDA_CARREGADO);
  }

  function formatarMin(ms) {
    var totalSeg = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var min = Math.floor(totalSeg / 60);
    if (min < 1) return totalSeg + 's';
    var h = Math.floor(min / 60);
    var m = min % 60;
    return h > 0 ? h + 'h ' + (m < 10 ? '0' : '') + m + 'm' : min + ' min';
  }

  function formatarCronometro(ms) {
    var totalSeg = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var h = Math.floor(totalSeg / 3600);
    var m = Math.floor((totalSeg % 3600) / 60);
    var s = totalSeg % 60;
    var mm = (m < 10 ? '0' : '') + m;
    var ss = (s < 10 ? '0' : '') + s;
    return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  function criarCicloVazio(numero, nome, cicloNum, ts, faseInicial) {
    return {
      numero: numero,
      nome: nome || ('Scania Vinhaça ' + numero),
      cicloNumero: cicloNum,
      iniciadoEm: ts,
      fase: faseInicial,
      faseInicioTs: ts,
      tempos: {
        aguardando_carregamento: 0,
        carregando: 0,
        ida_carregado: 0,
        aguardando_descarregamento: 0,
        descarregando: 0,
        volta_vazio: 0
      },
      carregamentoConcluido: false,
      descarregou: false,
      fundoDestino: '',
      tratorFrota: '',
      tratorNome: '',
      velocidade: 0,
      operacao: '',
      operador: '',
      ultimoTs: ts
    };
  }

  function criarTracker(opcoes) {
    var opts = opcoes && typeof opcoes === 'object' ? opcoes : {};
    var persistir = opts.persistir !== false && typeof localStorage !== 'undefined';
    var ativos = new Map(); // numero => cicloAtual
    var historico = [];     // ciclos fechados (mais recente primeiro)
    var contadorCiclos = new Map(); // numero => count
    var baseFundo14Pos = null; // { lat, lon } aprendido automaticamente na Base Fundo 14

    function salvar() {
      if (!persistir) return;
      try {
        var payload = {
          ts: Date.now(),
          ativos: Array.from(ativos.entries()),
          historico: historico.slice(0, 120),
          contador: Array.from(contadorCiclos.entries()),
          basePos: baseFundo14Pos
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch (_err) { /* ignore quota */ }
    }

    function carregar() {
      if (!persistir) return;
      try {
        var raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        var data = JSON.parse(raw);
        if (!data || typeof data !== 'object') return;
        // Descarta estado muito antigo (> 14 horas)
        if (data.ts && Date.now() - Number(data.ts) > 14 * 3600 * 1000) return;
        if (data.basePos && Number.isFinite(data.basePos.lat) && Number.isFinite(data.basePos.lon)) {
          baseFundo14Pos = data.basePos;
        }
        if (Array.isArray(data.ativos)) {
          data.ativos.forEach(function (pair) {
            if (Array.isArray(pair) && pair[0] && pair[1]) ativos.set(String(pair[0]), pair[1]);
          });
        }
        if (Array.isArray(data.historico)) historico = data.historico.slice(0, 120);
        if (Array.isArray(data.contador)) {
          data.contador.forEach(function (pair) {
            if (Array.isArray(pair) && pair[0]) contadorCiclos.set(String(pair[0]), Number(pair[1]) || 0);
          });
        }
      } catch (_err) { /* ignore parse */ }
    }

    carregar();

    function fecharCiclo(ciclo, ts) {
      var tempoTotalMs = Object.keys(ciclo.tempos).reduce(function (acc, k) {
        return acc + (Number(ciclo.tempos[k]) || 0);
      }, 0);
      var fechado = {
        id: ciclo.numero + '-' + ciclo.cicloNumero + '-' + ts,
        numero: ciclo.numero,
        nome: ciclo.nome,
        cicloNumero: ciclo.cicloNumero,
        iniciadoEm: ciclo.iniciadoEm,
        encerradoEm: ts,
        fundoDestino: ciclo.fundoDestino || 'Campo',
        tratorFrota: ciclo.tratorFrota || '—',
        tempos: Object.assign({}, ciclo.tempos),
        totalMs: tempoTotalMs
      };
      historico.unshift(fechado);
      if (historico.length > 150) historico.length = 150;
      return fechado;
    }

    function processarFrota(listaOuMapa, agoraTs) {
      var ts = Number(agoraTs) || Date.now();
      var lista = [];
      if (listaOuMapa instanceof Map) {
        listaOuMapa.forEach(function (v) { if (v) lista.push(v); });
      } else if (Array.isArray(listaOuMapa)) {
        lista = listaOuMapa;
      }

      var eventosFechados = [];
      var mudou = false;

      for (var i = 0; i < lista.length; i += 1) {
        var e = lista[i];
        if (!ehCaminhaoVinhaca(e)) continue;
        var num = numeroLimpo(e);
        if (!num) continue;

        var pos = coordsDoEquipamento(e);
        if (pos && naBaseFundo14(e)) {
          baseFundo14Pos = pos;
        }

        var trator = encontrarTratorProximo(e, lista);
        var ciclo = ativos.get(num);
        var novaFase = classificarFase(e, ciclo, trator);

        if (!ciclo) {
          var nCiclo = (contadorCiclos.get(num) || 0) + 1;
          contadorCiclos.set(num, nCiclo);
          ciclo = criarCicloVazio(num, e.nome, nCiclo, ts, novaFase);
          ativos.set(num, ciclo);
          mudou = true;
        } else {
          var delta = Math.max(0, Math.min(120 * 60 * 1000, ts - (ciclo.ultimoTs || ts)));
          if (delta > 0 && Object.prototype.hasOwnProperty.call(ciclo.tempos, ciclo.fase)) {
            ciclo.tempos[ciclo.fase] += delta;
          }
          ciclo.ultimoTs = ts;

          // Verifica fechamento do ciclo: já descarregou e retornou para a Base Fundo 14 (aguardando ou carregando)
          var retornouBase = ciclo.descarregou &&
            (novaFase === FASES.AGUARDANDO_CARREGAMENTO || novaFase === FASES.CARREGANDO) &&
            ciclo.fase !== FASES.AGUARDANDO_CARREGAMENTO &&
            ciclo.fase !== FASES.CARREGANDO;

          if (retornouBase) {
            eventosFechados.push(fecharCiclo(ciclo, ts));
            var proxNum = (contadorCiclos.get(num) || ciclo.cicloNumero) + 1;
            contadorCiclos.set(num, proxNum);
            ciclo = criarCicloVazio(num, e.nome, proxNum, ts, novaFase);
            ativos.set(num, ciclo);
            mudou = true;
          } else if (novaFase !== ciclo.fase) {
            if (ciclo.fase === FASES.CARREGANDO) {
              ciclo.carregamentoConcluido = true;
            }
            ciclo.fase = novaFase;
            ciclo.faseInicioTs = ts;
            mudou = true;
          }
        }

        if (pos) {
          if (ciclo.ultimaPos) {
            var dPasso = distanciaKm(ciclo.ultimaPos, pos);
            if (dPasso !== null && dPasso >= 0.005 && dPasso <= 15) {
              ciclo.distanciaPercorridaKm = Number(((ciclo.distanciaPercorridaKm || 0) + dPasso).toFixed(3));
              ciclo.ultimoMovimentoTs = ts;
              mudou = true;
            }
          }
          ciclo.ultimaPos = pos;
          if (baseFundo14Pos) {
            var dBase = distanciaKm(baseFundo14Pos, pos);
            if (dBase !== null) {
              ciclo.distanciaBaseKm = Number(dBase.toFixed(2));
              if (dBase > (ciclo.distanciaMaxBaseKm || 0)) {
                ciclo.distanciaMaxBaseKm = Number(dBase.toFixed(2));
              }
            }
          }
        }

        if (novaFase === FASES.DESCARREGANDO) {
          ciclo.descarregou = true;
          if (pos) ciclo.destPos = pos;
          var fundo = extrairFundoRotulo(e);
          if (fundo && extrairCodigoFundo(e) !== '14') {
            ciclo.fundoDestino = fundo;
          }
          if (trator && trator.numero) {
            ciclo.tratorFrota = trator.numero;
            ciclo.tratorNome = trator.nome || ('Trator ' + trator.numero);
          }
        } else if (novaFase === FASES.AGUARDANDO_DESCARREGAMENTO) {
          if (pos) ciclo.destPos = pos;
          var fundoFila = extrairFundoRotulo(e);
          if (fundoFila && extrairCodigoFundo(e) !== '14') {
            ciclo.fundoDestino = fundoFila;
          }
          if (trator && trator.numero && !ciclo.tratorFrota) {
            ciclo.tratorFrota = trator.numero;
            ciclo.tratorNome = trator.nome || ('Trator ' + trator.numero);
          }
        }

        ciclo.velocidade = Math.round(Number(e.velocidade || e.vlVelocidade || 0) || 0);
        ciclo.operacao = String(e.operacao || e.descOperacao || '').trim();
        ciclo.operador = String(e.operador || '').trim();
        ciclo.idEquipamento = e.id != null ? String(e.id) : num;
        ciclo.nome = e.nome || ciclo.nome;
      }

      if (mudou || eventosFechados.length) salvar();
      return {
        ativos: obterAtivos(ts),
        historico: historico.slice(),
        fechadosAgora: eventosFechados
      };
    }

    function obterAtivos(agoraTs) {
      var ts = Number(agoraTs) || Date.now();
      var out = [];
      ativos.forEach(function (c) {
        var extra = Math.max(0, Math.min(120 * 60 * 1000, ts - (c.ultimoTs || ts)));
        var temposVivos = Object.assign({}, c.tempos);
        if (Object.prototype.hasOwnProperty.call(temposVivos, c.fase)) {
          temposVivos[c.fase] += extra;
        }
        var totalMs = Object.keys(temposVivos).reduce(function (acc, k) {
          return acc + (Number(temposVivos[k]) || 0);
        }, 0);
        var tempoFaseAtualMs = temposVivos[c.fase] || 0;
        var progressoFase = 0.5;
        if (c.fase === FASES.CARREGANDO) {
          progressoFase = Math.min(1, tempoFaseAtualMs / (22 * 60 * 1000));
        } else if (c.fase === FASES.IDA_CARREGADO) {
          if (baseFundo14Pos && typeof c.distanciaBaseKm === 'number' && c.distanciaBaseKm > 0.05) {
            var refKmIda = Math.max(8, c.distanciaMaxBaseKm || 12);
            progressoFase = Math.min(0.95, 0.08 + Math.min(1, c.distanciaBaseKm / refKmIda) * 0.87);
          } else {
            progressoFase = Math.min(0.95, 0.08 + (tempoFaseAtualMs / (25 * 60 * 1000)) * 0.87);
          }
        } else if (c.fase === FASES.VOLTA_VAZIO) {
          if (baseFundo14Pos && typeof c.distanciaBaseKm === 'number' && (c.distanciaMaxBaseKm || 0) > 0.2) {
            var fracaoRetorno = 1 - Math.min(1, c.distanciaBaseKm / Math.max(1, c.distanciaMaxBaseKm));
            progressoFase = Math.min(0.95, 0.08 + Math.max(0, fracaoRetorno) * 0.87);
          } else {
            progressoFase = Math.min(0.95, 0.08 + (tempoFaseAtualMs / (22 * 60 * 1000)) * 0.87);
          }
        } else if (c.fase === FASES.DESCARREGANDO) {
          progressoFase = Math.min(1, tempoFaseAtualMs / (18 * 60 * 1000));
        }

        out.push(Object.assign({}, c, {
          temposVivos: temposVivos,
          tempoFaseAtualMs: tempoFaseAtualMs,
          totalMs: totalMs,
          progressoFase: progressoFase,
          alertaCarregamento: c.fase === FASES.CARREGANDO && tempoFaseAtualMs >= LIMITE_CARREGAMENTO_MIN * 60 * 1000,
          metaFase: FASE_META[c.fase] || FASE_META.ida_carregado
        }));
      });
      out.sort(function (a, b) {
        var oa = a.metaFase ? a.metaFase.ordem : 9;
        var ob = b.metaFase ? b.metaFase.ordem : 9;
        if (oa !== ob) return oa - ob;
        return String(a.numero).localeCompare(String(b.numero));
      });
      return out;
    }

    function limpar() {
      ativos.clear();
      historico.length = 0;
      contadorCiclos.clear();
      if (persistir) {
        try { localStorage.removeItem(STORAGE_KEY); } catch (_err) { /* ignore */ }
      }
    }

    return {
      processarFrota: processarFrota,
      obterAtivos: obterAtivos,
      obterHistorico: function () { return historico.slice(); },
      limpar: limpar
    };
  }

  /* Simulador realista de 6 caminhões Scania Brancos 9 eixos (grupo Transporte de Vinhaça)
     percorrendo todas as fases simultaneamente (Base Fundo 14 ↔ Roça / Trator Azul T8). */
  function criarSimulador() {
    var simTracker = criarTracker({ persistir: false });
    var simTs = Date.now();
    var baseLat = -21.201;
    var baseLon = -51.080;

    function etapasPadrao(durAguardCar, durCar, durIda, durAguardDesc, durDesc, durVolta) {
      return [
        { fase: 'aguardando_carregamento', durMin: durAguardCar, op: '908 - Aguardando Carregamento', vel: 0, base: true },
        { fase: 'carregando', durMin: durCar, op: '800 - ABAST VINHACA BASE', vel: 0, base: true },
        { fase: 'ida_carregado', durMin: durIda, op: '274 - TRANSPORTE DE VINHACA LOCALIZADA', vel: 38, base: false },
        { fase: 'aguardando_descarregamento', durMin: durAguardDesc, op: '992 - Aguard. Descarregamento', vel: 0, base: false },
        { fase: 'descarregando', durMin: durDesc, op: '275 - Descarregando Vinhaça', vel: 0, base: false },
        { fase: 'volta_vazio', durMin: durVolta, op: '276 - Deslocamento Vazio', vel: 45, base: false }
      ];
    }

    var caminhoes = [
      {
        numero: '4410', nome: '4410 - Scania R540 Branco Vinhaça 9 Eixos', operador: 'Diego Almeida',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: etapasPadrao(5, 19, 23, 6, 16, 19),
        etapaIdx: 0, minutosNaEtapa: 2.5
      },
      {
        numero: '4412', nome: '4412 - Scania R540 Branco Vinhaça 9 Eixos', operador: 'Carlos Henrique',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: etapasPadrao(4, 19, 24, 7, 16, 20),
        etapaIdx: 1, minutosNaEtapa: 12.2
      },
      {
        numero: '4418', nome: '4418 - Scania R540 Branco Vinhaça 9 Eixos', operador: 'Marcos Antônio',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: etapasPadrao(3, 18, 22, 6, 17, 19),
        etapaIdx: 2, minutosNaEtapa: 11.5
      },
      {
        numero: '4422', nome: '4422 - Scania R540 Branco Vinhaça 9 Eixos', operador: 'Lucas Ferreira',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: etapasPadrao(4, 20, 24, 8, 17, 20),
        etapaIdx: 3, minutosNaEtapa: 4.5
      },
      {
        numero: '4425', nome: '4425 - Scania R540 Branco Vinhaça 9 Eixos', operador: 'José Roberto',
        fundo: '38', descFazenda: 'Fazenda São João', trator: '32268',
        etapas: etapasPadrao(5, 21, 25, 7, 18, 21),
        etapaIdx: 4, minutosNaEtapa: 10.0
      },
      {
        numero: '4431', nome: '4431 - Scania R540 Branco Vinhaça 9 Eixos', operador: 'Renato Silva',
        fundo: '38', descFazenda: 'Fazenda São João', trator: '32268',
        etapas: etapasPadrao(4, 19, 23, 5, 15, 18),
        etapaIdx: 5, minutosNaEtapa: 9.5
      }
    ];

    var tratoresSim = [
      { id: 'TR-32270', numero: '32270', nome: '32270 - Trator New Holland T8 Vinhaça', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '42', descFazenda: 'Fazenda Santa Luzia', operacao: 'Aplicação Vinhaça Localizada', lat: -21.245, lon: -51.112 },
      { id: 'TR-32268', numero: '32268', nome: '32268 - Trator New Holland T8 Vinhaça', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '38', descFazenda: 'Fazenda São João', operacao: 'Aplicação Vinhaça Localizada', lat: -21.289, lon: -51.165 }
    ];

    function montarSnapshot(c, et, fracOverride) {
      var tratorObj = tratoresSim.find(function (t) { return t.numero === c.trator; });
      var destLat = tratorObj ? tratorObj.lat : -21.25;
      var destLon = tratorObj ? tratorObj.lon : -51.12;
      var frac = typeof fracOverride === 'number'
        ? fracOverride
        : Math.max(0, Math.min(1, c.minutosNaEtapa / Math.max(1, et.durMin)));

      var lat = baseLat;
      var lon = baseLon;
      if (et.fase === 'ida_carregado') {
        lat = baseLat + (destLat - baseLat) * frac;
        lon = baseLon + (destLon - baseLon) * frac;
      } else if (et.fase === 'volta_vazio') {
        lat = destLat + (baseLat - destLat) * frac;
        lon = destLon + (baseLon - destLon) * frac;
      } else if (!et.base) {
        lat = destLat;
        lon = destLon;
      }

      return {
        id: 'SIM-' + c.numero,
        numero: c.numero,
        nome: c.nome,
        tipo: 'CAMINHAO TANQUE',
        grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
        operador: c.operador,
        operacao: et.op,
        velocidade: et.vel,
        cdFazenda: et.base ? '14' : c.fundo,
        descFazenda: et.base ? 'Base Fundo 14' : c.descFazenda,
        lat: lat,
        lon: lon
      };
    }

    // Inicializa com tempos exatos das etapas anteriores já concluídas (sem acumular folga fantasma)
    function hidratarInicio() {
      caminhoes.forEach(function (c) {
        var totalMinCaminhao = c.minutosNaEtapa;
        for (var j = 0; j < c.etapaIdx; j += 1) {
          totalMinCaminhao += c.etapas[j].durMin;
        }
        var tCursor = simTs - Math.round(totalMinCaminhao * 60 * 1000);
        for (var k = 0; k <= c.etapaIdx; k += 1) {
          var et = c.etapas[k];
          var dur = k === c.etapaIdx ? c.minutosNaEtapa : et.durMin;
          var eqIni = montarSnapshot(c, et, 0.05);
          simTracker.processarFrota([eqIni].concat(tratoresSim), tCursor);
          tCursor += Math.round(dur * 60 * 1000);
          var fracFim = k === c.etapaIdx ? Math.min(0.95, dur / Math.max(1, et.durMin)) : 0.98;
          var eqFim = montarSnapshot(c, et, fracFim);
          simTracker.processarFrota([eqFim].concat(tratoresSim), tCursor);
        }
      });
      var snapAtual = caminhoes.map(function (c) { return montarSnapshot(c, c.etapas[c.etapaIdx]); }).concat(tratoresSim);
      simTracker.processarFrota(snapAtual, simTs);
    }

    hidratarInicio();

    function avancar(deltaSegundos) {
      var dMin = (Number(deltaSegundos) || 1) / 60;
      simTs += Math.round((Number(deltaSegundos) || 1) * 1000);
      var lista = [];
      caminhoes.forEach(function (c) {
        c.minutosNaEtapa += dMin;
        var et = c.etapas[c.etapaIdx];
        if (c.minutosNaEtapa >= et.durMin) {
          c.minutosNaEtapa = 0;
          c.etapaIdx = (c.etapaIdx + 1) % c.etapas.length;
          et = c.etapas[c.etapaIdx];
        }
        lista.push(montarSnapshot(c, et));
      });
      return simTracker.processarFrota(lista.concat(tratoresSim), simTs);
    }

    return {
      avancar: avancar,
      obterEstado: function () {
        return {
          ativos: simTracker.obterAtivos(simTs),
          historico: simTracker.obterHistorico(),
          tratores: tratoresSim
        };
      }
    };
  }

  return {
    FASES: FASES,
    FASE_META: FASE_META,
    LIMITE_CARREGAMENTO_MIN: LIMITE_CARREGAMENTO_MIN,
    ehCaminhaoVinhaca: ehCaminhaoVinhaca,
    ehTratorVinhaca: ehTratorVinhaca,
    naBaseFundo14: naBaseFundo14,
    extrairCodigoFundo: extrairCodigoFundo,
    extrairFundoRotulo: extrairFundoRotulo,
    encontrarTratorProximo: encontrarTratorProximo,
    classificarFase: classificarFase,
    formatarMin: formatarMin,
    formatarCronometro: formatarCronometro,
    criarTracker: criarTracker,
    criarSimulador: criarSimulador
  };
}));
