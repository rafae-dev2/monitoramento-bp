/* Motor de rastreamento de ciclos de Caminhões da Vinhaça (Usina Fundo 25 · Posto 901/906 · Oficina 986 · Lavador 929 · Cidade Oficina Externa 948 · Base Fundo 14 ↔ Roça / Tratores).
 * Auditado para diferenciar com precisão:
 * - Usina (Fundo 25): Chuva (902), Ag. Sequência (964), Offline/Chave Geral desligada, Oficina (986/903/938), Lavador (929)
 * - Posto Usina: Abastecimento (901) e Lubrificação (906) com registro de passagem no turno
 * - Cidade · Oficina Externa (948 - Manut. Oficina Terceiro): exibida automaticamente quando houver apontamento
 * - Rodovia (Ida/Volta): SOMENTE caminhões ONLINE em movimento real (nunca offline/parado por chuva)
 * - Roça: Parados por Chuva (902) / Manutenção fora da Usina / Offline na Roça, Aguarde Descarregamento (992) e Descarga Lado a Lado c/ Tratores (32268, 32270, 32271). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MonitoramentoVinhacaTracker = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORAGE_KEY = 'bp_vinhaca_ciclos_v7';
  var STORAGE_KEY_LEGADO = 'bp_vinhaca_ciclos_v6';
  var LIMITE_CARREGAMENTO_MIN = 40; // Portal SGPA 862: APP_VINHACA_ABAST_40MIN (2400s)
  var LIMITE_LAVAGEM_MIN = 40;      // Portal SGPA 929: LAVAGEM - HR (2400s)
  var LIMITE_POSTO_ABAST_MIN = 10;  // Tabela FLOW 901 - Abastecimento
  var LIMITE_POSTO_LUBRIF_MIN = 30; // Tabela FLOW 906 - Lubrificação
  var LIMITE_VEL_VINHACA_KMH = 44;  // Alarme SGPA 11140: VINHACA_40 (>= 44 km/h)
  var LIMITE_VEL_USINA_KMH = 23;    // Alarme SGPA 11480: ALARME_VEL_USINA_23KMH (>= 23 km/h)
  var LIMITE_OFFLINE_SEG = 600;     // >= 10 min sem comunicação = Offline / Chave Geral Desligada
  var HISTERESE_TRANSITO_MS = 180 * 1000; // Até 3 min parado em cruzamento/porteira/lombada permanece na faixa
  var EXPIRACAO_ORFAO_MS = 12 * 3600 * 1000; // Prune de frotas inativas há > 12h

  /* Cercas GPS oficiais reais da Usina Branco Peres (Fundo 25) e Base Fundo 14 (17 pontos medidos). */
  var CERCAS_BRANCO_PERES = [
    // Base Fundo 14 — Carregamento & Aguarde de Vinhaça (~1,17 km ao norte da Usina)
    { id: 0,  lat: -21.4806231, lon: -51.0311769, raioM: 35, codOp: '800', nome: 'Carregamento Vinhaça (Base 14)', zona: 'base14', subTipo: 'carregando' },
    { id: 6,  lat: -21.4808500, lon: -51.0303090, raioM: 30, codOp: '908', nome: 'Aguarde Carregamento 1 (Base 14)', zona: 'base14', subTipo: 'aguardando_carregamento' },
    { id: 7,  lat: -21.4809270, lon: -51.0298150, raioM: 30, codOp: '908', nome: 'Aguarde Carregamento 2 (Base 14)', zona: 'base14', subTipo: 'aguardando_carregamento' },
    // Usina Branco Peres (Fundo 25) — Posto, Lavagem, Oficina/Manutenção e 9 áreas de Pátio Usina
    { id: 2,  lat: -21.4910096, lon: -51.0298989, raioM: 20, codOp: '901', nome: 'Posto Abastecimento / Lubrif.', zona: 'usina', subTipo: 'posto' },
    { id: 10, lat: -21.4913200, lon: -51.0298300, raioM: 15, codOp: '929', nome: 'Lavagem Usina', zona: 'usina', subTipo: 'lavagem' },
    { id: 1,  lat: -21.4911634, lon: -51.0290857, raioM: 47, codOp: '986', nome: 'Oficina / Manutenção 1', zona: 'usina', subTipo: 'manutencao' },
    { id: 14, lat: -21.4913040, lon: -51.0302060, raioM: 25, codOp: '986', nome: 'Oficina / Manutenção 2', zona: 'usina', subTipo: 'manutencao' },
    { id: 15, lat: -21.4913510, lon: -51.0305580, raioM: 25, codOp: '986', nome: 'Oficina / Manutenção 3', zona: 'usina', subTipo: 'manutencao' },
    { id: 3,  lat: -21.4917300, lon: -51.0314190, raioM: 70, codOp: '995', nome: 'Pátio Usina', zona: 'usina', subTipo: 'patio' },
    { id: 4,  lat: -21.4919947, lon: -51.0301861, raioM: 60, codOp: '995', nome: 'Pátio Usina', zona: 'usina', subTipo: 'patio' },
    { id: 5,  lat: -21.4901600, lon: -51.0299530, raioM: 50, codOp: '995', nome: 'Pátio Usina', zona: 'usina', subTipo: 'patio' },
    { id: 8,  lat: -21.4925400, lon: -51.0313300, raioM: 70, codOp: '995', nome: 'Pátio Usina', zona: 'usina', subTipo: 'patio' },
    { id: 9,  lat: -21.4922620, lon: -51.0293790, raioM: 50, codOp: '995', nome: 'Pátio Usina', zona: 'usina', subTipo: 'patio' },
    { id: 11, lat: -21.4905530, lon: -51.0312110, raioM: 60, codOp: '995', nome: 'Pátio Usina', zona: 'usina', subTipo: 'patio' },
    { id: 12, lat: -21.4903730, lon: -51.0291820, raioM: 20, codOp: '995', nome: 'Pátio Usina', zona: 'usina', subTipo: 'patio' },
    { id: 13, lat: -21.4912800, lon: -51.0283900, raioM: 40, codOp: '995', nome: 'Pátio Usina', zona: 'usina', subTipo: 'patio' },
    { id: 16, lat: -21.4917890, lon: -51.0292970, raioM: 30, codOp: '995', nome: 'Pátio Usina', zona: 'usina', subTipo: 'patio' }
  ];
  var CENTRO_USINA_REAL = { lat: -21.4913450, lon: -51.0299947, raioPerimetroM: 650 };
  var CENTRO_BASE14_REAL = { lat: -21.4808000, lon: -51.0304336, raioPerimetroM: 320 };

  /* Tratores Aplicadores de Vinhaça Localizada oficiais da usina (lista fechada). */
  var FROTAS_TRATOR_VINHACA_OFICIAIS = { '32268': true, '32270': true, '32271': true };
  var LISTA_TRATORES_OFICIAIS = ['32268', '32270', '32271'];

  var FASES = {
    NA_USINA: 'na_usina',
    POSTO_COMBUSTIVEL: 'posto_combustivel',
    LAVAGEM: 'lavagem',
    OFICINA_USINA: 'oficina_usina',
    OFICINA_EXTERNA: 'oficina_externa',
    AGUARDANDO_CARREGAMENTO: 'aguardando_carregamento',
    CARREGANDO: 'carregando',
    IDA_CARREGADO: 'ida_carregado',
    PARADO_ROCA: 'parado_roca',
    AGUARDANDO_DESCARREGAMENTO: 'aguardando_descarregamento',
    DESCARREGANDO: 'descarregando',
    VOLTA_VAZIO: 'volta_vazio'
  };

  var FASE_META = {
    na_usina: { rotulo: 'Na Usina (Fundo 25)', curto: 'Usina', cor: '#64748b', icone: '🏭', ordem: 0 },
    posto_combustivel: { rotulo: 'Posto Combustível / Lubrif.', curto: 'Posto Usina', cor: '#f59e0b', icone: '⛽', ordem: 1 },
    lavagem: { rotulo: 'Lavador da Usina (929)', curto: 'Lavador', cor: '#06b6d4', icone: '🚿', ordem: 2 },
    oficina_usina: { rotulo: 'Oficina da Usina (Manutenção)', curto: 'Oficina Usina', cor: '#ef4444', icone: '🔧', ordem: 3 },
    oficina_externa: { rotulo: 'Cidade · Oficina Externa (948)', curto: 'Ofic. Externa', cor: '#a855f7', icone: '🏙️', ordem: 4 },
    aguardando_carregamento: { rotulo: 'Ag. Carregamento', curto: 'Ag. Carreg.', cor: '#f59e0b', icone: '⏳', ordem: 5 },
    carregando: { rotulo: 'Carregando Base 14', curto: 'Carregamento', cor: '#10b981', icone: '🧪', ordem: 6 },
    ida_carregado: { rotulo: 'Ida Carregado', curto: 'Ida Carreg.', cor: '#22c55e', icone: '🚛', ordem: 7 },
    parado_roca: { rotulo: 'Parado na Roça (Chuva/Offline)', curto: 'Parado Roça', cor: '#60a5fa', icone: '🌧️', ordem: 8 },
    aguardando_descarregamento: { rotulo: 'Ag. Descarregamento', curto: 'Fila Desc.', cor: '#f97316', icone: '⏱', ordem: 9 },
    descarregando: { rotulo: 'Descarregando', curto: 'Descarga', cor: '#3b82f6', icone: '💧', ordem: 10 },
    volta_vazio: { rotulo: 'Volta para Base 14', curto: 'Volta', cor: '#38bdf8', icone: '↩', ordem: 11 }
  };

  function norm(txt) {
    var value = txt == null ? '' : String(txt);
    if (typeof value.normalize === 'function') value = value.normalize('NFD');
    return value.replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function formatarNomeMotorista(bruto) {
    var s = String(bruto == null ? '' : bruto).trim();
    if (!s) return '';
    var semMat = s.replace(/^\d+\s*[-–]\s*/, '').trim();
    var n = norm(semMat);
    if (!n || /\b(?:sem\s+operador|desconhecido|indefinido|nao\s+definido|generic|9999|31009997)\b/.test(n)) {
      return '';
    }
    if (/\b(?:patio\s+oficina|31009998)\b/.test(norm(s))) {
      return 'Pátio Oficina';
    }
    return semMat
      .toLowerCase()
      .replace(/(^|[\s(])([a-zà-ú])/g, function (_m, sep, c) { return sep + c.toUpperCase(); })
      .replace(/\bDe\b/g, 'de')
      .replace(/\b(Da|Do|Dos|Das|E)\b/g, function (m2) { return m2.toLowerCase(); });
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
    var m = /^\s*(\d+)\s*(?:[-–]|\s+)/.exec(String(op || ''));
    return m ? m[1] : '';
  }

  function textoOperacao(e) {
    if (!e || typeof e !== 'object') return '';
    var op = e.operacao != null && String(e.operacao).trim() !== '' ? e.operacao : e.descOperacao;
    return norm(op).replace(/^\d+\s*[-–]\s*/, '').replace(/[._\-\/]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function calcularAtrasoSeg(e, agoraTs) {
    if (!e || typeof e !== 'object') return 0;
    var melhor = 0;
    if (e.atraso != null && e.atraso !== '' && Number.isFinite(Number(e.atraso))) {
      melhor = Math.max(melhor, Math.max(0, Number(e.atraso)));
    }
    var tsEq = Number(e.tsEquipamento);
    var refTs = Number(agoraTs) || Date.now();
    if (Number.isFinite(tsEq) && tsEq > 0 && refTs > tsEq) {
      var idadeSeg = Math.floor((refTs - tsEq) / 1000);
      if (idadeSeg >= 0 && idadeSeg <= 30 * 86400) {
        melhor = Math.max(melhor, idadeSeg);
      }
    }
    return melhor;
  }

  function estaOfflineChaveGeral(e, agoraTs) {
    if (!e || typeof e !== 'object') return false;
    if (calcularAtrasoSeg(e, agoraTs) >= LIMITE_OFFLINE_SEG) return true;
    var est = norm(e.estadoTxt || e.descEstado || '');
    if (/\b(?:offline|off\s*line|sem\s+comunicac|desconectad|sem\s+sinal|chave\s+geral)\b/.test(est)) return true;
    var ativo = e.ativo != null ? String(e.ativo).trim().toUpperCase() : '';
    if (ativo === 'F' || ativo === 'N' || ativo === '0' || ativo === 'FALSE') return true;
    return false;
  }

  function motorExplicitamenteDesligado(e) {
    if (!e || typeof e !== 'object') return false;
    if (e.motor === false) return true;
    var est = norm(e.estadoTxt || e.descEstado || '');
    if (/\b(?:desligad|chave\s+geral|parado\s+motor\s+deslig)\b/.test(est)) return true;
    return false;
  }

  function estadoIndicaParado(e) {
    if (!e || typeof e !== 'object') return false;
    var est = norm(e.estadoTxt || e.descEstado || '');
    return /\b(?:parad[oa]|desligad[oa]|ocioso|manutenc|oficina|offline|sem\s+comunicac|chave\s+geral)\b/.test(est);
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
    if (/\b(?:aplicac(?:ao|oes)\s+(?:de\s+)?vinhac\w*|aplicador\w*)\b/.test(grupo)) return false;
    if (/\bvinhac\w*\s+localizada\b/.test(grupo) && !/\b(?:transp\w*|caminh\w*)\b/.test(grupo)) return false;
    if (/\b(?:trator\w*|colhedor\w*|transbord\w*|quadriciclo|plantad\w*|pulveriz\w*|motoniveladora|escavadeira|pa\s+carregadeira)\b/.test(tipo) &&
        !/\b(?:transp(?:orte)?\s+(?:de\s+)?vinhac\w*|caminh(?:ao|oes)\s+(?:de\s+)?vinhac\w*)\b/.test(grupo)) {
      return false;
    }

    if (grupo) {
      if (/\b(?:transp(?:orte)?\s+(?:de\s+)?vinhac\w*|caminh(?:ao|oes)\s+(?:de\s+)?vinhac\w*|vinhac\w*\s+transp\w*|frota\s+(?:de\s+)?vinhac\w*)\b/.test(grupo)) {
        return true;
      }
      if (/\bvinhac\w*\b/.test(grupo) && !/\b(?:aplicac\w*|localizada|trator\w*|tpl|fertirrig\w*)\b/.test(grupo)) {
        return true;
      }
      return false;
    }

    if (/\b(?:transp(?:orte)?\s+(?:de\s+)?vinhac\w*|caminh(?:ao|oes)\s+(?:de\s+)?vinhac\w*)\b/.test(frente + ' ' + nome)) {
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

  var GEOHASH_ALFABETO = '0123456789bcdefghjkmnpqrstuvwxyz';

  function decodificarGeohashLocal(valor) {
    var hash = String(valor || '').trim().toLowerCase();
    if (hash.length < 4 || hash.length > 12) return null;
    var latMin = -90, latMax = 90, lonMin = -180, lonMax = 180, isLon = true;
    for (var i = 0; i < hash.length; i += 1) {
      var idx = GEOHASH_ALFABETO.indexOf(hash[i]);
      if (idx < 0) return null;
      for (var bit = 4; bit >= 0; bit -= 1) {
        var ligado = (idx & (1 << bit)) !== 0;
        if (isLon) {
          var mLon = (lonMin + lonMax) / 2;
          if (ligado) lonMin = mLon; else lonMax = mLon;
        } else {
          var mLat = (latMin + latMax) / 2;
          if (ligado) latMin = mLat; else latMax = mLat;
        }
        isLon = !isLon;
      }
    }
    return { lat: (latMin + latMax) / 2, lon: (lonMin + lonMax) / 2 };
  }

  function numeroCoord(v) {
    if (v === null || v === undefined || v === '') return NaN;
    var n = Number(String(v).replace(',', '.').trim());
    return Number.isFinite(n) ? n : NaN;
  }

  function coordsDoEquipamento(e) {
    if (!e || typeof e !== 'object') return null;
    var rawLat = e.lat != null ? e.lat : (e.latitude != null ? e.latitude : (e.vlLatitude != null ? e.vlLatitude : e.nrLatitude));
    var rawLon = e.lon != null ? e.lon : (e.lng != null ? e.lng : (e.longitude != null ? e.longitude : (e.vlLongitude != null ? e.vlLongitude : e.nrLongitude)));
    var lat = numeroCoord(rawLat);
    var lon = numeroCoord(rawLon);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0)) {
      return { lat: lat, lon: lon };
    }
    if (e.geohash) {
      if (typeof globalThis !== 'undefined') {
        var decMod = globalThis.AlertasPolicy || globalThis.MonitoramentoPolicy;
        if (decMod && typeof decMod.decodificarGeohash === 'function') {
          var dec = decMod.decodificarGeohash(e.geohash);
          if (dec && Number.isFinite(dec.lat) && Number.isFinite(dec.lon)) return dec;
        }
      }
      return decodificarGeohashLocal(e.geohash);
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

  function calcularRumoGraus(a, b) {
    if (!a || !b || !Number.isFinite(a.lat) || !Number.isFinite(a.lon) || !Number.isFinite(b.lat) || !Number.isFinite(b.lon)) {
      return null;
    }
    var dist = distanciaKm(a, b);
    if (dist === null || dist < 0.008) return null;
    var lat1 = a.lat * Math.PI / 180;
    var lat2 = b.lat * Math.PI / 180;
    var dLon = (b.lon - a.lon) * Math.PI / 180;
    var y = Math.sin(dLon) * Math.cos(lat2);
    var x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    var brng = Math.atan2(y, x) * 180 / Math.PI;
    return ((Math.round(brng) % 360) + 360) % 360;
  }

  function rumoParaCardeal(graus) {
    if (graus === null || graus === undefined || !Number.isFinite(Number(graus))) return '';
    var dirs = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'];
    var idx = Math.round((((Number(graus) % 360) + 360) % 360) / 45) % 8;
    return dirs[idx];
  }

  var PRIORIDADE_SUBTIPO_CERCA = {
    posto: 5,
    lavagem: 4,
    manutencao: 4,
    carregando: 5,
    aguardando_carregamento: 4,
    patio: 1,
    base: 1
  };

  /* Verifica se a coordenada GPS cai dentro de alguma das 17 cercas oficiais da Usina Branco Peres
     ou da Base Fundo 14 (ou dentro de seus respectivos perímetros sem sobreposição). */
  function detectarCercaBrancoPeres(pos) {
    if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return null;

    // 1) Checagem exata dos 17 círculos (+8 m de tolerância de GPS, sem invadir cercas vizinhas de 35m)
    var melhorExata = null;
    var melhorPrio = -1;
    var melhorDist = Infinity;
    for (var i = 0; i < CERCAS_BRANCO_PERES.length; i += 1) {
      var c = CERCAS_BRANCO_PERES[i];
      var dM = distanciaKm(pos, c) * 1000;
      if (dM <= c.raioM + 8) {
        var prio = PRIORIDADE_SUBTIPO_CERCA[c.subTipo] || 1;
        if (prio > melhorPrio || (prio === melhorPrio && dM < melhorDist)) {
          melhorPrio = prio;
          melhorDist = dM;
          melhorExata = {
            id: c.id,
            codOp: c.codOp,
            nome: c.nome,
            zona: c.zona,
            subTipo: c.subTipo,
            exata: true,
            distanciaM: Math.round(dM)
          };
        }
      }
    }
    if (melhorExata) return melhorExata;

    // 2) Buffer de quantização de geohash-7 (+45 m) nas 9 cercas de Pátio Usina e nas cercas da Base 14
    var melhorBuf = null;
    var melhorBufDist = Infinity;
    for (var j = 0; j < CERCAS_BRANCO_PERES.length; j += 1) {
      var cb = CERCAS_BRANCO_PERES[j];
      var dMb = distanciaKm(pos, cb) * 1000;
      if (dMb <= cb.raioM + 45 && dMb < melhorBufDist) {
        melhorBufDist = dMb;
        melhorBuf = {
          id: cb.id,
          codOp: cb.codOp,
          nome: cb.zona === 'usina' ? 'Pátio Usina' : cb.nome,
          zona: cb.zona,
          subTipo: cb.zona === 'usina' ? 'patio' : cb.subTipo,
          exata: false,
          distanciaM: Math.round(dMb)
        };
      }
    }
    if (melhorBuf) return melhorBuf;

    // 3) Perímetro geral do complexo Usina Branco Peres (650 m) e Base Fundo 14 (320 m) — 203 m de folga entre eles
    var distUsinaM = distanciaKm(pos, CENTRO_USINA_REAL) * 1000;
    if (distUsinaM <= CENTRO_USINA_REAL.raioPerimetroM) {
      return {
        id: -1,
        codOp: '995',
        nome: 'Pátio Usina Branco Peres',
        zona: 'usina',
        subTipo: 'patio',
        exata: false,
        distanciaM: Math.round(distUsinaM)
      };
    }
    var distBaseM = distanciaKm(pos, CENTRO_BASE14_REAL) * 1000;
    if (distBaseM <= CENTRO_BASE14_REAL.raioPerimetroM) {
      return {
        id: -2,
        codOp: '908',
        nome: 'Base Fundo 14',
        zona: 'base14',
        subTipo: 'base',
        exata: false,
        distanciaM: Math.round(distBaseM)
      };
    }
    return null;
  }

  function naBaseFundo14(e, agoraTs) {
    if (!e || typeof e !== 'object') return false;
    var cerca = detectarCercaBrancoPeres(coordsDoEquipamento(e));
    if (cerca) return cerca.zona === 'base14';
    var cod = extrairCodigoFundo(e);
    if (cod === '14') return true;
    if (cod && cod !== '14') return false;
    if (codigoOperacao(e) === '800' && !estaOfflineChaveGeral(e, agoraTs)) return true;
    var txt = norm([e.descFazenda, e.nmFazenda, e.descFundo, e.descLocal, e.local].filter(Boolean).join(' '));
    return /\b(?:base\s*(?:fundo\s*)?0*14|fundo\s*0*14|fazenda\s*0*14|vinhaca\s+base)\b/.test(txt);
  }

  function naUsinaFundo25(e) {
    if (!e || typeof e !== 'object') return false;
    var cerca = detectarCercaBrancoPeres(coordsDoEquipamento(e));
    if (cerca) return cerca.zona === 'usina';
    var codOp = codigoOperacao(e);
    var op = textoOperacao(e);
    if (codOp === '995' || /\bpatio\s*(?:da\s*)?usina\b/.test(op)) return true;
    var cod = extrairCodigoFundo(e);
    if (cod === '25') return true;
    if (cod && cod !== '25') return false;
    var txt = norm([e.descFazenda, e.nmFazenda, e.descFundo, e.descLocal, e.local].filter(Boolean).join(' '));
    return /\b(?:fundo\s*0*25|fazenda\s*0*25|usina|patio\s*(?:da\s*)?usina|industria)\b/.test(txt);
  }

  function detectarPostoCombustivel(e, cerca) {
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    if (cod === '800' || /\bvinhac\w*\s+base\b|\bcarreg\w*\s+vinhac\w*\b/.test(op)) return null;
    if (cod === '906' || /\blubrific/.test(op)) {
      return { codigo: '906', tipo: 'lubrificacao', rotulo: '🛢️ Lubrificação (906)', limiteMin: LIMITE_POSTO_LUBRIF_MIN };
    }
    if (cod === '901' || /\babastec\w*\s*(?:combust|diesel|posto|lubri)\b|^abastecimento$|\blubri\b/.test(op)) {
      return { codigo: '901', tipo: 'abastecimento', rotulo: '⛽ Abastecimento / Lubrif. (901)', limiteMin: LIMITE_POSTO_ABAST_MIN };
    }
    var vel = Number(e && (e.velocidade || e.vlVelocidade) || 0) || 0;
    if (cerca && cerca.exata && cerca.subTipo === 'posto' && vel < 5 &&
        !ehApontamentoChuva(e) && !ehApontamentoManutencao(e) &&
        cod !== '964' && cod !== '929' && !/\blavagem\b|\bag(?:uardando|uard)?\s+sequenc/.test(op)) {
      return { codigo: '901', tipo: 'abastecimento', rotulo: '⛽ Posto Usina (Cerca 901)', limiteMin: LIMITE_POSTO_ABAST_MIN };
    }
    return null;
  }

  function detectarLavagem(e, cerca) {
    if (!e || typeof e !== 'object') return null;
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    if (cod === '929' || /\b(?:lavagem|lavador|lavando)\b/.test(op)) {
      return { codigo: '929', tipo: 'lavagem', rotulo: '🚿 Lavagem (929)' };
    }
    var vel = Number(e.velocidade || e.vlVelocidade || 0) || 0;
    if (cerca && cerca.exata && cerca.subTipo === 'lavagem' && vel < 5 &&
        !ehApontamentoChuva(e) && !ehApontamentoManutencao(e) &&
        cod !== '964' && cod !== '901' && cod !== '906' && !/\bag(?:uardando|uard)?\s+sequenc|\blubri|\babastec/.test(op)) {
      return { codigo: '929', tipo: 'lavagem', rotulo: '🚿 Lavagem Usina (Cerca 929)' };
    }
    return null;
  }

  function ehApontamentoChuva(e) {
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    var grpOp = norm(e && e.grupoOperacao || '');
    return cod === '902' || /\b(?:chuva|clima|climatic|precipitac|temporal|alagad|encharcad)\b/.test(op + ' ' + grpOp);
  }

  var OFICINA_EXTERNA_RE = /\b(?:oficina\s+(?:de\s+)?terceir\w*|manut\w*\.?\s*(?:em\s+)?oficina\s+(?:de\s+)?terceir\w*|of\.?\s*terc\w*|oficina\s+externa|manutenc\w*\s+externa|manutenc\w*\s+(?:de\s+|em\s+)?terceir\w*|terceir\w*\s+oficina)\b/;
  var MANUTENCAO_RE = /\b(?:manutenc\w*|manut\b|oficina|borrach\w*|mecanic\w*|eletric\w*|solda\w*|pneu\w*|corretiv\w*|preventiv\w*|revisao|regulag\w*|quebr\w*|aguard\w*\s+(?:mecanic|oficina|peca|manut))\b/;

  function ehApontamentoOficinaExterna(e) {
    if (!e || typeof e !== 'object') return false;
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    var grpOp = norm(e && e.grupoOperacao || '');
    if (cod === '948') return true;
    return OFICINA_EXTERNA_RE.test(op + ' ' + grpOp);
  }

  function ehApontamentoManutencao(e) {
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    var grpOp = norm(e && e.grupoOperacao || '');
    var operadorNorm = norm(e && (e.operador || e.descFuncionario || e.descOperador) || '');
    if (cod === '986' || cod === '903' || cod === '930' || cod === '938' || cod === '948') return true;
    if (MANUTENCAO_RE.test(op + ' ' + grpOp)) return true;
    if (/\b(?:patio\s+oficina|31009998)\b/.test(operadorNorm)) return true;
    return false;
  }

  function detectarApontamentoParada(e, agoraTs, cerca) {
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    var offline = estaOfflineChaveGeral(e, agoraTs);
    var motorOff = motorExplicitamenteDesligado(e);
    var bruto = String(e.operacao || e.descOperacao || '').trim();
    if (ehApontamentoOficinaExterna(e)) {
      return {
        codigo: cod || '948',
        tipo: 'oficina_externa',
        categoriaUsina: 'oficina_externa',
        icone: '🏙️',
        rotulo: 'Manut. Oficina de Terceiro (948)',
        emChuva: false,
        offline: offline
      };
    }
    if (ehApontamentoChuva(e)) {
      return { codigo: cod || '902', tipo: 'chuva', categoriaUsina: 'chuva', icone: '🌧️', rotulo: 'Chuva (902)', emChuva: true, offline: offline };
    }
    if (cod === '964' || /\bag(?:uardando|uard)?\s+sequenc/.test(op)) {
      return { codigo: '964', tipo: 'ag_sequencia', categoriaUsina: 'ag_sequencia', icone: '⏸️', rotulo: 'Ag. Sequência de Trabalho (964)', emChuva: false, offline: offline };
    }
    if (ehApontamentoManutencao(e)) {
      var lblMan = cod === '903'
        ? 'Manutenção Corretiva Op. (903)'
        : (cod === '938' ? 'Manut./Regulagem (938)' : (cod === '986' ? 'Equip. em Manutenção (986)' : (bruto || 'Manutenção (' + (cod || '986') + ')')));
      return { codigo: cod || '986', tipo: 'manutencao', categoriaUsina: 'manutencao', icone: '🔧', rotulo: lblMan, emChuva: false, offline: offline };
    }
    if (cod === '900' || /\b(?:refeicao|almoco|jantar|cafe)\b/.test(op)) {
      return { codigo: '900', tipo: 'refeicao', categoriaUsina: 'outras', icone: '🍽️', rotulo: 'Refeição / Café (900)', emChuva: false, offline: offline };
    }
    if (cod === '925' || /\btroca\s+(?:de\s+)?turno\b/.test(op)) {
      return { codigo: '925', tipo: 'troca_turno', categoriaUsina: 'outras', icone: '🔄', rotulo: 'Troca de Turno (925)', emChuva: false, offline: offline };
    }
    if (cod === '918' || /\bfalta\s+(?:de\s+)?(?:insumo|agua)\b/.test(op)) {
      return { codigo: '918', tipo: 'falta_insumo', categoriaUsina: 'outras', icone: '⚠️', rotulo: 'Falta de Insumos / Água (918)', emChuva: false, offline: offline };
    }
    if (cod === '929' || /\b(?:lavagem|lavador|lavando)\b/.test(op)) {
      return { codigo: '929', tipo: 'lavagem', categoriaUsina: 'lavagem', icone: '🚿', rotulo: 'Lavagem (929)', emChuva: false, offline: offline };
    }
    if (cod === '963' || /\bcheck\s*list\b/.test(op)) {
      return { codigo: '963', tipo: 'checklist', categoriaUsina: 'outras', icone: '📋', rotulo: 'Checklist (963)', emChuva: false, offline: offline };
    }
    if (cod === '909' || /\bparado\s+2/.test(op)) {
      return { codigo: '909', tipo: 'parado_2_ordem', categoriaUsina: 'outras', icone: '🛑', rotulo: 'Parado 2ª Ordem (909)', emChuva: false, offline: offline };
    }
    if (cod === '987' || /\bhigiene\b/.test(op)) {
      return { codigo: '987', tipo: 'higiene', categoriaUsina: 'outras', icone: '🚻', rotulo: 'Higiene Pessoal (987)', emChuva: false, offline: offline };
    }
    if (cod === '953' || /\bsem\s+apontamento\b/.test(op)) {
      if (cerca && cerca.exata && cerca.subTipo === 'manutencao') {
        return { codigo: '986', tipo: 'manutencao', categoriaUsina: 'manutencao', icone: '🔧', rotulo: cerca.nome + ' (Cerca 986)', emChuva: false, offline: offline };
      }
      if (cerca && cerca.exata && cerca.subTipo === 'lavagem') {
        return { codigo: '929', tipo: 'lavagem', categoriaUsina: 'lavagem', icone: '🚿', rotulo: 'Lavagem Usina (Cerca 929)', emChuva: false, offline: offline };
      }
      return { codigo: '953', tipo: 'sem_apontamento', categoriaUsina: 'outras', icone: '📝', rotulo: 'Sem Apontamento (953)', emChuva: false, offline: offline };
    }
    // Se não houve apontamento explícito de parada mas o caminhão está dentro da cerca de Oficina (986) ou Lavagem (929)
    if (cerca && cerca.exata && cerca.subTipo === 'manutencao') {
      return {
        codigo: '986',
        tipo: 'manutencao',
        categoriaUsina: 'manutencao',
        icone: '🔧',
        rotulo: cerca.nome + ' (Cerca 986)',
        emChuva: false,
        offline: offline
      };
    }
    if (cerca && cerca.exata && cerca.subTipo === 'lavagem') {
      return {
        codigo: '929',
        tipo: 'lavagem',
        categoriaUsina: 'lavagem',
        icone: '🚿',
        rotulo: 'Lavagem Usina (Cerca 929)',
        emChuva: false,
        offline: offline
      };
    }
    if (cod === '995' || /\bpatio\s+usina\b/.test(op)) {
      return { codigo: '995', tipo: 'patio', categoriaUsina: 'outras', icone: '🏭', rotulo: 'Pátio Usina (995)', emChuva: false, offline: offline };
    }
    if (offline) {
      return {
        codigo: cod,
        tipo: 'offline_chave_geral',
        categoriaUsina: 'outras',
        icone: '🔌',
        rotulo: bruto ? 'Chave Geral / Offline (últ. op: ' + bruto + ')' : 'Offline · Chave Geral Desligada',
        emChuva: false,
        offline: true
      };
    }
    if (cerca && cerca.zona === 'usina') {
      return {
        codigo: cod || '995',
        tipo: 'patio',
        categoriaUsina: 'outras',
        icone: '🏭',
        rotulo: bruto ? 'Pátio Usina · ' + bruto : 'Pátio Usina (995)',
        emChuva: false,
        offline: false
      };
    }
    if (cod === '274' || /\b(?:transporte\s+(?:de\s+)?vinhac|desloc\w*)\b/.test(op)) {
      return {
        codigo: cod,
        tipo: 'parado_op_antiga',
        categoriaUsina: 'outras',
        icone: '⏸️',
        rotulo: 'Parado (' + (motorOff ? 'Motor Desligado' : '0 km/h') + ' · últ. op: ' + (bruto || '274') + ')',
        emChuva: false,
        offline: false
      };
    }
    return { codigo: cod, tipo: 'parado_geral', categoriaUsina: 'outras', icone: '⏸️', rotulo: bruto || 'Parado', emChuva: false, offline: false };
  }

  /* Detecta o Trator Aplicador de Vinhaça (exclusivamente 32268, 32270 ou 32271) mais próximo ou no mesmo fundo. */
  function encontrarTratorProximo(caminhao, listaEquipamentos, agoraTs) {
    if (!caminhao || !Array.isArray(listaEquipamentos) || !listaEquipamentos.length) return null;
    if (naUsinaFundo25(caminhao) || naBaseFundo14(caminhao, agoraTs)) return null;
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
      var opTrator = formatarNomeMotorista(t.operador || t.descFuncionario || t.descOperador || '');

      if (dist !== null && dist <= 1.5) {
        if (dist < melhorScore) {
          melhorScore = dist;
          melhor = {
            numero: numeroLimpo(t),
            nome: t.nome || ('Trator ' + numeroLimpo(t)),
            operador: opTrator,
            distanciaKm: Number(dist.toFixed(2)),
            operacao: t.operacao || '',
            emChuva: ehApontamentoChuva(t),
            offline: estaOfflineChaveGeral(t, agoraTs)
          };
        }
      } else if (mesmoFundo) {
        if (2 < melhorScore) {
          melhorScore = 2;
          melhor = {
            numero: numeroLimpo(t),
            nome: t.nome || ('Trator ' + numeroLimpo(t)),
            operador: opTrator,
            distanciaKm: dist !== null ? Number(dist.toFixed(2)) : null,
            operacao: t.operacao || '',
            emChuva: ehApontamentoChuva(t),
            offline: estaOfflineChaveGeral(t, agoraTs)
          };
        }
      }
    }
    return melhor;
  }

  /* Classifica a fase real do caminhão de vinhaça respeitando as 17 cercas GPS reais da Usina e Base 14:
     1) Manutenção Oficina de Terceiro (948 / Oficina Externa) -> vai para a Cidade · Oficina Externa (painel aparece automaticamente!)
     2) Lavagem (929 ou cerca Lavador id 10) -> entra automaticamente no Lavador ao lado da Usina
     3) Manutenção na Usina (986/903/938/Oficina na Usina ou cercas id 1/14/15) -> entra na Oficina ao lado da Usina (mesmo offline/chave geral desligada!)
     4) Manutenção FORA da Usina (Roça ou Base 14) -> permanece no local (PARADO_ROCA / AGUARDANDO_CARREGAMENTO) com alertaManutencaoForaUsina = true!
     5) Offline / Chave Geral Desligada -> estaciona conforme cerca GPS real (Usina, Base 14 ou Parado na Roça) — NUNCA anda no trajeto!
     6) Chuva (902) -> Usina, Base 14 ou Parado na Roça
     7) Posto 901/906 (online) -> Posto de Combustível/Lubrificação da Usina
     8) Base 14 (908 Aguarde / 800 Carreg. Vinhaça / cercas id 0, 6, 7)
     9) Rodovia (Ida/Volta) -> SOMENTE online, motor ligado, não parado e velocidade >= 5 km/h. */
  function classificarFase(e, cicloAtual, tratorProximo, ctx) {
    var info = ctx && typeof ctx === 'object' ? ctx : {};
    var agoraTs = info.agoraTs;
    var cerca = info.cerca !== undefined ? info.cerca : detectarCercaBrancoPeres(coordsDoEquipamento(e));
    var cod = codigoOperacao(e);
    var op = textoOperacao(e);
    var vel = Number(e.velocidade || e.vlVelocidade || 0) || 0;
    var codFundo = extrairCodigoFundo(e);
    var naBase = info.naBase !== undefined ? !!info.naBase : (cerca ? cerca.zona === 'base14' : naBaseFundo14(e, agoraTs));
    var naUsina = info.naUsina !== undefined ? !!info.naUsina : (cerca ? cerca.zona === 'usina' : naUsinaFundo25(e));
    var emFundoRoca = info.emFundoRoca !== undefined
      ? !!info.emFundoRoca
      : (cerca ? false : !!(codFundo && codFundo !== '25' && codFundo !== '14'));
    var offline = estaOfflineChaveGeral(e, agoraTs);
    var emChuva = ehApontamentoChuva(e);
    var emLavagemOp = cod === '929' || /\b(?:lavagem|lavador|lavando)\b/.test(op);
    var infoLavagem = detectarLavagem(e, cerca);
    var emOficinaExternaOp = ehApontamentoOficinaExterna(e);
    var emManutencaoOp = ehApontamentoManutencao(e);
    var naOficinaCerca = !!(cerca && cerca.exata && cerca.subTipo === 'manutencao');
    var emManutencao = emManutencaoOp || naOficinaCerca;
    var motorOff = motorExplicitamenteDesligado(e);
    var estadoParado = estadoIndicaParado(e);
    var emMovimentoReal = !offline && !motorOff && !estadoParado && vel >= 5;
    var emLavagem = !!infoLavagem && !emMovimentoReal;
    var emOficinaExterna = emOficinaExternaOp && !emMovimentoReal;
    var emManutencaoNaUsina = emManutencao && !emOficinaExternaOp && !emMovimentoReal && !emChuva &&
      (naUsina || (!emFundoRoca && !naBase && !tratorProximo));
    var faseAnt = cicloAtual ? cicloAtual.fase : '';

    // 1) Caminhão OFFLINE (chave geral desligada): respeita Oficina Externa, Lavador, Oficina da Usina ou localização real (NUNCA anda no trajeto!)
    if (offline) {
      if (emOficinaExterna) return FASES.OFICINA_EXTERNA;
      if (emLavagem) return FASES.LAVAGEM;
      if (emManutencaoNaUsina) return FASES.OFICINA_USINA;
      if (naUsina) return FASES.NA_USINA;
      if (emFundoRoca || tratorProximo) return FASES.PARADO_ROCA;
      if (naBase) return FASES.AGUARDANDO_CARREGAMENTO;
      if (faseAnt === FASES.PARADO_ROCA || faseAnt === FASES.DESCARREGANDO || faseAnt === FASES.AGUARDANDO_DESCARREGAMENTO) {
        return FASES.PARADO_ROCA;
      }
      if (cod === '274' || /\b(?:transporte\s+(?:de\s+)?vinhac|descarreg|descarg)\b/.test(op)) {
        return FASES.PARADO_ROCA;
      }
      return FASES.NA_USINA;
    }

    // 2) Manutenção em Oficina de Terceiro (948 / Cidade) -> exibe painel da Cidade · Oficina Externa automaticamente!
    if (emOficinaExterna) {
      return FASES.OFICINA_EXTERNA;
    }

    // 3) Lavagem explícita (929) ou cerca do Lavador (id 10): vai automaticamente para o Lavador da Usina
    if (emLavagem && (emLavagemOp || !emChuva)) {
      return FASES.LAVAGEM;
    }

    // 4) Apontamento de CHUVA (902): respeita a localização real (Usina vs Base 14 vs Roça)
    if (emChuva) {
      if (naUsina) return FASES.NA_USINA;
      if (emFundoRoca || tratorProximo) return FASES.PARADO_ROCA;
      if (naBase) return FASES.AGUARDANDO_CARREGAMENTO;
      if (faseAnt === FASES.PARADO_ROCA || faseAnt === FASES.DESCARREGANDO || faseAnt === FASES.AGUARDANDO_DESCARREGAMENTO) {
        return FASES.PARADO_ROCA;
      }
      return FASES.NA_USINA;
    }

    // 5) Oficina / Manutenção NA USINA (986/903/930/938 ou cercas Oficina id 1/14/15): entra automaticamente na Oficina ao lado da Usina!
    if (emManutencaoNaUsina) {
      return FASES.OFICINA_USINA;
    }

    // 6) Posto de Combustível / Lubrificação da Usina (901 / 906 ou cerca física id 2 online parado)
    if (detectarPostoCombustivel(e, cerca)) {
      return FASES.POSTO_COMBUSTIVEL;
    }

    // 7) Caminhão fisicamente dentro da Usina Branco Peres (14 cercas GPS ou Fundo 25) e parado -> SEMPRE NA_USINA
    if (naUsina && !emMovimentoReal) {
      return FASES.NA_USINA;
    }

    // 8) Equipamento em Manutenção FORA DA USINA (Roça ou Base 14) parado -> permanece no local com alerta acima da frota!
    if (emManutencaoOp && !emMovimentoReal) {
      return naBase ? FASES.AGUARDANDO_CARREGAMENTO : FASES.PARADO_ROCA;
    }

    // 9) Aguardando Carregamento na Base Fundo 14 (908 ou cercas id 6/7) — checa ANTES de Carregando!
    if (cod === '908' || /\bag(?:uardando|uard)?\s+(?:carreg\w*|abast\w*\s+vinhac|base)\b|\bfila\s+(?:carreg\w*|base)\b/.test(op)) {
      return FASES.AGUARDANDO_CARREGAMENTO;
    }

    // 10) Carregamento de Vinhaça na Base Fundo 14 (800 / CARREG.VINHACA ou cerca física id 0 online parado)
    if (cod === '800' || (!/\bag(?:uardando|uard)?\b/.test(op) && /\b(?:abast\w*\s+vinhac|carreg\w*\s+vinhac|carregando|carregamento)\b/.test(op) && (naBase || !/\bdescarg|descarreg/.test(op)))) {
      return FASES.CARREGANDO;
    }
    if (cerca && cerca.exata && cerca.subTipo === 'carregando' && !emMovimentoReal && !emManutencao && cod !== '964') {
      return FASES.CARREGANDO;
    }
    if (cerca && cerca.exata && cerca.subTipo === 'aguardando_carregamento' && !emMovimentoReal) {
      return FASES.AGUARDANDO_CARREGAMENTO;
    }

    // 11) Paradas operacionais (Ag. Sequência 964, Refeição 900, Troca Turno 925, Pátio Usina 995, Checklist 963, Parado 2ª Ordem 909, Falta Insumo 918)
    var ehParadaPatio = (cod === '964' || cod === '900' || cod === '925' || cod === '909' || cod === '918' || cod === '963' || cod === '995' || cod === '987' || cod === '953') ||
      /\bag(?:uardando|uard)?\s+sequenc|\bpatio\s+usina\b/.test(op);
    if (ehParadaPatio && vel < 5 && !naBase) {
      return (emFundoRoca || tratorProximo) ? FASES.PARADO_ROCA : FASES.NA_USINA;
    }

    // 12) Aguardando Descarregamento na Roça (992)
    if (!naBase && (cod === '992' || /\bag(?:uardando|uard)?\s+(?:descarreg\w*|descarg\w*|trator|aplicad\w*)\b|\bfila\s+(?:descarg\w*|descarreg\w*|roca)\b/.test(op))) {
      return FASES.AGUARDANDO_DESCARREGAMENTO;
    }

    // 13) Descarregando na Roça (nunca na Usina, nunca na Base 14, nunca em chuva/offline!)
    if (!naUsina && !naBase && /\b(?:descarregando|descarregamento|descarga|transfer\w*\s+vinhac|abastec\w*\s+trator|aplicac\w*\s+vinhac)\b/.test(op)) {
      return FASES.DESCARREGANDO;
    }

    // 14) Movimentação real na Rodovia (EXIGE online, motor não desligado, estado não parado e velocidade >= 5 km/h)
    //     + retorno automático pelo vetor GPS na operação 274 + histerese de até 180s em paradas breves (cruzamento/porteira)
    var dBaseCtx = typeof info.distanciaBaseKm === 'number'
      ? info.distanciaBaseKm
      : (cicloAtual && typeof cicloAtual.distanciaBaseKm === 'number' ? cicloAtual.distanciaBaseKm : null);
    var maxBaseCtx = typeof info.distanciaMaxBaseKm === 'number'
      ? info.distanciaMaxBaseKm
      : ((cicloAtual && cicloAtual.distanciaMaxBaseKm) || 0);
    var aproximandoDaBase = dBaseCtx !== null && maxBaseCtx >= 2.5 && (maxBaseCtx - dBaseCtx) >= 0.75 &&
      (!cicloAtual || typeof cicloAtual.distanciaBaseKm !== 'number' || dBaseCtx <= cicloAtual.distanciaBaseKm + 0.15 || faseAnt === FASES.VOLTA_VAZIO);
    var jaFoiRocaOuDescarregou = !!(cicloAtual && (cicloAtual.descarregou || cicloAtual.esteveEmVolta || faseAnt === FASES.DESCARREGANDO || faseAnt === FASES.VOLTA_VAZIO || aproximandoDaBase));
    var tratorMuitoPerto = tratorProximo && (tratorProximo.distanciaKm === null || tratorProximo.distanciaKm <= 0.35);
    var emHistereseTransito = !emMovimentoReal && !offline && !motorOff && !estadoParado && !naUsina && !naBase &&
      !tratorMuitoPerto && !emChuva && !emManutencaoOp && !emOficinaExternaOp && !emLavagemOp && !detectarPostoCombustivel(e, cerca) &&
      (faseAnt === FASES.IDA_CARREGADO || faseAnt === FASES.VOLTA_VAZIO) &&
      Boolean(agoraTs && cicloAtual && cicloAtual.ultimoMovimentoRodoviaTs && (agoraTs - cicloAtual.ultimoMovimentoRodoviaTs) <= HISTERESE_TRANSITO_MS);

    if (/\b(?:desloc\w*\s+vazio|retorno|voltando|volta\s+(?:para\s+)?base)\b/.test(op)) {
      if (emMovimentoReal) return FASES.VOLTA_VAZIO;
      if (emHistereseTransito) return faseAnt;
      if (naUsina) return FASES.NA_USINA;
      if (naBase) return FASES.AGUARDANDO_CARREGAMENTO;
      return (emFundoRoca || tratorProximo) ? FASES.PARADO_ROCA : FASES.NA_USINA;
    }

    if (cod === '274' || /\b(?:transporte\s+(?:de\s+)?vinhac|desloc\w*\s+carregado|ida\s+carregado)\b/.test(op)) {
      if (emMovimentoReal) {
        if (jaFoiRocaOuDescarregou && !/\b(?:ida\s+carregado|desloc\w*\s+carregado)\b/.test(op)) {
          return FASES.VOLTA_VAZIO;
        }
        return FASES.IDA_CARREGADO;
      }
      if (emHistereseTransito) return faseAnt;
      if (naUsina) return FASES.NA_USINA;
      if (naBase) return FASES.AGUARDANDO_CARREGAMENTO;
      return FASES.PARADO_ROCA;
    }

    // 15) Inferência espacial segura para operações genéricas
    if (naBase && vel < 5) {
      if (faseAnt === FASES.CARREGANDO) return FASES.CARREGANDO;
      return FASES.AGUARDANDO_CARREGAMENTO;
    }

    if (!naBase && !naUsina && vel <= 2 && !motorOff && !estadoParado && tratorProximo && !tratorProximo.emChuva && !tratorProximo.offline &&
        (tratorProximo.distanciaKm === null || tratorProximo.distanciaKm <= 0.25)) {
      return FASES.DESCARREGANDO;
    }

    if (emMovimentoReal) {
      if (jaFoiRocaOuDescarregou) return FASES.VOLTA_VAZIO;
      return FASES.IDA_CARREGADO;
    }

    if (emHistereseTransito) return faseAnt;

    if (naUsina) return FASES.NA_USINA;
    if (emFundoRoca || tratorProximo) return FASES.PARADO_ROCA;
    return naBase ? FASES.AGUARDANDO_CARREGAMENTO : FASES.NA_USINA;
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

  function resumirTrator(t, agoraTs) {
    var cerca = detectarCercaBrancoPeres(coordsDoEquipamento(t));
    var ap = detectarApontamentoParada(t, agoraTs, cerca);
    var offline = estaOfflineChaveGeral(t, agoraTs);
    var emChuva = ehApontamentoChuva(t);
    var emOficinaExterna = ehApontamentoOficinaExterna(t);
    var emManutencao = ehApontamentoManutencao(t);
    var emLavagem = !!detectarLavagem(t, cerca);
    var atrasoSeg = calcularAtrasoSeg(t, agoraTs);
    var emUsina = cerca ? cerca.zona === 'usina' : naUsinaFundo25(t);
    var localT = emOficinaExterna
      ? 'Cidade · Oficina Externa (Terceiro)'
      : (emUsina
        ? (cerca ? ('Usina · ' + cerca.nome) : 'Fundo 25 — Usina')
        : (extrairFundoRotulo(t) || 'Campo'));
    return {
      id: t.id != null ? String(t.id) : numeroLimpo(t),
      numero: numeroLimpo(t),
      nome: 'Trator ' + numeroLimpo(t),
      operador: formatarNomeMotorista(t.operador || t.descFuncionario || t.descOperador || ''),
      local: localT,
      naUsina: emUsina,
      operacao: String(t.operacao || t.descOperacao || '').trim(),
      apontamento: ap,
      emChuva: emChuva,
      emOficinaExterna: emOficinaExterna,
      emManutencao: emManutencao,
      emLavagem: emLavagem,
      alertaManutencaoForaUsina: !!(emManutencao && !emOficinaExterna && !emUsina),
      offline: offline,
      atrasoSeg: atrasoSeg,
      velocidade: offline ? 0 : Math.round(Number(t.velocidade || t.vlVelocidade || 0) || 0),
      rpm: offline ? 0 : Math.max(0, Math.round(Number(t.rpm || t.vlParametro4 || 0) || 0)),
      motor: offline ? false : (t.motor === false ? false : (t.motor === true ? true : null)),
      pos: coordsDoEquipamento(t)
    };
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
        lavagem: 0,
        oficina_usina: 0,
        oficina_externa: 0,
        aguardando_carregamento: 0,
        carregando: 0,
        ida_carregado: 0,
        parado_roca: 0,
        aguardando_descarregamento: 0,
        descarregando: 0,
        volta_vazio: 0
      },
      carregamentoConcluido: false,
      descarregou: false,
      fundoDestino: '',
      tratorFrota: '',
      tratorNome: '',
      apontamentoParada: null,
      emChuva: false,
      emLavagem: false,
      emManutencao: false,
      emOficinaExterna: false,
      alertaManutencaoForaUsina: false,
      alertaManutencaoLocal: '',
      offline: false,
      atrasoSeg: 0,
      motor: true,
      postoAtual: null,
      passouPosto: null,
      passouLavador: null,
      velocidade: 0,
      rpm: 0,
      rumoGraus: null,
      rumoCardeal: '',
      velMediaKmh: 0,
      ultimoMovimentoRodoviaTs: 0,
      esteveEmVolta: false,
      paradaCurtaTransito: false,
      distanciaBaseKm: null,
      distanciaMaxBaseKm: 0,
      operacao: '',
      operador: '',
      localAtual: '',
      cercaNome: '',
      paradasDetalhadas: [],
      ultimoTs: ts
    };
  }

  function criarTracker(opcoes) {
    var opts = opcoes && typeof opcoes === 'object' ? opcoes : {};
    var persistir = opts.persistir !== false && typeof localStorage !== 'undefined';
    var ativos = new Map();
    var historico = [];
    var historicoPosto = [];
    var historicoLavador = [];
    var contadorCiclos = new Map();
    var baseFundo14Pos = null;
    var usinaFundo25Pos = null;

    function salvar() {
      if (!persistir) return;
      try {
        var payload = {
          ts: Date.now(),
          ativos: Array.from(ativos.entries()),
          historico: historico.slice(0, 120),
          historicoPosto: historicoPosto.slice(0, 60),
          historicoLavador: historicoLavador.slice(0, 60),
          contador: Array.from(contadorCiclos.entries()),
          basePos: baseFundo14Pos,
          usinaPos: usinaFundo25Pos
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch (_err) { /* ignore quota */ }
    }

    function carregar() {
      if (!persistir) return;
      try {
        var raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(STORAGE_KEY_LEGADO);
        if (!raw) return;
        var data = JSON.parse(raw);
        if (!data || typeof data !== 'object') return;
        if (data.ts && Date.now() - Number(data.ts) > 14 * 3600 * 1000) return;
        if (data.basePos && Number.isFinite(data.basePos.lat) && Number.isFinite(data.basePos.lon)) {
          baseFundo14Pos = data.basePos;
        }
        if (data.usinaPos && Number.isFinite(data.usinaPos.lat) && Number.isFinite(data.usinaPos.lon)) {
          usinaFundo25Pos = data.usinaPos;
        }
        if (Array.isArray(data.ativos)) {
          data.ativos.forEach(function (pair) {
            if (Array.isArray(pair) && pair[0] && pair[1]) {
              var c = pair[1];
              if (c.tratorFrota && !FROTAS_TRATOR_VINHACA_OFICIAIS[String(c.tratorFrota)]) {
                c.tratorFrota = '';
                c.tratorNome = '';
              }
              if (c.tempos) {
                if (typeof c.tempos.parado_roca !== 'number') c.tempos.parado_roca = 0;
                if (typeof c.tempos.lavagem !== 'number') c.tempos.lavagem = 0;
                if (typeof c.tempos.oficina_usina !== 'number') c.tempos.oficina_usina = 0;
              }
              ativos.set(String(pair[0]), c);
            }
          });
        }
        if (Array.isArray(data.historico)) historico = data.historico.slice(0, 120);
        if (Array.isArray(data.historicoPosto)) historicoPosto = data.historicoPosto.slice(0, 60);
        if (Array.isArray(data.historicoLavador)) historicoLavador = data.historicoLavador.slice(0, 60);
        if (Array.isArray(data.contador)) {
          data.contador.forEach(function (pair) {
            if (Array.isArray(pair) && pair[0]) contadorCiclos.set(String(pair[0]), Number(pair[1]) || 0);
          });
        }
      } catch (_err) { /* ignore parse */ }
    }

    carregar();

    var FASES_PARADA = {
      na_usina: true,
      posto_combustivel: true,
      lavagem: true,
      oficina_usina: true,
      oficina_externa: true,
      parado_roca: true
    };

    function descreverParadaParaCiclo(fase, infoPosto, apParada) {
      if (fase === FASES.POSTO_COMBUSTIVEL) {
        var codP = (infoPosto && infoPosto.codigo) || '901';
        var ehLub = codP === '906';
        return {
          chave: 'posto:' + codP,
          tipo: ehLub ? 'lubrificacao' : 'abastecimento',
          codigo: codP,
          icone: ehLub ? '🛢️' : '⛽',
          rotulo: ehLub ? 'Lubrificação (906)' : 'Abastecimento (901)'
        };
      }
      if (fase === FASES.LAVAGEM) {
        return { chave: 'lavagem:929', tipo: 'lavagem', codigo: '929', icone: '🚿', rotulo: 'Lavagem (929)' };
      }
      if (fase === FASES.OFICINA_EXTERNA) {
        return { chave: 'oficina_externa:948', tipo: 'oficina_externa', codigo: '948', icone: '🏙️', rotulo: 'Oficina Terceiro (948)' };
      }
      if (fase === FASES.OFICINA_USINA) {
        var codOf = (apParada && apParada.codigo) || '986';
        return {
          chave: 'manutencao:' + codOf,
          tipo: 'manutencao',
          codigo: codOf,
          icone: '🔧',
          rotulo: (apParada && apParada.rotulo) || ('Manutenção (' + codOf + ')')
        };
      }
      if (apParada && apParada.tipo) {
        return {
          chave: String(apParada.tipo) + ':' + String(apParada.codigo || ''),
          tipo: apParada.tipo,
          codigo: apParada.codigo || '',
          icone: apParada.icone || '⏸️',
          rotulo: apParada.rotulo || 'Parada'
        };
      }
      return fase === FASES.PARADO_ROCA
        ? { chave: 'parado_roca', tipo: 'parado_roca', codigo: '', icone: '🛑', rotulo: 'Parado na Roça' }
        : { chave: 'na_usina', tipo: 'na_usina', codigo: '995', icone: '🏭', rotulo: 'Pátio Usina (995)' };
    }

    function acumularParadaCiclo(ciclo, fase, deltaMs, infoPosto, apParada) {
      if (!ciclo || !FASES_PARADA[fase] || !(deltaMs > 0)) return;
      if (!Array.isArray(ciclo.paradasDetalhadas)) ciclo.paradasDetalhadas = [];
      var desc = descreverParadaParaCiclo(fase, infoPosto, apParada);
      for (var pIdx = 0; pIdx < ciclo.paradasDetalhadas.length; pIdx += 1) {
        if (ciclo.paradasDetalhadas[pIdx].chave === desc.chave) {
          ciclo.paradasDetalhadas[pIdx].duracaoMs += deltaMs;
          return;
        }
      }
      ciclo.paradasDetalhadas.push({
        chave: desc.chave,
        tipo: desc.tipo,
        codigo: desc.codigo,
        icone: desc.icone,
        rotulo: desc.rotulo,
        duracaoMs: deltaMs
      });
    }

    function fecharCiclo(ciclo, ts) {
      var tempoBrutoMs = 0;
      var totalParadasMs = 0;
      Object.keys(ciclo.tempos).forEach(function (k) {
        var v = Number(ciclo.tempos[k]) || 0;
        tempoBrutoMs += v;
        if (FASES_PARADA[k]) totalParadasMs += v;
      });
      var paradasLista = Array.isArray(ciclo.paradasDetalhadas)
        ? ciclo.paradasDetalhadas
          .filter(function (p) { return p && Number(p.duracaoMs) >= 1000; })
          .map(function (p) { return Object.assign({}, p); })
        : [];

      // Fallback caso alguma fase de parada tenha tempo sem detalhamento (ex.: dados legados)
      if (!paradasLista.length && totalParadasMs > 0) {
        Object.keys(FASES_PARADA).forEach(function (fk) {
          var durF = Number(ciclo.tempos[fk]) || 0;
          if (durF >= 1000) {
            var d = descreverParadaParaCiclo(fk, ciclo.passouPosto || ciclo.postoAtual, ciclo.apontamentoParada);
            paradasLista.push(Object.assign({}, d, { duracaoMs: durF }));
          }
        });
      }
      paradasLista.sort(function (a, b) { return (b.duracaoMs || 0) - (a.duracaoMs || 0); });
      var tempoLiquidoMs = Math.max(0, tempoBrutoMs - totalParadasMs);

      var fechado = {
        id: ciclo.numero + '-' + ciclo.cicloNumero + '-' + ts,
        numero: ciclo.numero,
        nome: ciclo.nome,
        operador: ciclo.operador || '',
        cicloNumero: ciclo.cicloNumero,
        iniciadoEm: ciclo.iniciadoEm,
        encerradoEm: ts,
        fundoDestino: ciclo.fundoDestino || 'Campo',
        tratorFrota: ciclo.tratorFrota || '—',
        passouPosto: ciclo.passouPosto ? Object.assign({}, ciclo.passouPosto) : null,
        passouLavador: ciclo.passouLavador ? Object.assign({}, ciclo.passouLavador) : null,
        paradas: paradasLista,
        totalParadasMs: totalParadasMs,
        totalBrutoMs: tempoBrutoMs,
        totalLiquidoMs: tempoLiquidoMs,
        tempos: Object.assign({}, ciclo.tempos),
        totalMs: tempoLiquidoMs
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

      // Passo 1: Aprende coordenadas reais de Usina (Fundo 25), Base (Fundo 14) e referências de Roça no lote atual
      var somaUsinaLat = 0, somaUsinaLon = 0, qtdUsina = 0;
      var rocaRefs = [];
      for (var r = 0; r < lista.length; r += 1) {
        var item = lista[r];
        if (!item) continue;
        var itemPos = coordsDoEquipamento(item);
        if (!itemPos) continue;
        if (naUsinaFundo25(item)) {
          somaUsinaLat += itemPos.lat;
          somaUsinaLon += itemPos.lon;
          qtdUsina += 1;
        } else if (naBaseFundo14(item, ts)) {
          baseFundo14Pos = itemPos;
        } else if (ehTratorVinhaca(item) || ehCaminhaoVinhaca(item)) {
          var refCod = extrairCodigoFundo(item);
          if (refCod && refCod !== '25' && refCod !== '14') {
            rocaRefs.push({
              pos: itemPos,
              codFundo: refCod,
              fundoRotulo: extrairFundoRotulo(item) || ('Fundo ' + refCod),
              numero: numeroLimpo(item)
            });
          }
        }
      }
      if (qtdUsina > 0) {
        usinaFundo25Pos = { lat: somaUsinaLat / qtdUsina, lon: somaUsinaLon / qtdUsina };
      }

      var eventosFechados = [];
      var mudou = false;

      for (var i = 0; i < lista.length; i += 1) {
        var e = lista[i];
        if (!ehCaminhaoVinhaca(e)) continue;
        var num = numeroLimpo(e);
        if (!num) continue;

        var pos = coordsDoEquipamento(e);
        var cerca = detectarCercaBrancoPeres(pos);
        var codF = extrairCodigoFundo(e);
        var naBaseCtx = cerca ? (cerca.zona === 'base14') : naBaseFundo14(e, ts);
        var naUsinaCtx = cerca ? (cerca.zona === 'usina') : naUsinaFundo25(e);
        var emFundoRocaCtx = cerca ? false : !!(codF && codF !== '25' && codF !== '14');
        var fundoInferido = '';

        var trator = (naUsinaCtx || naBaseCtx) ? null : encontrarTratorProximo(e, lista, ts);

        // Se SGPA omitiu cdFazenda (ex.: caminhão parado em carreador/borda de talhão como 4616), infere Usina vs Base 14 vs Roça pelo GPS real
        if (!naUsinaCtx && !naBaseCtx && !emFundoRocaCtx) {
          var usinaRef = usinaFundo25Pos || (pos && distanciaKm(pos, CENTRO_USINA_REAL) <= 80 ? CENTRO_USINA_REAL : null);
          var baseRef = baseFundo14Pos || (pos && distanciaKm(pos, CENTRO_BASE14_REAL) <= 80 ? CENTRO_BASE14_REAL : null);
          var dUsina = pos && usinaRef ? distanciaKm(pos, usinaRef) : null;
          var dBaseRef = pos && baseRef ? distanciaKm(pos, baseRef) : null;
          if (dUsina !== null && dUsina <= 0.85) {
            naUsinaCtx = true;
          } else if (dBaseRef !== null && dBaseRef <= 0.45) {
            naBaseCtx = true;
          } else if (pos) {
            var melhorRef = null;
            var melhorDistRef = Infinity;
            for (var k = 0; k < rocaRefs.length; k += 1) {
              var dr = distanciaKm(pos, rocaRefs[k].pos);
              if (dr !== null && dr <= 6 && dr < melhorDistRef) {
                melhorDistRef = dr;
                melhorRef = rocaRefs[k];
              }
            }
            if (melhorRef) {
              emFundoRocaCtx = true;
              fundoInferido = 'Próx. ' + melhorRef.fundoRotulo;
            } else if (trator) {
              emFundoRocaCtx = true;
              fundoInferido = 'Roça · Próx. Trator ' + trator.numero;
            } else if (dUsina !== null && dUsina > 0.85) {
              emFundoRocaCtx = true;
              fundoInferido = 'Na Roça (' + dUsina.toFixed(1) + ' km Usina)';
            }
          } else if (trator) {
            emFundoRocaCtx = true;
            fundoInferido = 'Roça · Próx. Trator ' + trator.numero;
          }
        }

        var ciclo = ativos.get(num);
        var refBasePosCtx = baseFundo14Pos || (pos && distanciaKm(pos, CENTRO_BASE14_REAL) <= 80 ? CENTRO_BASE14_REAL : null);
        var dBaseAtual = (pos && refBasePosCtx)
          ? Number(distanciaKm(refBasePosCtx, pos).toFixed(2))
          : (ciclo && typeof ciclo.distanciaBaseKm === 'number' ? ciclo.distanciaBaseKm : null);
        var maxDistBaseCiclo = Math.max((ciclo && ciclo.distanciaMaxBaseKm) || 0, dBaseAtual || 0);

        var novaFase = classificarFase(e, ciclo, trator, {
          agoraTs: ts,
          cerca: cerca,
          naUsina: naUsinaCtx,
          naBase: naBaseCtx,
          emFundoRoca: emFundoRocaCtx,
          distanciaBaseKm: dBaseAtual,
          distanciaMaxBaseKm: maxDistBaseCiclo
        });

        if (!ciclo) {
          var nCiclo = (contadorCiclos.get(num) || 0) + 1;
          contadorCiclos.set(num, nCiclo);
          ciclo = criarCicloVazio(num, e.nome, nCiclo, ts, novaFase);
          var durIni = Math.min(
            8 * 3600 * 1000,
            Math.max(Number(e.operacaoDuracaoMs) || 0, (Number(e.vlTempoSec) || 0) * 1000)
          );
          if (durIni > 0 && Object.prototype.hasOwnProperty.call(ciclo.tempos, novaFase)) {
            ciclo.tempos[novaFase] = durIni;
            ciclo.iniciadoEm = ts - durIni;
            ciclo.faseInicioTs = ts - durIni;
            acumularParadaCiclo(ciclo, novaFase, durIni, detectarPostoCombustivel(e, cerca), detectarApontamentoParada(e, ts, cerca));
          }
          ativos.set(num, ciclo);
          mudou = true;
        } else {
          var delta = Math.max(0, Math.min(120 * 60 * 1000, ts - (ciclo.ultimoTs || ts)));
          if (delta > 0 && Object.prototype.hasOwnProperty.call(ciclo.tempos, ciclo.fase)) {
            ciclo.tempos[ciclo.fase] += delta;
            acumularParadaCiclo(ciclo, ciclo.fase, delta, ciclo.postoAtual || ciclo.passouPosto, ciclo.apontamentoParada);
          }
          ciclo.ultimoTs = ts;

          var retornouBase = (ciclo.descarregou || (ciclo.esteveEmVolta && (ciclo.distanciaMaxBaseKm || 0) >= 2.5)) &&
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
            if (ciclo.fase === FASES.LAVAGEM) {
              var regLav = {
                id: num + '-929-' + ts,
                numero: num,
                codigo: '929',
                rotulo: '🚿 Lavagem (929)',
                duracaoMs: ciclo.tempos.lavagem || 0,
                encerradoEm: ts
              };
              ciclo.passouLavador = regLav;
              historicoLavador.unshift(regLav);
              if (historicoLavador.length > 60) historicoLavador.length = 60;
            }
            if (novaFase === FASES.CARREGANDO) {
              ciclo.distanciaMaxBaseKm = dBaseAtual || 0;
              ciclo.esteveEmVolta = false;
              ciclo.descarregou = false;
            }
            if (novaFase === FASES.VOLTA_VAZIO) {
              ciclo.esteveEmVolta = true;
            }
            ciclo.fase = novaFase;
            ciclo.faseInicioTs = ts;
            mudou = true;
          }
        }

        if (novaFase === FASES.VOLTA_VAZIO) {
          ciclo.esteveEmVolta = true;
        }

        if (pos) {
          if (ciclo.ultimaPos) {
            var dPasso = distanciaKm(ciclo.ultimaPos, pos);
            if (dPasso !== null && dPasso >= 0.005 && dPasso <= 15) {
              var rg = calcularRumoGraus(ciclo.ultimaPos, pos);
              if (rg !== null) {
                ciclo.rumoGraus = rg;
                ciclo.rumoCardeal = rumoParaCardeal(rg);
              }
              ciclo.distanciaPercorridaKm = Number(((ciclo.distanciaPercorridaKm || 0) + dPasso).toFixed(3));
              ciclo.ultimoMovimentoTs = ts;
              mudou = true;
            }
          }
          ciclo.ultimaPos = pos;
          var refBasePos = baseFundo14Pos || (distanciaKm(pos, CENTRO_BASE14_REAL) <= 80 ? CENTRO_BASE14_REAL : null);
          if (refBasePos) {
            var dBase = distanciaKm(refBasePos, pos);
            if (dBase !== null) {
              ciclo.distanciaBaseKm = Number(dBase.toFixed(2));
              if (dBase > (ciclo.distanciaMaxBaseKm || 0)) {
                ciclo.distanciaMaxBaseKm = Number(dBase.toFixed(2));
              }
            }
          }
        }

        var offline = estaOfflineChaveGeral(e, ts);
        var infoPosto = detectarPostoCombustivel(e, cerca);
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
        if (novaFase === FASES.LAVAGEM) {
          ciclo.passouLavador = {
            numero: num,
            codigo: '929',
            rotulo: '🚿 Lavagem (929)',
            duracaoMs: ciclo.tempos.lavagem || 0,
            ativo: true
          };
        }

        var apParada = detectarApontamentoParada(e, ts, cerca);
        var emOficinaExternaOp = ehApontamentoOficinaExterna(e);
        var emManutencaoOp = ehApontamentoManutencao(e);
        ciclo.apontamentoParada = apParada;
        ciclo.apontamentoUsina = apParada; // compatibilidade
        ciclo.emChuva = ehApontamentoChuva(e);
        ciclo.emLavagem = novaFase === FASES.LAVAGEM;
        ciclo.emOficinaExterna = novaFase === FASES.OFICINA_EXTERNA;
        ciclo.emManutencao = emManutencaoOp || novaFase === FASES.OFICINA_USINA || novaFase === FASES.OFICINA_EXTERNA;
        ciclo.offline = offline;
        ciclo.atrasoSeg = calcularAtrasoSeg(e, ts);
        ciclo.motor = e.motor === false ? false : (e.motor === true ? true : null);
        ciclo.naAreaUsina = !!naUsinaCtx;

        var fundoRotulo = extrairFundoRotulo(e);
        if (!naUsinaCtx && !naBaseCtx && novaFase !== FASES.OFICINA_EXTERNA && fundoRotulo && codF !== '14' && codF !== '25') {
          ciclo.fundoDestino = fundoRotulo;
        } else if (!naUsinaCtx && !naBaseCtx && novaFase !== FASES.OFICINA_EXTERNA && fundoInferido) {
          ciclo.fundoDestino = fundoInferido;
        }

        if (novaFase === FASES.NA_USINA || novaFase === FASES.OFICINA_USINA || novaFase === FASES.OFICINA_EXTERNA || novaFase === FASES.LAVAGEM || novaFase === FASES.POSTO_COMBUSTIVEL) {
          ciclo.tratorFrota = '';
          ciclo.tratorNome = '';
          ciclo.tratorOperador = '';
        } else if (novaFase === FASES.DESCARREGANDO) {
          ciclo.descarregou = true;
          if (pos) ciclo.destPos = pos;
          if (trator && trator.numero && FROTAS_TRATOR_VINHACA_OFICIAIS[trator.numero]) {
            ciclo.tratorFrota = trator.numero;
            ciclo.tratorNome = 'Trator ' + trator.numero;
            ciclo.tratorOperador = trator.operador || '';
          }
        } else if (novaFase === FASES.AGUARDANDO_DESCARREGAMENTO || novaFase === FASES.PARADO_ROCA) {
          if (pos) ciclo.destPos = pos;
          if (trator && trator.numero && FROTAS_TRATOR_VINHACA_OFICIAIS[trator.numero] && !ciclo.tratorFrota) {
            ciclo.tratorFrota = trator.numero;
            ciclo.tratorNome = 'Trator ' + trator.numero;
            ciclo.tratorOperador = trator.operador || '';
          }
        }

        ciclo.velocidade = offline ? 0 : Math.round(Number(e.velocidade || e.vlVelocidade || 0) || 0);
        ciclo.rpm = offline ? 0 : Math.max(0, Math.round(Number(e.rpm || e.vlParametro4 || 0) || 0));
        if (novaFase === FASES.IDA_CARREGADO || novaFase === FASES.VOLTA_VAZIO) {
          if (ciclo.velocidade >= 5 && ciclo.motor !== false) {
            ciclo.ultimoMovimentoRodoviaTs = ts;
            ciclo.paradaCurtaTransito = false;
            ciclo.velMediaKmh = ciclo.velMediaKmh > 5
              ? Number((ciclo.velMediaKmh * 0.65 + ciclo.velocidade * 0.35).toFixed(1))
              : ciclo.velocidade;
          } else {
            ciclo.paradaCurtaTransito = true;
          }
        } else {
          ciclo.paradaCurtaTransito = false;
        }
        ciclo.operacao = String(e.operacao || e.descOperacao || '').trim();
        var opFormatado = formatarNomeMotorista(e.operador || e.descFuncionario || e.descOperador || '');
        if (opFormatado || (e.operador !== undefined || e.descFuncionario !== undefined || e.descOperador !== undefined)) {
          ciclo.operador = opFormatado;
        }
        ciclo.cercaNome = cerca ? cerca.nome : '';
        if (novaFase === FASES.OFICINA_EXTERNA) {
          ciclo.localAtual = 'Cidade · Oficina Externa (Terceiro)';
        } else if (novaFase === FASES.LAVAGEM) {
          ciclo.localAtual = cerca && cerca.subTipo === 'lavagem' ? 'Usina · Lavador (929)' : 'Usina · Lavador';
        } else if (novaFase === FASES.OFICINA_USINA) {
          ciclo.localAtual = cerca && cerca.subTipo === 'manutencao' ? ('Usina · ' + cerca.nome) : 'Usina · Oficina Mecânica';
        } else if (naUsinaCtx) {
          ciclo.localAtual = cerca ? ('Usina · ' + cerca.nome) : (fundoRotulo && codF === '25' ? fundoRotulo : 'Fundo 25 — Usina');
        } else if (naBaseCtx) {
          ciclo.localAtual = cerca ? cerca.nome : 'Base Fundo 14';
        } else {
          ciclo.localAtual = fundoRotulo || fundoInferido || '';
        }

        // Alerta de manutenção FORA DA USINA (ex.: quebrou na Roça, Rodovia ou Base Fundo 14 — distinto da Oficina Externa na Cidade 948)
        ciclo.alertaManutencaoForaUsina = !!(emManutencaoOp && !emOficinaExternaOp && !naUsinaCtx && novaFase !== FASES.OFICINA_USINA && novaFase !== FASES.OFICINA_EXTERNA);
        ciclo.alertaManutencaoLocal = ciclo.alertaManutencaoForaUsina
          ? (ciclo.localAtual || ciclo.fundoDestino || (naBaseCtx ? 'Base Fundo 14' : 'Fora da Usina'))
          : '';

        ciclo.idEquipamento = e.id != null ? String(e.id) : num;
        ciclo.nome = e.nome || ciclo.nome;
      }

      // Prune automático de frotas órfãs (> 12h sem leitura em uma consulta completa de frota)
      var qtdCaminhoesLote = lista.filter(ehCaminhaoVinhaca).length;
      if (qtdCaminhoesLote >= 3) {
        ativos.forEach(function (cAtivo, chaveAtivo) {
          if (ts - (cAtivo.ultimoTs || ts) > EXPIRACAO_ORFAO_MS) {
            ativos.delete(chaveAtivo);
            mudou = true;
          }
        });
      }

      if (mudou || eventosFechados.length) salvar();
      return {
        ativos: obterAtivos(ts),
        historico: historico.slice(),
        historicoPosto: historicoPosto.slice(),
        historicoLavador: historicoLavador.slice(),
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
        } else if (c.fase === FASES.LAVAGEM) {
          progressoFase = Math.min(1, tempoFaseAtualMs / (LIMITE_LAVAGEM_MIN * 60 * 1000));
        } else if (c.fase === FASES.IDA_CARREGADO) {
          if (typeof c.distanciaBaseKm === 'number' && c.distanciaBaseKm > 0.05) {
            var refKmIda = Math.max(8, c.distanciaMaxBaseKm || 12);
            progressoFase = Math.min(0.95, 0.08 + Math.min(1, c.distanciaBaseKm / refKmIda) * 0.87);
          } else {
            progressoFase = Math.min(0.95, 0.08 + (tempoFaseAtualMs / (25 * 60 * 1000)) * 0.87);
          }
        } else if (c.fase === FASES.VOLTA_VAZIO) {
          if (typeof c.distanciaBaseKm === 'number' && (c.distanciaMaxBaseKm || 0) > 0.2) {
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
        var alertaLavagem = c.fase === FASES.LAVAGEM && tempoFaseAtualMs >= LIMITE_LAVAGEM_MIN * 60 * 1000;
        var naAreaUsinaVel = !!c.naAreaUsina || c.fase === FASES.NA_USINA || c.fase === FASES.POSTO_COMBUSTIVEL ||
          c.fase === FASES.LAVAGEM || c.fase === FASES.OFICINA_USINA;
        var limVel = naAreaUsinaVel ? LIMITE_VEL_USINA_KMH : LIMITE_VEL_VINHACA_KMH;
        var velAtual = Number(c.velocidade) || 0;
        var alertaVelocidade = !c.offline && velAtual >= limVel;

        var etaMin = null;
        if (c.fase === FASES.IDA_CARREGADO) {
          var velRefIda = Math.max(18, Number(c.velMediaKmh) || velAtual || 32);
          if (typeof c.distanciaBaseKm === 'number' && c.distanciaBaseKm > 0.05) {
            var distAlvoIda = Math.max(8, c.distanciaMaxBaseKm || 10);
            var distRestIda = Math.max(0.3, distAlvoIda - c.distanciaBaseKm);
            etaMin = Math.max(1, Math.round((distRestIda / velRefIda) * 60));
          } else {
            etaMin = Math.max(1, Math.round(24 * Math.max(0.05, 1 - progressoFase)));
          }
        } else if (c.fase === FASES.VOLTA_VAZIO) {
          var velRefVolta = Math.max(20, Number(c.velMediaKmh) || velAtual || 38);
          if (typeof c.distanciaBaseKm === 'number' && c.distanciaBaseKm > 0.1) {
            etaMin = Math.max(1, Math.round((c.distanciaBaseKm / velRefVolta) * 60));
          } else {
            etaMin = Math.max(1, Math.round(20 * Math.max(0.05, 1 - progressoFase)));
          }
        }

        out.push(Object.assign({}, c, {
          temposVivos: temposVivos,
          tempoFaseAtualMs: tempoFaseAtualMs,
          totalMs: totalMs,
          progressoFase: progressoFase,
          alertaCarregamento: c.fase === FASES.CARREGANDO && tempoFaseAtualMs >= LIMITE_CARREGAMENTO_MIN * 60 * 1000,
          alertaLavagem: alertaLavagem,
          alertaPosto: alertaPosto,
          alertaVelocidade: alertaVelocidade,
          limiteVelocidadeKmh: limVel,
          etaMin: etaMin,
          metaFase: FASE_META[c.fase] || FASE_META.na_usina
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
      historicoLavador.length = 0;
      contadorCiclos.clear();
      if (persistir) {
        try {
          localStorage.removeItem(STORAGE_KEY);
          localStorage.removeItem(STORAGE_KEY_LEGADO);
        } catch (_err) { /* ignore */ }
      }
    }

    return {
      processarFrota: processarFrota,
      obterAtivos: obterAtivos,
      obterHistorico: function () { return historico.slice(); },
      obterHistoricoPosto: function () { return historicoPosto.slice(); },
      obterHistoricoLavador: function () { return historicoLavador.slice(); },
      limpar: limpar
    };
  }

  /* Simulador realista de 14 caminhões Scania Brancos 9 eixos (frotas 4607..4620)
     + os 3 Tratores oficiais (32268, 32270, 32271), usando as coordenadas reais da Usina Branco Peres e Base Fundo 14! */
  function criarSimulador() {
    var simTracker = criarTracker({ persistir: false });
    var simTs = Date.now();
    var baseLat = -21.4806231;
    var baseLon = -51.0311769;

    function etapasCircuito(durAguardCar, durCar, durIda, durAguardDesc, durDesc, durVolta) {
      return [
        { fase: 'aguardando_carregamento', durMin: durAguardCar, op: '908 - AGUARD CARREG.', vel: 0, local: 'base_aguarde', motor: true, atraso: 5 },
        { fase: 'carregando', durMin: durCar, op: '800 - CARREG.VINHACA', vel: 0, local: 'base', motor: false, atraso: 5 },
        { fase: 'ida_carregado', durMin: durIda, op: '274 - TRANSPORTE DE VINHACA LOCALIZADA', vel: 38, local: 'estrada', motor: true, atraso: 5 },
        { fase: 'aguardando_descarregamento', durMin: durAguardDesc, op: '992 - Aguard. Descarregamento', vel: 0, local: 'roca', motor: false, atraso: 5 },
        { fase: 'descarregando', durMin: durDesc, op: '275 - Descarregando Vinhaça', vel: 0, local: 'roca', motor: true, atraso: 5 },
        { fase: 'volta_vazio', durMin: durVolta, op: '276 - Deslocamento Vazio', vel: 45, local: 'estrada', motor: true, atraso: 5 }
      ];
    }

    var caminhoes = [
      {
        numero: '4607', nome: '4607 - Scania Branco Vinhaça 9 Eixos', operador: 'Anderson Oliveira',
        fundo: '177', descFazenda: 'Fazenda Boa Esperança', trator: '32268',
        etapas: [
          { fase: 'oficina_externa', durMin: 40, op: '948 - Manut. Oficina Terceiro - HR', vel: 0, local: 'cidade_oficina', motor: false, atraso: 2400 }
        ].concat(etapasCircuito(4, 19, 22, 5, 16, 19)),
        etapaIdx: 0, minutosNaEtapa: 28.0
      },
      {
        numero: '4608', nome: '4608 - Scania Branco Vinhaça 9 Eixos', operador: 'Pedro Augusto',
        fundo: '177', descFazenda: 'Fazenda Boa Esperança', trator: '32268',
        etapas: [
          { fase: 'na_usina', durMin: 45, op: '902 - Chuva - HR', vel: 0, local: 'usina_patio', motor: false, atraso: 5400 }
        ].concat(etapasCircuito(4, 19, 22, 5, 16, 19)),
        etapaIdx: 0, minutosNaEtapa: 18.0
      },
      {
        numero: '4609', nome: '4609 - Scania Branco Vinhaça 9 Eixos', operador: 'Fábio Souza',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: [
          { fase: 'na_usina', durMin: 30, op: '964 - Ag. Sequenc. de Trabalho', vel: 0, local: 'usina_patio', motor: false, atraso: 15 }
        ].concat(etapasCircuito(4, 18, 21, 5, 15, 18)),
        etapaIdx: 0, minutosNaEtapa: 11.5
      },
      {
        numero: '4612', nome: '4612 - Scania Branco Vinhaça 9 Eixos', operador: 'Pátio Oficina',
        fundo: '177', descFazenda: 'Fazenda Boa Esperança', trator: '32268',
        etapas: [
          { fase: 'oficina_usina', durMin: 50, op: '986 - EQUIP MANUT', vel: 0, local: 'usina_manut', motor: false, atraso: 3600 }
        ].concat(etapasCircuito(4, 19, 22, 6, 16, 19)),
        etapaIdx: 0, minutosNaEtapa: 22.0
      },
      {
        numero: '4613', nome: '4613 - Scania Branco Vinhaça 9 Eixos', operador: 'Thiago Ribeiro',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: [
          { fase: 'lavagem', durMin: 20, op: '929 - LAVAGEM', vel: 0, local: 'usina_lavador', motor: false, atraso: 5 }
        ].concat(etapasCircuito(4, 19, 22, 6, 16, 19)),
        etapaIdx: 0, minutosNaEtapa: 8.5
      },
      {
        numero: '4610', nome: '4610 - Scania Branco Vinhaça 9 Eixos', operador: 'Rafael Mendes',
        fundo: '42', descFazenda: 'Fazenda Santa Luzia', trator: '32270',
        etapas: [
          { fase: 'posto_combustivel', durMin: 9, op: '901 - ABASTECI LUBRI', vel: 0, local: 'usina_posto', motor: false, atraso: 5 }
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
        numero: '4614', nome: '4614 - Scania Branco Vinhaça 9 Eixos', operador: 'Sérgio Nogueira',
        fundo: '177', descFazenda: 'Fazenda Boa Esperança', trator: '32268',
        etapas: [
          { fase: 'parado_roca', durMin: 40, op: '986 - EQUIP MANUT', vel: 0, local: 'roca', motor: false, atraso: 25 }
        ].concat(etapasCircuito(3, 18, 22, 6, 17, 19)),
        etapaIdx: 0, minutosNaEtapa: 16.0
      },
      {
        numero: '4616', nome: '4616 - Scania Branco Vinhaça 9 Eixos', operador: 'Marcos Antônio',
        fundo: '177', descFazenda: 'Fazenda Boa Esperança', trator: '32268',
        etapas: [
          { fase: 'parado_roca', durMin: 35, op: '902 - Chuva - HR', vel: 0, local: 'roca', motor: false, atraso: 1800 }
        ].concat(etapasCircuito(3, 18, 22, 6, 17, 19)),
        etapaIdx: 0, minutosNaEtapa: 14.0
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
      },
      {
        numero: '4620', nome: '4620 - Scania Branco Vinhaça 9 Eixos', operador: 'André Lima',
        fundo: '38', descFazenda: 'Fazenda São João', trator: '32271',
        etapas: [
          { fase: 'posto_combustivel', durMin: 18, op: '906 - Lubrificação', vel: 0, local: 'usina_posto', motor: false, atraso: 5 }
        ].concat(etapasCircuito(3, 18, 22, 6, 17, 19)),
        etapaIdx: 3, minutosNaEtapa: 11.5
      }
    ];

    var tratoresSim = [
      { id: 'TR-32268', numero: '32268', nome: 'Trator 32268', operador: 'João Batista', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança', operacao: 'Aplicação Vinhaça Localizada', velocidade: 7, rpm: 1780, motor: true, lat: -21.548, lon: -51.098, atraso: 5 },
      { id: 'TR-32270', numero: '32270', nome: 'Trator 32270', operador: 'Edson Pereira', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '42', descFazenda: 'Fazenda Santa Luzia', operacao: '902 - Chuva - HR', velocidade: 0, rpm: 0, motor: false, lat: -21.525, lon: -51.078, atraso: 1200 },
      { id: 'TR-32271', numero: '32271', nome: 'Trator 32271', operador: 'Paulo Sérgio', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '38', descFazenda: 'Fazenda São João', operacao: 'Aplicação Vinhaça Localizada', velocidade: 8, rpm: 1840, motor: true, lat: -21.565, lon: -51.115, atraso: 5 }
    ];

    function montarSnapshot(c, et, fracOverride) {
      var tratorObj = tratoresSim.find(function (t) { return t.numero === c.trator; });
      var destLat = tratorObj ? tratorObj.lat : -21.548;
      var destLon = tratorObj ? tratorObj.lon : -51.098;
      var frac = typeof fracOverride === 'number'
        ? fracOverride
        : Math.max(0, Math.min(1, c.minutosNaEtapa / Math.max(1, et.durMin)));

      var lat = baseLat;
      var lon = baseLon;
      var cdFaz = '14';
      var descFaz = 'Base Fundo 14';
      if (et.local === 'cidade_oficina') {
        lat = -21.6820;
        lon = -51.0720;
        cdFaz = '0';
        descFaz = 'Cidade · Oficina Externa';
      } else if (et.local === 'usina_patio' || et.local === 'usina') {
        lat = -21.4917300;
        lon = -51.0314190;
        cdFaz = '25';
        descFaz = 'Usina Branco Peres';
      } else if (et.local === 'usina_manut') {
        lat = -21.4911634;
        lon = -51.0290857;
        cdFaz = '25';
        descFaz = 'Usina Branco Peres';
      } else if (et.local === 'usina_lavador') {
        lat = -21.4913200;
        lon = -51.0298300;
        cdFaz = '25';
        descFaz = 'Usina Branco Peres';
      } else if (et.local === 'usina_posto') {
        lat = -21.4910096;
        lon = -51.0298989;
        cdFaz = '25';
        descFaz = 'Usina Branco Peres';
      } else if (et.local === 'base_aguarde') {
        lat = -21.4808500;
        lon = -51.0303090;
        cdFaz = '14';
        descFaz = 'Base Fundo 14';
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

      var velSim = Number(et.vel) || 0;
      var motorSim = et.motor !== false && (Number(et.atraso) || 5) < LIMITE_OFFLINE_SEG;
      var rpmSim = 0;
      if (motorSim) {
        if (velSim >= 5) {
          rpmSim = Math.round((et.fase === 'ida_carregado' ? 1180 : 1090) + velSim * 10.5);
        } else if (et.fase === 'descarregando') {
          rpmSim = 1190; // Tomada de força (PTO) recalque de vinhaça
        } else if (et.fase === 'carregando') {
          rpmSim = 720;
        } else {
          rpmSim = 650;
        }
      }

      return {
        id: 'SIM-' + c.numero,
        numero: c.numero,
        nome: c.nome,
        tipo: 'CAMINHAO TANQUE',
        grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
        operador: c.operador,
        operacao: et.op,
        velocidade: velSim,
        rpm: rpmSim,
        motor: motorSim,
        atraso: Number(et.atraso) || 5,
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
          historicoLavador: simTracker.obterHistoricoLavador(),
          tratores: tratoresSim.map(function (t) { return resumirTrator(t, simTs); })
        };
      }
    };
  }

  return {
    FASES: FASES,
    FASE_META: FASE_META,
    CERCAS_BRANCO_PERES: CERCAS_BRANCO_PERES,
    CENTRO_USINA_REAL: CENTRO_USINA_REAL,
    CENTRO_BASE14_REAL: CENTRO_BASE14_REAL,
    LISTA_TRATORES_OFICIAIS: LISTA_TRATORES_OFICIAIS,
    LIMITE_CARREGAMENTO_MIN: LIMITE_CARREGAMENTO_MIN,
    LIMITE_LAVAGEM_MIN: LIMITE_LAVAGEM_MIN,
    LIMITE_POSTO_ABAST_MIN: LIMITE_POSTO_ABAST_MIN,
    LIMITE_POSTO_LUBRIF_MIN: LIMITE_POSTO_LUBRIF_MIN,
    LIMITE_VEL_VINHACA_KMH: LIMITE_VEL_VINHACA_KMH,
    LIMITE_VEL_USINA_KMH: LIMITE_VEL_USINA_KMH,
    LIMITE_OFFLINE_SEG: LIMITE_OFFLINE_SEG,
    HISTERESE_TRANSITO_MS: HISTERESE_TRANSITO_MS,
    EXPIRACAO_ORFAO_MS: EXPIRACAO_ORFAO_MS,
    formatarNomeMotorista: formatarNomeMotorista,
    coordsDoEquipamento: coordsDoEquipamento,
    calcularRumoGraus: calcularRumoGraus,
    rumoParaCardeal: rumoParaCardeal,
    detectarCercaBrancoPeres: detectarCercaBrancoPeres,
    ehCaminhaoVinhaca: ehCaminhaoVinhaca,
    ehTratorVinhaca: ehTratorVinhaca,
    calcularAtrasoSeg: calcularAtrasoSeg,
    estaOfflineChaveGeral: estaOfflineChaveGeral,
    ehApontamentoChuva: ehApontamentoChuva,
    ehApontamentoOficinaExterna: ehApontamentoOficinaExterna,
    ehApontamentoManutencao: ehApontamentoManutencao,
    naBaseFundo14: naBaseFundo14,
    naUsinaFundo25: naUsinaFundo25,
    detectarPostoCombustivel: detectarPostoCombustivel,
    detectarLavagem: detectarLavagem,
    detectarApontamentoUsina: detectarApontamentoParada,
    detectarApontamentoParada: detectarApontamentoParada,
    resumirTrator: resumirTrator,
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
