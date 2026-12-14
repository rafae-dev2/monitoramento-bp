/* Motor nativo PDF 1.4 (UMD Node + Browser, zero dependências externas) para Relatório Executivo
 * de Supervisão do Transporte de Vinhaça — Branco Peres Agronegócio.
 * Recursos:
 * - A4 Paisagem (841.89 x 595.28 pt), codificação WinAnsi (acentuação pt-BR nativa), tabela xref exata em bytes
 * - Cabeçalho corporativo Branco Peres + logotipo JPEG embutido via XObject (DCTDecode) com fallback vetorial
 * - KPIs executivos, Médias por Turno (T1/T2/T3 + Consolidado), Viagens Incompletas nos Turnos,
 *   Paradas por Motivo e por Fundo/Local, Ciclos Fechados Líquidos (descontando paradas) e Auditoria Passo a Passo. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MonitoramentoVinhacaPDF = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var PAGE_W = 841.89;
  var PAGE_H = 595.28;
  var MARGIN_X = 28;
  var CONTENT_W = PAGE_W - MARGIN_X * 2;
  var FOOTER_Y = 24;
  var HEADER_BOTTOM_Y = PAGE_H - 76;

  // Mapeamento Unicode -> WinAnsi (Windows-1252) para caracteres fora de ISO-8859-1
  var WINANSI_EXT = {
    0x20AC: 0x80, // €
    0x201A: 0x82,
    0x0192: 0x83,
    0x201E: 0x84,
    0x2026: 0x85, // …
    0x2020: 0x86,
    0x2021: 0x87,
    0x02C6: 0x88,
    0x2030: 0x89,
    0x0160: 0x8A,
    0x2039: 0x8B,
    0x0152: 0x8C,
    0x017D: 0x8E,
    0x2018: 0x91,
    0x2019: 0x92,
    0x201C: 0x93,
    0x201D: 0x94,
    0x2022: 0x95, // •
    0x2013: 0x96, // –
    0x2014: 0x97, // —
    0x02DC: 0x98,
    0x2122: 0x99,
    0x0161: 0x9A,
    0x203A: 0x9B,
    0x0153: 0x9C,
    0x017E: 0x9E,
    0x0178: 0x9F
  };

  function limparTextoPdf(txt) {
    var s = txt == null ? '' : String(txt);
    // Remove emojis e símbolos fora de BMP/WinAnsi, preservando acentos pt-BR e pontuação
    s = s
      .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
      .replace(/[\u2600-\u27BF\uFE00-\uFE0F\u200D]/g, '')
      .replace(/→/g, '->')
      .replace(/↔/g, '<->')
      .replace(/³/g, '3')
      .replace(/\s+/g, ' ')
      .trim();
    return s;
  }

  function pdfLiteralBytes(texto) {
    var clean = limparTextoPdf(texto);
    var out = [0x28]; // '('
    for (var i = 0; i < clean.length; i += 1) {
      var code = clean.charCodeAt(i);
      var b = 0x3F; // '?'
      if (code >= 0x20 && code <= 0x7E) {
        b = code;
      } else if (code >= 0xA0 && code <= 0xFF) {
        b = code;
      } else if (WINANSI_EXT[code] !== undefined) {
        b = WINANSI_EXT[code];
      } else {
        continue;
      }
      if (b === 0x28 || b === 0x29 || b === 0x5C) {
        out.push(0x5C, b); // escape (, ), \
      } else {
        out.push(b);
      }
    }
    out.push(0x29); // ')'
    return new Uint8Array(out);
  }

  function strToBytes(str) {
    var arr = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i += 1) {
      arr[i] = str.charCodeAt(i) & 0xFF;
    }
    return arr;
  }

  function concatBytes(chunks) {
    var total = 0;
    for (var i = 0; i < chunks.length; i += 1) total += chunks[i].length;
    var out = new Uint8Array(total);
    var offset = 0;
    for (var j = 0; j < chunks.length; j += 1) {
      out.set(chunks[j], offset);
      offset += chunks[j].length;
    }
    return out;
  }

  function estimarLarguraTexto(texto, fontSize, bold) {
    var clean = limparTextoPdf(texto);
    var factor = bold ? 0.56 : 0.52;
    var w = 0;
    for (var i = 0; i < clean.length; i += 1) {
      var ch = clean[i];
      if (ch === 'i' || ch === 'l' || ch === 'I' || ch === '.' || ch === ',' || ch === ':' || ch === ' ') w += fontSize * 0.28;
      else if (ch === 'm' || ch === 'w' || ch === 'M' || ch === 'W') w += fontSize * 0.78;
      else w += fontSize * factor;
    }
    return w;
  }

  function truncarTexto(texto, maxW, fontSize, bold) {
    var clean = limparTextoPdf(texto);
    if (!clean) return '';
    if (estimarLarguraTexto(clean, fontSize, bold) <= maxW) return clean;
    var ell = '...';
    var lo = 0;
    var hi = clean.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (estimarLarguraTexto(clean.slice(0, mid) + ell, fontSize, bold) <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return lo > 0 ? clean.slice(0, lo) + ell : '';
  }

  function quebrarLinhas(texto, maxW, fontSize, bold, maxLinhas) {
    var clean = limparTextoPdf(texto);
    if (!clean) return [''];
    var palavras = clean.split(' ');
    var linhas = [];
    var atual = '';
    for (var i = 0; i < palavras.length; i += 1) {
      var p = palavras[i];
      var cand = atual ? (atual + ' ' + p) : p;
      if (estimarLarguraTexto(cand, fontSize, bold) <= maxW) {
        atual = cand;
      } else {
        if (atual) linhas.push(atual);
        atual = p;
      }
    }
    if (atual) linhas.push(atual);
    if (maxLinhas && linhas.length > maxLinhas) {
      var cortadas = linhas.slice(0, maxLinhas);
      cortadas[maxLinhas - 1] = truncarTexto(cortadas[maxLinhas - 1], maxW, fontSize, bold);
      return cortadas;
    }
    return linhas;
  }

  function formatarDuracao(ms) {
    var totalSeg = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (totalSeg === 0) return '0m';
    var min = Math.floor(totalSeg / 60);
    if (min < 1) return totalSeg + 's';
    var h = Math.floor(min / 60);
    var m = min % 60;
    return h > 0 ? (h + 'h ' + (m < 10 ? '0' : '') + m + 'm') : (min + 'm');
  }

  function formatarHoraBrt(ts) {
    var n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '--:--';
    var d = new Date(n - 3 * 3600 * 1000);
    var hh = d.getUTCHours();
    var mm = d.getUTCMinutes();
    return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
  }

  function formatarDataHoraBrt(isoOuTs) {
    var n = typeof isoOuTs === 'number' ? isoOuTs : Date.parse(isoOuTs || '');
    if (!Number.isFinite(n) || n <= 0) n = Date.now();
    var d = new Date(n - 3 * 3600 * 1000);
    var pad = function (v) { return v < 10 ? '0' + v : String(v); };
    return pad(d.getUTCDate()) + '/' + pad(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear() + ' ' +
      pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ' BRT';
  }

  function hexRgb(hex) {
    var h = String(hex || '#000000').replace('#', '');
    var r = parseInt(h.slice(0, 2), 16) / 255;
    var g = parseInt(h.slice(2, 4), 16) / 255;
    var b = parseInt(h.slice(4, 6), 16) / 255;
    return r.toFixed(3) + ' ' + g.toFixed(3) + ' ' + b.toFixed(3);
  }

  function criarCanvasPagina() {
    var chunks = [];
    function pushStr(s) { chunks.push(strToBytes(s)); }
    return {
      rect: function (x, y, w, h, fillHex, strokeHex, lineW) {
        var cmd = 'q\n';
        if (fillHex) cmd += hexRgb(fillHex) + ' rg\n';
        if (strokeHex) cmd += hexRgb(strokeHex) + ' RG\n' + (lineW || 0.6).toFixed(2) + ' w\n';
        cmd += x.toFixed(2) + ' ' + y.toFixed(2) + ' ' + w.toFixed(2) + ' ' + h.toFixed(2) + ' re ';
        cmd += fillHex && strokeHex ? 'B\nQ\n' : (fillHex ? 'f\nQ\n' : 'S\nQ\n');
        pushStr(cmd);
      },
      line: function (x1, y1, x2, y2, strokeHex, lineW) {
        pushStr('q\n' + hexRgb(strokeHex || '#CBD5E1') + ' RG\n' + (lineW || 0.5).toFixed(2) + ' w\n' +
          x1.toFixed(2) + ' ' + y1.toFixed(2) + ' m ' + x2.toFixed(2) + ' ' + y2.toFixed(2) + ' l S\nQ\n');
      },
      text: function (texto, x, y, size, opts) {
        var o = opts || {};
        var font = o.bold ? '/F2' : '/F1';
        var color = hexRgb(o.color || '#0F172A');
        var tx = x;
        if (o.align === 'right' || o.align === 'center') {
          var est = estimarLarguraTexto(texto, size, o.bold);
          tx = o.align === 'right' ? (x - est) : (x - est / 2);
        }
        pushStr('q\nBT\n' + color + ' rg\n' + font + ' ' + size.toFixed(1) + ' Tf\n1 0 0 1 ' +
          tx.toFixed(2) + ' ' + y.toFixed(2) + ' Tm\n');
        chunks.push(pdfLiteralBytes(texto));
        pushStr(' Tj\nET\nQ\n');
      },
      imageXObj: function (name, x, y, w, h) {
        pushStr('q\n' + w.toFixed(2) + ' 0 0 ' + h.toFixed(2) + ' ' + x.toFixed(2) + ' ' + y.toFixed(2) + ' cm\n/' + name + ' Do\nQ\n');
      },
      toBytes: function () { return concatBytes(chunks); }
    };
  }

  function desenharCabecalho(page, relatorio, temLogoImg, logoAspect) {
    // Banner corporativo Navy #0B1A2B
    page.rect(0, PAGE_H - 64, PAGE_W, 64, '#0B1A2B');
    // Barra tricolor institucional Branco Peres (#DC2626 / #FACC15 / #006C30)
    var third = PAGE_W / 3;
    page.rect(0, PAGE_H - 68, third, 4, '#DC2626');
    page.rect(third, PAGE_H - 68, third, 4, '#FACC15');
    page.rect(third * 2, PAGE_H - 68, PAGE_W - third * 2, 4, '#006C30');

    if (temLogoImg) {
      var imgH = 44;
      var imgW = Math.min(130, Math.max(44, imgH * (logoAspect || 2.2)));
      page.imageXObj('ImLogo', MARGIN_X, PAGE_H - 54, imgW, imgH);
    } else {
      // Fallback vetorial premium: Brasão BP Agronegócio
      page.rect(MARGIN_X, PAGE_H - 52, 42, 40, '#132B45', '#00A859', 1.4);
      page.rect(MARGIN_X + 2, PAGE_H - 50, 38, 4, '#FACC15');
      page.text('BP', MARGIN_X + 21, PAGE_H - 36, 17, { bold: true, color: '#FFFFFF', align: 'center' });
      page.text('AGRO', MARGIN_X + 21, PAGE_H - 46, 6.5, { bold: true, color: '#86EFAC', align: 'center' });
    }

    var textX = MARGIN_X + (temLogoImg ? Math.min(142, Math.max(56, 44 * (logoAspect || 2.2) + 12)) : 54);
    page.text('BRANCO PERES AGRONEGÓCIO — RELATÓRIO EXECUTIVO DE TRANSPORTE DE VINHAÇA', textX, PAGE_H - 28, 12.5, { bold: true, color: '#FFFFFF' });
    var periodoRot = (relatorio.periodo && relatorio.periodo.rotulo) || 'Período Atual';
    var origemRot = (relatorio.origem && relatorio.origem.rotulo) || 'Telemetria Real';
    page.text('Supervisão Operacional · Ciclos Líquidos (sem paradas) · Paradas por Fundo/Local · Médias e Viagens Incompletas por Turno', textX, PAGE_H - 42, 8.2, { color: '#CBD5E1' });
    page.text('Período: ' + periodoRot + '   |   Fonte: ' + origemRot, textX, PAGE_H - 55, 8.0, { bold: true, color: '#86EFAC' });

    var emitido = formatarDataHoraBrt(relatorio.origem && relatorio.origem.geradoEm);
    page.text('Emitido em ' + emitido, PAGE_W - MARGIN_X, PAGE_H - 28, 7.8, { color: '#CBD5E1', align: 'right' });
    page.text('Monitoramento BP v' + ((relatorio.origem && relatorio.origem.versaoSistema) || '6.7.0'), PAGE_W - MARGIN_X, PAGE_H - 42, 7.5, { color: '#94A3B8', align: 'right' });
  }

  function gerarPdfBytes(relatorioEntrada, opcoesEntrada) {
    var rel = relatorioEntrada && typeof relatorioEntrada === 'object' ? relatorioEntrada : {};
    var opts = opcoesEntrada && typeof opcoesEntrada === 'object' ? opcoesEntrada : {};
    var incluirPassos = Boolean(opts.incluirPassos);
    var logoJpeg = opts.logoJpegBytes instanceof Uint8Array && opts.logoJpegBytes.length > 20 ? opts.logoJpegBytes : null;
    var logoW = Number(opts.logoWidth) || 240;
    var logoH = Number(opts.logoHeight) || 100;
    var logoAspect = logoW / Math.max(1, logoH);

    var paginas = [];
    var page = null;
    var cursorY = HEADER_BOTTOM_Y;

    function novaPagina() {
      page = criarCanvasPagina();
      paginas.push(page);
      desenharCabecalho(page, rel, Boolean(logoJpeg), logoAspect);
      cursorY = HEADER_BOTTOM_Y - 6;
    }

    function garantirEspaco(alturaNecessaria, onNovaPagina) {
      if (cursorY - alturaNecessaria < FOOTER_Y + 18) {
        novaPagina();
        if (typeof onNovaPagina === 'function') onNovaPagina();
      }
    }

    function desenharTituloSecao(numero, titulo, subtitulo) {
      garantirEspaco(34);
      page.rect(MARGIN_X, cursorY - 17, CONTENT_W, 18, '#F1F5F9', '#CBD5E1', 0.5);
      page.rect(MARGIN_X, cursorY - 17, 4, 18, '#006C30');
      page.text(numero + '. ' + titulo, MARGIN_X + 10, cursorY - 11.5, 9.5, { bold: true, color: '#0B1A2B' });
      if (subtitulo) {
        page.text(subtitulo, PAGE_W - MARGIN_X - 6, cursorY - 11.5, 7.5, { color: '#475569', align: 'right' });
      }
      cursorY -= 24;
    }

    function desenharTabela(colunas, linhas, opcoesTab) {
      var o = opcoesTab || {};
      var fontSize = o.fontSize || 7.4;
      var headerH = 18;
      var rowPad = 5;

      function desenharHeaderTab() {
        page.rect(MARGIN_X, cursorY - headerH, CONTENT_W, headerH, '#0F253E');
        var x = MARGIN_X;
        for (var i = 0; i < colunas.length; i += 1) {
          var col = colunas[i];
          var tx = col.align === 'right' ? (x + col.w - 4) : (col.align === 'center' ? (x + col.w / 2) : (x + 4));
          page.text(truncarTexto(col.titulo, col.w - 8, 7.3, true), tx, cursorY - 12, 7.3, { bold: true, color: '#FFFFFF', align: col.align || 'left' });
          x += col.w;
        }
        cursorY -= headerH;
      }

      garantirEspaco(headerH + 18);
      desenharHeaderTab();

      if (!linhas.length) {
        page.rect(MARGIN_X, cursorY - 18, CONTENT_W, 18, '#FFFFFF', '#E2E8F0', 0.4);
        page.text(o.vazioTexto || 'Nenhum registro no período selecionado.', MARGIN_X + 8, cursorY - 12, 7.6, { color: '#64748B' });
        cursorY -= 24;
        return;
      }

      for (var r = 0; r < linhas.length; r += 1) {
        var row = linhas[r];
        var celLinhas = [];
        var maxLines = 1;
        for (var c = 0; c < colunas.length; c += 1) {
          var colDef = colunas[c];
          var val = row.cells[c] == null ? '' : String(row.cells[c]);
          var wrapped = colDef.wrap
            ? quebrarLinhas(val, colDef.w - 8, fontSize, row.bold || colDef.bold, colDef.maxLines || 3)
            : [truncarTexto(val, colDef.w - 8, fontSize, row.bold || colDef.bold)];
          celLinhas.push(wrapped);
          if (wrapped.length > maxLines) maxLines = wrapped.length;
        }
        var rowH = Math.max(16, maxLines * (fontSize + 2.6) + rowPad);
        garantirEspaco(rowH + 4, desenharHeaderTab);

        var bg = row.bg || (r % 2 === 0 ? '#FFFFFF' : '#F8FAFC');
        page.rect(MARGIN_X, cursorY - rowH, CONTENT_W, rowH, bg, '#E2E8F0', 0.35);

        var x = MARGIN_X;
        for (var c2 = 0; c2 < colunas.length; c2 += 1) {
          var col2 = colunas[c2];
          var linesC = celLinhas[c2];
          var isBold = Boolean(row.bold || col2.bold);
          var corTxt = (row.colors && row.colors[c2]) || col2.color || '#0F172A';
          for (var l = 0; l < linesC.length; l += 1) {
            var ty = cursorY - 10.5 - l * (fontSize + 2.4);
            var tx2 = col2.align === 'right' ? (x + col2.w - 4) : (col2.align === 'center' ? (x + col2.w / 2) : (x + 4));
            page.text(linesC[l], tx2, ty, fontSize, { bold: isBold, color: corTxt, align: col2.align || 'left' });
          }
          x += col2.w;
        }
        cursorY -= rowH;
      }
      cursorY -= 8;
    }

    // Inicia Página 1
    novaPagina();

    // 0. Faixa de 6 KPIs Executivos
    var kpi = rel.kpisGerais || {};
    var kpiCards = [
      { label: 'CICLOS FECHADOS', val: String(kpi.ciclosFechados || 0), sub: (kpi.frotasAtivas || 0) + ' frotas ativas', cor: '#006C30' },
      { label: 'VIAGENS INCOMPLETAS', val: String(kpi.viagensIncompletas || 0), sub: 'virada turno / abertas', cor: '#D97706' },
      { label: 'VOLUME TRANSPORTADO', val: (kpi.volumeTotalM3 || 0) + ' m3', sub: '60 m3 por viagem', cor: '#0284C7' },
      { label: 'MÉDIA LÍQUIDA (S/ PARADAS)', val: formatarDuracao(kpi.mediaLiquidaMs), sub: 'bruta: ' + formatarDuracao(kpi.mediaBrutaMs), cor: '#0B1A2B' },
      { label: 'TEMPO TOTAL PARADAS', val: formatarDuracao(kpi.totalParadasMs), sub: 'média/ciclo: ' + formatarDuracao(kpi.mediaParadasMs), cor: '#DC2626' },
      { label: 'EFICIÊNCIA LÍQUIDA', val: (kpi.eficienciaLiquidaPct || 0) + '%', sub: 'tempo produtivo / bruto', cor: '#059669' }
    ];
    var gap = 7;
    var cardW = (CONTENT_W - gap * 5) / 6;
    var cardH = 44;
    for (var k = 0; k < kpiCards.length; k += 1) {
      var kx = MARGIN_X + k * (cardW + gap);
      var card = kpiCards[k];
      page.rect(kx, cursorY - cardH, cardW, cardH, '#FFFFFF', '#CBD5E1', 0.6);
      page.rect(kx, cursorY - 3, cardW, 3, card.cor);
      page.text(card.label, kx + 6, cursorY - 12, 6.4, { bold: true, color: '#64748B' });
      page.text(card.val, kx + 6, cursorY - 28, 13.5, { bold: true, color: card.cor });
      page.text(card.sub, kx + 6, cursorY - 38, 6.6, { color: '#475569' });
    }
    cursorY -= (cardH + 10);

    // 1. Médias das Viagens por Turno (T1, T2, T3 + Consolidado)
    desenharTituloSecao('1', 'MÉDIAS DAS VIAGENS POR TURNO (CICLO LÍQUIDO DESCONTANDO PARADAS)', 'T1 07h-15h · T2 15h-23h · T3 23h-07h');
    var turnos = Array.isArray(rel.mediasPorTurno) ? rel.mediasPorTurno : [];
    var rowsTurnos = turnos.map(function (t) {
      return {
        cells: [
          t.turnoNome || t.turnoCodigo,
          String(t.ciclosFechados || 0),
          String(t.viagensIncompletas || 0),
          String(t.volumeM3 || 0),
          formatarDuracao(t.mediaAgCarregMs),
          formatarDuracao(t.mediaCarregandoMs),
          formatarDuracao(t.mediaIdaMs),
          formatarDuracao(t.mediaAgDescMs),
          formatarDuracao(t.mediaDescargaMs),
          formatarDuracao(t.mediaVoltaMs),
          formatarDuracao(t.mediaParadasMs),
          formatarDuracao(t.mediaBrutaMs),
          formatarDuracao(t.mediaLiquidaMs),
          (t.eficienciaLiquidaPct || 0) + '%'
        ],
        colors: { 2: (t.viagensIncompletas > 0 ? '#B45309' : '#64748B'), 10: '#DC2626', 12: '#006C30' }
      };
    });
    if (turnos.length > 1) {
      rowsTurnos.push({
        bold: true,
        bg: '#E2E8F0',
        cells: [
          'CONSOLIDADO PERÍODO',
          String(kpi.ciclosFechados || 0),
          String(kpi.viagensIncompletas || 0),
          String(kpi.volumeTotalM3 || 0),
          '—', '—', '—', '—', '—', '—',
          formatarDuracao(kpi.mediaParadasMs),
          formatarDuracao(kpi.mediaBrutaMs),
          formatarDuracao(kpi.mediaLiquidaMs),
          (kpi.eficienciaLiquidaPct || 0) + '%'
        ],
        colors: { 12: '#006C30' }
      });
    }
    desenharTabela([
      { titulo: 'Turno', w: 112, bold: true },
      { titulo: 'Fech.', w: 36, align: 'center' },
      { titulo: 'Incomp.', w: 42, align: 'center' },
      { titulo: 'Vol.m3', w: 46, align: 'right' },
      { titulo: 'Ag.Car.', w: 48, align: 'right' },
      { titulo: 'Carreg.', w: 48, align: 'right' },
      { titulo: 'Ida', w: 46, align: 'right' },
      { titulo: 'Ag.Desc', w: 48, align: 'right' },
      { titulo: 'Desc.', w: 48, align: 'right' },
      { titulo: 'Volta', w: 46, align: 'right' },
      { titulo: 'Paradas', w: 54, align: 'right' },
      { titulo: 'Bruto', w: 54, align: 'right' },
      { titulo: 'Líquido', w: 62, align: 'right', bold: true },
      { titulo: 'Efic.', w: 95.89, align: 'right' }
    ], rowsTurnos, { vazioTexto: 'Sem dados de turno no período.' });

    // 2. Viagens Incompletas nos Turnos
    var incs = Array.isArray(rel.viagensIncompletas) ? rel.viagensIncompletas : [];
    desenharTituloSecao('2', 'VIAGENS INCOMPLETAS NOS TURNOS', incs.length + ' ocorrência(s)');
    var rowsIncs = incs.map(function (inc) {
      var parTxt = Array.isArray(inc.paradas) && inc.paradas.length
        ? inc.paradas.map(function (p) { return limparTextoPdf(p.rotulo) + ' ' + formatarDuracao(p.duracaoMs) + ' [' + limparTextoPdf(p.fundoRotulo || p.local || '-') + ']'; }).join('; ')
        : 'Sem paradas';
      return {
        cells: [
          inc.turnoCodigo || '-',
          String(inc.frota || inc.numero || '-'),
          inc.motorista || inc.operador || 'Não informado',
          formatarHoraBrt(inc.iniciadoEm),
          inc.ultimaFase || '-',
          inc.ultimoFundo || inc.localAtual || '-',
          formatarDuracao(inc.tempoProdutivoMs != null ? inc.tempoProdutivoMs : inc.totalLiquidoMs),
          parTxt,
          inc.situacaoRotulo || inc.motivoIncompleto || 'Incompleta'
        ]
      };
    });
    desenharTabela([
      { titulo: 'Turno', w: 36, align: 'center', bold: true },
      { titulo: 'Frota', w: 44, align: 'center', bold: true },
      { titulo: 'Motorista', w: 105 },
      { titulo: 'Início', w: 42, align: 'center' },
      { titulo: 'Última Fase', w: 88 },
      { titulo: 'Último Fundo / Local', w: 112 },
      { titulo: 'Produtivo', w: 52, align: 'right' },
      { titulo: 'Paradas (Motivo · Tempo · Fundo)', w: 205, wrap: true, maxLines: 2 },
      { titulo: 'Motivo / Situação', w: 101.89, wrap: true, maxLines: 2 }
    ], rowsIncs, { vazioTexto: 'Nenhuma viagem incompleta registrada nos turnos filtrados.' });

    // 3. Paradas por Motivo e por Fundo / Local
    var pMotivos = Array.isArray(rel.paradasPorMotivo) ? rel.paradasPorMotivo : [];
    var pFundos = Array.isArray(rel.paradasPorFundo) ? rel.paradasPorFundo : [];
    desenharTituloSecao('3', 'PARADAS POR MOTIVO E POR FUNDO / LOCAL (SEMPRE DESCONTADAS DO CICLO)', 'Total descontado: ' + formatarDuracao(kpi.totalParadasMs));
    desenharTabela([
      { titulo: 'Motivo da Parada (Código SGPA)', w: 280, bold: true },
      { titulo: 'Ocorrências', w: 80, align: 'center' },
      { titulo: 'Tempo Total Descontado', w: 140, align: 'right', color: '#DC2626', bold: true },
      { titulo: 'Média / Ocorrência', w: 140, align: 'right' },
      { titulo: '% do Total Paradas', w: 145.89, align: 'right' }
    ], pMotivos.map(function (m) {
      return {
        cells: [m.rotulo || m.tipo, String(m.qtd || 0), formatarDuracao(m.duracaoMs), formatarDuracao(m.mediaMs), (m.pct || 0) + '%']
      };
    }), { vazioTexto: 'Nenhuma parada registrada no período.' });

    desenharTabela([
      { titulo: 'Fundo / Local onde o Caminhão Parou', w: 250, bold: true },
      { titulo: 'Ocorrências', w: 72, align: 'center' },
      { titulo: 'Principais Motivos no Local', w: 265, wrap: true, maxLines: 2 },
      { titulo: 'Tempo Total', w: 100, align: 'right', color: '#DC2626', bold: true },
      { titulo: '% Paradas', w: 98.89, align: 'right' }
    ], pFundos.map(function (f) {
      return {
        cells: [f.fundoRotulo || 'Não identificado', String(f.qtd || 0), f.principaisMotivos || '-', formatarDuracao(f.duracaoMs), (f.pct || 0) + '%']
      };
    }), { vazioTexto: 'Nenhum fundo com paradas registradas no período.' });

    // 4. Detalhamento dos Ciclos Fechados (Líquido s/ Paradas)
    var fechados = Array.isArray(rel.viagensFechadas) ? rel.viagensFechadas : [];
    desenharTituloSecao('4', 'CICLOS FECHADOS — DETALHAMENTO LÍQUIDO E PARADAS COM FUNDO', fechados.length + ' viagem(ns) concluída(s)');
    var rowsFech = fechados.map(function (c) {
      var tp = c.tempos || {};
      var etapas = formatarDuracao(tp.carregando) + ' / ' + formatarDuracao(tp.ida_carregado) + ' / ' +
        formatarDuracao(tp.descarregando) + ' / ' + formatarDuracao(tp.volta_vazio);
      var parList = Array.isArray(c.paradas) && c.paradas.length
        ? c.paradas.map(function (p) { return limparTextoPdf(p.rotulo) + ' ' + formatarDuracao(p.duracaoMs) + ' [' + limparTextoPdf(p.fundoRotulo || p.local || '-') + ']'; }).join('; ')
        : 'Sem paradas';
      return {
        cells: [
          c.turnoCodigo || '-',
          String(c.frota || c.numero || '-'),
          c.motorista || c.operador || 'Não informado',
          '#' + (c.cicloNumero || 1),
          formatarHoraBrt(c.iniciadoEm) + '-' + formatarHoraBrt(c.encerradoEm),
          etapas,
          (c.fundoDestino || 'Campo') + (c.tratorFrota && c.tratorFrota !== '—' ? (' · T' + c.tratorFrota) : ''),
          parList,
          formatarDuracao(c.totalBrutoMs),
          formatarDuracao(c.totalLiquidoMs != null ? c.totalLiquidoMs : c.totalMs)
        ],
        colors: { 9: '#006C30' }
      };
    });
    desenharTabela([
      { titulo: 'T.', w: 28, align: 'center', bold: true },
      { titulo: 'Frota', w: 42, align: 'center', bold: true },
      { titulo: 'Motorista', w: 96 },
      { titulo: 'Ciclo', w: 34, align: 'center' },
      { titulo: 'Horário', w: 66, align: 'center' },
      { titulo: 'Car/Ida/Des/Vol', w: 102, align: 'center' },
      { titulo: 'Destino / Trator', w: 104, wrap: true, maxLines: 2 },
      { titulo: 'Paradas Descontadas (Motivo · Tempo · Fundo)', w: 206, wrap: true, maxLines: 3 },
      { titulo: 'Bruto', w: 50, align: 'right' },
      { titulo: 'Líquido', w: 57.89, align: 'right', bold: true }
    ], rowsFech, { vazioTexto: 'Nenhum ciclo fechado no período selecionado.' });

    // 5. Opcional: Auditoria Passo a Passo
    var passos = incluirPassos && Array.isArray(rel.passos) ? rel.passos : [];
    if (incluirPassos) {
      desenharTituloSecao('5', 'AUDITORIA PASSO A PASSO DA TELEMETRIA REAL', passos.length + ' evento(s) cronológico(s)');
      var rowsPassos = passos.slice(0, 250).map(function (p) {
        return {
          cells: [
            formatarHoraBrt(p.inicioEm) + '-' + formatarHoraBrt(p.fimEm),
            String(p.frota || '-'),
            p.ehParada ? ('PARADA: ' + (p.paradaRotulo || p.fase)) : (p.fase || '-'),
            p.ehParada ? 'Sim (Desc.)' : 'Produtivo',
            p.fundoRotulo || p.localDesc || '-',
            p.tratorFrota ? ('Trator ' + p.tratorFrota) : '-',
            formatarDuracao(p.duracaoMs),
            (p.velMaxKmh || 0) + ' km/h'
          ],
          colors: { 3: p.ehParada ? '#DC2626' : '#006C30' }
        };
      });
      desenharTabela([
        { titulo: 'Horário', w: 74, align: 'center' },
        { titulo: 'Frota', w: 46, align: 'center', bold: true },
        { titulo: 'Etapa / Evento', w: 185, wrap: true, maxLines: 2 },
        { titulo: 'Tipo', w: 72, align: 'center', bold: true },
        { titulo: 'Fundo / Local', w: 185, wrap: true, maxLines: 2 },
        { titulo: 'Trator', w: 72, align: 'center' },
        { titulo: 'Duração', w: 72, align: 'right' },
        { titulo: 'Vel. Máx.', w: 79.89, align: 'right' }
      ], rowsPassos, { vazioTexto: 'Nenhum passo cronológico gravado para o filtro.' });
    }

    // Rodapé com numeração Página X de Y em todas as páginas
    var totalPags = paginas.length;
    for (var pIdx = 0; pIdx < totalPags; pIdx += 1) {
      var pg = paginas[pIdx];
      pg.line(MARGIN_X, FOOTER_Y + 11, PAGE_W - MARGIN_X, FOOTER_Y + 11, '#CBD5E1', 0.6);
      pg.text('Branco Peres Agronegócio · Monitoramento Transporte de Vinhaça · Ciclo Líquido = Tempo Bruto - Paradas', MARGIN_X, FOOTER_Y, 7.2, { color: '#64748B' });
      pg.text('Página ' + (pIdx + 1) + ' de ' + totalPags, PAGE_W - MARGIN_X, FOOTER_Y, 7.4, { bold: true, color: '#334155', align: 'right' });
    }

    // Montagem binária PDF 1.4 com xref exato em bytes
    // Objetos fixos:
    // 1: Catalog, 2: Pages, 3: Helvetica (WinAnsi), 4: Helvetica-Bold (WinAnsi), [5: ImLogo opcional]
    var objetos = [];
    function addObj(bytes) {
      objetos.push(bytes);
      return objetos.length;
    }

    addObj(new Uint8Array(0)); // placeholder 1 (Catalog)
    addObj(new Uint8Array(0)); // placeholder 2 (Pages)
    addObj(strToBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
    addObj(strToBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'));

    var logoObjId = null;
    if (logoJpeg) {
      var imgDict = strToBytes(
        '<< /Type /XObject /Subtype /Image /Width ' + Math.round(logoW) +
        ' /Height ' + Math.round(logoH) +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + logoJpeg.length + ' >>\nstream\n'
      );
      logoObjId = addObj(concatBytes([imgDict, logoJpeg, strToBytes('\nendstream')]));
    }

    var pageIds = [];
    for (var i = 0; i < paginas.length; i += 1) {
      var contentBytes = paginas[i].toBytes();
      var streamObj = concatBytes([
        strToBytes('<< /Length ' + contentBytes.length + ' >>\nstream\n'),
        contentBytes,
        strToBytes('\nendstream')
      ]);
      var contentId = addObj(streamObj);
      var xobjEntry = logoObjId ? (' /XObject << /ImLogo ' + logoObjId + ' 0 R >>') : '';
      var pageDict = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PAGE_W.toFixed(2) + ' ' + PAGE_H.toFixed(2) + ']' +
        ' /Resources << /Font << /F1 3 0 R /F2 4 0 R >>' + xobjEntry + ' >>' +
        ' /Contents ' + contentId + ' 0 R >>';
      pageIds.push(addObj(strToBytes(pageDict)));
    }

    objetos[0] = strToBytes('<< /Type /Catalog /Pages 2 0 R >>');
    objetos[1] = strToBytes('<< /Type /Pages /Kids [' + pageIds.map(function (id) { return id + ' 0 R'; }).join(' ') + '] /Count ' + pageIds.length + ' >>');

    var header = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2D, 0x31, 0x2E, 0x34, 0x0A, 0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]);
    var parts = [header];
    var offsets = [0];
    var bytePos = header.length;

    for (var oIdx = 0; oIdx < objetos.length; oIdx += 1) {
      offsets.push(bytePos);
      var prefix = strToBytes((oIdx + 1) + ' 0 obj\n');
      var suffix = strToBytes('\nendobj\n');
      var body = objetos[oIdx];
      parts.push(prefix, body, suffix);
      bytePos += prefix.length + body.length + suffix.length;
    }

    var xrefStart = bytePos;
    var xrefLines = ['xref\n0 ' + (objetos.length + 1) + '\n0000000000 65535 f \n'];
    for (var xIdx = 1; xIdx <= objetos.length; xIdx += 1) {
      var offStr = String(offsets[xIdx]);
      while (offStr.length < 10) offStr = '0' + offStr;
      xrefLines.push(offStr + ' 00000 n \n');
    }
    xrefLines.push('trailer\n<< /Size ' + (objetos.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF\n');
    parts.push(strToBytes(xrefLines.join('')));

    return concatBytes(parts);
  }

  function carregarLogoJpeg(urls) {
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
      return Promise.resolve(null);
    }
    var lista = Array.isArray(urls) && urls.length ? urls : ['/logo-branco-peres.png', '/icons/logo.png'];
    function tentar(idx) {
      if (idx >= lista.length) return Promise.resolve(null);
      return new Promise(function (resolve) {
        var img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = function () {
          try {
            var w = img.naturalWidth || img.width || 240;
            var h = img.naturalHeight || img.height || 100;
            var maxW = 360;
            var scale = w > maxW ? (maxW / w) : 1;
            var cw = Math.max(32, Math.round(w * scale));
            var ch = Math.max(24, Math.round(h * scale));
            var canvas = document.createElement('canvas');
            canvas.width = cw;
            canvas.height = ch;
            var ctx = canvas.getContext('2d');
            ctx.fillStyle = '#0B1A2B';
            ctx.fillRect(0, 0, cw, ch);
            ctx.drawImage(img, 0, 0, cw, ch);
            var dataUrl = canvas.toDataURL('image/jpeg', 0.92);
            var b64 = dataUrl.split(',')[1] || '';
            var bin = atob(b64);
            var bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
            resolve({ bytes: bytes, width: cw, height: ch });
          } catch (_e) {
            resolve(null);
          }
        };
        img.onerror = function () { resolve(null); };
        img.src = lista[idx];
      }).then(function (res) { return res || tentar(idx + 1); });
    }
    return tentar(0);
  }

  function baixarRelatorioPdf(relatorio, opcoes) {
    var o = opcoes && typeof opcoes === 'object' ? opcoes : {};
    var promLogo = o.logoJpegBytes
      ? Promise.resolve({ bytes: o.logoJpegBytes, width: o.logoWidth || 240, height: o.logoHeight || 100 })
      : carregarLogoJpeg(o.logoUrls);

    return promLogo.then(function (logoInfo) {
      var bytes = gerarPdfBytes(relatorio, Object.assign({}, o, logoInfo ? {
        logoJpegBytes: logoInfo.bytes,
        logoWidth: logoInfo.width,
        logoHeight: logoInfo.height
      } : {}));
      var dIni = (relatorio && relatorio.periodo && relatorio.periodo.dataInicio) || 'hoje';
      var tFil = (relatorio && relatorio.periodo && relatorio.periodo.turnoFiltro) || 'todos';
      var nomeArquivo = o.nomeArquivo || ('Relatorio-Vinhaca-BrancoPeres-' + dIni + '-' + tFil + '.pdf');

      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof document !== 'undefined') {
        var blob = new Blob([bytes], { type: 'application/pdf' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = nomeArquivo;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
          try { document.body.removeChild(a); URL.revokeObjectURL(url); } catch (_e) { /* ignore */ }
        }, 1500);
      }
      var textoPdf = '';
      for (var i = 0; i < Math.min(bytes.length, 65536); i += 1) textoPdf += String.fromCharCode(bytes[i]);
      var mCount = /\/Count\s+(\d+)/.exec(textoPdf);
      return {
        ok: true,
        nomeArquivo: nomeArquivo,
        tamanhoBytes: bytes.length,
        paginas: mCount ? Number(mCount[1]) : 1,
        usouLogoImagem: Boolean(logoInfo && logoInfo.bytes)
      };
    });
  }

  function escHtml(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function gerarHtmlImpressao(relatorio) {
    var rel = relatorio || {};
    var kpi = rel.kpisGerais || {};
    var turnos = Array.isArray(rel.mediasPorTurno) ? rel.mediasPorTurno : [];
    var rowsT = turnos.map(function (t) {
      return '<tr><td><strong>' + escHtml(t.turnoNome) + '</strong></td><td>' + (t.ciclosFechados || 0) + '</td><td>' +
        (t.viagensIncompletas || 0) + '</td><td>' + formatarDuracao(t.mediaParadasMs) + '</td><td><strong>' +
        formatarDuracao(t.mediaLiquidaMs) + '</strong></td><td>' + (t.eficienciaLiquidaPct || 0) + '%</td></tr>';
    }).join('');
    return '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Relatório Transporte de Vinhaça — Branco Peres</title>' +
      '<style>body{font-family:system-ui,sans-serif;margin:20px;color:#0f172a}header{background:#0b1a2b;color:#fff;padding:14px 18px;border-bottom:4px solid #006c30;display:flex;align-items:center;gap:14px}header img{height:44px}table{width:100%;border-collapse:collapse;margin:14px 0;font-size:12px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left}th{background:#0f253e;color:#fff}</style></head><body>' +
      '<header><img src="/logo-branco-peres.png" alt="Branco Peres" onerror="this.style.display=\'none\'"><div><h2 style="margin:0">Branco Peres Agronegócio — Transporte de Vinhaça</h2><small>' +
      escHtml((rel.periodo && rel.periodo.rotulo) || '') + '</small></div></header>' +
      '<p><strong>Ciclos Fechados:</strong> ' + (kpi.ciclosFechados || 0) + ' · <strong>Viagens Incompletas:</strong> ' + (kpi.viagensIncompletas || 0) + ' · <strong>Média Líquida (s/ paradas):</strong> ' + formatarDuracao(kpi.mediaLiquidaMs) + ' · <strong>Total Paradas:</strong> ' + formatarDuracao(kpi.totalParadasMs) + '</p>' +
      '<table><thead><tr><th>Turno</th><th>Fechados</th><th>Incompletas</th><th>Média Paradas</th><th>Média Líquida</th><th>Eficiência</th></tr></thead><tbody>' + rowsT + '</tbody></table>' +
      '</body></html>';
  }

  return {
    gerarPdfBytes: gerarPdfBytes,
    carregarLogoJpeg: carregarLogoJpeg,
    baixarRelatorioPdf: baixarRelatorioPdf,
    gerarHtmlImpressao: gerarHtmlImpressao
  };
}));
