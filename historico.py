"""historico.py — acrescenta uma medição do ofsbench a um historico.json.

Uso:
  python3 historico.py <resultados.json> <historico.json> --commit <sha> [--data ISO]
  python3 historico.py --autoteste

Esquema do historico.json ("ofs-historico/1"):
  {"esquema": "ofs-historico/1",
   "entradas": [{"commit": sha, "data": iso, "ofs": "...", "runs": n,
                 "programas": {"arquivo.ofs": mediana_ms, ...},
                 "total_ms": soma das medianas}]}

Idempotente: uma medição do mesmo commit substitui a anterior.
"""
import argparse
import json
import os
import sys


def acrescenta(historico, resultados, commit, data):
    programas = {
        r["arquivo"]: r["executar"]["mediana_ms"]
        for r in resultados["resultados"]
        if "executar" in r
    }
    entrada = {
        "commit": commit,
        "data": data,
        "ofs": resultados.get("ofs", {}).get("versao", "desconhecida"),
        "runs": resultados.get("runs"),
        "programas": programas,
        "total_ms": round(sum(programas.values()), 3),
    }
    entradas = [e for e in historico["entradas"] if e["commit"] != commit]
    entradas.append(entrada)
    entradas.sort(key=lambda e: e["data"])
    return {"esquema": "ofs-historico/1", "entradas": entradas}


def carrega(caminho):
    if not os.path.exists(caminho):
        return {"esquema": "ofs-historico/1", "entradas": []}
    with open(caminho, encoding="utf-8") as f:
        dados = json.load(f)
    if dados.get("esquema") != "ofs-historico/1":
        sys.exit(f"esquema inesperado em {caminho}: {dados.get('esquema')}")
    return dados


def autoteste():
    res = {
        "ofs": {"versao": "ofs 1"},
        "runs": 5,
        "resultados": [
            {"arquivo": "a.ofs", "executar": {"mediana_ms": 10.0}},
            {"arquivo": "b.ofs", "analisar": {"mediana_ms": 1.0}},  # sem executar: fica de fora
            {"arquivo": "c.ofs", "executar": {"mediana_ms": 2.5}},
        ],
    }
    h = acrescenta({"entradas": []}, res, "abc", "2026-01-01T00:00:00Z")
    e = h["entradas"][0]
    assert e["programas"] == {"a.ofs": 10.0, "c.ofs": 2.5}, e["programas"]
    assert e["total_ms"] == 12.5
    h = acrescenta(h, res, "abc", "2026-01-01T00:00:00Z")  # mesmo commit: substitui
    assert len(h["entradas"]) == 1
    h = acrescenta(h, res, "def", "2025-12-31T00:00:00Z")  # mais antigo: vai para o início
    assert [x["commit"] for x in h["entradas"]] == ["def", "abc"]
    print("autoteste ok")


def main():
    if sys.argv[1:] == ["--autoteste"]:
        return autoteste()
    p = argparse.ArgumentParser()
    p.add_argument("resultados")
    p.add_argument("historico")
    p.add_argument("--commit", required=True)
    p.add_argument("--data", required=True)
    a = p.parse_args()
    with open(a.resultados, encoding="utf-8") as f:
        resultados = json.load(f)
    h = acrescenta(carrega(a.historico), resultados, a.commit, a.data)
    with open(a.historico, "w", encoding="utf-8") as f:
        json.dump(h, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print(f"historico: {len(h['entradas'])} entradas")


if __name__ == "__main__":
    main()
