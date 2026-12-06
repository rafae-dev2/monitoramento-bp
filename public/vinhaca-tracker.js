/* Motor de rastreamento de ciclos de Caminhões da Vinhaça (Usina Fundo 25 · Posto 901/906 · Base Fundo 14 ↔ Roça / T8).
 * Módulo puro (browser + Node) com filtro estrito por grupo (Transporte de Vinhaça e os 3 Tratores Aplicadores
 * oficiais: 32268, 32270, 32271), detecção de Usina/Chuva/Ag. Sequência, passagem no Posto 901/906 e simulador 3D. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MonitoramentoVinhacaTracker = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORAGE_KEY = 'bp_vinhaca_ciclos_v2';
  var LIMITE_CARREGAMENTO_MIN = 40; // Portal SGPA 862: APP_VINHACA_ABAST_40MIN (2400s)
  var LIMITE_POSTO_ABAST_MIN = 10;  // Tabela FLOW 901 - Abastecimento
  var LIMITE_POSTO_LUBRIF_MIN = 30; // Tabela FLOW 906 - Lubrificação

  /* Tratores Aplicadores de Vinhaça Localizada oficiais da usina (lista fechada). */
  var FROTAS_TRATOR_VINHACA_OFICIAIS = { '32268': true, '32270': true, '32271': true };
  var LISTA_TRATORES_OFICIAIS = ['32268', '32270', '32271'];

  var FASES = {
    NA_USINA: 'na_usina',
    POSTO_COMBUSTIVEL: 'posto_combustivel',
    AGUARDANDO_CARREGAMENTO: 'aguardando_carregamento',
    CARREGANDO: 'carregando',
    IDA_CARREGADO: 'ida_carregado',
    AGUARDANDO_DESCARREGAMENTO: 'aguardando_descarregamento',
    DESCARREGANDO: 'descarregando',
    VOLTA_VAZIO: 'volta_vazio'
  };

  var FASE_META = {
    na_usina: { rotulo: 'Na Usina (Fundo 25)', curto: 'Usina', cor: '#64748b', icone: '🏭', ordem: 0 },
    posto_combustivel: { rotulo: 'Posto Combustível / Lubrif.', curto: 'Posto Usina', cor: '#f59e0b', icone: '⛽', ordem: 1 },
    aguardando_carregamento: { rotulo: 'Ag. Carregamento', curto: 'Ag. Carreg.', cor: '#f59e0b', icone: '⏳', ordem: 2 },
    carregando: { rotulo: 'Carregando Base 14', curto: 'Carregamento', cor: '#10b981', icone: '🧪', ordem: 3 },
    ida_carregado: { rotulo: 'Ida Carregado', curto: 'Ida Carreg.', cor: '#22c55e', icone: '🚛', ordem: 4 },
    aguardando_descarregamento: { rotulo: 'Ag. Descarregamento', curto: 'Fila Desc.', cor: '#f97316', icone: '⏱', ordem: 5 },
    descarregando: { rotulo: 'Descarregando', curto: 'Descarga', cor: '#3b82f6', icone: '💧', ordem: 6 },
    volta_vazio: { rotulo: 'Volta para Base 14', curto: 'Volta', cor: '#38bdf8', icone: '↩', ordem: 7 }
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
    if (!bruto && (e.nome || e.descEquipamento)) {
      var m = /^\s*(\d+)/.exec(String(e.nome || e.descEquipamento));
      if (m) bruto = m[1];
    }
    return bruto.replace(/^0+(?=\d)/, '');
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

  /* Aceita SOMENTE caminhões do grupo Transporte de Vinhaça / Caminhões Vinhaça. */
  function ehCaminhaoVinhaca(e) {
    if (!e || typeof e !== 'object') return false;
    var num = numeroLimpo(e);
    if (num && FROTAS_TRATOR_VINHACA_OFICIAIS[num]) return false;

    var grupo = norm([e.grupoEquipamento, e.descGrupoEquipamento].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var frente = norm([e.frente, e.descFrente].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var nome = norm([e.nome, e.descEquipamento].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var tipo = norm([e.tipo, e.tipoCompleto].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').trim();
    var contexto = (grupo + ' ' + frente + ' ' + nome + ' ' + tipo).trim();

    if (!contexto) return false;
    if (NAO_CAMINHAO_VINHACA_RE.test(grupo) || NAO_CAMINHAO_VINHACA_RE.test(nome)) return false;
    if (/\b(?:aplicac(?:ao|oes)\s+(?:de\s+)?vinhac\w*|vinhac\w*\s+localizada|aplicador\w*)\b/.test(grupo)) return false;
    if (/\b(?:trator\w*|colhedor\w*|transbord\w*|quadriciclo|plantad\w*|pulveriz\w*|motoniveladora|escavadeira|pa\s+carregadeira)\b/.test(tipo) &&
        !/\b(?:transporte\s+(?:de\s+)?vinhac\w*|caminh(?:ao|oes)\s+(?:de\s+)?vinhac\w*)\b/.test(grupo)) {
      return false;
    }

    if (grupo) {
      if (/\b(?:transporte\s+(?:de\s+)?vinhac\w*|caminh(?:ao|oes)\s+(?:de\s+)?vinhac\w*|vinhac\w*\s+transporte|frota\s+(?:de\s+)?vinhac\w*)\b/.test(grupo)) {
        return true;
      }
      if (/\bvinhac\w*\b/.test(grupo) && !/\b(?:aplicac\w*|localizada|trator\w*|tpl|fertirrig\w*)\b/.test(grupo)) {
        return true;
      }
      return false;
    }

    if (/\b(?:transporte\s+(?:de\s+)?vinhac\w*|caminh(?:ao|oes)\s+(?:de\s+)?vinhac\w*)\b/.test(frente + ' ' + nome)) {
      return true;
    }
    return false;
  }

  /* Aceita EXCLUSIVAMENTE os 3 tratores aplicadores oficiais de Vinhaça Localizada:
     32268, 32270 e 32271. Bloqueia caminhões (ex.: 4574), bombeiros TPL e outros tratores. */
  function ehTratorVinhaca(e) {
    if (!e || typeof e !== 'object') return false;
    var num = numeroLimpo(e);
    return !!(num && FROTAS_TRATOR_VINHACA_OFICIAIS[num]);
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
    if (cod === '25') return desc ? 'Fundo 25 — ' + desc : 'Fundo 25 — Usina';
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

  function naUsinaFundo25(e) {
    if (!e || typeof e !== 'object') return false;
    var cod = extrairCodigoFundo(e);
    if (cod === '25') return true;
    if (cod && cod !== '25') return false;
    var txt = norm([e.descFazenda, e.nmFazenda, e.descFundo, e.descLocal, e.local].filter(Boolean).join(' '));
    return /\b(?:fundo\s*0*25|fazenda\s*0*25|usina|patio\s*(?:da\s*)?usina|industria)\b/.test(txt);
  }

  function detectarPostoCombustivel(e) {
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    if (cod === '800' || /\bvinhac\w*\s+base\b/.test(op)) return null;
    if (cod === '906' || /\blubrific/.test(op)) {
      return { codigo: '906', tipo: 'lubrificacao', rotulo: '🛢️ Lubrificação (906)', limiteMin: LIMITE_POSTO_LUBRIF_MIN };
    }
    if (cod === '901' || /\babastec\w*\s*(?:combust|diesel|posto)\b|^abastecimento$/.test(op)) {
      return { codigo: '901', tipo: 'abastecimento', rotulo: '⛽ Abastecimento Diesel (901)', limiteMin: LIMITE_POSTO_ABAST_MIN };
    }
    return null;
  }

  function detectarApontamentoUsina(e) {
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    if (cod === '902' || /\bchuva\b/.test(op)) return { codigo: '902', tipo: 'chuva', icone: '🌧️', rotulo: 'Chuva (902)', emChuva: true };
    if (cod === '964' || /\bag(?:uardando|uard)?\s+sequenc/.test(op)) return { codigo: '964', tipo: 'ag_sequencia', icone: '⏸️', rotulo: 'Ag. Sequência de Trabalho (964)', emChuva: false };
    if (cod === '900' || /\b(?:refeicao|almoco|jantar|cafe)\b/.test(op)) return { codigo: '900', tipo: 'refeicao', icone: '🍽️', rotulo: 'Refeição / Café (900)', emChuva: false };
    if (cod === '925' || /\btroca\s+(?:de\s+)?turno\b/.test(op)) return { codigo: '925', tipo: 'troca_turno', icone: '🔄', rotulo: 'Troca de Turno (925)', emChuva: false };
    if (cod === '986' || cod === '903' || cod === '930' || /\bmanutenc|oficina|borrach/.test(op)) return { codigo: cod || '986', tipo: 'manutencao', icone: '🔧', rotulo: 'Manutenção (' + (cod || '986') + ')', emChuva: false };
    if (cod === '929' || /\blavagem\b/.test(op)) return { codigo: '929', tipo: 'lavagem', icone: '🚿', rotulo: 'Lavagem (929)', emChuva: false };
    if (cod === '963' || /\bcheck\s*list\b/.test(op)) return { codigo: '963', tipo: 'checklist', icone: '📋', rotulo: 'Checklist (963)', emChuva: false };
    if (cod === '909' || /\bparado\s+2/.test(op)) return { codigo: '909', tipo: 'parado_2_ordem', icone: '🛑', rotulo: 'Parado 2ª Ordem (909)', emChuva: false };
    if (cod === '995' || /\bpatio\s+usina\b/.test(op)) return { codigo: '995', tipo: 'patio', icone: '🏭', rotulo: 'Pátio Usina (995)', emChuva: false };
    if (cod === '987' || /\bhigiene\b/.test(op)) return { codigo: '987', tipo: 'higiene', icone: '🚻', rotulo: 'Higiene Pessoal (987)', emChuva: false };
    if (cod === '953' || /\bsem\s+apontamento\b/.test(op)) return { codigo: '953', tipo: 'sem_apontamento', icone: '📝', rotulo: 'Sem Apontamento (953)', emChuva: false };
    var bruto = String(e.operacao || e.descOperacao || '').trim();
    return { codigo: cod, tipo: 'usina_geral', icone: '🏭', rotulo: bruto || 'No Pátio da Usina', emChuva: false };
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

  /* Detecta o Trator Aplicador de Vinhaça (exclusivamente 32268, 32270 ou 32271) mais próximo ou no mesmo fundo. */
  function encontrarTratorProximo(caminhao, listaEquipamentos) {
    if (!caminhao || !Array.isArray(listaEquipamentos) || !listaEquipamentos.length) return null;
    if (naUsinaFundo25(caminhao) || naBaseFundo14(caminhao)) return null;
    var cPos = coordsDoEquipamento(caminhao);
    var cFundo = extrairCodigoFundo(caminhao);
    var melhor = null;
    var melhorScore = Infinity;

    for (var i = 0; i < listaEquipamentos.length; i += 1) {
      var t = listaEquipamentos[i];
      if (!ehTratorVinhaca(t)) continue;
      if (naUsinaFundo25(t)) continue;
      var tPos = coordsDoEquipamento(t);
      var tFundo = extrairCodigoFundo(t);
      var dist = cPos && tPos ? distanciaKm(cPos, tPos) : null;
      var mesmoFundo = !!(cFundo && tFundo && cFundo === tFundo && cFundo !== '25' && cFundo !== '14');

      if (dist !== null && dist <= 1.5) {
        if (dist < melhorScore) {
          melhorScore = dist;
          melhor = { numero: numeroLimpo(t), nome: t.nome || ('Trator T8 ' + numeroLimpo(t)), distanciaKm: Number(dist.toFixed(2)), operacao: t.operacao || '' };
        }
      } else if (mesmoFundo) {
        if (2 < melhorScore) {
          melhorScore = 2;
          melhor = { numero: numeroLimpo(t), nome: t.nome || ('Trator T8 ' + numeroLimpo(t)), distanciaKm: dist !== null ? Number(dist.toFixed(2)) : null, operacao: t.operacao || '' };
        }
      }
    }
    return melhor;
  }

  /* Classifica a fase atual do caminhão de vinhaça dentro do circuito completo Usina ↔ Base 14 ↔ Roça. */
  function classificarFase(e, cicloAtual, tratorProximo) {
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    var vel = Number(e.velocidade || e.vlVelocidade || 0) || 0;
    var naBase = naBaseFundo14(e);
    var naUsina = naUsinaFundo25(e);
    var faseAnt = cicloAtual ? cicloAtual.fase : '';

    // 1) Posto de Combustível / Lubrificação da Usina (901 / 906)
    if (detectarPostoCombustivel(e)) {
      return FASES.POSTO_COMBUSTIVEL;
    }

    // 2) Aguardando Carregamento na Base Fundo 14 (908) — checa ANTES de Carregando!
    if (cod === '908' || /\bag(?:uardando|uard)?\s+(?:carreg\w*|abast\w*\s+vinhac|base)\b|\bfila\s+(?:carreg\w*|base)\b/.test(op)) {
      return FASES.AGUARDANDO_CARREGAMENTO;
    }

    // 3) Carregamento de Vinhaça na Base Fundo 14 (800)
    if (cod === '800' || (!/\bag(?:uardando|uard)?\b/.test(op) && /\b(?:abast\w*\s+vinhac|carregando|carregamento)\b/.test(op) && (naBase || !/\bdescarg|descarreg/.test(op)))) {
      return FASES.CARREGANDO;
    }

    // 4) Chuva (902) ou paradas/estacionamento na Usina (Fundo 25)
    if (cod === '902' || /\bchuva\b/.test(op)) {
      return FASES.NA_USINA;
    }
    if (naUsina && vel <= 3) {
      return FASES.NA_USINA;
    }
    if ((cod === '964' || cod === '900' || cod === '925' || cod === '986' || cod === '909' || cod === '929' || cod === '963' || cod === '995') && vel <= 3 && !naBase) {
      return FASES.NA_USINA;
    }

    // 5) Aguardando Descarregamento na Roça (992)
    if (cod === '992' || /\bag(?:uardando|uard)?\s+(?:descarreg\w*|descarg\w*|trator|aplicad\w*)\b|\bfila\s+(?:descarg\w*|descarreg\w*|roca)\b/.test(op)) {
      return FASES.AGUARDANDO_DESCARREGAMENTO;
    }

    // 6) Descarregando no campo (nunca dentro da Usina Fundo 25!)
    if (!naUsina && !naBase && /\b(?:descarregando|descarregamento|descarga|transfer\w*\s+vinhac|abastec\w*\s+trator|aplicac\w*\s+vinhac)\b/.test(op)) {
      return FASES.DESCARREGANDO;
    }

    // 7) Volta vazio para a Base Fundo 14
    if (/\b(?:desloc\w*\s+vazio|retorno|voltando|volta\s+(?:para\s+)?base)\b/.test(op)) {
      return FASES.VOLTA_VAZIO;
    }

    // 8) Ida carregado para o campo (274)
    if (cod === '274' || /\b(?:transporte\s+(?:de\s+)?vinhac|desloc\w*\s+carregado|ida\s+carregado)\b/.test(op)) {
      return FASES.IDA_CARREGADO;
    }

    // Inferência espacial segura
    if (naBase && vel <= 3) {
      if (faseAnt === FASES.CARREGANDO) return FASES.CARREGANDO;
      return FASES.AGUARDANDO_CARREGAMENTO;
    }

    if (!naBase && !naUsina && vel <= 2 && tratorProximo && (tratorProximo.distanciaKm === null || tratorProximo.distanciaKm <= 0.25)) {
      return FASES.DESCARREGANDO;
    }

    if (vel > 3) {
      if (faseAnt === FASES.DESCARREGANDO || faseAnt === FASES.VOLTA_VAZIO) return FASES.VOLTA_VAZIO;
      return FASES.IDA_CARREGADO;
    }

    if (naUsina) return FASES.NA_USINA;
    return faseAnt || (naBase ? FASES.AGUARDANDO_CARREGAMENTO : FASES.NA_USINA);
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
      nome: nome || ('Scania Branco Vinhaça ' + numero),
      cicloNumero: cicloNum,
      iniciadoEm: ts,
      fase: faseInicial,
      faseInicioTs: ts,
      tempos: {
        na_usina: 0,
        posto_combustivel: 0,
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
      apontamentoUsina: null,
      emChuva: false,
      postoAtual: null,
      passouPosto: null,
      velocidade: 0,
      operacao: '',
      operador: '',
      localAtual: '',
      ultimoTs: ts
    };
  }

  function criarTracker(opcoes) {
    var opts = opcoes && typeof opcoes === 'object' ? opcoes : {};
    var persistir = opts.persistir !== false && typeof localStorage !== 'undefined';
    var ativos = new Map();
    var historico = [];
    var historicoPosto = []; // registro de passagens no posto de combustível/lubrificação no turno
    var contadorCiclos = new Map();
    var baseFundo14Pos = null;

    function salvar() {
      if (!persistir) return;
      try {
        var payload = {
          ts: Date.now(),
          ativos: Array.from(ativos.entries()),
          historico: historico.slice(0, 120),
          historicoPosto: historicoPosto.slice(0, 60),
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
        if (data.ts && Date.now() - Number(data.ts) > 14 * 3600 * 1000) return;
        if (data.basePos && Number.isFinite(data.basePos.lat) && Number.isFinite(data.basePos.lon)) {
          baseFundo14Pos = data.basePos;
        }
        if (Array.isArray(data.ativos)) {
          data.ativos.forEach(function (pair) {
            if (Array.isArray(pair) && pair[0] && pair[1]) {
              var c = pair[1];
              // Sanitiza qualquer trator antigo fora das 3 frotas oficiais
              if (c.tratorFrota && !FROTAS_TRATOR_VINHACA_OFICIAIS[String(c.tratorFrota)]) {
                c.tratorFrota = '';
                c.tratorNome = '';
              }
              ativos.set(String(pair[0]), c);
            }
          });
        }
        if (Array.isArray(data.historico)) historico = data.historico.slice(0, 120);
        if (Array.isArray(data.historicoPosto)) historicoPosto = data.historicoPosto.slice(0, 60);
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
        passouPosto: ciclo.passouPosto ? Object.assign({}, ciclo.passouPosto) : null,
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
            if (ciclo.fase === FASES.POSTO_COMBUSTIVEL && ciclo.postoAtual) {
              var regPosto = {
                id: num + '-' + ciclo.postoAtual.codigo + '-' + ts,
                numero: num,
                codigo: ciclo.postoAtual.codigo,
                tipo: ciclo.postoAtual.tipo,
                rotulo: ciclo.postoAtual.rotulo,
                duracaoMs: ciclo.tempos.posto_combustivel || 0,
                encerradoEm: ts
              };
              ciclo.passouPosto = regPosto;
              historicoPosto.unshift(regPosto);
              if (historicoPosto.length > 60) historicoPosto.length = 60;
              ciclo.postoAtual = null;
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

        // Atualiza detalhes específicos de cada fase
        var infoPosto = detectarPostoCombustivel(e);
        if (novaFase === FASES.POSTO_COMBUSTIVEL && infoPosto) {
          ciclo.postoAtual = infoPosto;
          ciclo.passouPosto = {
            numero: num,
            codigo: infoPosto.codigo,
            tipo: infoPosto.tipo,
            rotulo: infoPosto.rotulo,
            duracaoMs: ciclo.tempos.posto_combustivel || 0,
            ativo: true
          };
        }

        if (novaFase === FASES.NA_USINA) {
          var apUsina = detectarApontamentoUsina(e);
          ciclo.apontamentoUsina = apUsina;
          ciclo.emChuva = !!apUsina.emChuva;
        } else {
          ciclo.emChuva = (codigoOperacao(e) === '902' || /\bchuva\b/.test(textoOperacao(e)));
        }

        if (novaFase === FASES.DESCARREGANDO) {
          ciclo.descarregou = true;
          if (pos) ciclo.destPos = pos;
          var fundo = extrairFundoRotulo(e);
          var codF = extrairCodigoFundo(e);
          if (fundo && codF !== '14' && codF !== '25') {
            ciclo.fundoDestino = fundo;
          }
          if (trator && trator.numero && FROTAS_TRATOR_VINHACA_OFICIAIS[trator.numero]) {
            ciclo.tratorFrota = trator.numero;
            ciclo.tratorNome = trator.nome || ('Trator T8 ' + trator.numero);
          }
        } else if (novaFase === FASES.AGUARDANDO_DESCARREGAMENTO) {
          if (pos) ciclo.destPos = pos;
          var fundoFila = extrairFundoRotulo(e);
          var codFF = extrairCodigoFundo(e);
          if (fundoFila && codFF !== '14' && codFF !== '25') {
            ciclo.fundoDestino = fundoFila;
          }
          if (trator && trator.numero && FROTAS_TRATOR_VINHACA_OFICIAIS[trator.numero] && !ciclo.tratorFrota) {
            ciclo.tratorFrota = trator.numero;
            ciclo.tratorNome = trator.nome || ('Trator T8 ' + trator.numero);
          }
        }

        ciclo.velocidade = Math.round(Number(e.velocidade || e.vlVelocidade || 0) || 0);
        ciclo.operacao = String(e.operacao || e.descOperacao || '').trim();
        ciclo.operador = String(e.operador || '').trim();
        ciclo.localAtual = extrairFundoRotulo(e);
        ciclo.idEquipamento = e.id != null ? String(e.id) : num;
        ciclo.nome = e.nome || ciclo.nome;
      }

      if (mudou || eventosFechados.length) salvar();
      return {
        ativos: obterAtivos(ts),
        historico: historico.slice(),
        historicoPosto: historicoPosto.slice(),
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
        } else if (c.fase === FASES.POSTO_COMBUSTIVEL) {
          var limP = (c.postoAtual && c.postoAtual.limiteMin) || LIMITE_POSTO_ABAST_MIN;
          progressoFase = Math.min(1, tempoFaseAtualMs / (limP * 60 * 1000));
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

        var alertaPosto = false;
        if (c.fase === FASES.POSTO_COMBUSTIVEL && c.postoAtual) {
          alertaPosto = tempoFaseAtualMs >= (c.postoAtual.limiteMin || 10) * 60 * 1000;
        }

        out.push(Object.assign({}, c, {
          temposVivos: temposVivos,
          tempoFaseAtualMs: tempoFaseAtualMs,
          totalMs: totalMs,
          progressoFase: progressoFase,
          alertaCarregamento: c.fase === FASES.CARREGANDO && tempoFaseAtualMs >= LIMITE_CARREGAMENTO_MIN * 60 * 1000,
          alertaPosto: alertaPosto,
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
      historicoPosto.length = 0;
      contadorCiclos.clear();
      if (persistir) {
        try { localStorage.removeItem(STORAGE_KEY); } catch (_err) { /* ignore */ }
      }
    }

    return {
      processarFrota: processarFrota,
      obterAtivos: obterAtivos,
      obterHistorico: function () { return historico.slice(); },
      obterHistoricoPosto: function () { return historicoPosto.slice(); },
      limpar: limpar
    };
  }

  /* Simulador realista de 9 caminhões Scania Brancos 9 eixos (frotas 4608..4619)
     + os 3 Tratores Azuis T8 oficiais (32268, 32270, 32271), mostrando:
     Usina Fundo 25 (Chuva 902 + Ag. Sequência 964) · Posto 901/906 · Base Fundo 14 · Rodovia · Roça. */
  function criarSimulador() {
    var simTracker = criarTracker({ persistir: false });
    var simTs = Date.now();
    var baseLat = -21.201;
    var baseLon = -51.080;

    function etapasCircuito(durAguardCar, durCar, durIda, durAguardDesc, durDesc, durVolta) {
      return [
        { fase: 'aguardando_carregamento', durMin: durAguardCar, op: '908 - Aguardando Carregamento', vel: 0, local: 'base' },
        { fase: 'carregando', durMin: durCar, op: '800 - ABAST VINHACA BASE', vel: 0, local: 'base' },
        { fase: 'ida_carregado', durMin: durIda, op: '274 - TRANSPORTE DE VINHACA LOCALIZADA', vel: 38, local: 'estrada' },
        { fase: 'aguardando_descarregamento', durMin: durAguardDesc, op: '992 - Aguard. Descarregamento', vel: 0, local: 'roca' },
        { fase: 'descarregando', durMin: durDesc, op: '275 - Descarregando Vinhaça', vel: 0, local: 'roca' },
        { fase: 'volta_vazio', durMin: durVolta, op: '276 - Deslocamento Vazio', vel: 45, local: 'estrada' }
      ];
    }

    var caminhoes = [
      {
        numero: '4608', nome: '4608 - Scania Branco Vinhaça 9 Eixos', operador: 'Pedro Augusto',
        fundo: '177', descFazenda: 'Fazenda Boa Esperança', trator: '32268',
        etapas: [
          { fase: 'na_usina', durMin: 35, op: '902 - Chuva - HR', vel: 0, local: 'usina' }
        ].concat(etapasCircuito(4, 19, 22, 5, 16, 19)),
        etapaIdx: 0, minutosNaEtapa: 18.0
      },
      {
        numero: '4609', nome: '4609 - Scania Branco Vinhaça 9 Eixos', operador: 'Fábio Souza',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: [
          { fase: 'na_usina', durMin: 25, op: '964 - Ag. Sequenc. de Trabalho', vel: 0, local: 'usina' }
        ].concat(etapasCircuito(4, 18, 21, 5, 15, 18)),
        etapaIdx: 0, minutosNaEtapa: 11.5
      },
      {
        numero: '4610', nome: '4610 - Scania Branco Vinhaça 9 Eixos', operador: 'Rafael Mendes',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: [
          { fase: 'posto_combustivel', durMin: 9, op: '901 - Abastecimento', vel: 0, local: 'usina' }
        ].concat(etapasCircuito(3, 19, 23, 6, 16, 19)),
        etapaIdx: 0, minutosNaEtapa: 6.2
      },
      {
        numero: '4611', nome: '4611 - Scania Branco Vinhaça 9 Eixos', operador: 'Diego Almeida',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: etapasCircuito(5, 19, 23, 6, 16, 19),
        etapaIdx: 0, minutosNaEtapa: 2.5
      },
      {
        numero: '4615', nome: '4615 - Scania Branco Vinhaça 9 Eixos', operador: 'Carlos Henrique',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: etapasCircuito(4, 19, 24, 7, 16, 20),
        etapaIdx: 1, minutosNaEtapa: 12.2
      },
      {
        numero: '4616', nome: '4616 - Scania Branco Vinhaça 9 Eixos', operador: 'Marcos Antônio',
        fundo: '177', descFazenda: 'Fazenda Boa Esperança', trator: '32271',
        etapas: [
          { fase: 'posto_combustivel', durMin: 18, op: '906 - Lubrificação', vel: 0, local: 'usina' }
        ].concat(etapasCircuito(3, 18, 22, 6, 17, 19)),
        etapaIdx: 3, minutosNaEtapa: 11.5
      },
      {
        numero: '4617', nome: '4617 - Scania Branco Vinhaça 9 Eixos', operador: 'Lucas Ferreira',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: etapasCircuito(4, 20, 24, 8, 17, 20),
        etapaIdx: 3, minutosNaEtapa: 4.5
      },
      {
        numero: '4618', nome: '4618 - Scania Branco Vinhaça 9 Eixos', operador: 'José Roberto',
        fundo: '177', descFazenda: 'Fazenda Boa Esperança', trator: '32268',
        etapas: etapasCircuito(5, 21, 25, 7, 18, 21),
        etapaIdx: 4, minutosNaEtapa: 10.0
      },
      {
        numero: '4619', nome: '4619 - Scania Branco Vinhaça 9 Eixos', operador: 'Renato Silva',
        fundo: '38', descFazenda: 'Fazenda São João', trator: '32271',
        etapas: etapasCircuito(4, 19, 23, 5, 15, 18),
        etapaIdx: 5, minutosNaEtapa: 9.5
      }
    ];

    var tratoresSim = [
      { id: 'TR-32268', numero: '32268', nome: '32268 - Trator New Holland T8 Vinhaça', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança', operacao: 'Aplicação Vinhaça Localizada', lat: -21.268, lon: -51.148 },
      { id: 'TR-32270', numero: '32270', nome: '32270 - Trator New Holland T8 Vinhaça', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '42', descFazenda: 'Fazenda Santa Luzia', operacao: 'Aplicação Vinhaça Localizada', lat: -21.245, lon: -51.112 },
      { id: 'TR-32271', numero: '32271', nome: '32271 - Trator New Holland T8 Vinhaça', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '38', descFazenda: 'Fazenda São João', operacao: 'Aplicação Vinhaça Localizada', lat: -21.289, lon: -51.165 }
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
      var cdFaz = '14';
      var descFaz = 'Base Fundo 14';
      if (et.local === 'usina') {
        lat = -21.195;
        lon = -51.072;
        cdFaz = '25';
        descFaz = 'Usina Branco Peres';
      } else if (et.fase === 'ida_carregado') {
        lat = baseLat + (destLat - baseLat) * frac;
        lon = baseLon + (destLon - baseLon) * frac;
        cdFaz = c.fundo;
        descFaz = c.descFazenda;
      } else if (et.fase === 'volta_vazio') {
        lat = destLat + (baseLat - destLat) * frac;
        lon = destLon + (baseLon - destLon) * frac;
        cdFaz = c.fundo;
        descFaz = c.descFazenda;
      } else if (et.local === 'roca') {
        lat = destLat;
        lon = destLon;
        cdFaz = c.fundo;
        descFaz = c.descFazenda;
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
        cdFazenda: cdFaz,
        descFazenda: descFaz,
        lat: lat,
        lon: lon
      };
    }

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
          historicoPosto: simTracker.obterHistoricoPosto(),
          tratores: tratoresSim
        };
      }
    };
  }

  return {
    FASES: FASES,
    FASE_META: FASE_META,
    LISTA_TRATORES_OFICIAIS: LISTA_TRATORES_OFICIAIS,
    LIMITE_CARREGAMENTO_MIN: LIMITE_CARREGAMENTO_MIN,
    LIMITE_POSTO_ABAST_MIN: LIMITE_POSTO_ABAST_MIN,
    LIMITE_POSTO_LUBRIF_MIN: LIMITE_POSTO_LUBRIF_MIN,
    ehCaminhaoVinhaca: ehCaminhaoVinhaca,
    ehTratorVinhaca: ehTratorVinhaca,
    naBaseFundo14: naBaseFundo14,
    naUsinaFundo25: naUsinaFundo25,
    detectarPostoCombustivel: detectarPostoCombustivel,
    detectarApontamentoUsina: detectarApontamentoUsina,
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
