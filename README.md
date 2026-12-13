# Ofsbench

**Ofsbench** gera relatórios de desempenho de programas da linguagem
**OFS** (Obsidian Fault Script): roda cada programa N vezes, descarta
a primeira execução e calcula mediana e variação; sai em JSON
versionado e em HTML estático com gráfico de barras em **SVG puro**
(sem CDN, sem JavaScript, sem dependências).

Node puro — nenhuma dependência npm.

O nome do produto é **Ofsbench**; "OFS" é o nome da linguagem (ver
`NOTICE`).

## Como usar

```bash
# medir a suíte de programas/ (12 exemplos de console) com ofs do PATH
node ofsbench.js medir

# 10 execuções por programa, ofs específico, saída em arquivo
node ofsbench.js medir --runs 10 --ofs /caminho/do/ofs --saida resultados.json

# medir também a compilação nativa (ofs build; precisa do clang)
node ofsbench.js medir --compilar --saida resultados.json

# uma pasta qualquer de programas .ofs em vez da suíte
node ofsbench.js medir --pasta exemplos-do-meu-projeto --saida r.json

# relatório de uma medição
node ofsbench.js relatorio resultados.json --saida relatorio.html

# comparar duas execuções (ex.: duas versões do compilador)
node ofsbench.js comparar antiga.json nova.json --saida comparacao.html
```

O compilador é procurado em `--ofs`, `OFSBENCH_OFS`, `LAPIDA_OFS` e
`ofs` no PATH. O launcher do `ofs` precisa do `clang` no `PATH` em
toda execução (o launcher detecta recursos do LLVM ao subir — sem
clang ele sai com código 127 sem imprimir nada).

## O que é medido

Por padrão, duas métricas por programa, sempre:

* **analisar** — `ofs check` (leitura, léxico, parser, tipos);
* **executar** — `ofs run` (interpretação completa, entrada fechada).

Com `--compilar`, uma terceira: **compilar** — `ofs build` (binário
nativo; cada execução compila num diretório temporário próprio).

Cada métrica roda N vezes (padrão 5), **descarta a primeira execução**
(aquecimento de caches do launcher e do sistema) e calcula das
restantes:

* `mediana_ms` — mediana (número par de amostras: média dos dois
  valores do meio);
* `mad_ms` — variação: desvio absoluto médio em relação à mediana
  (estatística robusta, menos sensível a picos que o desvio-padrão);
* `min_ms` e `max_ms` — amplitude;
* `amostras_ms` — as amostras individuais.

## O JSON

Esquema versionado (`"esquema": "ofsbench/1"`): versão do ofs (de
`ofs --version`), data em UTC, `runs`, a lista de resultados por
programa e a máquina — com identificador **genérico**
(`generico-linux-x64-2cpus`): plataforma, arquitetura, número de
CPUs e memória. **Sem hostname real e sem nome de usuário** — os
testes conferem isso. O caminho do ofs entra só como nome-base.

Um exemplo real de comparação (3.0.11 × 3.0.13, medido nesta
suíte) está em `exemplo/` — JSONs e o relatório HTML que eles geram.

## Como testar

```bash
node ofsbench.teste.js
```

Sem internet e sem compilador: o cálculo de mediana/variação é
testado com números conhecidos; a medição completa usa o mock
determinístico de `tests/mock-ofs.js` (tempo de resposta definido no
próprio programa); o relatório e a comparação são validados por
conteúdo (tabela, SVG, deltas percentuais exatos, ausência de dados
pessoais e de referências externas). Os dois testes `[ofs real]`
usam o compilador de verdade quando disponível (`LAPIDA_OFS`,
`OFSBENCH_OFS` ou `ofs` no PATH) — incluindo a comparação completa
entre dois compiladores distintos (aponte `OFSBENCH_OFS_ANTIGO`
para um segundo launcher, ex. o 3.0.11, e `LAPIDA_OFS` para o
atual) — e pulam com aviso quando não há ofs.

## Estrutura

```
ofsbench.js           CLI: medir / relatorio / comparar
ofsbench.teste.js     testes (node:test; sem internet)
programas/            12 programas .ofs da suíte (exemplos de console
                      do upstream v3.0.13, ver NOTICE)
tests/mock-ofs.js     mock determinístico do compilador
exemplo/              comparação real 3.0.11 × 3.0.13 (JSONs + HTML)
```

## Limitações

O tempo medido é o do **processo inteiro** (launcher bash + ofscc),
não só do programa — em programas pequenos o launcher domina (todos
os exemplos rodam em ~60 ms de processo). Comparar versões só faz
sentido na mesma máquina, mesma carga. Detalhes em `LIMITES.md`.

## Licença e atribuição

Apache-2.0 (texto integral em `LICENSE`). Detalhes de marca e dos
conteúdos de terceiros em `NOTICE`.
