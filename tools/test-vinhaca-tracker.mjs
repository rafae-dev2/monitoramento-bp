import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const trackerMod = require('../public/vinhaca-tracker.js');

test('filtragem estrita de grupos: aceita apenas Transporte de Vinhaça e Tratores Aplicadores de Vinhaça (bloqueia bombeiro TPL e outros grupos)', () => {
  // Caminhões válidos (Grupo Transporte de Vinhaça)
  assert.equal(trackerMod.ehCaminhaoVinhaca({
    numero: '4412', nome: '4412 - Scania R540', tipo: 'CAMINHAO TANQUE', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
  }), true);
  assert.equal(trackerMod.ehCaminhaoVinhaca({
    numero: '4415', nome: '4415 - Caminhão Vinhaça', tipo: 'CAMINHAO APOIO', grupoEquipamento: 'CAMINHÕES VINHAÇA',
  }), true);

  // Caminhões de outros grupos NÃO podem entrar no Transporte de Vinhaça
  assert.equal(trackerMod.ehCaminhaoVinhaca({
    numero: '4426', nome: '4426 - Caminhão Canavieiro', tipo: 'CAMINHAO CANAVIEIRO', grupoEquipamento: 'CAMINHÕES CANAVIEIROS',
  }), false);
  assert.equal(trackerMod.ehCaminhaoVinhaca({
    numero: '9915', nome: '9915 - Caminhão Bombeiro', tipo: 'TRATOR DE PNEU LEVE', grupoEquipamento: 'CAMINHÕES BOMBEIROS',
  }), false);
  assert.equal(trackerMod.ehCaminhaoVinhaca({
    numero: '7710', nome: '7710 - Caminhão Pipa', tipo: 'CAMINHAO TANQUE', grupoEquipamento: 'CAMINHÕES PIPA / APOIO',
  }), false);
  assert.equal(trackerMod.ehCaminhaoVinhaca({
    numero: '5510', nome: '5510 - Caminhão Comboio', tipo: 'CAMINHAO COMBOIO', grupoEquipamento: 'CAMINHÕES COMBOIO',
  }), false);

  // Tratores aplicadores de Vinhaça válidos
  assert.equal(trackerMod.ehTratorVinhaca({
    numero: '32270', nome: '32270 - Trator T8', tipo: 'TRATOR DE PNEU LEVE', grupoEquipamento: 'APLICAÇÃO DE VINHAÇA',
  }), true);
  assert.equal(trackerMod.ehTratorVinhaca({
    numero: '32268', nome: '32268 - Trator Vinhaça', tipo: 'TRATOR DE PNEU', grupoEquipamento: 'VINHAÇA LOCALIZADA',
  }), true);

  // Caminhão bombeiro cadastrado como TPL / TRATOR DE PNEU LEVE NUNCA pode entrar como trator aplicador!
  assert.equal(trackerMod.ehTratorVinhaca({
    numero: '9915', nome: '9915 - Bombeiro 01', tipo: 'TRATOR DE PNEU LEVE', grupoEquipamento: 'CAMINHÕES BOMBEIROS',
    operacao: 'Aplicação de Vinhaça',
  }), false);
  assert.equal(trackerMod.ehTratorVinhaca({
    numero: '9918', nome: '9918 - Caminhão Bombeiro', tipo: 'TPL', grupoEquipamento: 'BOMBEIRO',
  }), false);

  // Outros tratores (plantio, preparo, soja, colheita) NÃO podem entrar como aplicador de vinhaça
  assert.equal(trackerMod.ehTratorVinhaca({
    numero: '3100', nome: '3100 - Trator Plantio', tipo: 'TRATOR DE PNEU LEVE', grupoEquipamento: 'PLANTIO DE SOJA',
    operacao: 'Plantio Mecânico',
  }), false);
  assert.equal(trackerMod.ehTratorVinhaca({
    numero: '4412', nome: '4412 - Scania Vinhaça', tipo: 'CAMINHAO TANQUE', grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
  }), false);
});

test('ciclo completo de caminhão da Vinhaça (Base Fundo 14 -> Ida -> Fila -> Descarga c/ Fundo & Trator -> Volta -> Fecha Ciclo e abre próximo)', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const bombeiroIntrusoTpl = {
    id: 'BM-9915',
    numero: '9915',
    nome: '9915 - Caminhão Bombeiro',
    tipo: 'TRATOR DE PNEU LEVE',
    grupoEquipamento: 'CAMINHÕES BOMBEIROS',
    cdFazenda: '42',
    descFazenda: 'Fazenda Santa Luzia',
    operacao: 'Combate a Incêndio',
    lat: -21.24505,
    lon: -51.11205,
  };
  const trator = {
    id: 'TR-32270',
    numero: '32270',
    nome: '32270 - Trator New Holland T8 Vinhaça',
    tipo: 'TRATOR DE PNEU LEVE',
    grupoEquipamento: 'APLICAÇÃO DE VINHAÇA',
    cdFazenda: '42',
    descFazenda: 'Fazenda Santa Luzia',
    operacao: 'Aplicação Vinhaça Localizada',
    lat: -21.245,
    lon: -51.112,
  };
  const baseCaminhao = {
    id: 'VN-4412',
    numero: '4412',
    nome: '4412 - Scania R540 Branco Vinhaça 9 Eixos',
    tipo: 'CAMINHAO TANQUE',
    grupoEquipamento: 'TRANSPORTE DE VINHAÇA',
    operador: 'Carlos Henrique',
  };

  let t = 1_700_000_000_000;

  // 1) Aguardando carregamento na Base Fundo 14 (4 min)
  tracker.processarFrota([{ ...baseCaminhao, operacao: '908 - Aguardando Carregamento', cdFazenda: '14', velocidade: 0, lat: -21.201, lon: -51.080 }, bombeiroIntrusoTpl, trator], t);
  t += 4 * 60_000;

  // 2) Carregando na Base Fundo 14 (19 min)
  tracker.processarFrota([{ ...baseCaminhao, operacao: '800 - ABAST VINHACA BASE', cdFazenda: '14', velocidade: 0, lat: -21.201, lon: -51.080 }, bombeiroIntrusoTpl, trator], t);
  t += 19 * 60_000;

  // 3) Sai da base -> Ida carregado (24 min) — encerra carregamento com 19 min
  let res = tracker.processarFrota([{ ...baseCaminhao, operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', cdFazenda: '14', velocidade: 38, lat: -21.225, lon: -51.095 }, bombeiroIntrusoTpl, trator], t);
  assert.equal(res.ativos.length, 1, 'somente caminhão do grupo Transporte de Vinhaça entra na lista');
  assert.equal(res.ativos[0].fase, 'ida_carregado');
  assert.equal(Math.round(res.ativos[0].temposVivos.aguardando_carregamento / 60_000), 4);
  assert.equal(Math.round(res.ativos[0].temposVivos.carregando / 60_000), 19);
  assert.equal(res.ativos[0].carregamentoConcluido, true);
  t += 24 * 60_000;

  // 4) Chega na roça e pega fila (Aguardando Descarregamento — 8 min)
  res = tracker.processarFrota([{ ...baseCaminhao, operacao: '992 - Aguard. Descarregamento', cdFazenda: '42', descFazenda: 'Fazenda Santa Luzia', velocidade: 0, lat: -21.246, lon: -51.112 }, bombeiroIntrusoTpl, trator], t);
  assert.equal(res.ativos[0].fase, 'aguardando_descarregamento');
  assert.equal(Math.round(res.ativos[0].temposVivos.ida_carregado / 60_000), 24);
  t += 8 * 60_000;

  // 5) Descarregando no campo (16 min) -> detecta Fundo 42 e Trator 32270 (ignorando o bombeiro TPL 9915 que está ainda mais perto!)
  res = tracker.processarFrota([{ ...baseCaminhao, operacao: '275 - Descarregando Vinhaça', cdFazenda: '42', descFazenda: 'Fazenda Santa Luzia', velocidade: 0, lat: -21.2451, lon: -51.1121 }, bombeiroIntrusoTpl, trator], t);
  assert.equal(res.ativos[0].fase, 'descarregando');
  assert.equal(Math.round(res.ativos[0].temposVivos.aguardando_descarregamento / 60_000), 8);
  assert.equal(res.ativos[0].fundoDestino, 'Fundo 42 — Fazenda Santa Luzia');
  assert.equal(res.ativos[0].tratorFrota, '32270');
  t += 16 * 60_000;

  // 6) Volta vazio para a Base Fundo 14 (21 min)
  res = tracker.processarFrota([{ ...baseCaminhao, operacao: '276 - Deslocamento Vazio', cdFazenda: '42', velocidade: 45, lat: -21.220, lon: -51.095 }, bombeiroIntrusoTpl, trator], t);
  assert.equal(res.ativos[0].fase, 'volta_vazio');
  assert.equal(Math.round(res.ativos[0].temposVivos.descarregando / 60_000), 16);
  t += 21 * 60_000;

  // 7) Chega de volta na Base Fundo 14 -> fecha ciclo #1 e inicia ciclo #2 automaticamente!
  res = tracker.processarFrota([{ ...baseCaminhao, operacao: '908 - Aguardando Carregamento', cdFazenda: '14', velocidade: 0, lat: -21.201, lon: -51.080 }, bombeiroIntrusoTpl, trator], t);
  assert.equal(res.fechadosAgora.length, 1);
  assert.equal(res.historico.length, 1);
  assert.equal(res.historico[0].cicloNumero, 1);
  assert.equal(res.historico[0].fundoDestino, 'Fundo 42 — Fazenda Santa Luzia');
  assert.equal(res.historico[0].tratorFrota, '32270');
  assert.equal(res.ativos[0].cicloNumero, 2);
  assert.equal(res.ativos[0].fase, 'aguardando_carregamento');
});

test('simulador 3D avança 6 Scania brancos em todas as fases e fecha ciclos automaticamente', () => {
  const sim = trackerMod.criarSimulador();
  const inicial = sim.obterEstado();
  assert.equal(inicial.ativos.length, 6);
  const fasesIniciais = new Set(inicial.ativos.map((c) => c.fase));
  assert.equal(fasesIniciais.size, 6, 'deve demonstrar todas as 6 fases simultaneamente');
  for (let i = 0; i < 60; i += 1) sim.avancar(60);
  const depois = sim.obterEstado();
  assert.ok(depois.historico.length >= 1, 'deve fechar ao menos 1 ciclo completo no simulador');
});
