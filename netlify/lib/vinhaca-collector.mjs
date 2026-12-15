/**
 * vinhaca-collector.mjs — Coletor autônomo 24/7 server-side da telemetria de Transporte de Vinhaça
 *
 * Executado automaticamente pelo cron da Netlify (`push-monitor.mjs`, * * * * *) mesmo quando
 * TODOS os navegadores e portais estiverem fechados (troca de turno, PC reiniciado, madrugada).
 *
 * Garantias:
 * - Autentica no SGPA usando SOLINF_USER/SOLINF_PASS (token em cache por 5 dias + refresh em 401);
 * - Hidrata ciclos ativos/fechados/incompletos do Supabase em cold start (zero perda de continuidade);
 * - Processa caminhões da Vinhaça + 3 tratores oficiais (32268, 32270, 32271) com o mesmo motor
 *   `public/vinhaca-tracker.js` (desconto de paradas + fundo/local + passos cronológicos + turnos T1/T2/T3);
 * - Grava imediatamente em transições/fechamentos/viradas de turno e faz checkpoint a cada 3 min
 *   para manter o consumo muito abaixo do limite mensal do Supabase Free.
 */

import TrackerMod from '../../public/vinhaca-tracker.js';
import { operarVinhacaDb } from './vinhaca-db.mjs';

const SESSION_TTL_MS = 5 * 24 * 60 * 60 * 1000;
const COLD_HYDRATE_GAP_MS = 4 * 60 * 1000;
const CHECKPOINT_INTERVAL_MS = 3 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12_000;

let sgpaSession = { cacheKey: '', token: '', unitId: '', expiresAt: 0 };
let trackerCron = null;
let lastTickTs = 0;
let lastCheckpointTs = 0;

export function resetVinhacaCollectorState() {
  sgpaSession = { cacheKey: '', token: '', unitId: '', expiresAt: 0 };
  trackerCron = null;
  lastTickTs = 0;
  lastCheckpointTs = 0;
}

function extrairCoordNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.').trim());
  return Number.isFinite(n) ? n : null;
}

function segundosAtrasoSgpa(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return Math.max(0, Number(s));
  const m = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (m) {
    if (m[3] != null) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    return Number(m[1]) * 60 + Number(m[2]);
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function parseDataHorarioSgpa(raw) {
  if (!raw) return 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw > 1e12 ? raw : raw * 1000;
  const s = String(raw).trim();
  const br = /^(\d{2})\/(\d{2})\/(\d{4})[\sT](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (br) {
    return Date.parse(`${br[3]}-${br[2]}-${br[1]}T${br[4]}:${br[5]}:${br[6] || '00'}-03:00`) || 0;
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : 0;
}

function partirEquipamentoSgpa(desc, fallbackId) {
  const s = String(desc || '').trim();
  const m = /^\s*(\d+)\s*[-–]\s*(.+)$/.exec(s);
  if (m) return { numero: m[1].replace(/^0+(?=\d)/, ''), nome: s };
  const mNum = /^\s*(\d+)\b/.exec(s);
  const num = (mNum ? mNum[1] : String(fallbackId || '')).replace(/^0+(?=\d)/, '');
  return { numero: num, nome: s || num };
}

export function normalizarLinhaSgpa(row) {
  if (!row || typeof row !== 'object') return null;
  const id = String(row.cdEquipamento || row.idEquipamento || row.id || '').trim();
  if (!id) return null;
  const p = partirEquipamentoSgpa(row.descEquipamento, id);
  const rawVel = row.vlVelocidade;
  const velNum = (rawVel !== null && rawVel !== undefined && String(rawVel).trim() !== '' && Number.isFinite(Number(rawVel)))
    ? Number(rawVel)
    : 0;
  const cf = row.cdFazenda != null && String(row.cdFazenda).trim() !== '' && String(row.cdFazenda).trim() !== '0'
    ? String(row.cdFazenda).trim()
    : (row.cdFundo != null && String(row.cdFundo).trim() !== '' && String(row.cdFundo).trim() !== '0' ? String(row.cdFundo).trim() : '');
  const loc = [row.cdFazenda, row.cdZona, row.cdTalhao]
    .map((v) => (v && String(v) !== '0' ? String(v) : ''))
    .filter(Boolean)
    .join(' / ');
  const lat = extrairCoordNum(row.vlLatitude ?? row.nrLatitude ?? row.latitude ?? row.lat);
  const lon = extrairCoordNum(row.vlLongitude ?? row.nrLongitude ?? row.longitude ?? row.lng ?? row.lon);

  return {
    id,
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
    lat,
    lon,
    geohash: String(row.geohash || '').trim().toLowerCase(),
  };
}

async function fetchComTimeout(fetchImpl, url, init = {}, ms = FETCH_TIMEOUT_MS) {
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
  return fetchImpl(url, signal ? { ...init, signal } : init);
}

async function resolverSessaoSgpa({ env, fetchImpl, forceRefresh = false, nowMs }) {
  const user = String(env.SOLINF_USER || '').trim();
  const password = String(env.SOLINF_PASS || '').trim();
  const owner = String(env.CLIENT_OWNER || 'branco_peres_cana').trim();
  const clientName = String(env.CLIENT_NAME || 'branco-peres-cana').trim();
  const authApi = String(env.AUTH_API || 'https://auth-api.saas-solinftec.com/auth-api-03/v2').replace(/\/+$/, '');
  const sgpaApi = String(env.SGPA_API || 'https://sgpa-api-br.saas-solinftec.com/slf03').replace(/\/+$/, '');
  const explicitUnit = String(env.PUSH_SGPA_UNIT_ID || '').trim();

  const portalOrigin = `https://${clientName}.saas-solinftec.com`;
  const commonHeaders = {
    'User-Agent': 'Mozilla/5.0 (compatible; MonitoramentoBP-PWA/6.7.0)',
    Origin: portalOrigin,
    'request-origin': `sgpa-front-${owner}`,
  };
  const cacheKey = `${user}|${owner}|${authApi}|${sgpaApi}|${explicitUnit}`;

  if (!forceRefresh && sgpaSession.cacheKey === cacheKey && sgpaSession.token && sgpaSession.expiresAt > nowMs) {
    return { ...sgpaSession, sgpaApi, commonHeaders };
  }

  const authRes = await fetchComTimeout(fetchImpl, `${authApi}/auth-sgpa/create`, {
    method: 'POST',
    headers: { ...commonHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      language: 'pt-br',
      login: user,
      password,
      owner,
      time: 604_800,
      environment: 'BROWSER',
    }),
  });
  if (!authRes.ok) throw new Error(`SGPA auth HTTP ${authRes.status}`);
  const authJson = await authRes.json();
  const token = authJson && typeof authJson.token === 'string' ? authJson.token : '';
  if (!token) throw new Error('SGPA auth sem token');

  let unitId = /^\d{1,12}$/.test(explicitUnit) && explicitUnit !== '0' ? explicitUnit : '1';
  if (!explicitUnit) {
    try {
      const unRes = await fetchComTimeout(fetchImpl, `${sgpaApi}/unidade`, {
        method: 'GET',
        headers: { ...commonHeaders, 'X-Auth-Token': token },
      }, 6000);
      if (unRes && unRes.ok) {
        const uns = await unRes.json().catch(() => null);
        const first = Array.isArray(uns) && uns.length ? uns[0] : null;
        const cdUn = first && first.cdUnidade ? String(first.cdUnidade).trim() : '';
        if (/^\d{1,12}$/.test(cdUn) && cdUn !== '0') unitId = cdUn;
      }
    } catch {
      /* mantém fallback 1 */
    }
  }

  sgpaSession = { cacheKey, token, unitId, expiresAt: nowMs + SESSION_TTL_MS };
  return { ...sgpaSession, sgpaApi, commonHeaders };
}

async function buscarMonitoramentoSgpa({ env, fetchImpl, nowMs }) {
  let sess = await resolverSessaoSgpa({ env, fetchImpl, forceRefresh: false, nowMs });
  const buildUrl = (s) => `${s.sgpaApi}/estatistica/monitoramento?buId=${encodeURIComponent(s.unitId || '1')}&language=pt-br`;
  const buildHeaders = (s) => ({ ...s.commonHeaders, accept: 'application/json', locale: '1', 'X-Auth-Token': s.token });

  let res = await fetchComTimeout(fetchImpl, buildUrl(sess), { method: 'GET', headers: buildHeaders(sess) });
  if (res.status === 401) {
    sess = await resolverSessaoSgpa({ env, fetchImpl, forceRefresh: true, nowMs });
    res = await fetchComTimeout(fetchImpl, buildUrl(sess), { method: 'GET', headers: buildHeaders(sess) });
  }
  if (!res.ok) throw new Error(`SGPA monitoramento HTTP ${res.status}`);
  const payload = await res.json();
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.dados)) return payload.dados;
  if (payload && Array.isArray(payload.data)) return payload.data;
  return [];
}

export async function coletarVinhacaAutonomo({
  env = process.env,
  fetchImpl = fetch,
  dbOp = operarVinhacaDb,
  now = () => Date.now(),
} = {}) {
  const user = String((env && env.SOLINF_USER) || '').trim();
  const pass = String((env && env.SOLINF_PASS) || '').trim();
  if (!user || !pass) {
    return { ok: false, configured: false, reason: 'missing-sgpa-credentials' };
  }

  const nowMs = Number(now()) || Date.now();
  const coldStart = !trackerCron || (lastTickTs > 0 && (nowMs - lastTickTs) > COLD_HYDRATE_GAP_MS);
  if (!trackerCron) {
    trackerCron = TrackerMod.criarTracker({ persistir: false });
  }

  // Em cold start da instância serverless, restaura ciclos ativos/fechados/incompletos do turno no Supabase
  let hidratouDoBanco = false;
  if (coldStart) {
    try {
      const turno = TrackerMod.obterTurnoVinhaca(nowMs);
      const q = new URLSearchParams({ op: 'turno', turnoChave: turno.chave, sinceRev: '0' });
      const resTurno = await dbOp('GET', q, null);
      if (resTurno && resTurno.body && resTurno.body.ok && !resTurno.body.unchanged) {
        hidratouDoBanco = Boolean(trackerCron.hidratarDoBanco(resTurno.body));
      }
    } catch {
      /* segue com coleta mesmo se hidratação inicial falhar */
    }
  }

  const linhasSgpa = await buscarMonitoramentoSgpa({ env, fetchImpl, nowMs });
  const relevantes = [];
  for (let i = 0; i < linhasSgpa.length; i += 1) {
    const normEq = normalizarLinhaSgpa(linhasSgpa[i]);
    if (!normEq) continue;
    if (TrackerMod.ehCaminhaoVinhaca(normEq) || TrackerMod.ehTratorVinhaca(normEq)) {
      relevantes.push(normEq);
    }
  }

  const caminhoes = relevantes.filter((e) => TrackerMod.ehCaminhaoVinhaca(e));
  if (!caminhoes.length) {
    lastTickTs = nowMs;
    return {
      ok: true,
      configured: true,
      hidratouDoBanco,
      totalSgpa: linhasSgpa.length,
      caminhoes: 0,
      gravouBanco: false,
    };
  }

  const proc = trackerCron.processarFrota(relevantes, nowMs);
  lastTickTs = nowMs;

  const precisaCheckpoint = !lastCheckpointTs || (nowMs - lastCheckpointTs) >= CHECKPOINT_INTERVAL_MS;
  const temFechado = Boolean(proc && Array.isArray(proc.fechadosAgora) && proc.fechadosAgora.length > 0);
  const lote = trackerCron.extrairLoteBanco({ todos: precisaCheckpoint });

  let gravouBanco = false;
  let via = 'nenhum';
  let ciclosGravados = 0;
  let passosGravados = 0;

  if (lote && (lote.ciclos.length > 0 || lote.passos.length > 0)) {
    lote.origem = 'cron-24h-netlify';
    const resPost = await dbOp('POST', new URLSearchParams(), lote);
    if (resPost && resPost.body && resPost.body.ok) {
      trackerCron.marcarLoteSincronizado(lote);
      gravouBanco = true;
      via = resPost.body.via || 'desconhecido';
      ciclosGravados = Number(resPost.body.ciclosGravados) || lote.ciclos.length;
      passosGravados = Number(resPost.body.passosGravados) || lote.passos.length;
      if (precisaCheckpoint || temFechado) lastCheckpointTs = nowMs;
    }
  }

  return {
    ok: true,
    configured: true,
    hidratouDoBanco,
    totalSgpa: linhasSgpa.length,
    caminhoes: caminhoes.length,
    fechadosAgora: temFechado ? proc.fechadosAgora.length : 0,
    gravouBanco,
    via,
    ciclosGravados,
    passosGravados,
  };
}
