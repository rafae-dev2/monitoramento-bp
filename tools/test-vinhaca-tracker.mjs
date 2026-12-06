import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const trackerMod = require('../public/vinhaca-tracker.js');

test('ciclo completo de caminhão da Vinhaça (Base Fundo 14 -> Ida -> Fila -> Descarga c/ Fundo & Trator -> Volta -> Fecha Ciclo e abre próximo)', () => {
  const tracker = trackerMod.criarTracker({ persistir: false });
  const trator = {
    id: 'TR-32270',
    numero: '32270',
    nome: '32270 - Trator Vinhaça Localizada',
    tipo: 'TRATOR DE PNEU LEVE',
    grupoEquipamento: 'VINHAÇA LOCALIZADA',
    cdFazenda: '42',
    descFazenda: 'Fazenda Santa Luzia',
    operacao: 'Aplicação Vinhaça Localizada',
    lat: -21.245,
    lon: -51.112,
  };
  const baseCaminhao = {
    id: 'VN-4412',
    numero: '4412',
    nome: '4412 - Scania R540 Vinhaça 9 Eixos',
    tipo: 'CAMINHAO TANQUE',
    grupoEquipamento: 'CAMINHÕES VINHAÇA',
    operador: 'Carlos Henrique',
  };

  let t = 1_700_000_000_000;

  // 1) Aguardando carregamento na Base Fundo 14 (4 min)
  tracker.processarFrota([{ ...baseCaminhao, operacao: '908 - Aguardando Carregamento', cdFazenda: '14', velocidade: 0 }, trator], t);
  t += 4 * 60_000;

  // 2) Carregando na Base Fundo 14 (19 min)
  tracker.processarFrota([{ ...baseCaminhao, operacao: '800 - ABAST VINHACA BASE', cdFazenda: '14', velocidade: 0 }, trator], t);
  t += 19 * 60_000;

  // 3) Sai da base -> Ida carregado (24 min) — encerra carregamento com 19 min
  let res = tracker.processarFrota([{ ...baseCaminhao, operacao: '274 - TRANSPORTE DE VINHACA LOCALIZADA', cdFazenda: '14', velocidade: 38 }, trator], t);
  assert.equal(res.ativos[0].fase, 'ida_carregado');
  assert.equal(Math.round(res.ativos[0].temposVivos.aguardando_carregamento / 60_000), 4);
  assert.equal(Math.round(res.ativos[0].temposVivos.carregando / 60_000), 19);
  assert.equal(res.ativos[0].carregamentoConcluido, true);
  t += 24 * 60_000;

  // 4) Chega na roça e pega fila (Aguardando Descarregamento — 8 min)
  res = tracker.processarFrota([{ ...baseCaminhao, operacao: '992 - Aguard. Descarregamento', cdFazenda: '42', descFazenda: 'Fazenda Santa Luzia', velocidade: 0, lat: -21.246, lon: -51.112 }, trator], t);
  assert.equal(res.ativos[0].fase, 'aguardando_descarregamento');
  assert.equal(Math.round(res.ativos[0].temposVivos.ida_carregado / 60_000), 24);
  t += 8 * 60_000;

  // 5) Descarregando no campo (16 min) -> detecta Fundo 42 e Trator 32270 automaticamente
  res = tracker.processarFrota([{ ...baseCaminhao, operacao: '275 - Descarregando Vinhaça', cdFazenda: '42', descFazenda: 'Fazenda Santa Luzia', velocidade: 0, lat: -21.2451, lon: -51.1121 }, trator], t);
  assert.equal(res.ativos[0].fase, 'descarregando');
  assert.equal(Math.round(res.ativos[0].temposVivos.aguardando_descarregamento / 60_000), 8);
  assert.equal(res.ativos[0].fundoDestino, 'Fundo 42 — Fazenda Santa Luzia');
  assert.equal(res.ativos[0].tratorFrota, '32270');
  t += 16 * 60_000;

  // 6) Volta vazio para a Base Fundo 14 (21 min)
  res = tracker.processarFrota([{ ...baseCaminhao, operacao: '276 - Deslocamento Vazio', cdFazenda: '42', velocidade: 45 }, trator], t);
  assert.equal(res.ativos[0].fase, 'volta_vazio');
  assert.equal(Math.round(res.ativos[0].temposVivos.descarregando / 60_000), 16);
  t += 21 * 60_000;

  // 7) Chega de volta na Base Fundo 14 -> fecha ciclo #1 e inicia ciclo #2 automaticamente!
  res = tracker.processarFrota([{ ...baseCaminhao, operacao: '908 - Aguardando Carregamento', cdFazenda: '14', velocidade: 0 }, trator], t);
  assert.equal(res.fechadosAgora.length, 1);
  assert.equal(res.historico.length, 1);
  assert.equal(res.historico[0].cicloNumero, 1);
  assert.equal(res.historico[0].fundoDestino, 'Fundo 42 — Fazenda Santa Luzia');
  assert.equal(res.historico[0].tratorFrota, '32270');
  assert.equal(Math.round(res.historico[0].tempos.carregando / 60_000), 19);
  assert.equal(Math.round(res.historico[0].tempos.ida_carregado / 60_000), 24);
  assert.equal(Math.round(res.historico[0].tempos.aguardando_descarregamento / 60_000), 8);
  assert.equal(Math.round(res.historico[0].tempos.descarregando / 60_000), 16);
  assert.equal(Math.round(res.historico[0].tempos.volta_vazio / 60_000), 21);
  assert.equal(res.ativos[0].cicloNumero, 2);
  assert.equal(res.ativos[0].fase, 'aguardando_carregamento');
});

test('simulador 3D avança caminhões Scania 9 eixos e fecha ciclos automaticamente', () => {
  const sim = trackerMod.criarSimulador();
  const inicial = sim.obterEstado();
  assert.equal(inicial.ativos.length, 4);
  for (let i = 0; i < 60; i += 1) sim.avancar(60); // avança 60 minutos simulados
  const depois = sim.obterEstado();
  assert.ok(depois.historico.length >= 1, 'deve fechar ao menos 1 ciclo completo no simulador');
});
