import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const trackerMod = require('../public/vinhaca-tracker.js');

test('tratores aplicadores de Vinhaça são EXCLUSIVAMENTE 32268, 32270 e 32271 (bloqueia caminhão 4574 e bombeiros TPL)', () => {
  // Os 3 tratores oficiais de Vinhaça Localizada
  assert.equal(trackerMod.ehTratorVinhaca({ numero: '32268', tipo: 'TRATOR DE PNEU LEVE' }), true);
  assert.equal(trackerMod.ehTratorVinhaca({ numero: '32270', tipo: 'TRATOR DE PNEU' }), true);
  assert.equal(trackerMod.ehTratorVinhaca({ numero: '32271', tipo: 'TRATOR DE PNEU' }), true);

  // Caminhão 4574 (reportado no print real) e bombeiros TPL NUNCA entram como Trator T8!
  assert.equal(trackerMod.ehTratorVinhaca({
    numero: '4574', nome: '4574 - Caminhão Apoio', tipo: 'TRATOR DE PNEU LEVE', grupoEquipamento: 'VINHAÇA LOCALIZADA',
  }), false);
  assert.equal(trackerMod.ehTratorVinhaca({
    numero: '9915', nome: '9915 - Bombeiro 01', tipo: 'TRATOR DE PNEU LEVE', grupoEquipamento: 'CAMINHÕES BOMBEIROS',
  }), false);
  assert.equal(trackerMod.ehTratorVinhaca({
    numero: '3100', nome: '3100 - Trator Plantio', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'TRATORES',
  }), false);

  // Caminhões válidos do grupo Transporte de Vinhaça
  assert.equal(trackerMod.ehCaminhaoVinhaca({
    numero: '4608', nome: '4608 - Scania Vinhaça', tipo: 'CAMINHAO TANQUE', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
  }), true);
  assert.equal(trackerMod.ehCaminhaoVinhaca({
    numero: '4426', nome: '4426 - Caminhão Canavieiro', tipo: 'CAMINHAO CANAVIEIRO', grupoEquipamento: 'CAMINHÕES CANAVIEIROS',
  }), false);
  assert.equal(trackerMod.ehCaminhaoVinhaca({
    numero: '32271', nome: '32271 - Trator Vinhaça', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'VINHAÇA',
  }), false);
});

test('Usina (Fundo 25) com Chuva (902), Ag. Sequência (964) e Posto de Combustível/Lubrificação (901/906) nunca geram descarga falsa', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const caminhao4574 = {
    id: 'EQ-4574', numero: '4574', nome: '4574 - Caminhão', tipo: 'TRATOR DE PNEU LEVE',
    grupoEquipamento: 'APOIO', cdFazenda: '25', descFazenda: 'USINA', lat: -21.195, lon: -51.072,
  };
  const c4608 = {
    id: 'VN-4608', numero: '4608', nome: '4608 - Scania Vinhaça', tipo: 'CAMINHAO TANQUE',
    grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', descFazenda: 'USINA',
    operacao: '902 - Chuva - HR', velocidade: 0, lat: -21.195, lon: -51.072,
  };
  const c4609 = {
    id: 'VN-4609', numero: '4609', nome: '4609 - Scania Vinhaça', tipo: 'CAMINHAO TANQUE',
    grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', descFazenda: 'USINA',
    operacao: '964 - Ag. Sequenc. de Trabalho', velocidade: 0, lat: -21.1951, lon: -51.0721,
  };
  const c4610 = {
    id: 'VN-4610', numero: '4610', nome: '4610 - Scania Vinhaça', tipo: 'CAMINHAO TANQUE',
    grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', descFazenda: 'USINA',
    operacao: '901 - Abastecimento', velocidade: 0, lat: -21.1952, lon: -51.0722,
  };

  let t = 1_700_000_000_000;
  let res = tracker.processarFrota([c4608, c4609, c4610, caminhao4574], t);
  const a4608 = res.ativos.find((x) => x.numero === '4608');
  const a4609 = res.ativos.find((x) => x.numero === '4609');
  const a4610 = res.ativos.find((x) => x.numero === '4610');

  assert.equal(a4608.fase, 'na_usina');
  assert.equal(a4608.emChuva, true);
  assert.equal(a4608.tratorFrota, '');
  assert.equal(a4609.fase, 'na_usina');
  assert.ok(a4609.apontamentoUsina.rotulo.includes('Ag. Sequência'));
  assert.equal(a4609.tratorFrota, '');
  assert.equal(a4610.fase, 'posto_combustivel');
  assert.equal(a4610.postoAtual.codigo, '901');

  // 8 minutos depois, 4610 sai do posto 901 e vai carregar na Base Fundo 14 -> registra passagem no posto!
  t += 8 * 60_000;
  res = tracker.processarFrota([
    c4608, c4609,
    { ...c4610, cdFazenda: '14', descFazenda: 'Base Fundo 14', operacao: '800 - ABAST VINHACA BASE' },
  ], t);
  const a4610Depois = res.ativos.find((x) => x.numero === '4610');
  assert.equal(a4610Depois.fase, 'carregando');
  assert.equal(a4610Depois.passouPosto.codigo, '901');
  assert.equal(res.historicoPosto.length, 1);
  assert.equal(res.historicoPosto[0].numero, '4610');
});

test('ciclo completo de caminhão da Vinhaça + Trator oficial 32271 fecha ciclo e inicia o próximo', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const trator32271 = {
    id: 'TR-32271', numero: '32271', nome: '32271 - Trator T8', tipo: 'TRATOR DE PNEU',
    grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
    operacao: 'Aplicação Vinhaça Localizada', lat: -21.268, lon: -51.148,
  };
  const cam = {
    id: 'VN-4618', numero: '4618', nome: '4618 - Scania Branco Vinhaça', tipo: 'CAMINHAO TANQUE',
    grupoEquipamento: 'TRANSPORTE DE VINHAÇA', operador: 'Carlos Henrique',
  };

  let t = 1_700_000_000_000;
  tracker.processarFrota([{ ...cam, operacao: '908 - Aguardando Carregamento', cdFazenda: '14', velocidade: 0, lat: -21.201, lon: -51.080 }, trator32271], t);
  t += 4 * 60_000;
  tracker.processarFrota([{ ...cam, operacao: '800 - ABAST VINHACA BASE', cdFazenda: '14', velocidade: 0, lat: -21.201, lon: -51.080 }, trator32271], t);
  t += 19 * 60_000;
  let res = tracker.processarFrota([{ ...cam, operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', cdFazenda: '14', velocidade: 38, lat: -21.23, lon: -51.10 }, trator32271], t);
  assert.equal(res.ativos[0].fase, 'ida_carregado');
  assert.equal(Math.round(res.ativos[0].temposVivos.carregando / 60_000), 19);
  t += 22 * 60_000;
  res = tracker.processarFrota([{ ...cam, operacao: '992 - Aguard. Descarregamento', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança', velocidade: 0, lat: -21.2685, lon: -51.1482 }, trator32271], t);
  assert.equal(res.ativos[0].fase, 'aguardando_descarregamento');
  t += 6 * 60_000;
  res = tracker.processarFrota([{ ...cam, operacao: '275 - Descarregando Vinhaça', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança', velocidade: 0, lat: -21.2681, lon: -51.1481 }, trator32271], t);
  assert.equal(res.ativos[0].fase, 'descarregando');
  assert.equal(res.ativos[0].tratorFrota, '32271');
  assert.equal(res.ativos[0].fundoDestino, 'Fundo 177 — Fazenda Boa Esperança');
  t += 15 * 60_000;
  res = tracker.processarFrota([{ ...cam, operacao: '276 - Deslocamento Vazio', cdFazenda: '177', velocidade: 44, lat: -21.23, lon: -51.10 }, trator32271], t);
  assert.equal(res.ativos[0].fase, 'volta_vazio');
  t += 18 * 60_000;
  res = tracker.processarFrota([{ ...cam, operacao: '908 - Aguardando Carregamento', cdFazenda: '14', velocidade: 0, lat: -21.201, lon: -51.080 }, trator32271], t);
  assert.equal(res.fechadosAgora.length, 1);
  assert.equal(res.historico[0].tratorFrota, '32271');
  assert.equal(res.ativos[0].cicloNumero, 2);
});

test('auditoria real: maioria na Usina (Fundo 25) em Chuva + Offline Chave Geral, 4616 e 4618 parados por chuva na Roça (nunca em Transporte de Vinhaça no trajeto)', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const t = 1_765_040_000_000;

  // 3 Tratores T8 oficiais parados por chuva / offline na roça
  const tratores = [
    {
      id: 'TR-32268', numero: '32268', nome: '32268 - Trator T8', tipo: 'TRATOR DE PNEU',
      grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
      operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: 5400, lat: -21.268, lon: -51.148,
    },
    {
      id: 'TR-32270', numero: '32270', nome: '32270 - Trator T8', tipo: 'TRATOR DE PNEU',
      grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
      operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: null, tsEquipamento: t - 4800_000, lat: -21.269, lon: -51.149,
    },
    {
      id: 'TR-32271', numero: '32271', nome: '32271 - Trator T8', tipo: 'TRATOR DE PNEU',
      grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '38', descFazenda: 'Fazenda São João',
      operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: 7200, lat: -21.289, lon: -51.165,
    },
  ];

  // 6 caminhões na Usina (Fundo 25) com chuva e offline por desligamento de chave geral (incluindo 1 que veio só do stream com tsEquipamento antigo e 1 com última op 274 congelada)
  const frotaUsina = [
    { id: 'VN-4608', numero: '4608', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', descFazenda: 'USINA', operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: 7200, lat: -21.195, lon: -51.072 },
    { id: 'VN-4609', numero: '4609', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', descFazenda: 'USINA', operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: null, tsEquipamento: t - 6000_000, lat: -21.1951, lon: -51.0721 },
    { id: 'VN-4610', numero: '4610', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', descFazenda: 'USINA', operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: 8100, lat: -21.1952, lon: -51.0722 },
    { id: 'VN-4611', numero: '4611', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', descFazenda: 'USINA', operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', velocidade: 18, motor: false, atraso: 4200, lat: -21.1953, lon: -51.0723 },
    { id: 'VN-4615', numero: '4615', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', descFazenda: 'USINA', operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: 9000, lat: -21.1954, lon: -51.0724 },
    { id: 'VN-4617', numero: '4617', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', descFazenda: 'USINA', operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: 5400, lat: -21.1955, lon: -51.0725 },
  ];

  // 4618 parado por chuva na roça (Fundo 177, ao lado do T8 32268) e 4616 parado na roça SEM cdFazenda (carreador próximo ao Fundo 177) com última op 274 congelada e chave geral desligada
  const c4618 = {
    id: 'VN-4618', numero: '4618', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
    operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: 3600, lat: -21.2682, lon: -51.1482,
  };
  const c4616 = {
    id: 'VN-4616', numero: '4616', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    cdFazenda: '0', descFazenda: '', local: '',
    operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', velocidade: 12, motor: false, atraso: 3600, lat: -21.270, lon: -51.150,
  };

  const res = tracker.processarFrota([...frotaUsina, c4616, c4618, ...tratores], t);

  // Nenhum caminhão pode aparecer andando na rodovia (ida_carregado / volta_vazio) nem descarregando!
  const naRodovia = res.ativos.filter((c) => c.fase === 'ida_carregado' || c.fase === 'volta_vazio');
  const descarregando = res.ativos.filter((c) => c.fase === 'descarregando');
  assert.equal(naRodovia.length, 0, 'nenhum caminhão offline/chuva pode aparecer na rodovia');
  assert.equal(descarregando.length, 0, 'nenhum caminhão offline/chuva pode aparecer descarregando');

  // Todos os 6 caminhões da Usina ficam em na_usina + offline + sem trator
  for (const num of ['4608', '4609', '4610', '4611', '4615', '4617']) {
    const c = res.ativos.find((x) => x.numero === num);
    assert.equal(c.fase, 'na_usina', `frota ${num} deve ficar na Usina`);
    assert.equal(c.offline, true, `frota ${num} deve estar marcada como offline chave geral`);
    assert.equal(c.velocidade, 0, `frota ${num} offline deve zerar velocidade exibida`);
    assert.equal(c.tratorFrota, '', `frota ${num} na Usina não deve exibir trator`);
  }
  assert.equal(res.ativos.find((x) => x.numero === '4609').atrasoSeg, 6000);

  // 4616 e 4618 ficam exclusivamente em parado_roca (não na Usina e não na rodovia!)
  const a4616 = res.ativos.find((x) => x.numero === '4616');
  const a4618 = res.ativos.find((x) => x.numero === '4618');
  assert.equal(a4618.fase, 'parado_roca');
  assert.equal(a4618.emChuva, true);
  assert.equal(a4618.offline, true);
  assert.equal(a4616.fase, 'parado_roca');
  assert.equal(a4616.offline, true);
  assert.ok(a4616.fundoDestino.includes('177'), '4616 sem cdFazenda deve inferir proximidade do Fundo 177 via GPS');

  // Mesmo se 4616 estivesse ONLINE em 274 mas parado (vel 2 km/h drift, motor off), NUNCA entra em ida_carregado!
  const resDrift = tracker.processarFrota([
    ...frotaUsina,
    { ...c4616, operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', velocidade: 2, motor: false, atraso: 5, tsEquipamento: t - 5000 },
    c4618,
    ...tratores,
  ], t + 10_000);
  assert.equal(resDrift.ativos.find((x) => x.numero === '4616').fase, 'parado_roca');

  // Resumo dos 3 tratores T8 oficiais reconhece chuva e offline tanto por atraso quanto por tsEquipamento
  const resumoT8 = tratores.map((tr) => trackerMod.resumirTrator(tr, t));
  assert.equal(resumoT8.every((x) => x.emChuva && x.offline), true);
  assert.equal(resumoT8.find((x) => x.numero === '32270').atrasoSeg, 4800);
});

test('motorista (formatarNomeMotorista) e baias organizadas da Usina (Chuva 902 · Ag. Sequência 964 · Manutenção 986/903/938)', () => {
  assert.equal(trackerMod.formatarNomeMotorista('31004521 - CARLOS HENRIQUE DA SILVA'), 'Carlos Henrique da Silva');
  assert.equal(trackerMod.formatarNomeMotorista('31009997 - SEM OPERADOR'), '');
  assert.equal(trackerMod.formatarNomeMotorista('31009998 - PÁTIO OFICINA'), 'Pátio Oficina');

  const tracker = trackerMod.criarTracker({ persistir: false });
  const t = 1_765_050_000_000;
  const res = tracker.processarFrota([
    { id: 'VN-4608', numero: '4608', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', operacao: '902 - Chuva - HR', descFuncionario: '31001111 - PEDRO AUGUSTO', velocidade: 0, motor: false, atraso: 3600 },
    { id: 'VN-4609', numero: '4609', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', operacao: '964 - Ag. Sequenc. de Trabalho', descFuncionario: '31002222 - FABIO SOUZA', velocidade: 0, motor: false, atraso: 10 },
    { id: 'VN-4612', numero: '4612', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', operacao: '986 - Equipamento em Manutenção', descFuncionario: '31003333 - MARCELO DE OLIVEIRA', velocidade: 0, motor: false, atraso: 2400 },
    { id: 'VN-4613', numero: '4613', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', operacao: '903 - Manutenção Corretiva Op.', descFuncionario: '31009998 - PÁTIO OFICINA', velocidade: 0, motor: false, atraso: 10 },
    { id: 'VN-4614', numero: '4614', grupoEquipamento: 'TRANSPORTE DE VINHAÇA', cdFazenda: '25', operacao: '938 - Manut/Regulagem Implem.', descFuncionario: '31009997 - SEM OPERADOR', velocidade: 0, motor: false, atraso: 10 },
  ], t);

  const byNum = Object.fromEntries(res.ativos.map((c) => [c.numero, c]));
  assert.equal(byNum['4608'].fase, 'na_usina');
  assert.equal(byNum['4608'].apontamentoParada.categoriaUsina, 'chuva');
  assert.equal(byNum['4608'].operador, 'Pedro Augusto');

  assert.equal(byNum['4609'].fase, 'na_usina');
  assert.equal(byNum['4609'].apontamentoParada.categoriaUsina, 'ag_sequencia');
  assert.equal(byNum['4609'].operador, 'Fabio Souza');

  // Manutenção na Usina entra automaticamente na Oficina Mecânica (oficina_usina) sem alerta de fora da Usina
  assert.equal(byNum['4612'].fase, 'oficina_usina');
  assert.equal(byNum['4612'].emManutencao, true);
  assert.equal(byNum['4612'].alertaManutencaoForaUsina, false);
  assert.equal(byNum['4612'].operador, 'Marcelo de Oliveira');

  assert.equal(byNum['4613'].fase, 'oficina_usina');
  assert.equal(byNum['4613'].emManutencao, true);
  assert.equal(byNum['4613'].alertaManutencaoForaUsina, false);
  assert.equal(byNum['4613'].operador, 'Pátio Oficina');

  assert.equal(byNum['4614'].fase, 'oficina_usina');
  assert.equal(byNum['4614'].emManutencao, true);
  assert.equal(byNum['4614'].alertaManutencaoForaUsina, false);
  assert.equal(byNum['4614'].operador, '');
});

test('simulador 3D cobre todas as 12 fases (incl. Oficina 986, Lavador 929, Cidade Oficina Externa 948 e Alerta Manut. Fora da Usina) + motoristas em toda a frota', () => {
  const sim = trackerMod.criarSimulador();
  const inicial = sim.obterEstado();
  assert.equal(inicial.ativos.length, 14);
  assert.deepEqual(inicial.tratores.map((t) => t.numero).sort(), ['32268', '32270', '32271']);
  assert.equal(inicial.tratores.every((t) => Boolean(t.operador) && !/\bT8\b/.test(t.nome)), true);
  assert.equal(inicial.ativos.every((c) => Boolean(c.operador)), true);
  const fasesIniciais = new Set(inicial.ativos.map((c) => c.fase));
  assert.equal(fasesIniciais.size, 12, 'deve demonstrar todas as 12 fases simultaneamente');
  const usinaCats = new Set(inicial.ativos.filter((c) => c.fase === 'na_usina').map((c) => c.apontamentoParada.categoriaUsina));
  assert.deepEqual([...usinaCats].sort(), ['ag_sequencia', 'chuva']);
  assert.equal(inicial.ativos.find((c) => c.numero === '4607').fase, 'oficina_externa');
  assert.equal(inicial.ativos.find((c) => c.numero === '4607').emOficinaExterna, true);
  assert.equal(inicial.ativos.find((c) => c.numero === '4607').alertaManutencaoForaUsina, false);
  assert.equal(inicial.ativos.find((c) => c.numero === '4608').offline, true);
  assert.equal(inicial.ativos.find((c) => c.numero === '4612').fase, 'oficina_usina');
  assert.equal(inicial.ativos.find((c) => c.numero === '4613').fase, 'lavagem');
  assert.equal(inicial.ativos.find((c) => c.numero === '4614').fase, 'parado_roca');
  assert.equal(inicial.ativos.find((c) => c.numero === '4614').alertaManutencaoForaUsina, true);
  assert.equal(inicial.ativos.find((c) => c.numero === '4616').fase, 'parado_roca');
  assert.equal(inicial.ativos.find((c) => c.numero === '4616').alertaManutencaoForaUsina, false);
  assert.equal(inicial.tratores.find((t) => t.numero === '32270').emChuva, true);
  assert.ok(inicial.historicoPosto.length >= 1, 'deve demonstrar passagem registrada no posto 906');
  for (let i = 0; i < 60; i += 1) sim.avancar(60);
  const depois = sim.obterEstado();
  assert.ok(depois.historico.length >= 1, 'deve fechar ao menos 1 ciclo completo no simulador');
  assert.ok(Boolean(depois.historico[0].operador), 'ciclo fechado deve preservar nome do motorista');
});

test('17 cercas GPS oficiais da Usina Branco Peres e Base Fundo 14: sobrepõem cdFazenda vazio/desatualizado e classificam baias exatas', () => {
  assert.equal(trackerMod.CERCAS_BRANCO_PERES.length, 17);

  // Todas as 17 coordenadas exatas fornecidas devem resolver para sua respectiva zona e subTipo
  for (const cerca of trackerMod.CERCAS_BRANCO_PERES) {
    const det = trackerMod.detectarCercaBrancoPeres({ lat: cerca.lat, lon: cerca.lon });
    assert.ok(det, `cerca id ${cerca.id} (${cerca.nome}) deve ser detectada`);
    assert.equal(det.zona, cerca.zona, `cerca id ${cerca.id} deve resolver zona=${cerca.zona}`);
    assert.equal(det.subTipo, cerca.subTipo, `cerca id ${cerca.id} deve resolver subTipo=${cerca.subTipo}`);
    assert.equal(det.exata, true, `cerca id ${cerca.id} deve marcar exata=true no centro`);
  }

  // Coordenada fora da Usina e fora da Base 14 (Roça Fundo 177 ~7,5 km ao sul) não dispara cerca
  assert.equal(trackerMod.detectarCercaBrancoPeres({ lat: -21.548, lon: -51.098 }), null);

  const tracker = trackerMod.criarTracker({ persistir: false });
  const t = 1_765_060_000_000;

  const res = tracker.processarFrota([
    // 4608: no Pátio Usina (id 3) com cdFazenda='0' (vazio) e Chuva (902) + offline -> DEVE ir para Usina / Chuva!
    {
      id: 'VN-4608', numero: '4608', grupoEquipamento: 'TRANSP. VINHAÇA',
      cdFazenda: '0', operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: 7200,
      vlLatitude: -21.49173, vlLongitude: -51.031419, descFuncionario: '31001111 - PEDRO AUGUSTO',
    },
    // 4609: no Pátio Usina (id 8) com cdFazenda STALE '177' (última roça) e op antiga '274' + offline -> DEVE ir para Usina!
    {
      id: 'VN-4609', numero: '4609', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
      operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', velocidade: 0, motor: false, atraso: 5400,
      lat: -21.49254, lon: -51.03133,
    },
    // 4610: no Pátio Usina (id 11) com cdFazenda STALE '14' (Base 14) e op '908' online parado -> GPS Usina prevalece -> NA_USINA!
    {
      id: 'VN-4610', numero: '4610', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '14', operacao: '908 - AGUARD CARREG.', velocidade: 0, motor: false, atraso: 5,
      lat: -21.490553, lon: -51.031211,
    },
    // 4612: dentro da cerca Oficina/Manutenção 1 (id 1, 986) sem operação explícita -> DEVE entrar na Oficina Mecânica (oficina_usina)!
    {
      id: 'VN-4612', numero: '4612', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '0', operacao: '953 - SEM APONTAMENTO', velocidade: 0, motor: false, atraso: 10,
      lat: -21.4911634, lon: -51.0290857,
    },
    // 4613: dentro da cerca Lavagem (id 10, 929) -> DEVE entrar no Lavador (lavagem)!
    {
      id: 'VN-4613', numero: '4613', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '0', operacao: '', velocidade: 0, motor: false, atraso: 10,
      lat: -21.49132, lon: -51.02983,
    },
    // 4614: dentro da cerca Posto (id 2, 901 ABASTECI LUBRI) online -> POSTO_COMBUSTIVEL!
    {
      id: 'VN-4614', numero: '4614', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '0', operacao: 'ABASTECI LUBRI', velocidade: 0, motor: false, atraso: 5,
      lat: -21.4910096, lon: -51.0298989,
    },
    // 4615: na Base Fundo 14 (id 0, 800 CARREG.VINHACA) mesmo sem cdFazenda -> CARREGANDO!
    {
      id: 'VN-4615', numero: '4615', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '0', operacao: 'CARREG.VINHACA', velocidade: 0, motor: false, atraso: 5,
      lat: -21.4806231, lon: -51.0311769,
    },
    // 4617: na Base Fundo 14 Aguarde (id 6, 908 AGUARD CARREG.) -> AGUARDANDO_CARREGAMENTO!
    {
      id: 'VN-4617', numero: '4617', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '0', operacao: 'AGUARD CARREG.', velocidade: 0, motor: false, atraso: 5,
      lat: -21.48085, lon: -51.030309,
    },
    // 4616: parado por chuva na Roça (fora das cercas da Usina e Base 14) -> PARADO_ROCA!
    {
      id: 'VN-4616', numero: '4616', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
      operacao: '902 - Chuva - HR', velocidade: 0, motor: false, atraso: 3600,
      lat: -21.548, lon: -51.098,
    },
  ], t);

  const byNum = Object.fromEntries(res.ativos.map((c) => [c.numero, c]));
  assert.equal(byNum['4608'].fase, 'na_usina');
  assert.equal(byNum['4608'].apontamentoParada.categoriaUsina, 'chuva');
  assert.ok(byNum['4608'].localAtual.includes('Usina'));

  assert.equal(byNum['4609'].fase, 'na_usina', 'cerca GPS Usina deve sobrepor cdFazenda stale 177');
  assert.equal(byNum['4609'].offline, true);
  assert.ok(byNum['4609'].localAtual.includes('Usina'), 'localAtual na Usina não deve mostrar Fundo 177 antigo');

  assert.equal(byNum['4610'].fase, 'na_usina', 'cerca GPS Usina deve sobrepor cdFazenda stale 14');
  assert.equal(byNum['4612'].fase, 'oficina_usina', 'cerca 986 Oficina deve rotear automaticamente para Oficina Mecânica');
  assert.equal(byNum['4612'].alertaManutencaoForaUsina, false);
  assert.equal(byNum['4613'].fase, 'lavagem', 'cerca 929 Lavagem deve rotear automaticamente para o Lavador');
  assert.equal(byNum['4613'].emLavagem, true);

  assert.equal(byNum['4614'].fase, 'posto_combustivel');
  assert.equal(byNum['4614'].postoAtual.codigo, '901');

  assert.equal(byNum['4615'].fase, 'carregando');
  assert.equal(byNum['4617'].fase, 'aguardando_carregamento');
  assert.equal(byNum['4616'].fase, 'parado_roca');
  assert.equal(byNum['4616'].alertaManutencaoForaUsina, false);
});

test('Lavagem (929) entra no Lavador + registra histórico; Manutenção na Usina entra na Oficina; Manutenção FORA DA USINA dispara alerta acima da frota (caminhões e T8)', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  let t = 1_765_070_000_000;

  const camLav = {
    id: 'VN-4613', numero: '4613', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    cdFazenda: '25', operacao: '929 - LAVAGEM', velocidade: 0, motor: false, atraso: 10,
    descFuncionario: '31004444 - THIAGO RIBEIRO',
  };
  const camOficinaOff = {
    id: 'VN-4612', numero: '4612', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    cdFazenda: '25', operacao: '986 - EQUIP MANUT', velocidade: 0, motor: false, atraso: 5400,
    descFuncionario: '31009998 - PÁTIO OFICINA',
  };
  const camManutRoca = {
    id: 'VN-4614', numero: '4614', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
    operacao: '986 - EQUIP MANUT', velocidade: 0, motor: false, atraso: 30,
    lat: -21.548, lon: -51.098, descFuncionario: '31005555 - SERGIO NOGUEIRA',
  };
  const camManutBase14 = {
    id: 'VN-4615', numero: '4615', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    cdFazenda: '14', descFazenda: 'Base Fundo 14',
    operacao: '903 - Manutenção Corretiva Op.', velocidade: 0, motor: false, atraso: 15,
    lat: -21.48085, lon: -51.030309, descFuncionario: '31006666 - CARLOS HENRIQUE',
  };
  const t8ManutRoca = {
    id: 'TR-32268', numero: '32268', tipo: 'TRATOR DE PNEU',
    cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
    operacao: '986 - EQUIP MANUT', velocidade: 0, motor: false, atraso: 20,
    lat: -21.5485, lon: -51.0985, descFuncionario: '31007777 - JOAO BATISTA',
  };
  const t8ManutUsina = {
    id: 'TR-32271', numero: '32271', tipo: 'TRATOR DE PNEU',
    cdFazenda: '25', descFazenda: 'USINA',
    operacao: '986 - EQUIP MANUT', velocidade: 0, motor: false, atraso: 20,
    lat: -21.4911634, lon: -51.0290857, descFuncionario: '31008888 - PAULO SERGIO',
  };

  let res = tracker.processarFrota([camLav, camOficinaOff, camManutRoca, camManutBase14, t8ManutRoca, t8ManutUsina], t);
  let byNum = Object.fromEntries(res.ativos.map((c) => [c.numero, c]));

  // 4613 apontou 929 -> entra automaticamente no Lavador
  assert.equal(byNum['4613'].fase, 'lavagem');
  assert.equal(byNum['4613'].emLavagem, true);
  assert.equal(byNum['4613'].alertaManutencaoForaUsina, false);

  // 4612 apontou 986 na Usina (mesmo offline chave geral) -> entra na Oficina Mecânica sem alerta externo
  assert.equal(byNum['4612'].fase, 'oficina_usina');
  assert.equal(byNum['4612'].offline, true);
  assert.equal(byNum['4612'].alertaManutencaoForaUsina, false);

  // 4614 apontou 986 na Roça (Fundo 177) -> NÃO entra na Oficina da Usina e sobe alertaManutencaoForaUsina!
  assert.equal(byNum['4614'].fase, 'parado_roca');
  assert.equal(byNum['4614'].emManutencao, true);
  assert.equal(byNum['4614'].alertaManutencaoForaUsina, true);
  assert.ok(byNum['4614'].alertaManutencaoLocal.includes('177'));

  // 4615 apontou 903 na Base Fundo 14 (fora da Usina) -> permanece na Base 14 com alertaManutencaoForaUsina!
  assert.equal(byNum['4615'].fase, 'aguardando_carregamento');
  assert.equal(byNum['4615'].emManutencao, true);
  assert.equal(byNum['4615'].alertaManutencaoForaUsina, true);

  // Trator T8 32268 em manutenção na roça -> alertaManutencaoForaUsina=true; T8 32271 na Usina -> false
  const r32268 = trackerMod.resumirTrator(t8ManutRoca, t);
  const r32271 = trackerMod.resumirTrator(t8ManutUsina, t);
  assert.equal(r32268.emManutencao, true);
  assert.equal(r32268.alertaManutencaoForaUsina, true);
  assert.equal(r32271.emManutencao, true);
  assert.equal(r32271.alertaManutencaoForaUsina, false);

  // 12 min depois, 4613 termina lavagem e vai carregar na Base 14 -> registra passagem no historicoLavador!
  t += 12 * 60_000;
  res = tracker.processarFrota([
    { ...camLav, cdFazenda: '14', operacao: '800 - CARREG.VINHACA', lat: -21.4806231, lon: -51.0311769 },
    camOficinaOff, camManutRoca, camManutBase14,
  ], t);
  byNum = Object.fromEntries(res.ativos.map((c) => [c.numero, c]));
  assert.equal(byNum['4613'].fase, 'carregando');
  assert.ok(byNum['4613'].passouLavador);
  assert.equal(res.historicoLavador.length, 1);
  assert.equal(res.historicoLavador[0].numero, '4613');
});

test('Manutenção Oficina de Terceiro (948) roteia automaticamente para Cidade · Oficina Externa (caminhões e tratores, online ou offline) sem confundir com alerta na roça', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const t = 1_765_080_000_000;

  const cam948Online = {
    id: 'VN-4607', numero: '4607', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    cdFazenda: '0', operacao: '948 - Manut. Oficina Terceiro - HR', velocidade: 0, motor: false, atraso: 15,
    lat: -21.682, lon: -51.072, descFuncionario: '31009001 - ANDERSON OLIVEIRA',
  };
  const camTercOffline = {
    id: 'VN-4621', numero: '4621', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    cdFazenda: '25', operacao: 'Manutenção Oficina de Terceiro', velocidade: 0, motor: false, atraso: 7200,
    descFuncionario: '31009998 - PÁTIO OFICINA',
  };
  const trator948 = {
    id: 'TR-32270', numero: '32270', tipo: 'TRATOR DE PNEU',
    cdFazenda: '0', operacao: '948 - Manut. Oficina Terceiro - HR', velocidade: 0, motor: false, atraso: 1200,
    lat: -21.681, lon: -51.071, descFuncionario: '31009002 - EDSON PEREIRA',
  };

  const res = tracker.processarFrota([cam948Online, camTercOffline, trator948], t);
  const byNum = Object.fromEntries(res.ativos.map((c) => [c.numero, c]));

  assert.equal(byNum['4607'].fase, 'oficina_externa');
  assert.equal(byNum['4607'].emOficinaExterna, true);
  assert.equal(byNum['4607'].alertaManutencaoForaUsina, false);
  assert.ok(byNum['4607'].localAtual.includes('Cidade'));

  assert.equal(byNum['4621'].fase, 'oficina_externa');
  assert.equal(byNum['4621'].offline, true);
  assert.equal(byNum['4621'].emOficinaExterna, true);
  assert.equal(byNum['4621'].alertaManutencaoForaUsina, false);

  const rTr = trackerMod.resumirTrator(trator948, t);
  assert.equal(rTr.nome, 'Trator 32270');
  assert.equal(rTr.emOficinaExterna, true);
  assert.equal(rTr.alertaManutencaoForaUsina, false);
  assert.ok(rTr.local.includes('Cidade'));
});

test('detecção de retorno em 274 via vetor GPS (contração >= 0,75 km) + ETA + rumo cardeal + fechamento de ciclo sem 275', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const baseCam = {
    id: 'VN-4620', numero: '4620', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    descFuncionario: '31001234 - RAFAEL MENDES', motor: true, atraso: 5,
  };
  let t = 1_765_090_000_000;

  // 1. Carregando na Base 14 (-21.4806, -51.0312)
  tracker.processarFrota([{
    ...baseCam, cdFazenda: '14', operacao: '800 - CARREG.VINHACA', velocidade: 0,
    lat: -21.4806231, lon: -51.0311769,
  }], t);

  // 2. Sai em 274 indo para o sul (5 km da Base 14) -> ida_carregado
  t += 12 * 60_000;
  let res = tracker.processarFrota([{
    ...baseCam, cdFazenda: '177', operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', velocidade: 38,
    lat: -21.5256, lon: -51.0312,
  }], t);
  assert.equal(res.ativos[0].fase, 'ida_carregado');
  assert.equal(res.ativos[0].rumoCardeal, 'S');
  assert.ok(res.ativos[0].etaMin >= 1);

  // 3. Mesmo sem apontar 275, motorista inicia retorno para a Base 14 ainda em 274 (contrai ~2,2 km rumo ao Norte)
  t += 10 * 60_000;
  res = tracker.processarFrota([{
    ...baseCam, cdFazenda: '177', operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', velocidade: 40,
    lat: -21.5056, lon: -51.0312,
  }], t);
  assert.equal(res.ativos[0].fase, 'volta_vazio', 'contração >= 0,75 km após atingir >= 2,5 km deve detectar retorno');
  assert.equal(res.ativos[0].rumoCardeal, 'N');
  assert.ok(res.ativos[0].etaMin >= 1);

  // 4. Chega na Base 14 -> fecha ciclo 1 e reseta distanciaMaxBaseKm ao iniciar próximo carregamento
  t += 8 * 60_000;
  res = tracker.processarFrota([{
    ...baseCam, cdFazenda: '14', operacao: '800 - CARREG.VINHACA', velocidade: 0,
    lat: -21.4806231, lon: -51.0311769,
  }], t);
  assert.equal(res.fechadosAgora.length, 1);
  assert.equal(res.ativos[0].fase, 'carregando');
  assert.equal(res.ativos[0].cicloNumero, 2);
});

test('histerese de 180s em trânsito: parada curta com motor ligado mantém ida_carregado e após 180s migra para parado_roca', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const baseCam = {
    id: 'VN-4622', numero: '4622', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    cdFazenda: '177', operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA',
    lat: -21.5256, lon: -51.0312, atraso: 5,
  };
  let t = 1_765_100_000_000;

  // Em movimento na rodovia
  let res = tracker.processarFrota([{ ...baseCam, velocidade: 36, motor: true }], t);
  assert.equal(res.ativos[0].fase, 'ida_carregado');
  assert.equal(res.ativos[0].paradaCurtaTransito, false);

  // Para 45s em cruzamento/porteira com motor ligado -> mantém ida_carregado com paradaCurtaTransito=true
  t += 45_000;
  res = tracker.processarFrota([{ ...baseCam, velocidade: 0, motor: true }], t);
  assert.equal(res.ativos[0].fase, 'ida_carregado');
  assert.equal(res.ativos[0].paradaCurtaTransito, true);

  // Continua parado por +200s (total 245s > 180s) -> migra para parado_roca
  t += 200_000;
  res = tracker.processarFrota([{ ...baseCam, velocidade: 0, motor: true }], t);
  assert.equal(res.ativos[0].fase, 'parado_roca');
  assert.equal(res.ativos[0].paradaCurtaTransito, false);
});

test('limites SGPA oficiais (44 km/h rodovia, 23 km/h Usina, 40 min Lavagem 929) e hidratação inicial via operacaoDuracaoMs', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const t = 1_765_110_000_000;

  const res = tracker.processarFrota([
    // 4625 na rodovia a 48 km/h -> alertaVelocidade true (limite 44 km/h)
    {
      id: 'VN-4625', numero: '4625', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '177', operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA',
      velocidade: 48, motor: true, atraso: 4, lat: -21.5256, lon: -51.0312,
    },
    // 4626 na Usina a 26 km/h -> alertaVelocidade true (limite 23 km/h)
    {
      id: 'VN-4626', numero: '4626', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '25', operacao: '995 - PATIO USINA',
      velocidade: 26, motor: true, atraso: 4, lat: -21.49173, lon: -51.031419,
    },
    // 4627 no Lavador 929 já há 45 min via operacaoDuracaoMs -> alertaLavagem true
    {
      id: 'VN-4627', numero: '4627', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
      cdFazenda: '25', operacao: '929 - LAVAGEM', operacaoDuracaoMs: 45 * 60_000,
      velocidade: 0, motor: false, atraso: 5, lat: -21.49132, lon: -51.02983,
    },
  ], t);

  const byNum = Object.fromEntries(res.ativos.map((c) => [c.numero, c]));
  assert.equal(byNum['4625'].alertaVelocidade, true);
  assert.equal(byNum['4625'].limiteVelocidadeKmh, 44);
  assert.equal(byNum['4626'].alertaVelocidade, true);
  assert.equal(byNum['4626'].limiteVelocidadeKmh, 23);
  assert.equal(byNum['4627'].fase, 'lavagem');
  assert.equal(byNum['4627'].alertaLavagem, true);
  assert.ok(byNum['4627'].temposVivos.lavagem >= 45 * 60_000);
});

test('ciclo fechado registra TODAS as paradas (abastecimento, manutenção, checklist, refeição) e desconta do ciclo líquido', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const trator = {
    id: 'TR-32268', numero: '32268', tipo: 'TRATOR DE PNEU',
    cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
    operacao: 'Aplicação Vinhaça Localizada', lat: -21.548, lon: -51.098,
  };
  const baseCam = {
    id: 'VN-4630', numero: '4630', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    descFuncionario: '31007788 - LUCAS FERREIRA', atraso: 5,
  };
  let t = 1_765_120_000_000;

  // 1. Parada 1: Abastecimento (901) por 8 min
  tracker.processarFrota([{ ...baseCam, cdFazenda: '25', operacao: '901 - Abastecimento', velocidade: 0, motor: false, lat: -21.4910096, lon: -51.0298989 }, trator], t);
  t += 8 * 60_000;
  // 2. Parada 2: Checklist (963) na Usina por 6 min
  tracker.processarFrota([{ ...baseCam, cdFazenda: '25', operacao: '963 - Checklist', velocidade: 0, motor: false, lat: -21.49173, lon: -51.031419 }, trator], t);
  t += 6 * 60_000;
  // 3. Carregamento Base 14 por 15 min (produtivo)
  tracker.processarFrota([{ ...baseCam, cdFazenda: '14', operacao: '800 - CARREG.VINHACA', velocidade: 0, motor: true, lat: -21.4806231, lon: -51.0311769 }, trator], t);
  t += 15 * 60_000;
  // 4. Ida carregado por 20 min (produtivo)
  tracker.processarFrota([{ ...baseCam, cdFazenda: '177', operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', velocidade: 38, motor: true, lat: -21.525, lon: -51.065 }, trator], t);
  t += 20 * 60_000;
  // 5. Parada 3: Manutenção (986) na Roça por 22 min
  tracker.processarFrota([{ ...baseCam, cdFazenda: '177', operacao: '986 - EQUIP MANUT', velocidade: 0, motor: false, lat: -21.548, lon: -51.098 }, trator], t);
  t += 22 * 60_000;
  // 6. Parada 4: Refeição (900) na Roça por 30 min
  tracker.processarFrota([{ ...baseCam, cdFazenda: '177', operacao: '900 - Refeição', velocidade: 0, motor: false, lat: -21.548, lon: -51.098 }, trator], t);
  t += 30 * 60_000;
  // 7. Descarregando por 12 min (produtivo)
  tracker.processarFrota([{ ...baseCam, cdFazenda: '177', operacao: '275 - Descarregando Vinhaça', velocidade: 0, motor: true, lat: -21.548, lon: -51.098 }, trator], t);
  t += 12 * 60_000;
  // 8. Volta vazio por 18 min (produtivo)
  tracker.processarFrota([{ ...baseCam, cdFazenda: '177', operacao: '276 - Deslocamento Vazio', velocidade: 40, motor: true, lat: -21.510, lon: -51.050 }, trator], t);
  t += 18 * 60_000;
  // 9. Retorna à Base 14 -> fecha o ciclo!
  const res = tracker.processarFrota([{ ...baseCam, cdFazenda: '14', operacao: '908 - AGUARD CARREG.', velocidade: 0, motor: true, lat: -21.48085, lon: -51.030309 }, trator], t);

  assert.equal(res.fechadosAgora.length, 1);
  const fechado = res.fechadosAgora[0];
  // Produtivo = 15 + 20 + 12 + 18 = 65 min; Paradas = 8 + 6 + 22 + 30 = 66 min; Bruto = 131 min
  assert.equal(Math.round(fechado.totalParadasMs / 60_000), 66);
  assert.equal(Math.round(fechado.totalLiquidoMs / 60_000), 65);
  assert.equal(fechado.totalMs, fechado.totalLiquidoMs, 'totalMs do ciclo fechado deve descontar todas as paradas');
  assert.equal(Math.round(fechado.totalBrutoMs / 60_000), 131);
  const tipos = new Set(fechado.paradas.map((p) => p.tipo));
  assert.ok(tipos.has('abastecimento'), 'deve registrar parada de abastecimento');
  assert.ok(tipos.has('checklist'), 'deve registrar parada de checklist');
  assert.ok(tipos.has('manutencao'), 'deve registrar parada de manutenção');
  assert.ok(tipos.has('refeicao'), 'deve registrar parada de refeição');
});

test('telemetria avançada do Cockpit 3D expõe RPM, estado de motor e coordenadas GPS em caminhões e tratores', () => {
  const trAtivo = trackerMod.resumirTrator({
    id: 'TR-32268',
    numero: '32268',
    operador: '1044 - JOÃO BATISTA',
    cdFazenda: '177',
    descFazenda: 'Fazenda Boa Esperança',
    operacao: 'Aplicação Vinhaça Localizada',
    velocidade: 7,
    vlParametro4: 1790,
    motor: true,
    lat: -21.548,
    lon: -51.098,
    atraso: 4,
  }, Date.now());
  assert.equal(trAtivo.rpm, 1790);
  assert.equal(trAtivo.velocidade, 7);
  assert.equal(trAtivo.motor, true);
  assert.deepEqual(trAtivo.pos, { lat: -21.548, lon: -51.098 });

  const sim = trackerMod.criarSimulador();
  const est = sim.obterEstado();
  const emIda = est.ativos.find((c) => c.fase === trackerMod.FASES.IDA_CARREGADO);
  const emDesc = est.ativos.find((c) => c.fase === trackerMod.FASES.DESCARREGANDO);
  const tr32268 = est.tratores.find((t) => t.numero === '32268');
  assert.ok(emIda && emIda.rpm >= 1400, 'Scania em cruzeiro carregado deve expor RPM realista');
  assert.ok(emDesc && emDesc.rpm >= 1100, 'Scania em descarga PTO deve expor RPM da tomada de força');
  assert.ok(tr32268 && tr32268.rpm >= 1700 && tr32268.pos, 'Trator T8 simulado deve expor RPM e posição GPS');
});

test('turnos operacionais T1/T2/T3 (America/Sao_Paulo) mantêm T3 contínuo através da meia-noite', () => {
  const t1 = trackerMod.obterTurnoVinhaca(Date.parse('2026-12-14T10:30:00-03:00'));
  const t2 = trackerMod.obterTurnoVinhaca(Date.parse('2026-12-14T18:45:00-03:00'));
  const t3Antes = trackerMod.obterTurnoVinhaca(Date.parse('2026-12-14T23:30:00-03:00'));
  const t3Depois = trackerMod.obterTurnoVinhaca(Date.parse('2026-12-15T02:15:00-03:00'));
  assert.equal(t1.chave, '2026-12-14|T1');
  assert.equal(t2.chave, '2026-12-14|T2');
  assert.equal(t3Antes.chave, '2026-12-14|T3');
  assert.equal(t3Depois.chave, '2026-12-14|T3', '02:15 BRT pertence ao mesmo dia operacional 2026-12-14|T3');
});

test('parada operacional na Base 14 (manut. 986) desconta do ciclo líquido sem inflar ag_carreg e registra fundo + passos cronológicos', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const t0 = Date.parse('2026-12-14T08:00:00-03:00');
  const cam = (extra) => Object.assign({
    id: 'VN-4610',
    numero: '4610',
    nome: '4610 - Scania Vinhaça',
    grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    operador: 'Marcos Oliveira',
    velocidade: 0,
    motor: true,
    atraso: 5,
  }, extra);
  const tr = {
    id: 'TR-32270', numero: '32270', nome: 'Trator 32270',
    grupoEquipamento: 'APLICAÇÃO DE VINHAÇA', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança',
    operacao: 'Aplicação Vinhaça', velocidade: 7, motor: true, lat: -21.548, lon: -51.098, atraso: 5,
  };

  // 1) Aguardando carregamento 5 min na Base 14
  tracker.processarFrota([cam({ operacao: '908 - AGUARD CARREG.', cdFazenda: '14', lat: -21.48085, lon: -51.030309 }), tr], t0);
  // 2) Quebra na Base 14 (986) por 15 min — fase permanece aguardando_carregamento mas desconta como parada!
  tracker.processarFrota([cam({ operacao: '986 - EQUIP MANUT', cdFazenda: '14', lat: -21.48085, lon: -51.030309, motor: false }), tr], t0 + 5 * 60_000);
  // 3) Carrega na Base 14 por 10 min
  tracker.processarFrota([cam({ operacao: '800 - CARREG.VINHACA', cdFazenda: '14', lat: -21.4806231, lon: -51.0311769 }), tr], t0 + 20 * 60_000);
  // 4) Ida carregado 12 min
  tracker.processarFrota([cam({ operacao: '274 - TRANSPORTE DE VINHACA', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança', velocidade: 36, lat: -21.52, lon: -51.07 }), tr], t0 + 30 * 60_000);
  // 5) Parada por chuva 10 min no Fundo 177 (Roça)
  tracker.processarFrota([cam({ operacao: '902 - Chuva - HR', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança', velocidade: 0, motor: false, lat: -21.548, lon: -51.098 }), tr], t0 + 42 * 60_000);
  // 6) Descarregando 15 min no Fundo 177
  tracker.processarFrota([cam({ operacao: '275 - Descarregando Vinhaça', cdFazenda: '177', descFazenda: 'Fazenda Boa Esperança', velocidade: 0, lat: -21.548, lon: -51.098 }), tr], t0 + 52 * 60_000);
  // 7) Volta vazio 10 min
  tracker.processarFrota([cam({ operacao: '276 - Deslocamento Vazio', cdFazenda: '177', velocidade: 42, lat: -21.51, lon: -51.06 }), tr], t0 + 67 * 60_000);
  // 8) Retorna à Base 14 -> fecha ciclo!
  const res = tracker.processarFrota([cam({ operacao: '908 - AGUARD CARREG.', cdFazenda: '14', lat: -21.48085, lon: -51.030309 }), tr], t0 + 77 * 60_000);

  assert.equal(res.fechadosAgora.length, 1);
  const f = res.fechadosAgora[0];
  // Produtivo: 5 (agCarreg) + 10 (carreg) + 12 (ida) + 15 (desc) + 10 (volta) = 52 min
  // Paradas: 15 (manut Base 14) + 10 (chuva Fundo 177) = 25 min
  // Bruto: 77 min
  assert.equal(Math.round(f.tempos.aguardando_carregamento / 60_000), 5, 'parada 986 na Base 14 não pode inflar aguardando_carregamento');
  assert.equal(Math.round(f.totalLiquidoMs / 60_000), 52, 'ciclo líquido deve descontar 15m Base 14 + 10m Fundo 177');
  assert.equal(Math.round(f.totalParadasMs / 60_000), 25);
  assert.equal(Math.round(f.totalBrutoMs / 60_000), 77);
  assert.equal(f.totalMs, f.totalLiquidoMs);
  const parBase = f.paradas.find((p) => p.tipo === 'manutencao');
  const parChuva = f.paradas.find((p) => p.tipo === 'chuva');
  assert.ok(parBase && /Base Fundo 14|Fundo 14/i.test(parBase.fundoRotulo), 'parada Base 14 deve trazer fundoRotulo');
  assert.ok(parChuva && /177/.test(parChuva.fundoRotulo), 'parada na Roça deve trazer Fundo 177');
  assert.ok(f.passos.length >= 6, 'deve gravar passos cronológicos de cada etapa');

  // Relatório de supervisão e lote DB
  const rel = tracker.gerarRelatorioSupervisao({ incluirPassos: true });
  assert.equal(rel.kpisGerais.ciclosFechados, 1);
  assert.equal(Math.round(rel.kpisGerais.mediaLiquidaMs / 60_000), 52);
  assert.equal(rel.mediasPorTurno.length, 3);
  assert.ok(rel.paradasPorFundo.some((pf) => /177/.test(pf.fundoRotulo)));
  const lote = tracker.extrairLoteBanco();
  assert.ok(lote.ciclos.length >= 1 && lote.passos.length >= 1, 'lote DB deve conter ciclos e passos dirty');
  tracker.marcarLoteSincronizado(lote);
});

test('virada de turno T1 -> T2 registra viagem incompleta no T1, guarda relógio monotônico e hidrata do banco', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const t1Fim = Date.parse('2026-12-14T14:40:00-03:00');
  const t2Ini = Date.parse('2026-12-14T15:05:00-03:00');
  const cam = (extra) => Object.assign({
    id: 'VN-4611', numero: '4611', nome: '4611 - Scania Vinhaça',
    grupoEquipamento: 'TRANSPORTE DE VINHAÇA', operador: 'Diego Almeida',
    velocidade: 0, motor: true, atraso: 5,
  }, extra);

  tracker.processarFrota([cam({ operacao: '800 - CARREG.VINHACA', cdFazenda: '14', lat: -21.4806231, lon: -51.0311769 })], t1Fim);
  tracker.processarFrota([cam({ operacao: '274 - TRANSPORTE DE VINHACA', cdFazenda: '42', velocidade: 38, lat: -21.52, lon: -51.07 })], t1Fim + 15 * 60_000);
  // Pacote antigo fora de ordem deve ser ignorado pelo guarda monotônico
  tracker.processarFrota([cam({ operacao: '902 - Chuva - HR', cdFazenda: '25', velocidade: 0 })], t1Fim + 5 * 60_000);
  // Virada de turno para T2 (15:05 BRT)
  tracker.processarFrota([cam({ operacao: '274 - TRANSPORTE DE VINHACA', cdFazenda: '42', velocidade: 38, lat: -21.54, lon: -51.09 })], t2Ini);

  const incs = tracker.obterIncompletos({ incluirAtivos: false });
  assert.equal(incs.length, 1, 'virada de turno com progresso produtivo deve registrar 1 viagem incompleta no T1');
  assert.equal(incs[0].turnoCodigo, 'T1');
  assert.equal(incs[0].motivoIncompleto, 'virada_turno');

  // Hidratação do banco não perde estado local
  const hidratou = tracker.hidratarDoBanco({
    fechados: [{
      cicloChave: '4608:20261214T0900', frota: '4608', motorista: 'Pedro Augusto',
      dataOperacional: '2026-12-14', turnoCodigo: 'T1', turnoChave: '2026-12-14|T1',
      status: 'fechado', iniciadoEm: t1Fim - 4 * 3600_000, encerradoEm: t1Fim - 3 * 3600_000,
      totalLiquidoMs: 55 * 60_000, totalParadasMs: 5 * 60_000, totalBrutoMs: 60 * 60_000, paradas: [],
    }],
  });
  assert.equal(hidratou, true);
  assert.equal(tracker.obterHistorico().some((h) => h.cicloChave === '4608:20261214T0900'), true);
});


