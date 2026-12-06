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

test('simulador 3D cobre todas as 8 fases (Usina Chuva/AgSeq + Posto 901/906 + Base 14 + Rodovia + Roça c/ 3 T8 oficiais)', () => {
  const sim = trackerMod.criarSimulador();
  const inicial = sim.obterEstado();
  assert.equal(inicial.ativos.length, 9);
  assert.deepEqual(inicial.tratores.map((t) => t.numero).sort(), ['32268', '32270', '32271']);
  const fasesIniciais = new Set(inicial.ativos.map((c) => c.fase));
  assert.equal(fasesIniciais.size, 8, 'deve demonstrar todas as 8 fases simultaneamente');
  assert.ok(inicial.historicoPosto.length >= 1, 'deve demonstrar passagem registrada no posto 906');
  for (let i = 0; i < 60; i += 1) sim.avancar(60);
  const depois = sim.obterEstado();
  assert.ok(depois.historico.length >= 1, 'deve fechar ao menos 1 ciclo completo no simulador');
});
