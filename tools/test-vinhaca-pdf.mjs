import test from 'node:test';
import assert from 'node:assert/strict';
import pdfMod from '../public/vinhaca-pdf.js';

function criarRelatorioFixture(qtdCiclos = 3) {
  const t0 = Date.parse('2026-12-14T08:00:00-03:00');
  const fechados = [];
  for (let i = 0; i < qtdCiclos; i += 1) {
    fechados.push({
      cicloChave: `46${10 + (i % 8)}:20261214T08${String(i).padStart(2, '0')}`,
      frota: String(4610 + (i % 8)),
      motorista: 'José Antônio da Conceição',
      cicloNumero: i + 1,
      turnoCodigo: i % 3 === 0 ? 'T1' : (i % 3 === 1 ? 'T2' : 'T3'),
      iniciadoEm: t0 + i * 3600_000,
      encerradoEm: t0 + i * 3600_000 + 75 * 60_000,
      fundoDestino: 'Fundo 177 — Fazenda Boa Esperança',
      tratorFrota: '32268',
      tempos: {
        aguardando_carregamento: 5 * 60_000,
        carregando: 12 * 60_000,
        ida_carregado: 15 * 60_000,
        aguardando_descarregamento: 4 * 60_000,
        descarregando: 14 * 60_000,
        volta_vazio: 10 * 60_000,
      },
      paradas: [
        {
          tipo: 'manutencao',
          codigo: '986',
          rotulo: '🔧 Equip. em Manutenção (986)',
          fundoCodigo: '177',
          fundoRotulo: 'Fundo 177 — Fazenda Boa Esperança',
          duracaoMs: 15 * 60_000,
        },
      ],
      totalParadasMs: 15 * 60_000,
      totalLiquidoMs: 60 * 60_000,
      totalBrutoMs: 75 * 60_000,
    });
  }

  return {
    periodo: { dataInicio: '2026-12-14', dataFim: '2026-12-14', turnoFiltro: 'todos', rotulo: '2026-12-14 · Todos os Turnos (T1/T2/T3)' },
    origem: { via: 'supabase_rpc', rotulo: 'Supabase (Banco Real)', geradoEm: '2026-12-14T18:00:00Z', versaoSistema: '6.7.0' },
    kpisGerais: {
      ciclosFechados: qtdCiclos,
      viagensIncompletas: 2,
      volumeTotalM3: qtdCiclos * 60,
      mediaLiquidaMs: 60 * 60_000,
      mediaBrutaMs: 75 * 60_000,
      mediaParadasMs: 15 * 60_000,
      totalParadasMs: qtdCiclos * 15 * 60_000,
      eficienciaLiquidaPct: 80.0,
      frotasAtivas: 8,
    },
    mediasPorTurno: [
      { turnoCodigo: 'T1', turnoNome: 'Turno 1 (07h–15h)', janela: '07h–15h', ciclosFechados: Math.ceil(qtdCiclos / 3), viagensIncompletas: 1, volumeM3: 60, mediaAgCarregMs: 300_000, mediaCarregandoMs: 720_000, mediaIdaMs: 900_000, mediaAgDescMs: 240_000, mediaDescargaMs: 840_000, mediaVoltaMs: 600_000, mediaParadasMs: 900_000, mediaBrutaMs: 4500_000, mediaLiquidaMs: 3600_000, totalParadasMs: 900_000, eficienciaLiquidaPct: 80.0 },
      { turnoCodigo: 'T2', turnoNome: 'Turno 2 (15h–23h)', janela: '15h–23h', ciclosFechados: Math.floor(qtdCiclos / 3), viagensIncompletas: 1, volumeM3: 60, mediaAgCarregMs: 300_000, mediaCarregandoMs: 720_000, mediaIdaMs: 900_000, mediaAgDescMs: 240_000, mediaDescargaMs: 840_000, mediaVoltaMs: 600_000, mediaParadasMs: 900_000, mediaBrutaMs: 4500_000, mediaLiquidaMs: 3600_000, totalParadasMs: 900_000, eficienciaLiquidaPct: 80.0 },
      { turnoCodigo: 'T3', turnoNome: 'Turno 3 (23h–07h)', janela: '23h–07h', ciclosFechados: Math.floor(qtdCiclos / 3), viagensIncompletas: 0, volumeM3: 60, mediaAgCarregMs: 300_000, mediaCarregandoMs: 720_000, mediaIdaMs: 900_000, mediaAgDescMs: 240_000, mediaDescargaMs: 840_000, mediaVoltaMs: 600_000, mediaParadasMs: 900_000, mediaBrutaMs: 4500_000, mediaLiquidaMs: 3600_000, totalParadasMs: 900_000, eficienciaLiquidaPct: 80.0 },
    ],
    paradasPorMotivo: [
      { tipo: 'manutencao', codigo: '986', rotulo: 'Equip. em Manutenção (986)', qtd: qtdCiclos, duracaoMs: qtdCiclos * 15 * 60_000, mediaMs: 15 * 60_000, pct: 100 },
    ],
    paradasPorFundo: [
      { fundoCodigo: '177', fundoRotulo: 'Fundo 177 — Fazenda Boa Esperança', qtd: qtdCiclos, principaisMotivos: 'Equip. em Manutenção (986)', duracaoMs: qtdCiclos * 15 * 60_000, pct: 100 },
    ],
    viagensFechadas: fechados,
    viagensIncompletas: [
      {
        turnoCodigo: 'T1', frota: '4611', motorista: 'Diego Almeida', iniciadoEm: t0 + 3600_000,
        ultimaFase: 'ida_carregado', ultimoFundo: 'Fundo 42 — Fazenda Santa Luzia',
        tempoProdutivoMs: 22 * 60_000, paradas: [{ rotulo: 'Chuva (902)', duracaoMs: 12 * 60_000, fundoRotulo: 'Fundo 42' }],
        situacaoRotulo: 'Virada de Turno (T1 -> T2)',
      },
    ],
    passos: [
      { inicioEm: t0, fimEm: t0 + 12 * 60_000, frota: '4610', fase: 'carregando', ehParada: false, fundoRotulo: 'Base Fundo 14', tratorFrota: '', duracaoMs: 12 * 60_000, velMaxKmh: 0 },
      { inicioEm: t0 + 12 * 60_000, fimEm: t0 + 27 * 60_000, frota: '4610', fase: 'parado_roca', ehParada: true, paradaRotulo: 'Manutenção (986)', fundoRotulo: 'Fundo 177', tratorFrota: '32268', duracaoMs: 15 * 60_000, velMaxKmh: 0 },
    ],
  };
}

function verificarXrefExato(bytes) {
  const latin1 = Buffer.from(bytes).toString('latin1');
  assert.ok(latin1.startsWith('%PDF-1.4\n'), 'deve começar com cabeçalho %PDF-1.4');
  assert.ok(latin1.trimEnd().endsWith('%%EOF'), 'deve terminar com %%EOF');
  const mStart = /startxref\n(\d+)\n%%EOF/.exec(latin1);
  assert.ok(mStart, 'deve conter startxref');
  const xrefPos = Number(mStart[1]);
  assert.equal(latin1.slice(xrefPos, xrefPos + 4), 'xref', 'startxref deve apontar exatamente para xref');
  const mEntries = latin1.slice(xrefPos).match(/^(\d{10}) 00000 n $/gm) || [];
  assert.ok(mEntries.length >= 5, 'xref deve listar todos os objetos');
  for (let i = 0; i < mEntries.length; i += 1) {
    const off = Number(mEntries[i].slice(0, 10));
    const expectedPrefix = `${i + 1} 0 obj`;
    assert.equal(latin1.slice(off, off + expectedPrefix.length), expectedPrefix, `objeto ${i + 1} deve começar exatamente no offset ${off}`);
  }
}

test('gera PDF 1.4 válido com fallback vetorial BP, acentuação WinAnsi, xref exato e todas as seções executivas', () => {
  const rel = criarRelatorioFixture(4);
  const bytes = pdfMod.gerarPdfBytes(rel, { incluirPassos: true });
  assert.ok(bytes instanceof Uint8Array && bytes.length > 2000);
  verificarXrefExato(bytes);
  const txt = Buffer.from(bytes).toString('latin1');
  assert.ok(txt.includes('/Encoding /WinAnsiEncoding'), 'deve usar WinAnsiEncoding para acentos pt-BR');
  assert.ok(txt.includes('BRANCO PERES AGRONEG'), 'deve incluir cabeçalho corporativo Branco Peres');
  assert.ok(txt.includes('VIAGENS INCOMPLETAS NOS TURNOS'), 'deve incluir seção de viagens incompletas');
  assert.ok(txt.includes('PARADAS POR MOTIVO E POR FUNDO'), 'deve incluir seção de paradas por fundo');
  assert.ok(txt.includes('AUDITORIA PASSO A PASSO'), 'deve incluir auditoria passo a passo quando solicitada');
  assert.ok(txt.includes('Fundo 177'), 'deve exibir o fundo onde ocorreu a parada');
});

test('suporta logotipo JPEG embutido como XObject DCTDecode e paginação automática multipágina (32 ciclos)', () => {
  const rel = criarRelatorioFixture(32);
  // Cabeçalho mínimo JPEG sintético para testar embutimento de XObject binário sem corromper offsets xref
  const fakeJpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9]);
  const bytes = pdfMod.gerarPdfBytes(rel, { logoJpegBytes: fakeJpeg, logoWidth: 240, logoHeight: 90 });
  verificarXrefExato(bytes);
  const txt = Buffer.from(bytes).toString('latin1');
  assert.ok(txt.includes('/Subtype /Image') && txt.includes('/Filter /DCTDecode') && txt.includes('/ImLogo'), 'deve embutir logotipo JPEG como XObject');
  const mCount = /\/Count\s+(\d+)/.exec(txt);
  assert.ok(mCount && Number(mCount[1]) >= 2, '32 ciclos devem paginar automaticamente em múltiplas páginas');
  assert.ok(txt.includes(`de ${mCount[1]}`), 'rodapé deve numerar Página X de Y');
});

test('gerarHtmlImpressao retorna documento HTML limpo com logo e tabela de turnos', () => {
  const html = pdfMod.gerarHtmlImpressao(criarRelatorioFixture(2));
  assert.ok(html.includes('/logo-branco-peres.png'));
  assert.ok(html.includes('Turno 1'));
});
