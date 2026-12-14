/**
 * vinhaca-db.mjs — Persistência de Telemetria Real do Transporte de Vinhaça
 *
 * Mantém a restrição de 3 arquivos em netlify/functions/ (roteado por session.mjs?acao=vinhaca_db).
 * Orçamento Supabase Free:
 *   - Cache de borda compartilhado (15s para turno/detalhe, 30s para relatório)
 *   - Cursor `sinceRev` para respostas 0-payload quando nada mudou
 *   - Fallback automático em `memoria_borda` caso a migração SQL ainda não tenha sido aplicada
 *   - Invariante servidor: totalLiquidoMs = soma das fases produtivas (SEMPRE descontando paradas)
 */

const SUPABASE_TIMEOUT_MS = 5_000;
const CACHE_TURNO_TTL_MS = 15_000;
const CACHE_RELATORIO_TTL_MS = 30_000;
const RPC_RETRY_COOLDOWN_MS = 60_000;
const MEM_MAX_CICLOS = 250;
const MEM_MAX_PASSOS = 800;

const memCiclos = new Map(); // cicloChave -> ciclo normalizado
const memPassos = new Map(); // passoChave -> passo normalizado
let memRev = 1;
let rpcIndisponivelAte = 0;

const cacheTurno = new Map(); // turnoChave -> { ts, payload }
const cacheRelatorio = new Map(); // chave -> { ts, payload }

function sinalTimeout(ms) {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
}

export function obterTurnoAtualBrt(ts = Date.now()) {
  const d = new Date(Number(ts) || Date.now());
  const brtMs = d.getTime() - 3 * 3600_000;
  const brt = new Date(brtMs);
  const hora = brt.getUTCHours();
  const opDate = new Date(brtMs - 7 * 3600_000);
  const yyyy = opDate.getUTCFullYear();
  const mm = String(opDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(opDate.getUTCDate()).padStart(2, '0');
  const dataOperacional = `${yyyy}-${mm}-${dd}`;
  const turnoCodigo = hora >= 7 && hora < 15 ? 'T1' : hora >= 15 && hora < 23 ? 'T2' : 'T3';
  return { dataOperacional, turnoCodigo, turnoChave: `${dataOperacional}|${turnoCodigo}` };
}

function numPos(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function textoLimpo(v, max = 120) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

function normalizarParada(p) {
  if (!p || typeof p !== 'object') return null;
  const dur = numPos(p.duracaoMs != null ? p.duracaoMs : p.duracao_ms);
  return {
    chave: textoLimpo(p.chave, 120),
    tipo: textoLimpo(p.tipo || 'parada', 48),
    codigo: textoLimpo(p.codigo, 24),
    icone: textoLimpo(p.icone, 8),
    rotulo: textoLimpo(p.rotulo || p.tipo || 'Parada', 80),
    fundoCodigo: textoLimpo(p.fundoCodigo != null ? p.fundoCodigo : p.fundo_codigo, 24),
    fundoRotulo: textoLimpo(p.fundoRotulo != null ? p.fundoRotulo : (p.fundo_rotulo || p.local || 'Não informado'), 80),
    local: textoLimpo(p.local || p.fundoRotulo || '', 120),
    cercaNome: textoLimpo(p.cercaNome != null ? p.cercaNome : p.cerca_nome, 80),
    inicioEm: numPos(p.inicioEm != null ? p.inicioEm : p.inicio_em),
    fimEm: numPos(p.fimEm != null ? p.fimEm : p.fim_em),
    duracaoMs: dur,
    lat: Number.isFinite(Number(p.lat)) ? Number(p.lat) : null,
    lon: Number.isFinite(Number(p.lon)) ? Number(p.lon) : null,
  };
}

function normalizarCicloEntrada(c) {
  if (!c || typeof c !== 'object') return null;
  const cicloChave = textoLimpo(c.cicloChave || c.ciclo_chave, 120);
  const frota = textoLimpo(c.frota || c.numero, 24);
  if (cicloChave.length < 4 || !frota) return null;

  const turnoAtual = obterTurnoAtualBrt(c.iniciadoEm || Date.now());
  const dataOperacional = /^\d{4}-\d{2}-\d{2}$/.test(String(c.dataOperacional || c.data_operacional || ''))
    ? String(c.dataOperacional || c.data_operacional)
    : turnoAtual.dataOperacional;
  const turnoRaw = String(c.turnoCodigo || c.turno_codigo || turnoAtual.turnoCodigo).toUpperCase();
  const turnoCodigo = ['T1', 'T2', 'T3'].includes(turnoRaw) ? turnoRaw : turnoAtual.turnoCodigo;
  const turnoChave = `${dataOperacional}|${turnoCodigo}`;

  const statusRaw = String(c.status || 'em_andamento').toLowerCase();
  const status = ['em_andamento', 'fechado', 'incompleto', 'parada_turno'].includes(statusRaw)
    ? statusRaw
    : 'em_andamento';

  const t = c.tempos && typeof c.tempos === 'object' ? c.tempos : {};
  const agCarregMs = numPos(t.aguardando_carregamento ?? t.agCarregMs ?? c.agCarregMs ?? c.ag_carreg_ms);
  const carregandoMs = numPos(t.carregando ?? t.carregandoMs ?? c.carregandoMs ?? c.carregando_ms);
  const idaMs = numPos(t.ida_carregado ?? t.idaMs ?? c.idaMs ?? c.ida_ms);
  const agDescMs = numPos(t.aguardando_descarregamento ?? t.agDescMs ?? c.agDescMs ?? c.ag_desc_ms);
  const descargaMs = numPos(t.descarregando ?? t.descargaMs ?? c.descargaMs ?? c.descarga_ms);
  const voltaMs = numPos(t.volta_vazio ?? t.voltaMs ?? c.voltaMs ?? c.volta_ms);

  const paradas = Array.isArray(c.paradas) ? c.paradas.slice(0, 40).map(normalizarParada).filter(Boolean) : [];
  const somaParadas = paradas.reduce((acc, p) => acc + p.duracaoMs, 0);
  const totalParadasMs = Math.max(somaParadas, numPos(c.totalParadasMs != null ? c.totalParadasMs : c.total_paradas_ms));

  // Invariante obrigatório: ciclo líquido = soma das fases produtivas (SEMPRE sem paradas)
  const totalLiquidoMs = agCarregMs + carregandoMs + idaMs + agDescMs + descargaMs + voltaMs;
  const totalBrutoMs = totalLiquidoMs + totalParadasMs;

  const iniciadoEm = numPos(c.iniciadoEm != null ? c.iniciadoEm : (c.iniciado_em ? Date.parse(c.iniciado_em) : Date.now())) || Date.now();
  const encerradoEm = numPos(c.encerradoEm != null ? c.encerradoEm : (c.encerrado_em ? Date.parse(c.encerrado_em) : 0)) || null;

  return {
    cicloChave,
    frota,
    motorista: textoLimpo(c.motorista, 80),
    cicloNumero: Math.max(1, Math.min(999, Number(c.cicloNumero || c.ciclo_numero) || 1)),
    dataOperacional,
    turnoCodigo,
    turnoChave,
    status,
    cruzouTurno: Boolean(c.cruzouTurno || c.cruzou_turno),
    motivoIncompleto: textoLimpo(c.motivoIncompleto || c.motivo_incompleto, 120),
    ultimaFase: textoLimpo(c.ultimaFase || c.ultima_fase, 48),
    fundoDestino: textoLimpo(c.fundoDestino || c.fundo_destino, 80),
    ultimoFundo: textoLimpo(c.ultimoFundo || c.ultimo_fundo || c.fundoDestino || c.fundo_destino, 80),
    localAtual: textoLimpo(c.localAtual || c.local_atual, 120),
    tratorFrota: textoLimpo(c.tratorFrota || c.trator_frota, 24),
    tratorOperador: textoLimpo(c.tratorOperador || c.trator_operador, 80),
    iniciadoEm,
    encerradoEm,
    tempos: {
      aguardando_carregamento: agCarregMs,
      carregando: carregandoMs,
      ida_carregado: idaMs,
      aguardando_descarregamento: agDescMs,
      descarregando: descargaMs,
      volta_vazio: voltaMs,
    },
    totalLiquidoMs,
    totalMs: totalLiquidoMs,
    totalParadasMs,
    totalBrutoMs,
    volumeM3: Number.isFinite(Number(c.volumeM3 != null ? c.volumeM3 : c.volume_m3))
      ? Number(c.volumeM3 != null ? c.volumeM3 : c.volume_m3)
      : 60,
    paradas,
  };
}

function normalizarPassoEntrada(p) {
  if (!p || typeof p !== 'object') return null;
  const passoChave = textoLimpo(p.passoChave || p.passo_chave, 160);
  const cicloChave = textoLimpo(p.cicloChave || p.ciclo_chave, 120);
  const frota = textoLimpo(p.frota, 24);
  if (passoChave.length < 4 || cicloChave.length < 4 || !frota) return null;

  const turnoAtual = obterTurnoAtualBrt(p.inicioEm || Date.now());
  const dataOperacional = /^\d{4}-\d{2}-\d{2}$/.test(String(p.dataOperacional || p.data_operacional || ''))
    ? String(p.dataOperacional || p.data_operacional)
    : turnoAtual.dataOperacional;
  const turnoRaw = String(p.turnoCodigo || p.turno_codigo || turnoAtual.turnoCodigo).toUpperCase();
  const turnoCodigo = ['T1', 'T2', 'T3'].includes(turnoRaw) ? turnoRaw : turnoAtual.turnoCodigo;

  const inicioEm = numPos(p.inicioEm != null ? p.inicioEm : (p.inicio_em ? Date.parse(p.inicio_em) : Date.now())) || Date.now();
  const fimEm = numPos(p.fimEm != null ? p.fimEm : (p.fim_em ? Date.parse(p.fim_em) : inicioEm)) || inicioEm;

  return {
    passoChave,
    cicloChave,
    ordem: Math.max(1, Math.min(9999, Number(p.ordem) || 1)),
    frota,
    motorista: textoLimpo(p.motorista, 80),
    dataOperacional,
    turnoCodigo,
    turnoChave: `${dataOperacional}|${turnoCodigo}`,
    fase: textoLimpo(p.fase, 48),
    ehParada: Boolean(p.ehParada != null ? p.ehParada : p.eh_parada),
    paradaTipo: textoLimpo(p.paradaTipo != null ? p.paradaTipo : p.parada_tipo, 48),
    paradaCodigo: textoLimpo(p.paradaCodigo != null ? p.paradaCodigo : p.parada_codigo, 24),
    paradaRotulo: textoLimpo(p.paradaRotulo != null ? p.paradaRotulo : p.parada_rotulo, 80),
    operacao: textoLimpo(p.operacao, 120),
    fundoCodigo: textoLimpo(p.fundoCodigo != null ? p.fundoCodigo : p.fundo_codigo, 24),
    fundoRotulo: textoLimpo(p.fundoRotulo != null ? p.fundoRotulo : p.fundo_rotulo, 80),
    localDesc: textoLimpo(p.localDesc != null ? p.localDesc : p.local_desc, 120),
    cercaNome: textoLimpo(p.cercaNome != null ? p.cercaNome : p.cerca_nome, 80),
    tratorFrota: textoLimpo(p.tratorFrota != null ? p.tratorFrota : p.trator_frota, 24),
    inicioEm,
    fimEm,
    duracaoMs: numPos(p.duracaoMs != null ? p.duracaoMs : p.duracao_ms),
    velMediaKmh: Number(p.velMediaKmh != null ? p.velMediaKmh : (p.vel_media_kmh || 0)) || 0,
    velMaxKmh: Number(p.velMaxKmh != null ? p.velMaxKmh : (p.vel_max_kmh || 0)) || 0,
    distKm: Number(p.distKm != null ? p.distKm : (p.dist_km || 0)) || 0,
    offline: Boolean(p.offline),
    lat: Number.isFinite(Number(p.lat)) ? Number(p.lat) : null,
    lon: Number.isFinite(Number(p.lon)) ? Number(p.lon) : null,
  };
}

function gravarMemoria(ciclos, passos) {
  for (const c of ciclos) {
    const prev = memCiclos.get(c.cicloChave);
    if (prev && prev.status === 'fechado' && c.status !== 'fechado') continue;
    memCiclos.set(c.cicloChave, c);
  }
  for (const p of passos) {
    memPassos.set(p.passoChave, p);
  }
  if (memCiclos.size > MEM_MAX_CICLOS) {
    const excess = memCiclos.size - MEM_MAX_CICLOS;
    let i = 0;
    for (const k of memCiclos.keys()) {
      memCiclos.delete(k);
      if (++i >= excess) break;
    }
  }
  if (memPassos.size > MEM_MAX_PASSOS) {
    const excess = memPassos.size - MEM_MAX_PASSOS;
    let i = 0;
    for (const k of memPassos.keys()) {
      memPassos.delete(k);
      if (++i >= excess) break;
    }
  }
  memRev += 1;
}

export function montarRelatorioSupervisao(ciclosBrutos, passosBrutos, opcoes = {}) {
  const ciclos = (Array.isArray(ciclosBrutos) ? ciclosBrutos : []).map(normalizarCicloEntrada).filter(Boolean);
  const passos = (Array.isArray(passosBrutos) ? passosBrutos : []).map(normalizarPassoEntrada).filter(Boolean);

  const fechados = ciclos.filter((c) => c.status === 'fechado');
  const incompletos = ciclos.filter((c) => c.status === 'incompleto' || (c.status === 'em_andamento' && c.totalLiquidoMs > 0));
  const turnosMeta = [
    { codigo: 'T1', nome: 'Turno 1 (07h–15h)', janela: '07h–15h' },
    { codigo: 'T2', nome: 'Turno 2 (15h–23h)', janela: '15h–23h' },
    { codigo: 'T3', nome: 'Turno 3 (23h–07h)', janela: '23h–07h' },
  ];

  const turnoFiltro = String(opcoes.turno || 'TODOS').toUpperCase();
  const turnosAlvo = turnoFiltro === 'TODOS' ? turnosMeta : turnosMeta.filter((t) => t.codigo === turnoFiltro);

  const mediasPorTurno = turnosAlvo.map((tm) => {
    const cf = fechados.filter((c) => c.turnoCodigo === tm.codigo);
    const ci = incompletos.filter((c) => c.turnoCodigo === tm.codigo);
    const ct = ciclos.filter((c) => c.turnoCodigo === tm.codigo);
    const n = cf.length;
    const avg = (fn) => (n ? Math.round(cf.reduce((s, c) => s + fn(c), 0) / n) : 0);
    const totalLiqTurno = cf.reduce((s, c) => s + c.totalLiquidoMs, 0);
    const totalParTurno = ct.reduce((s, c) => s + c.totalParadasMs, 0);
    const totalBrutoRef = totalLiqTurno + cf.reduce((s, c) => s + c.totalParadasMs, 0);
    return {
      turnoCodigo: tm.codigo,
      turnoNome: tm.nome,
      janela: tm.janela,
      ciclosFechados: n,
      viagensIncompletas: ci.length,
      volumeM3: Math.round(cf.reduce((s, c) => s + (c.volumeM3 || 60), 0)),
      mediaAgCarregMs: avg((c) => c.tempos.aguardando_carregamento),
      mediaCarregandoMs: avg((c) => c.tempos.carregando),
      mediaIdaMs: avg((c) => c.tempos.ida_carregado),
      mediaAgDescMs: avg((c) => c.tempos.aguardando_descarregamento),
      mediaDescargaMs: avg((c) => c.tempos.descarregando),
      mediaVoltaMs: avg((c) => c.tempos.volta_vazio),
      mediaParadasMs: avg((c) => c.totalParadasMs),
      mediaBrutaMs: avg((c) => c.totalBrutoMs),
      mediaLiquidaMs: avg((c) => c.totalLiquidoMs),
      totalParadasMs: totalParTurno,
      eficienciaLiquidaPct: totalBrutoRef > 0 ? Math.round((totalLiqTurno / totalBrutoRef) * 1000) / 10 : 100,
    };
  });

  // Médias por frota
  const porFrota = new Map();
  for (const c of ciclos) {
    let f = porFrota.get(c.frota);
    if (!f) {
      f = { frota: c.frota, motorista: c.motorista || '', ciclosFechados: 0, viagensIncompletas: 0, volumeM3: 0, somaLiqFech: 0, somaParFech: 0, totalParadasMs: 0 };
      porFrota.set(c.frota, f);
    }
    if (!f.motorista && c.motorista) f.motorista = c.motorista;
    f.totalParadasMs += c.totalParadasMs;
    if (c.status === 'fechado') {
      f.ciclosFechados += 1;
      f.volumeM3 += c.volumeM3 || 60;
      f.somaLiqFech += c.totalLiquidoMs;
      f.somaParFech += c.totalParadasMs;
    } else if (c.status === 'incompleto' || (c.status === 'em_andamento' && c.totalLiquidoMs > 0)) {
      f.viagensIncompletas += 1;
    }
  }
  const mediasPorFrota = [...porFrota.values()].map((f) => {
    const bruto = f.somaLiqFech + f.somaParFech;
    return {
      frota: f.frota,
      motorista: f.motorista || 'Não informado',
      ciclosFechados: f.ciclosFechados,
      viagensIncompletas: f.viagensIncompletas,
      volumeM3: Math.round(f.volumeM3),
      mediaLiquidaMs: f.ciclosFechados ? Math.round(f.somaLiqFech / f.ciclosFechados) : 0,
      totalParadasMs: f.totalParadasMs,
      eficienciaLiquidaPct: bruto > 0 ? Math.round((f.somaLiqFech / bruto) * 1000) / 10 : 100,
    };
  }).sort((a, b) => b.ciclosFechados - a.ciclosFechados || a.frota.localeCompare(b.frota));

  // Paradas por Motivo e por Fundo/Local
  const mapMotivo = new Map();
  const mapFundo = new Map();
  let somaTodasParadasMs = 0;

  for (const c of ciclos) {
    for (const p of c.paradas || []) {
      if (!p || p.duracaoMs <= 0) continue;
      somaTodasParadasMs += p.duracaoMs;
      const kMot = `${p.tipo}|${p.codigo}`;
      let m = mapMotivo.get(kMot);
      if (!m) {
        m = { tipo: p.tipo, codigo: p.codigo, rotulo: p.rotulo, qtd: 0, duracaoMs: 0 };
        mapMotivo.set(kMot, m);
      }
      m.qtd += 1;
      m.duracaoMs += p.duracaoMs;

      const fRot = p.fundoRotulo || p.local || 'Não informado';
      const kFun = `${p.fundoCodigo || ''}|${fRot}`;
      let mf = mapFundo.get(kFun);
      if (!mf) {
        mf = { fundoCodigo: p.fundoCodigo || '', fundoRotulo: fRot, qtd: 0, duracaoMs: 0, motivos: new Map() };
        mapFundo.set(kFun, mf);
      }
      mf.qtd += 1;
      mf.duracaoMs += p.duracaoMs;
      mf.motivos.set(p.rotulo, (mf.motivos.get(p.rotulo) || 0) + p.duracaoMs);
    }
  }

  const paradasPorMotivo = [...mapMotivo.values()]
    .map((m) => ({
      ...m,
      mediaMs: m.qtd ? Math.round(m.duracaoMs / m.qtd) : 0,
      pct: somaTodasParadasMs > 0 ? Math.round((m.duracaoMs / somaTodasParadasMs) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.duracaoMs - a.duracaoMs);

  const paradasPorFundo = [...mapFundo.values()]
    .map((mf) => {
      const topMotivos = [...mf.motivos.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([rot]) => rot)
        .join(', ');
      return {
        fundoCodigo: mf.fundoCodigo,
        fundoRotulo: mf.fundoRotulo,
        qtd: mf.qtd,
        principaisMotivos: topMotivos,
        duracaoMs: mf.duracaoMs,
        pct: somaTodasParadasMs > 0 ? Math.round((mf.duracaoMs / somaTodasParadasMs) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.duracaoMs - a.duracaoMs);

  const totalLiqFechados = fechados.reduce((s, c) => s + c.totalLiquidoMs, 0);
  const totalParFechados = fechados.reduce((s, c) => s + c.totalParadasMs, 0);
  const totalBrutoFechados = totalLiqFechados + totalParFechados;
  const totalParGeral = ciclos.reduce((s, c) => s + c.totalParadasMs, 0);

  return {
    periodo: {
      dataInicio: opcoes.dataInicio || obterTurnoAtualBrt().dataOperacional,
      dataFim: opcoes.dataFim || opcoes.dataInicio || obterTurnoAtualBrt().dataOperacional,
      turnoFiltro,
      rotulo: `${opcoes.dataInicio || obterTurnoAtualBrt().dataOperacional}${opcoes.dataFim && opcoes.dataFim !== opcoes.dataInicio ? ' a ' + opcoes.dataFim : ''} · ${turnoFiltro === 'TODOS' ? 'Todos os Turnos (T1/T2/T3)' : turnoFiltro}`,
    },
    origem: {
      via: opcoes.via || 'supabase_rpc',
      rotulo: opcoes.via === 'supabase_rpc' ? 'Banco Supabase (Tempo Real)' : 'Memória / Cache Local',
      geradoEm: Date.now(),
      versaoSistema: '6.7.0',
    },
    kpisGerais: {
      ciclosFechados: fechados.length,
      viagensIncompletas: incompletos.length,
      volumeTotalM3: Math.round(fechados.reduce((s, c) => s + (c.volumeM3 || 60), 0)),
      mediaLiquidaMs: fechados.length ? Math.round(totalLiqFechados / fechados.length) : 0,
      mediaBrutaMs: fechados.length ? Math.round(totalBrutoFechados / fechados.length) : 0,
      mediaParadasMs: fechados.length ? Math.round(totalParFechados / fechados.length) : 0,
      totalParadasMs: totalParGeral,
      eficienciaLiquidaPct: totalBrutoFechados > 0 ? Math.round((totalLiqFechados / totalBrutoFechados) * 1000) / 10 : 100,
      frotasAtivas: porFrota.size,
    },
    mediasPorTurno,
    mediasPorFrota,
    paradasPorMotivo,
    paradasPorFundo,
    viagensFechadas: fechados,
    viagensIncompletas: incompletos.map((c) => ({
      ...c,
      tempoProdutivoMs: c.totalLiquidoMs,
      situacaoRotulo: c.status === 'em_andamento' ? 'Em andamento no turno' : (c.motivoIncompleto || 'Incompleta no turno'),
    })),
    passos,
  };
}

async function chamarRpcVinhacaSupabase(action, data) {
  const base = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = String(process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_KEY || '').trim();
  if (!base || !key) return { disponivel: false, motivo: 'sem_credenciais_supabase' };
  if (Date.now() < rpcIndisponivelAte) {
    return { disponivel: false, migracaoPendente: true, motivo: 'cooldown_migracao' };
  }

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    apikey: key,
  };
  if (!key.startsWith('sb_publishable_')) headers.Authorization = `Bearer ${key}`;

  try {
    const res = await fetch(`${base}/rest/v1/rpc/pwa_vinhaca_rpc`, {
      method: 'POST',
      headers,
      signal: sinalTimeout(SUPABASE_TIMEOUT_MS),
      body: JSON.stringify({ p_action: action, p_data: data }),
    });
    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (json && json.ok) return { disponivel: true, via: 'supabase_rpc', dados: json };
    }
    if (res.status === 404) {
      rpcIndisponivelAte = Date.now() + RPC_RETRY_COOLDOWN_MS;
      return { disponivel: false, migracaoPendente: true, motivo: 'rpc_nao_instalada' };
    }
    if (res.status === 429) {
      rpcIndisponivelAte = Date.now() + 60_000;
      return { disponivel: false, motivo: 'supabase_rate_limit' };
    }
    return { disponivel: false, motivo: `supabase_http_${res.status}` };
  } catch (e) {
    return { disponivel: false, motivo: e.message || 'erro_rede_supabase' };
  }
}

export async function operarVinhacaDb(metodo, params, corpo) {
  if (metodo === 'POST') {
    const subacao = String((corpo && corpo.subacao) || 'registrar_lote').toLowerCase();
    if (subacao === 'encerrar_turno') {
      const turnoChave = textoLimpo(corpo && corpo.turnoChave, 32) || obterTurnoAtualBrt().turnoChave;
      for (const c of memCiclos.values()) {
        if (c.turnoChave === turnoChave && c.status === 'em_andamento') {
          c.status = c.totalLiquidoMs > 0 ? 'incompleto' : 'parada_turno';
          c.motivoIncompleto = c.motivoIncompleto || 'Fim de turno';
          c.encerradoEm = c.encerradoEm || Date.now();
        }
      }
      memRev += 1;
      cacheTurno.clear();
      cacheRelatorio.clear();
      const db = await chamarRpcVinhacaSupabase('encerrar_turno', { turnoChave });
      return {
        status: 200,
        body: {
          ok: true,
          via: db.disponivel ? db.via : 'memoria_borda',
          persistidoBanco: Boolean(db.disponivel),
          migracaoPendente: Boolean(db.migracaoPendente),
          rev: db.disponivel ? Number(db.dados.rev || memRev) : memRev,
        },
      };
    }

    const ciclos = Array.isArray(corpo && corpo.ciclos)
      ? corpo.ciclos.slice(0, 30).map(normalizarCicloEntrada).filter(Boolean)
      : [];
    const passos = Array.isArray(corpo && corpo.passos)
      ? corpo.passos.slice(0, 80).map(normalizarPassoEntrada).filter(Boolean)
      : [];

    if (!ciclos.length && !passos.length) {
      return { status: 200, body: { ok: true, via: 'noop', persistidoBanco: false, migracaoPendente: false, ciclosGravados: 0, passosGravados: 0, rev: memRev } };
    }

    gravarMemoria(ciclos, passos);
    cacheTurno.clear();
    cacheRelatorio.clear();

    const db = await chamarRpcVinhacaSupabase('registrar_lote', {
      ciclos,
      passos,
      origem: textoLimpo(corpo && corpo.origem, 64),
    });

    return {
      status: 200,
      body: {
        ok: true,
        via: db.disponivel ? db.via : 'memoria_borda',
        persistidoBanco: Boolean(db.disponivel),
        migracaoPendente: Boolean(db.migracaoPendente),
        ciclosGravados: db.disponivel ? Number(db.dados.ciclosGravados || ciclos.length) : ciclos.length,
        passosGravados: db.disponivel ? Number(db.dados.passosGravados || passos.length) : passos.length,
        rev: db.disponivel ? Number(db.dados.rev || memRev) : memRev,
      },
    };
  }

  // GET ?acao=vinhaca_db&op=turno|relatorio|detalhe
  const op = String(params.get('op') || 'turno').toLowerCase();
  const agoraMs = Date.now();

  if (op === 'detalhe') {
    const cicloChave = textoLimpo(params.get('cicloChave'), 120);
    if (!cicloChave) return { status: 400, body: { ok: false, erro: 'cicloChave obrigatório' } };
    const db = await chamarRpcVinhacaSupabase('detalhar_ciclo', { cicloChave });
    if (db.disponivel) {
      const ciclo = db.dados.ciclo ? normalizarCicloEntrada(db.dados.ciclo) : null;
      const passos = Array.isArray(db.dados.passos) ? db.dados.passos.map(normalizarPassoEntrada).filter(Boolean) : [];
      return {
        status: 200,
        body: { ok: true, via: db.via, cached: false, migracaoPendente: false, ciclo, passos, paradas: ciclo ? ciclo.paradas : [] },
      };
    }
    const cicloMem = memCiclos.get(cicloChave) || null;
    const passosMem = [...memPassos.values()].filter((p) => p.cicloChave === cicloChave).sort((a, b) => a.ordem - b.ordem);
    return {
      status: 200,
      body: { ok: true, via: 'memoria_borda', cached: false, migracaoPendente: Boolean(db.migracaoPendente), ciclo: cicloMem, passos: passosMem, paradas: cicloMem ? cicloMem.paradas : [] },
    };
  }

  if (op === 'relatorio') {
    const turnoAtual = obterTurnoAtualBrt(agoraMs);
    const dataInicio = /^\d{4}-\d{2}-\d{2}$/.test(String(params.get('dataInicio') || '')) ? params.get('dataInicio') : turnoAtual.dataOperacional;
    const dataFim = /^\d{4}-\d{2}-\d{2}$/.test(String(params.get('dataFim') || '')) ? params.get('dataFim') : dataInicio;
    const turno = String(params.get('turno') || 'todos').toUpperCase();
    const frota = textoLimpo(params.get('frota'), 24);
    const incluirPassos = params.get('passos') === '1';
    const cacheKey = `${dataInicio}|${dataFim}|${turno}|${frota}|${incluirPassos ? 1 : 0}`;
    const hit = cacheRelatorio.get(cacheKey);
    if (hit && agoraMs - hit.ts < CACHE_RELATORIO_TTL_MS) {
      return { status: 200, body: Object.assign({}, hit.payload, { cached: true }) };
    }

    const db = await chamarRpcVinhacaSupabase('relatorio_supervisao', { dataInicio, dataFim, turno, frota, incluirPassos });
    if (db.disponivel) {
      const rel = montarRelatorioSupervisao(db.dados.ciclos || [], db.dados.passos || [], {
        dataInicio: db.dados.dataInicio || dataInicio,
        dataFim: db.dados.dataFim || dataFim,
        turno,
        via: db.via,
      });
      const payload = Object.assign({ ok: true, via: db.via, cached: false, migracaoPendente: false, rev: Number(db.dados.rev || memRev) }, rel);
      cacheRelatorio.set(cacheKey, { ts: agoraMs, payload });
      return { status: 200, body: payload };
    }

    const ciclosMem = [...memCiclos.values()].filter((c) => {
      if (c.dataOperacional < dataInicio || c.dataOperacional > dataFim) return false;
      if (turno !== 'TODOS' && c.turnoCodigo !== turno) return false;
      if (frota && c.frota !== frota) return false;
      return true;
    });
    const passosMem = incluirPassos
      ? [...memPassos.values()].filter((p) => {
          if (p.dataOperacional < dataInicio || p.dataOperacional > dataFim) return false;
          if (turno !== 'TODOS' && p.turnoCodigo !== turno) return false;
          if (frota && p.frota !== frota) return false;
          return true;
        })
      : [];
    const relMem = montarRelatorioSupervisao(ciclosMem, passosMem, { dataInicio, dataFim, turno, via: 'memoria_borda' });
    return {
      status: 200,
      body: Object.assign({ ok: true, via: 'memoria_borda', cached: false, migracaoPendente: Boolean(db.migracaoPendente), rev: memRev }, relMem),
    };
  }

  // Default: op=turno
  const turnoAtual = obterTurnoAtualBrt(agoraMs);
  const turnoChave = textoLimpo(params.get('turnoChave'), 32) || turnoAtual.turnoChave;
  const sinceRev = Math.max(0, Number(params.get('sinceRev') || 0) || 0);
  const hit = cacheTurno.get(turnoChave);
  if (hit && agoraMs - hit.ts < CACHE_TURNO_TTL_MS) {
    if (sinceRev > 0 && sinceRev >= hit.payload.rev) {
      return {
        status: 200,
        body: { ok: true, via: hit.payload.via, cached: true, migracaoPendente: hit.payload.migracaoPendente, unchanged: true, rev: hit.payload.rev },
      };
    }
    return { status: 200, body: Object.assign({}, hit.payload, { cached: true, unchanged: false }) };
  }

  const db = await chamarRpcVinhacaSupabase('consultar_turno', { turnoChave });
  if (db.disponivel) {
    const rev = Number(db.dados.rev || memRev);
    const ativos = (db.dados.ativos || []).map(normalizarCicloEntrada).filter(Boolean);
    const fechados = (db.dados.fechados || []).map(normalizarCicloEntrada).filter(Boolean);
    const incompletos = (db.dados.incompletos || []).map(normalizarCicloEntrada).filter(Boolean);
    const paradasTurno = (db.dados.paradasTurno || []).map(normalizarCicloEntrada).filter(Boolean);
    const [dataOperacional, turnoCodigo] = turnoChave.split('|');
    const relTurno = montarRelatorioSupervisao([...ativos, ...fechados, ...incompletos], [], { dataInicio: dataOperacional, dataFim: dataOperacional, turno: turnoCodigo, via: db.via });
    const payload = {
      ok: true,
      via: db.via,
      cached: false,
      migracaoPendente: false,
      unchanged: false,
      rev,
      turnoChave,
      dataOperacional,
      turnoCodigo,
      ativos,
      fechados,
      incompletos,
      paradasTurno,
      resumoTurno: relTurno.mediasPorTurno[0] || null,
    };
    cacheTurno.set(turnoChave, { ts: agoraMs, payload });
    if (sinceRev > 0 && sinceRev >= rev) {
      return { status: 200, body: { ok: true, via: db.via, cached: false, migracaoPendente: false, unchanged: true, rev } };
    }
    return { status: 200, body: payload };
  }

  const listaMem = [...memCiclos.values()].filter((c) => c.turnoChave === turnoChave);
  const [dataOperacional, turnoCodigo] = turnoChave.split('|');
  const relMem = montarRelatorioSupervisao(listaMem, [], { dataInicio: dataOperacional, dataFim: dataOperacional, turno: turnoCodigo, via: 'memoria_borda' });
  if (sinceRev > 0 && sinceRev >= memRev) {
    return { status: 200, body: { ok: true, via: 'memoria_borda', cached: false, migracaoPendente: Boolean(db.migracaoPendente), unchanged: true, rev: memRev } };
  }
  return {
    status: 200,
    body: {
      ok: true,
      via: 'memoria_borda',
      cached: false,
      migracaoPendente: Boolean(db.migracaoPendente),
      unchanged: false,
      rev: memRev,
      turnoChave,
      dataOperacional,
      turnoCodigo,
      ativos: listaMem.filter((c) => c.status === 'em_andamento'),
      fechados: listaMem.filter((c) => c.status === 'fechado'),
      incompletos: listaMem.filter((c) => c.status === 'incompleto'),
      paradasTurno: listaMem.filter((c) => c.status === 'parada_turno'),
      resumoTurno: relMem.mediasPorTurno[0] || null,
    },
  };
}
