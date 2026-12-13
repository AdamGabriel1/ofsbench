#!/usr/bin/env node
/*
 * Mock do compilador `ofs` para os testes do Ofsbench.
 *
 * A suíte precisa validar o cálculo (N execuções, descartar a
 * primeira, mediana/variação) e o JSON sem depender do compilador de
 * verdade nem da máquina — o mock dorme um tempo DETERMINÍSTICO
 * definido no próprio programa:
 *
 *   // DORME 80      → ofs run dorme 80 ms
 *   // CHECK 40      → ofs check dorme 40 ms
 *   // BUILD 60      → ofs build dorme 60 ms e gera o binário
 *
 * Sem diretriz: 40 ms em tudo. `--version` responde "ofs 9.9.9-mock".
 */

"use strict";

const fs = require("fs");
const path = require("path");

function dorme(ms) {
  // Atomics.wait(ta, índice, valorEsperado, timeout): como ta[0] é 0 e
  // o valor esperado é 0, a espera bloqueia EXATAMENTE o timeout —
  // dormir passando o tempo como 3º parâmetro é o erro clássico
  // (3º é o valor esperado; com sorte do relógio, espera infinito)
  const ta = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(ta, 0, 0, ms);
}

const args = process.argv.slice(2);

if (args[0] === "--version") {
  process.stdout.write("ofs 9.9.9-mock (mock do Ofsbench)\n");
  process.exit(0);
}

if (args.length === 0) {
  process.exit(127);
}

const arquivo = args[1];
let texto = "";
try {
  texto = fs.readFileSync(path.resolve(process.cwd(), arquivo), "utf8");
} catch {
  process.stderr.write(`mock: nao foi possivel abrir arquivo: ${arquivo}\n`);
  process.exit(1);
}

const pega = (marca) => {
  const l = texto.split("\n").find((x) => x.includes(marca));
  return l ? Number(new RegExp(marca + "\\s+(\\d+)").exec(l)[1]) : null;
};

if (args[0] === "check") {
  dorme(pega("CHECK") ?? 40);
  process.stdout.write("  Checking ok\n");
  process.exit(0);
}

if (args[0] === "run") {
  dorme(pega("DORME") ?? 40);
  process.stdout.write("mock: programa executado\n");
  process.exit(0);
}

if (args[0] === "build") {
  const idxO = args.indexOf("-o");
  dorme(pega("BUILD") ?? 40);
  if (idxO !== -1 && args[idxO + 1]) {
    fs.writeFileSync(args[idxO + 1], "#!/bin/sh\necho binario-mock\n", { mode: 0o755 });
  }
  process.exit(0);
}

process.stderr.write(`mock: subcomando não suportado: ${args[0]}\n`);
process.exit(127);
