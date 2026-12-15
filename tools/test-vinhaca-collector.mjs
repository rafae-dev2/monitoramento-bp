import test from 'node:test';
import assert from 'node:assert/strict';
import { coletarVinhacaAutonomo, normalizarLinhaSgpa, resetVinhacaCollectorState } from '../netlify/lib/vinhaca-collector.mjs';

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('coletor autônomo 24h hidrata ciclo ativo em cold start, fecha ciclo descontando parada com fundo e grava no banco', async () => {
  resetVinhacaCollectorState();
  const t0 = Date.parse('2026-12-14T09:00:00-03:00');
  let agora = t0;
  let logins = 0;
  const postsDb = [];

  // Simula ciclo ativo vindo do Supabase após cold start (caminhão 4608 já carregou, foi, descarregou e está voltando)
  const dbOpMock = async (metodo, params, corpo) => {
    if (metodo === 'GET') {
      return {
        status: 200,
        body: {
          ok: true,
          via: 'supabase_rpc',
          unchanged: false,
          rev: 10,
          ativos: [
            {
              cicloChave: '4608:20261214T0800',
              frota: '4608',
              motorista: 'Carlos Silva',
              cicloNumero: 1,
              dataOperacional: '2026-12-14',
              turnoCodigo: 'T1',
              turnoChave: '2026-12-14|T1',
              status: 'em_andamento',
              ultimaFase: 'volta_vazio',
              fundoDestino: 'Fundo 177 — Fazenda Boa Esperança',
              tratorFrota: '32268',
              iniciadoEm: t0 - 60 * 60_000,
              updatedAt: t0 - 2 * 60_000,
              tempos: {
                aguardando_carregamento: 5 * 60_000,
                carregando: 10 * 60_000,
                ida_carregado: 15 * 60_000,
                aguardando_descarregamento: 3 * 60_000,
                descarregando: 12 * 60_000,
                volta_vazio: 8 * 60_000,
              },
              paradas: [
                {
                  chave: 'chuva:902@177',
                  tipo: 'chuva',
                  codigo: '902',
                  rotulo: 'Chuva (902)',
                  fundoCodigo: '177',
                  fundoRotulo: 'Fundo 177 — Fazenda Boa Esperança',
                  duracaoMs: 7 * 60_000,
                },
              ],
              totalParadasMs: 7 * 60_000,
              totalLiquidoMs: 53 * 60_000,
              totalBrutoMs: 60 * 60_000,
            },
          ],
          fechados: [],
          incompletos: [],
        },
      };
    }
    postsDb.push(corpo);
    return {
      status: 200,
      body: { ok: true, via: 'supabase_rpc', ciclosGravados: corpo.ciclos.length, passosGravados: corpo.passos.length, rev: 11 },
    };
  };

  let sgpaLinhas = [
    // Caminhão 4608 chegou na Base Fundo 14 -> deve fechar o ciclo restaurado do cold start!
    {
      cdEquipamento: '4608',
      descEquipamento: '4608 - Scania Vinhaça',
      descGrupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      descOperacao: '908 - AGUARD CARREG.',
      cdOperacao: '908',
      descFuncionario: '101 - CARLOS SILVA',
      cdFazenda: '14',
      descFazenda: 'Base Fundo 14',
      vlVelocidade: 0,
      vlEd1: 1,
      vlTempoSemComunicacao: 5,
      vlLatitude: -21.48085,
      vlLongitude: -51.030309,
    },
    // Trator oficial 32268
    {
      cdEquipamento: '32268',
      descEquipamento: '32268 - Trator Aplicador',
      descGrupoEquipamento: 'APLICAÇÃO DE VINHAÇA',
      descOperacao: 'Aplicação Vinhaça',
      cdFazenda: '177',
      vlVelocidade: 7,
      vlLatitude: -21.548,
      vlLongitude: -51.098,
    },
  ];

  const fetchMock = async (url) => {
    const u = String(url);
    if (u.endsWith('/auth-sgpa/create')) {
      logins += 1;
      return jsonRes({ token: 'tok-cron-1' });
    }
    if (u.endsWith('/unidade')) {
      return jsonRes([{ cdUnidade: 1 }]);
    }
    if (u.includes('/estatistica/monitoramento')) {
      return jsonRes(sgpaLinhas);
    }
    throw new Error('URL inesperada: ' + u);
  };

  const envMock = {
    SOLINF_USER: 'cron-user',
    SOLINF_PASS: 'cron-pass',
    AUTH_API: 'https://auth.fixture.invalid',
    SGPA_API: 'https://sgpa.fixture.invalid',
  };

  // 1ª execução (cold start): hidrata ciclo ativo do banco e fecha ao chegar na Base 14
  const r1 = await coletarVinhacaAutonomo({ env: envMock, fetchImpl: fetchMock, dbOp: dbOpMock, now: () => agora });
  assert.equal(r1.ok, true);
  assert.equal(r1.hidratouDoBanco, true, 'cold start deve hidratar ciclos ativos do banco');
  assert.equal(r1.fechadosAgora, 1, 'retorno à Base 14 após hidratação deve fechar o ciclo');
  assert.equal(r1.gravouBanco, true);
  assert.equal(logins, 1);
  assert.equal(postsDb.length, 1);
  assert.equal(postsDb[0].origem, 'cron-24h-netlify');
  const cicloFechado = postsDb[0].ciclos.find((c) => c.status === 'fechado');
  assert.ok(cicloFechado, 'lote enviado ao Supabase deve conter o ciclo fechado');
  assert.equal(Math.round(cicloFechado.totalParadasMs / 60_000), 7, 'deve preservar 7 min de parada de chuva do cold start');
  assert.equal(Math.round(cicloFechado.totalLiquidoMs / 60_000), 55, '53 min anteriores + 2 min finais de volta = 55 min líquidos');
  assert.equal(cicloFechado.paradas[0].fundoCodigo, '177');

  // 2ª execução (+1 min, mesma fase, sem transição): não deve fazer login novo nem gravar antes do checkpoint de 3 min
  agora += 60_000;
  const r2 = await coletarVinhacaAutonomo({ env: envMock, fetchImpl: fetchMock, dbOp: dbOpMock, now: () => agora });
  assert.equal(r2.ok, true);
  assert.equal(r2.hidratouDoBanco, false, 'instância quente não precisa re-hidratar do banco');
  assert.equal(logins, 1, 'token SGPA deve permanecer em cache');
  assert.equal(r2.gravouBanco, false, 'sem mudança de fase e < 3 min não deve gastar escrita no Supabase Free');

  // 3ª execução (+3 min desde último checkpoint): faz checkpoint econômico no banco
  agora += 3 * 60_000;
  const r3 = await coletarVinhacaAutonomo({ env: envMock, fetchImpl: fetchMock, dbOp: dbOpMock, now: () => agora });
  assert.equal(r3.ok, true);
  assert.equal(r3.gravouBanco, true, 'após 3 min deve enviar checkpoint dos cronômetros ativos');
});

test('normalizarLinhaSgpa converte atraso HH:MM e coordenadas vírgula corretamente', () => {
  const eq = normalizarLinhaSgpa({
    cdEquipamento: '004610',
    descEquipamento: '4610 - Scania Vinhaça',
    descGrupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    vlTempoSemComunicacao: '12:30',
    vlLatitude: '-21,48085',
    vlLongitude: '-51,03030',
    vlEd1: 0,
  });
  assert.equal(eq.numero, '4610');
  assert.equal(eq.atraso, 750);
  assert.equal(eq.lat, -21.48085);
  assert.equal(eq.motor, false);
});
