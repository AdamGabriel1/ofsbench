#!/usr/bin/env node
/*
 * Ofsbench — relatórios de desempenho de programas OFS.
 *
 * Node puro, sem dependências. Três comandos:
 *
 *   node ofsbench.js medir     [--runs N] [--saida arq.json] [--ofs CAMINHO]
 *                             [--pasta DIR] [--compilar]
 *   node ofsbench.js relatorio  resultados.json [--saida rel.html]
 *   node ofsbench.js comparar   resultados-A.json resultados-B.json [--saida rel.html]
 *
 * `medir` roda cada programa N vezes (padrão 5), DESCARTA a primeira
 * execução (aquecimento: caches do launcher e do sistema de arquivos)
 * e calcula, das restantes, a mediana e a variação (desvio absoluto
 * médio em relação à mediana, além de mínimo e máximo).
 *
 * Duas medições por programa, sempre:
 *   analisar — `ofs check` (só análise: leitura, léxico, parser, tipos)
 *   executar — `ofs run`  (interpretação completa, entrada fechada)
 * com `--compilar`, uma terceira:
 *   compilar — `ofs build` (binário nativo; precisa do clang)
 *
 * O JSON é versionado (esquema "ofsbench/1") e traz a versão do ofs,
 * a data (UTC) e a máquina — com identificador GENÉRICO (plataforma,
 * arquitetura, nº de CPUs): sem nome de usuário, sem hostname real.
 *
 * O compilador é procurado em --ofs, OFSBENCH_OFS, LAPIDA_OFS e `ofs`
 * no PATH. O launcher do ofs precisa do clang no PATH (documentado no
 * README).
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

// ------------------------------------------------------------------ flags

function lerFlags(args) {
  const flags = { _: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const nome = args[i].slice(2);
      if (i + 1 < args.length && !args[i + 1].startsWith("--")) {
        flags[nome] = args[++i];
      } else {
        flags[nome] = true;
      }
    } else {
      flags._.push(args[i]);
    }
  }
  return flags;
}

// ------------------------------------------------------------ estatística

/** Mediana: elemento do meio; com número par de amostras, a média
 *  dos dois do meio. */
function mediana(amostras) {
  if (amostras.length === 0) return null;
  const v = [...amostras].sort((a, b) => a - b);
  const meio = Math.floor(v.length / 2);
  if (v.length % 2 === 1) return v[meio];
  return (v[meio - 1] + v[meio]) / 2;
}

/** Desvio absoluto médio em relação à mediana (variação robusta). */
function mad(amostras, med) {
  if (amostras.length === 0) return null;
  const m = med === undefined ? mediana(amostras) : med;
  return amostras.reduce((s, x) => s + Math.abs(x - m), 0) / amostras.length;
}

/** Arredonda para 3 casas sem virar notação exponencial. */
function ar3(x) {
  return Math.round(x * 1000) / 1000;
}

function estatisticas(amostrasMs) {
  if (amostrasMs.length === 0) return null;
  const med = mediana(amostrasMs);
  return {
    mediana_ms: ar3(med),
    mad_ms: ar3(mad(amostrasMs, med)),
    min_ms: ar3(Math.min(...amostrasMs)),
    max_ms: ar3(Math.max(...amostrasMs)),
    amostras_ms: amostrasMs.map(ar3),
  };
}

// --------------------------------------------------------------- o ofs

function acharOfs(explicito) {
  const candidatos = [
    explicito,
    process.env.OFSBENCH_OFS,
    process.env.LAPIDA_OFS,
  ].filter((v) => v && String(v).trim() !== "");
  for (const c of candidatos) {
    // nome sem barra (ex.: "ofs") é resolvido pelo PATH, não pelo diretório atual
    if (!/[\\/]/.test(c)) return c;
    if (fs.existsSync(c)) return c;
    throw new Error(`o caminho de ofs não existe: ${c}`);
  }
  return "ofs"; // deixa o PATH decidir (spawnSync acha)
}

function versaoOfs(ofs) {
  const r = spawnSync(ofs, ["--version"], { encoding: "utf8", timeout: 10000 });
  const texto = (r.stdout || "") + (r.stderr || "");
  const m = /ofs (\S+)/.exec(texto);
  return m ? `ofs ${m[1]}` : "ofs (versão desconhecida)";
}

/** Uma medição: roda o comando e devolve a duração em ms (ou null se
 *  o comando falhou; o código de saída é devolvido junto). */
function medirUmaVez(ofs, comando, arquivo, extra, saidaBuild) {
  const args = [comando, arquivo, ...(extra || [])];
  if (saidaBuild) args.push("-o", saidaBuild);
  const t0 = process.hrtime.bigint();
  const r = spawnSync(ofs, args, {
    encoding: "utf8",
    timeout: 60_000,
    input: "", // entrada padrão fechada (programas que leem, recebem EOF)
  });
  const durMs = Number(process.hrtime.bigint() - t0) / 1e6;
  // r.error: o processo nem iniciou (status é null); ENOENT = binário não achado
  const erro = r.error
    ? r.error.code === "ENOENT"
      ? `ofs não encontrado (${ofs}): confira --ofs, OFSBENCH_OFS, LAPIDA_OFS ou o PATH`
      : `ofs não iniciou (${r.error.code || r.error.message})`
    : null;
  return { durMs, codigo: r.status, erro };
}

/** Uma métrica completa: runs execuções, descarta a primeira,
 *  estatística das restantes. Devolve null se TODAS falharam (com o
 *  motivo na chave `motivo`). */
async function medirMetrica(ofs, comando, arquivo, runs, extra, preparar) {
  const amostras = [];
  let falhou = 0;
  let ultimoErro = "";
  for (let i = 0; i < runs; i++) {
    const saida = preparar ? preparar(i) : null; // ex.: caminho do build
    const { durMs, codigo, erro } = medirUmaVez(ofs, comando, arquivo, extra, saida);
    if (codigo === 0) {
      amostras.push(durMs);
    } else {
      falhou++;
      ultimoErro = erro || `código ${codigo}`;
    }
    if (saida) {
      try {
        fs.rmSync(path.dirname(saida), { recursive: true, force: true });
      } catch {}
    }
  }
  if (amostras.length === 0) {
    return { motivo: `falhou em todas as execuções (${ultimoErro})` };
  }
  // descarta a primeira execução bem-sucedida (aquecimento)
  const uteis = amostras.slice(1);
  if (uteis.length === 0) {
    return { motivo: "só 1 execução útil: aumento --runs" };
  }
  return estatisticas(uteis);
}

// --------------------------------------------------------------- medir

async function cmdMedir(flags) {
  const runs = Math.max(2, Number(flags.runs) || 5);
  const ofs = acharOfs(flags.ofs);
  const versao = versaoOfs(ofs);

  // programas: pasta explícita (*.ofs) ou o manifesto da suíte
  let programas; // [{arquivo, base}]
  if (flags.pasta) {
    programas = fs
      .readdirSync(flags.pasta)
      .filter((f) => f.endsWith(".ofs"))
      .sort()
      .map((f) => ({ arquivo: f, base: path.join(flags.pasta, f) }));
  } else {
    const pasta = path.join(__dirname, "programas");
    programas = fs
      .readdirSync(pasta)
      .filter((f) => f.endsWith(".ofs"))
      .sort()
      .map((f) => ({ arquivo: f, base: path.join(pasta, f) }));
  }
  if (programas.length === 0) {
    throw new Error("nenhum programa .ofs encontrado");
  }

  const os_ = require("os");
  const resultado = {
    esquema: "ofsbench/1",
    gerado: new Date().toISOString(),
    ofs: { caminho: path.basename(String(ofs)), versao: versao },
    maquina: {
      // identificador GENÉRICO: nada de hostname ou nome de usuário
      id: `generico-${process.platform}-${process.arch}-${os_.cpus().length}cpus`,
      plataforma: process.platform,
      arquitetura: process.arch,
      cpus: os_.cpus().length,
      memoria_mb: Math.round(os_.totalmem() / 1024 / 1024),
      node: process.version,
    },
    runs,
    descartadas: 1,
    metricas: flags.compilar
      ? ["analisar", "executar", "compilar"]
      : ["analisar", "executar"],
    resultados: [],
  };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-"));
  for (const { arquivo, base } of programas) {
    const entrada = {
      arquivo,
      analisar: await medirMetrica(ofs, "check", base, runs),
      executar: await medirMetrica(ofs, "run", base, runs),
    };
    if (flags.compilar) {
      entrada.compilar = await medirMetrica(ofs, "build", base, runs, [], (i) => {
        const dir = path.join(tmpBase, `${arquivo}-${i}`);
        fs.mkdirSync(dir, { recursive: true });
        return path.join(dir, "prog");
      });
    }
    resultado.resultados.push(entrada);
    process.stderr.write(`medido: ${arquivo}\n`);
  }
  try {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  } catch {}

  const json = JSON.stringify(resultado, null, 2) + "\n";
  if (flags.saida) {
    fs.writeFileSync(flags.saida, json);
    process.stderr.write(`gravado: ${flags.saida}\n`);
    return json;
  }
  process.stdout.write(json);
  return json;
}

// ------------------------------------------------------------- relatório

function esc(t) {
  return String(t)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmt(ms) {
  if (ms === null || ms === undefined) return "—";
  return ms.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " ms";
}

function fmtDelta(pct) {
  if (pct === null || pct === undefined) return "—";
  const s = pct.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  return (pct >= 0 ? "+" : "") + s + "%";
}

/** Gráfico de barras horizontal em SVG puro (sem CDN, sem JS).
 *  series: [{nome, a, b}] — a e b em ms (podem ser null). */
function graficoBarras(series, rotuloA, rotuloB) {
  const maxValor = Math.max(
    1,
    ...series.flatMap((s) => [s.a || 0, s.b || 0])
  );
  const nomeLarg = 140;
  const barraAltura = 16;
  const barraEspaco = 4;
  const grupoEspaco = 14;
  const legendaAltura = 26;
  const larguraValor = 90;
  const larguraTotal = 900;
  const larguraUtil = larguraTotal - nomeLarg - larguraValor;

  let y = legendaAltura + 10;
  const grupos = [];
  const barras = [];
  const textos = [];

  for (const s of series) {
    const yA = y;
    const yB = y + barraAltura + barraEspaco / 2;
    if (s.a !== null && s.a !== undefined) {
      const wA = Math.max(2, (s.a / maxValor) * larguraUtil);
      barras.push(
        `<rect x="${nomeLarg}" y="${yA}" width="${wA.toFixed(1)}" height="${barraAltura}" rx="2" fill="#60a5fa"/>` +
          `<text x="${(nomeLarg + wA + 8).toFixed(1)}" y="${(yA + barraAltura - 4).toFixed(1)}" font-size="11" fill="#e8ecf3">${fmt(s.a)}</text>`
      );
    }
    if (s.b !== null && s.b !== undefined) {
      const wB = Math.max(2, (s.b / maxValor) * larguraUtil);
      barras.push(
        `<rect x="${nomeLarg}" y="${yB}" width="${wB.toFixed(1)}" height="${barraAltura}" rx="2" fill="#ffb86c"/>` +
          `<text x="${(nomeLarg + wB + 8).toFixed(1)}" y="${(yB + barraAltura - 4).toFixed(1)}" font-size="11" fill="#e8ecf3">${fmt(s.b)}</text>`
      );
    }
    grupos.push(
      `<text x="${nomeLarg - 10}" y="${(yA + barraAltura + 2).toFixed(1)}" font-size="12" text-anchor="end" fill="#a8b3c4">${esc(s.nome)}</text>`
    );
    y = yB + barraAltura + grupoEspaco;
  }
  const alturaTotal = y + 4;

  return `<svg viewBox="0 0 ${larguraTotal} ${alturaTotal}" width="100%" role="img" aria-label="Gráfico de barras: mediana de cada programa" xmlns="http://www.w3.org/2000/svg">
  <g>
    <rect x="${nomeLarg}" y="4" width="10" height="10" fill="#60a5fa"/>
    <text x="${nomeLarg + 16}" y="13" font-size="12" fill="#e8ecf3">${esc(rotuloA)}</text>
    <rect x="${nomeLarg + 220}" y="4" width="10" height="10" fill="#ffb86c"/>
    <text x="${nomeLarg + 236}" y="13" font-size="12" fill="#e8ecf3">${esc(rotuloB)}</text>
  </g>
  ${grupos.join("\n  ")}
  ${barras.join("\n  ")}
</svg>`;
}

function paginaHtml(titulo, corpo) {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titulo)}</title>
<style>
:root{--fundo:#10141b;--painel:#171d26;--borda:#2a3444;--texto:#e8ecf3;--suave:#a8b3c4;--acento-foco:#60a5fa}
*{box-sizing:border-box}
body{margin:0;background:var(--fundo);color:var(--texto);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.55}
main{max-width:1000px;margin:0 auto;padding:1.5rem 1.25rem}
h1{font-size:1.5rem}h2{font-size:1.15rem}
table{border-collapse:collapse;width:100%;font-size:.95rem}
th,td{padding:.45rem .6rem;border-bottom:1px solid var(--borda);text-align:right}
th:first-child,td:first-child{text-align:left}
thead th{background:var(--painel)}
tbody tr:hover{background:var(--painel)}
caption{caption-side:bottom;color:var(--suave);font-size:.85rem;text-align:left;padding-top:.5rem}
.nulo{color:var(--suave)}
p.suave{color:var(--suave);font-size:.9rem}
svg{background:var(--painel);border:1px solid var(--borda);border-radius:8px;padding:.5rem;margin:.5rem 0 1.5rem}
.delta-neg{color:#7ce0b3}.delta-pos{color:#ff9d9d}
a{color:var(--acento-foco)}
</style>
</head>
<body>
<main>
${corpo}
<p class="suave">Ofsbench — gerado localmente, sem chamadas de rede. Os tempos
dependem da máquina; compare medições da mesma máquina.</p>
</main>
</body>
</html>
`;
}

function lerJson(caminho) {
  const j = JSON.parse(fs.readFileSync(caminho, "utf8"));
  if (j.esquema !== "ofsbench/1") {
    throw new Error(`${caminho}: esquema inesperado "${j.esquema}" (esperado ofsbench/1)`);
  }
  return j;
}

function cmdRelatorio(flags) {
  const arquivo = flags._[1];
  if (!arquivo) throw new Error("uso: relatorio resultados.json [--saida rel.html]");
  const j = lerJson(arquivo);
  const metrica = flags.metrica || "executar";

  const linhas = j.resultados
    .map((r) => {
      const m = r[metrica];
      const val = m && m.mediana_ms !== undefined ? fmt(m.mediana_ms) : `<span class="nulo">(${esc(m ? m.motivo : "não medida")})</span>`;
      const madv = m && m.mediana_ms !== undefined ? fmt(m.mad_ms) : "—";
      return `<tr><td>${esc(r.arquivo)}</td><td>${val}</td><td>${madv}</td><td>${m && m.min_ms !== undefined ? fmt(m.min_ms) : "—"}</td><td>${m && m.max_ms !== undefined ? fmt(m.max_ms) : "—"}</td></tr>`;
    })
    .join("\n");

  const series = j.resultados.map((r) => ({
    nome: r.arquivo,
    a: r[metrica] && r[metrica].mediana_ms,
    b: null,
  }));

  const corpo = `<h1>Ofsbench — ${esc(j.ofs.versao)}</h1>
<p class="suave">Métrica: ${esc(metrica)} · ${j.runs} execuções por programa (1 descartada) ·
máquina ${esc(j.maquina.id)} · ${esc(j.gerado)} · esquema ${esc(j.esquema)}</p>
<h2>Mediana por programa</h2>
${graficoBarras(series, j.ofs.versao, "—")}
<h2>Tabela completa</h2>
<table>
<thead><tr><th>programa</th><th>mediana</th><th>variação (MAD)</th><th>mínimo</th><th>máximo</th></tr></thead>
<tbody>
${linhas}
</tbody>
<caption>Tempo total do processo (inclui o launcher do compilador), em
milissegundos. Variação = desvio absoluto médio em relação à mediana.</caption>
</table>`;

  const html = paginaHtml(`Ofsbench — ${j.ofs.versao}`, corpo);
  gravarOuMostrar(flags.saida, html);
  return html;
}

function cmdComparar(flags) {
  const a = flags._[1];
  const b = flags._[2];
  if (!a || !b) {
    throw new Error("uso: comparar resultados-A.json resultados-B.json [--saida rel.html] [--metrica executar|analisar|compilar]");
  }
  const ja = lerJson(a);
  const jb = lerJson(b);
  const metrica = flags.metrica || "executar";

  const porArquivo = new Map(jb.resultados.map((r) => [r.arquivo, r]));
  const linhas = [];
  const series = [];
  for (const ra of ja.resultados) {
    const rb = porArquivo.get(ra.arquivo);
    const ma = ra[metrica];
    const mb = rb ? rb[metrica] : null;
    const va = ma && ma.mediana_ms;
    const vb = mb && mb.mediana_ms;
    let delta = null;
    if (va !== undefined && vb !== undefined && va !== 0) {
      delta = ((vb - va) / va) * 100;
    }
    const celula = (v, m) =>
      v !== undefined ? fmt(v) : `<span class="nulo">(${esc(m ? m.motivo : "não medida")})</span>`;
    const deltaHtml =
      delta === null
        ? "—"
        : `<span class="${delta <= 0 ? "delta-neg" : "delta-pos"}">${fmtDelta(delta)}</span>`;
    linhas.push(
      `<tr><td>${esc(ra.arquivo)}</td><td>${celula(va, ma)}</td><td>${celula(vb, mb)}</td><td>${deltaHtml}</td></tr>`
    );
    series.push({ nome: ra.arquivo, a: va, b: vb });
  }

  const corpo = `<h1>Ofsbench — comparação</h1>
<p class="suave">${esc(ja.ofs.versao)} vs ${esc(jb.ofs.versao)} · métrica: ${esc(metrica)} ·
${Math.min(ja.runs, jb.runs)} execuções por programa (1 descartada) ·
máquina ${esc(ja.maquina.id)}</p>
<h2>Mediana por programa</h2>
${graficoBarras(series, ja.ofs.versao, jb.ofs.versao)}
<h2>Tabela completa</h2>
<table>
<thead><tr><th>programa</th><th>${esc(ja.ofs.versao)}</th><th>${esc(jb.ofs.versao)}</th><th>variação B vs A</th></tr></thead>
<tbody>
${linhas.join("\n")}
</tbody>
<caption>Mediana em milissegundos; variação percentual de A para B
(negativo = B mais rápido). Tempo total do processo, launcher incluso.</caption>
</table>`;

  const html = paginaHtml(`Ofsbench — ${ja.ofs.versao} vs ${jb.ofs.versao}`, corpo);
  gravarOuMostrar(flags.saida, html);
  return html;
}

/** Regressão simples: sai com código 1 se alguma mediana de B passou do
 *  limite percentual em relação a A. Não é teste estatístico. */
function cmdRegredir(flags) {
  const a = flags._[1];
  const b = flags._[2];
  if (!a || !b) {
    throw new Error("uso: regredir base.json atual.json [--limite PCT] [--metrica executar|analisar|compilar]");
  }
  const limite = flags.limite === undefined ? 20 : Number(flags.limite);
  if (!Number.isFinite(limite) || limite < 0) {
    throw new Error("--limite tem que ser um percentual >= 0 (padrão 20)");
  }
  const metrica = flags.metrica || "executar";
  const ja = lerJson(a);
  const jb = lerJson(b);
  const porArquivo = new Map(jb.resultados.map((r) => [r.arquivo, r]));
  const problemas = [];
  for (const ra of ja.resultados) {
    const va = ra[metrica] ? ra[metrica].mediana_ms : undefined;
    const rb = porArquivo.get(ra.arquivo);
    const vb = rb && rb[metrica] ? rb[metrica].mediana_ms : undefined;
    if (va === undefined || vb === undefined || !(va > 0)) {
      problemas.push(`${ra.arquivo}: sem medida em um dos lados (não dá para afirmar regressão)`);
      continue;
    }
    const delta = ((vb - va) / va) * 100;
    if (delta > limite) {
      problemas.push(`${ra.arquivo}: ${fmt(va)} -> ${fmt(vb)} (${fmtDelta(delta)}, limite +${limite}%)`);
    }
  }
  process.stdout.write(
    `regressão ${metrica}: ${ja.ofs.versao} -> ${jb.ofs.versao}, ${ja.resultados.length} programas, limite +${limite}%\n`
  );
  for (const p of problemas) process.stdout.write(`  REGRESSÃO ${p}\n`);
  if (problemas.length) process.exitCode = 1;
  else process.stdout.write("  ok: nenhuma mediana acima do limite\n");
}

function gravarOuMostrar(saida, conteudo) {
  if (saida) {
    fs.writeFileSync(saida, conteudo);
    process.stderr.write(`gravado: ${saida}\n`);
  } else {
    process.stdout.write(conteudo);
  }
}

// ------------------------------------------------------------------ main

const USO = `Ofsbench — relatórios de desempenho de programas OFS

uso:
  node ofsbench.js medir [--runs N] [--saida arq.json] [--ofs CAMINHO]
                         [--pasta DIR] [--compilar]
  node ofsbench.js relatorio resultados.json [--saida rel.html]
                                  [--metrica analisar|executar|compilar]
  node ofsbench.js comparar A.json B.json [--saida rel.html]
                                  [--metrica analisar|executar|compilar]
  node ofsbench.js regredir base.json atual.json [--limite 20]
                                  [--metrica analisar|executar|compilar]

padrões: --runs 5 · --ofs em OFSBENCH_OFS, LAPIDA_OFS ou PATH ·
métrica padrão: executar`;

function main() {
  const flags = lerFlags(process.argv.slice(2));
  const cmd = flags._[0];
  try {
    if (cmd === "medir") {
      void cmdMedir(flags);
    } else if (cmd === "relatorio") {
      cmdRelatorio(flags);
    } else if (cmd === "comparar") {
      cmdComparar(flags);
    } else if (cmd === "regredir") {
      cmdRegredir(flags);
    } else {
      process.stdout.write(USO + "\n");
      process.exitCode = cmd ? 1 : 0;
    }
  } catch (e) {
    process.stderr.write(`erro: ${e.message}\n\n${USO}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  mediana,
  mad,
  estatisticas,
  graficoBarras,
  acharOfs,
  versaoOfs,
  medirMetrica,
  lerFlags,
};
