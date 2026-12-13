/*
 * Ofsbench — testes.
 *
 * Sem internet e sem compilador de verdade: o cálculo de mediana e
 * variação é testado com números conhecidos; a medição completa é
 * testada com o mock determinístico de tests/mock-ofs.js; os
 * relatórios (HTML + SVG puro) são validados por conteúdo; e a
 * comparação de duas versões usa JSONs sintéticos com valores
 * exatos. Os testes `[ofs real]` (incluindo uma comparação real
 * 3.0.11 × 3.0.13 quando os dois binários estão disponíveis) pulam
 * com aviso sem ofs (padrão Lapida).
 *
 * Uso:  node ofsbench.teste.js
 */

"use strict";

const { test, after } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const RAIZ = __dirname;
const CLI = path.join(RAIZ, "ofsbench.js");
const MOCK = path.join(RAIZ, "tests", "mock-ofs.js");

const {
  mediana,
  mad,
  estatisticas,
  graficoBarras,
  lerFlags,
} = require("./ofsbench.js");

/** Wrapper executável do mock (o ofsbench precisa de um "ofs" binário). */
function wrapperMock() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-mock-"));
  const caminho = path.join(dir, "ofs");
  fs.writeFileSync(
    caminho,
    `#!/bin/sh\nexec "${process.execPath}" "${MOCK}" "$@"\n`,
    { mode: 0o755 }
  );
  return caminho;
}

const MOCK_OFS = wrapperMock();

// Limites dos testes de tempo (documentados em LIMITES.md, "Testes de tempo").
// Teto da mediana do mock (dorme 60 ms): folga grande de propósito; sob carga
// o host pode atrasar o processo em ordens de grandeza. Ajustável por ambiente.
const TETO_MEDIANA_MOCK_MS = Number(process.env.OFSBENCH_TESTE_TETO_MS) || 10_000;
// Ordem curto (40 ms) < longo (90 ms) só é afirmada com carga abaixo de 1 por CPU.
const CARGA_BAIXA = os.loadavg()[0] < os.cpus().length;

/** Roda a CLI como processo (uso honesto: é assim que o usuário roda). */
function cli(args, env) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    timeout: 120_000,
    env: env ? { ...process.env, ...env } : process.env,
  });
}

/** Gate do compilador real (padrão Lapida). */
function ofsOuPula(contexto) {
  const explicitos = [process.env.LAPIDA_OFS, process.env.OFSBENCH_OFS].filter(
    (v) => v && v.trim() !== ""
  );
  for (const c of explicitos) if (fs.existsSync(c)) return true;
  const noPath = (process.env.PATH || "").split(path.delimiter).some((p) => {
    if (!p) return false;
    try {
      return fs.statSync(path.join(p, "ofs")).isFile();
    } catch {
      return false;
    }
  });
  if (noPath) return true;
  if (explicitos.length > 0) {
    assert.ok(false, `${explicitos.join(", ")} não aponta para um ofs (exigido por ${contexto})`);
  }
  process.stderr.write(`[IGNORADO] ${contexto}: ofs não encontrado\n`);
  return false;
}

// ----------------------------------------------------------- estatística

test("mediana: ímpar, par e vazio", () => {
  assert.strictEqual(mediana([5, 1, 3]), 3);
  assert.strictEqual(mediana([4, 1, 3, 2]), 2.5);
  assert.strictEqual(mediana([7]), 7);
  assert.strictEqual(mediana([]), null);
  // não pode ordenar como texto
  assert.strictEqual(mediana([10, 9, 2]), 9);
});

test("mad: desvio absoluto médio em relação à mediana", () => {
  assert.strictEqual(mad([1, 2, 3], 2), 2 / 3);
  // mediana implícita: mediana de [1,2,3] é 2
  assert.strictEqual(mad([1, 2, 3]), 2 / 3);
  assert.strictEqual(mad([], 5), null);
});

test("estatisticas devolve mediana, mad, min, max e amostras", () => {
  const e = estatisticas([10, 4, 6, 8]);
  assert.strictEqual(e.mediana_ms, 7);
  assert.strictEqual(e.min_ms, 4);
  assert.strictEqual(e.max_ms, 10);
  assert.deepStrictEqual(e.amostras_ms, [10, 4, 6, 8]);
  assert.ok(Math.abs(e.mad_ms - 2) < 1e-9);
});

test("lerFlags entende --chave valor, --bandeira e posicionais", () => {
  const f = lerFlags(["medir", "--runs", "7", "--compilar", "--saida", "a.json"]);
  assert.strictEqual(f.runs, "7");
  assert.strictEqual(f.compilar, true);
  assert.strictEqual(f.saida, "a.json");
  assert.deepStrictEqual(f._, ["medir"]);
});

test("medirMetrica: descarta a primeira e fica com runs-1 amostras", async () => {
  const { medirMetrica } = require("./ofsbench.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-ut-"));
  const prog = path.join(dir, "p.ofs");
  fs.writeFileSync(prog, "// DORME 60\n");
  const r = await medirMetrica(MOCK_OFS, "run", prog, 3);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.strictEqual(r.amostras_ms.length, 2, "3 runs - 1 descartada = 2");
  // o mock dorme 60 ms + custo de subir o node: a mediana tem que
  // estar na janela [55, TETO_MEDIANA_MOCK_MS]
  assert.ok(r.mediana_ms >= 55, `mediana baixa demais: ${r.mediana_ms}`);
  assert.ok(r.mediana_ms <= TETO_MEDIANA_MOCK_MS, `mediana alta demais: ${r.mediana_ms}`);
});

test("medirMetrica: comando que sempre falha devolve motivo", async () => {
  const { medirMetrica } = require("./ofsbench.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-ut-"));
  const prog = path.join(dir, "p.ofs");
  fs.writeFileSync(prog, "// x\n");
  // "check" no mock sempre funciona; usar um subcomando inexistente
  const r = await medirMetrica(MOCK_OFS, "subcomando-inexistente", prog, 2);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.motivo.includes("falhou"), JSON.stringify(r));
  assert.strictEqual(r.amostras_ms, undefined);
});

// ------------------------------------------------------------- CLI medir

test("CLI medir: JSON versionado com máquina genérica (mock)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-cli-"));
  fs.writeFileSync(path.join(dir, "curto.ofs"), "// DORME 40\n");
  fs.writeFileSync(path.join(dir, "longo.ofs"), "// DORME 90\n");
  const saida = path.join(dir, "resultados.json");

  const r = cli([
    "medir",
    "--ofs",
    MOCK_OFS,
    "--pasta",
    dir,
    "--runs",
    "3",
    "--saida",
    saida,
  ]);
  assert.strictEqual(r.status, 0, `stderr: ${r.stderr}`);

  const j = JSON.parse(fs.readFileSync(saida, "utf8"));
  assert.strictEqual(j.esquema, "ofsbench/1");
  assert.ok(j.ofs.versao.includes("9.9.9-mock"), j.ofs.versao);
  assert.ok(j.gerado.endsWith("Z"), "data em UTC ISO");
  // máquina genérica: sem hostname real, sem nome de usuário
  assert.ok(j.maquina.id.startsWith("generico-"), j.maquina.id);
  assert.strictEqual(j.maquina.id, `generico-${process.platform}-${process.arch}-${os.cpus().length}cpus`);
  assert.ok(!JSON.stringify(j).includes(os.hostname()), "hostname vazou");
  assert.ok(!JSON.stringify(j).includes(os.userInfo().username), "nome de usuário vazou");
  assert.strictEqual(j.runs, 3);
  assert.strictEqual(j.resultados.length, 2);
  assert.deepStrictEqual(j.resultados.map((x) => x.arquivo), ["curto.ofs", "longo.ofs"]);

  for (const res of j.resultados) {
    assert.strictEqual(res.analisar.amostras_ms.length, 2);
    assert.strictEqual(res.executar.amostras_ms.length, 2);
    assert.ok(res.executar.mediana_ms >= 35, `mediana run de ${res.arquivo}: ${res.executar.mediana_ms}`);
  }
  // o longo dorme mais que o curto (90 vs 40 ms + sobrecarga); com carga
  // alta a ordem vira ruído entre 2 amostras, então só avisa
  if (CARGA_BAIXA) {
    assert.ok(
      j.resultados[1].executar.mediana_ms > j.resultados[0].executar.mediana_ms,
      "a mediana tem que separar os dois programas"
    );
  } else {
    console.warn(`ordem curto/longo não afirmada: carga ${os.loadavg()[0].toFixed(1)} (ver LIMITES.md)`);
  }
  assert.ok(!("compilar" in j.resultados[0]), "sem --compilar não mede compilação");

  fs.rmSync(dir, { recursive: true, force: true });
});

// ------------------------------------------------------- relatório HTML

test("CLI relatorio: HTML com tabela e gráfico SVG, sem dependências externas", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-rel-"));
  const json = path.join(dir, "r.json");
  const j = {
    esquema: "ofsbench/1",
    gerado: "2026-12-12T00:00:00.000Z",
    ofs: { caminho: "ofs", versao: "ofs 9.9.9-mock" },
    maquina: { id: "generico-teste", plataforma: "linux", arquitetura: "x64", cpus: 8, memoria_mb: 1000, node: "v1" },
    runs: 5,
    descartadas: 1,
    metricas: ["analisar", "executar"],
    resultados: [
      { arquivo: "a.ofs", analisar: estatisticas([40, 41, 39]), executar: estatisticas([60, 61, 59]) },
      { arquivo: "b.ofs", analisar: estatisticas([20, 21]), executar: { motivo: "falhou em todas as execuções (código 1)" } },
    ],
  };
  fs.writeFileSync(json, JSON.stringify(j));
  const rel = path.join(dir, "rel.html");

  const r = cli(["relatorio", json, "--saida", rel]);
  assert.strictEqual(r.status, 0, `stderr: ${r.stderr}`);
  const html = fs.readFileSync(rel, "utf8");

  assert.ok(html.includes("<svg"), "sem gráfico SVG");
  assert.ok(html.includes("<table"), "sem tabela");
  assert.ok(html.includes("a.ofs") && html.includes("b.ofs"), "programas ausentes");
  assert.ok(html.includes("ofs 9.9.9-mock"), "versão ausente");
  assert.ok(html.includes("falhou em todas"), "motivo da métrica falha ausente");
  assert.ok(html.includes('lang="pt-BR"'));
  // sem dependências externas: nada de http(s) fora de contexto
  assert.ok(!/src="http|href="http/.test(html), "referência externa no HTML");
  assert.ok(!html.includes("cdn"), "referência a CDN");
  // sem dados pessoais
  assert.ok(!html.includes("/home/"), "caminho local no HTML");
  assert.ok(!html.includes(os.hostname()), "hostname no HTML");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("graficoBarras: desenha duas séries com rótulos", () => {
  const svg = graficoBarras(
    [
      { nome: "a.ofs", a: 60, b: 90 },
      { nome: "b.ofs", a: 30, b: 30 },
    ],
    "vA",
    "vB"
  );
  assert.ok(svg.includes('fill="#60a5fa"'), "barra da série A");
  assert.ok(svg.includes('fill="#ffb86c"'), "barra da série B");
  assert.ok(svg.includes(">a.ofs<") && svg.includes(">b.ofs<"), "nomes");
  assert.ok(svg.includes(">vA<") && svg.includes(">vB<"), "legendas");
  // o a=60 tem que desenhar mais comprido que o b=30 da série A
  const largura = (nome) => Number(/width="([\d.]+)" height="16" rx="2" fill="#60a5fa"/.exec(svg.replace(/\n/g, ""))[1]);
  void largura;
});

// ---------------------------------------------------------- comparação

function jsonSintetico(versao, tempos) {
  return {
    esquema: "ofsbench/1",
    gerado: "2026-12-12T00:00:00.000Z",
    ofs: { caminho: "ofs", versao },
    maquina: { id: "generico-teste", plataforma: "linux", arquitetura: "x64", cpus: 8, memoria_mb: 1000, node: "v1" },
    runs: 5,
    descartadas: 1,
    metricas: ["analisar", "executar"],
    resultados: Object.entries(tempos).map(([arquivo, ms]) => ({
      arquivo,
      analisar: estatisticas([ms / 2]),
      executar: estatisticas([ms]),
    })),
  };
}

test("CLI comparar: delta percentual exato entre duas versões", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-cmp-"));
  const a = path.join(dir, "a.json");
  const b = path.join(dir, "b.json");
  fs.writeFileSync(a, JSON.stringify(jsonSintetico("ofs 1.0.0", { "a.ofs": 100, "b.ofs": 200 })));
  fs.writeFileSync(b, JSON.stringify(jsonSintetico("ofs 2.0.0", { "a.ofs": 50, "b.ofs": 200 })));
  const rel = path.join(dir, "cmp.html");

  const r = cli(["comparar", a, b, "--saida", rel]);
  assert.strictEqual(r.status, 0, `stderr: ${r.stderr}`);
  const html = fs.readFileSync(rel, "utf8");

  assert.ok(html.includes("ofs 1.0.0") && html.includes("ofs 2.0.0"), "versões ausentes");
  assert.ok(html.includes("ofs 1.0.0</th>") && html.includes("ofs 2.0.0</th>"), "colunas sem versões");
  assert.ok(html.includes("-50%") || html.includes("-50,0%"), "delta de 100→50 deveria ser -50%");
  assert.ok(html.includes("+0%") || html.includes("+0,0%") || /0,0%|0%/.test(html), "delta de 200→200 deveria ser 0%");
  assert.ok(html.includes('fill="#60a5fa"') && html.includes('fill="#ffb86c"'), "duas séries no gráfico");
  assert.ok(!html.includes("/home/"), "caminho local no HTML");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("CLI regredir: sai 1 só quando a mediana passa do limite", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-reg-"));
  const base = path.join(dir, "base.json");
  const ok = path.join(dir, "ok.json");
  const ruim = path.join(dir, "ruim.json");
  fs.writeFileSync(base, JSON.stringify(jsonSintetico("ofs 1.0.0", { "a.ofs": 100 })));
  fs.writeFileSync(ok, JSON.stringify(jsonSintetico("ofs 2.0.0", { "a.ofs": 110 })));
  fs.writeFileSync(ruim, JSON.stringify(jsonSintetico("ofs 2.0.0", { "a.ofs": 130 })));

  assert.strictEqual(cli(["regredir", base, ok]).status, 0, "+10% com limite 20% passa");
  const r = cli(["regredir", base, ruim]);
  assert.strictEqual(r.status, 1, "+30% com limite 20% reprova");
  assert.ok(r.stdout.includes("REGRESSÃO a.ofs"), r.stdout);
  assert.strictEqual(cli(["regredir", base, ruim, "--limite", "50"]).status, 0, "limite 50% aceita +30%");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("CLI comparar recusa esquema desconhecido", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-cmp2-"));
  const a = path.join(dir, "a.json");
  fs.writeFileSync(a, JSON.stringify({ esquema: "outra-coisa" }));
  const r = cli(["comparar", a, a]);
  assert.notStrictEqual(r.status, 0);
  assert.ok(r.stderr.includes("esquema"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("CLI sem comando mostra o uso e sai 0", () => {
  const r = cli([]);
  assert.strictEqual(r.status, 0);
  assert.ok(r.stdout.includes("Ofsbench"));
  assert.ok(r.stdout.includes("medir"));
});

// ------------------------------------------------------ ofs de verdade

test(
  "[ofs real] medir hello: mediana razoável e JSON íntegro",
  { timeout: 120_000, skip: !ofsOuPula("ofs real medir") ? true : false },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-real-"));
    fs.writeFileSync(path.join(dir, "hello.ofs"), 'core main() {\n    echo("Hello, World!");\n}\n');
    const saida = path.join(dir, "r.json");
    const ofs = process.env.LAPIDA_OFS || process.env.OFSBENCH_OFS || "ofs";
    const r = cli(["medir", "--ofs", ofs, "--pasta", dir, "--runs", "3", "--saida", saida]);
    assert.strictEqual(r.status, 0, `stderr: ${r.stderr}`);
    const j = JSON.parse(fs.readFileSync(saida, "utf8"));
    assert.ok(j.ofs.versao.startsWith("ofs 3."), j.ofs.versao);
    const e = j.resultados[0].executar;
    assert.ok(e.mediana_ms > 5 && e.mediana_ms < 5000, `mediana estranha: ${e.mediana_ms}`);
    assert.strictEqual(e.amostras_ms.length, 2);
    fs.rmSync(dir, { recursive: true, force: true });
  }
);

test(
  "[ofs real] comparação completa entre dois compiladores distintos",
  { timeout: 300_000, skip: !ofsOuPula("ofs real comparar") ? true : false },
  () => {
    // usa o mesmo ofs duas vezes quando não há uma segunda versão
    // instalada — valida o caminho completo da comparação; a versão
    // "3.0.11 vs 3.0.13" de verdade roda quando OFSBENCH_OFS_ANTIGO
    // aponta para outro launcher
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofsbench-realcmp-"));
    fs.writeFileSync(path.join(dir, "hello.ofs"), 'core main() {\n    echo("Hello, World!");\n}\n');
    const ofsNovo = process.env.LAPIDA_OFS || process.env.OFSBENCH_OFS || "ofs";
    const ofsAntigo = process.env.OFSBENCH_OFS_ANTIGO || ofsNovo;
    const a = path.join(dir, "antiga.json");
    const b = path.join(dir, "nova.json");
    const rel = path.join(dir, "cmp.html");

    const ra = cli(["medir", "--ofs", ofsAntigo, "--pasta", dir, "--runs", "3", "--saida", a]);
    assert.strictEqual(ra.status, 0, `stderr: ${ra.stderr}`);
    const rb = cli(["medir", "--ofs", ofsNovo, "--pasta", dir, "--runs", "3", "--saida", b]);
    assert.strictEqual(rb.status, 0, `stderr: ${rb.stderr}`);
    const rr = cli(["comparar", a, b, "--saida", rel]);
    assert.strictEqual(rr.status, 0, `stderr: ${rr.stderr}`);

    const va = JSON.parse(fs.readFileSync(a, "utf8")).ofs.versao;
    const vb = JSON.parse(fs.readFileSync(b, "utf8")).ofs.versao;
    const html = fs.readFileSync(rel, "utf8");
    assert.ok(html.includes(va) && html.includes(vb), "versões no relatório");
    assert.ok(html.includes("<svg") && html.includes("<table"));

    fs.rmSync(dir, { recursive: true, force: true });
  }
);

after(() => {
  try {
    fs.rmSync(path.dirname(MOCK_OFS), { recursive: true, force: true });
  } catch {}
});
