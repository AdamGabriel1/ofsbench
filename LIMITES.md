# Limites do Ofsbench

## O que o número significa

* **Tempo de processo, não de programa.** A medição cronometra a
  chamada inteira do launcher `ofs` (script bash que sobe o ofscc
  — e detecta recursos do LLVM a cada execução). Em programas
  pequenos (todos os da suíte), o launcher domina o tempo: os
  ~60 ms medidos não são "o programa leva 60 ms", mas "o processo
  completo leva ~60 ms". Comparações relativas entre versões do
  compilador, na mesma máquina, continuam válidas; o número
  absoluto não é a duração da execução do usuário em si.
* **Sem isolamento de ruído.** A medição roda na máquina do
  usuário, com a carga que ela tiver. A primeira execução é
  descartada (aquecimento) e a variação (MAD) é reportada para dar
  uma ideia do ruído — mas não há pinamento de CPU, prioridade ou
  repetição intercalada (A/B/A/B) entre versões.
* **Roda com o clang do PATH.** O launcher do ofs exige clang até
  para `ofs run` interpretado (sem clang: código 127 silencioso —
  documentado no README). A presença/ausência do clang muda o custo
  de detecção do launcher.

## O que a suíte cobre

* Os 12 programas de `programas/` são exemplos de **console** do
  upstream (terminam sem entrada e sem interface gráfica). Programas
  de UI (janelas X11/Wayland, apps OAL/OLL) não são medidos: não
  terminam sozinhos num ambiente de linha de comando.
* O acervo completo de exemplos do upstream inclui programas que
  falham por design (attach para estrutura de repositório ausente,
  dependências gráficas) — esses não entram na suíte.
* Projetos de terceiros (ex.: resoluções de exercícios "rosetta")
  não vêm neste repositório: use `--pasta` para medir o acervo que
  você tiver.

## Formato

* Mediana com número par de amostras = média dos dois valores do
  meio (padrão estatístico, não uma escolha do projeto).
* `mad_ms` é o desvio absoluto médio em relação à mediana (variação
  robusta); não é desvio-padrão.
* O JSON é texto UTF-8; o esquema `ofsbench/1` é fixo — ferramentas
  que o consumirem devem rejeitar esquemas desconhecidos (o próprio
  CLI rejeita).

## Não verificado

* Não há medição de consumo de memória (o launcher não expõe de
  forma estável; `time -v` daria o pico do processo inteiro, launcher
  incluso — decidi não reportar número que não dá para interpretar).
* `--compilar` (ofs build) não roda por padrão: o tempo de link
  nativo varia com o clang instalado e domina qualquer comparação
  de versão do ofs; com a flag, o resultado registra o que aconteceu.
* Comparações entre máquinas diferentes não fazem sentido (o
  identificador genérico existe justamente para não fingir que dá).
